"""Install and prewarm the audio-separator runtime at server startup."""

import json
import logging
import os
import shutil
import subprocess
import sys
import threading
from pathlib import Path

import settings

BASE_DIR = Path(__file__).resolve().parent
MODEL_CATALOG = [
    {"file": "htdemucs_6s.yaml", "name": "Demucs v4: htdemucs_6s", "outputs": 6,
     "stems": "vocals, drums, bass, guitar, piano, other"},
    {"file": "MDX23C-8KFFT-InstVoc_HQ.ckpt", "name": "MDX23C Model: MDX23C-InstVoc HQ", "outputs": 2,
     "stems": "vocals, instrumental"},
    {"file": "melband_roformer_inst_v2.ckpt", "name": "Roformer Model: MelBand Roformer Kim | Inst V2 by Unwa", "outputs": 2,
     "stems": "instrumental, vocals"},
]
PIP_TEMP_DIR = BASE_DIR / ".pip-tmp"
DEVICE_MARKER = BASE_DIR / ".ai-runtime-device"
PIP_TEMP_DIR.mkdir(parents=True, exist_ok=True)
SETUP = {
    "installing": False,
    "installed": bool(shutil.which("audio-separator")),
    "models_ready": False,
    "status": "AI runtime has not been checked yet.",
    "device": None,
    "requested_device": None,
    "gpu_name": None,
    "error": None,
}
LOCK = threading.RLock()
HARDWARE_INFO = None
on_update = lambda _state: None
logger = logging.getLogger("d2nc.ai_runtime")


def _detect_gpu():
    visible_devices = os.environ.get("CUDA_VISIBLE_DEVICES")
    if visible_devices is not None and visible_devices.strip() in {"", "-1"}:
        return {"available": False, "name": None, "reason": "CUDA_VISIBLE_DEVICES hides all GPUs."}

    try:
        result = subprocess.run(
            ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
            capture_output=True, text=True, timeout=5,
        )
        names = [line.strip() for line in result.stdout.splitlines() if line.strip()]
        if result.returncode == 0 and names:
            # Do not let an already-installed CPU-only PyTorch force a CPU install.
            # CUDA availability is checked again after the GPU runtime is installed.
            return {"available": True, "name": names[0], "reason": "NVIDIA GPU is visible to this server; CUDA will be verified after runtime setup."}
    except (OSError, subprocess.TimeoutExpired):
        pass

    try:
        import torch
        if torch.cuda.is_available():
            return {"available": True, "name": torch.cuda.get_device_name(0),
                    "reason": "PyTorch CUDA is available to this server."}
    except (ImportError, OSError, RuntimeError):
        pass
    return {"available": False, "name": None, "reason": "No usable NVIDIA CUDA GPU was detected."}


def _hardware():
    global HARDWARE_INFO
    with LOCK:
        if HARDWARE_INFO is None:
            HARDWARE_INFO = _detect_gpu()
        return dict(HARDWARE_INFO)


def _choose_device(choice, hardware):
    if choice == "CPU":
        return "CPU"
    return "GPU" if hardware["available"] else "CPU"


def selected_device():
    choice = settings.get_config()["compute_device"]
    with LOCK:
        if SETUP["device"] and choice == SETUP["requested_device"]:
            return SETUP["device"]
    return _choose_device(choice, _hardware())


def snapshot():
    with LOCK:
        return dict(SETUP)


def _set_status(status, **values):
    with LOCK:
        SETUP.update(status=status, **values)
    on_update(snapshot())


def _run_streaming(command, env, stage):
    _set_status(stage)
    process = subprocess.Popen(
        command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, bufsize=1, env=env,
    )
    tail = []
    for raw_line in process.stdout:
        line = raw_line.strip()
        if not line:
            continue
        tail.append(line)
        tail = tail[-8:]
    code = process.wait()
    if code:
        raise RuntimeError("\n".join(tail) or f"Command exited with code {code}.")
    return tail


def _probe_runtime(env):
    probe = (
        "import json, audioread, onnxruntime as ort, torch; "
        "from audio_separator.separator import Separator; "
        "print(json.dumps({'torch_cuda': bool(torch.cuda.is_available()), "
        "'providers': ort.get_available_providers()}))"
    )
    result = subprocess.run(
        [sys.executable, "-c", probe], capture_output=True, text=True,
        timeout=180, env=env,
    )
    if result.returncode:
        raise RuntimeError((result.stderr or result.stdout or "The separator runtime probe failed.")[-2500:])
    try:
        return json.loads(result.stdout.strip().splitlines()[-1])
    except (IndexError, json.JSONDecodeError) as exc:
        raise RuntimeError("The separator runtime returned an invalid hardware check.") from exc


def _marker_device():
    if not DEVICE_MARKER.is_file():
        return None
    try:
        text = DEVICE_MARKER.read_text(encoding="utf-8").strip()
        try:
            return json.loads(text).get("device")
        except json.JSONDecodeError:
            return text
    except OSError:
        return None


def _prepare_models(executable, env, device):
    settings.MODEL_DIR.mkdir(parents=True, exist_ok=True)
    total = len(MODEL_CATALOG)
    for index, model in enumerate(MODEL_CATALOG, start=1):
        label = model["name"]
        stage = f"Preparing model {index}/{total} for {device}: {label}"
        command = [
            executable,
            "--model_filename", model["file"],
            "--model_file_dir", str(settings.MODEL_DIR),
            "--download_model_only",
        ]
        _run_streaming(command, env, stage)
        model_path = settings.MODEL_DIR / model["file"]
        if not model_path.is_file() or model_path.stat().st_size <= 0:
            raise RuntimeError(f"The model download did not create {model['file']}.")
        _set_status(f"Prepared model {index}/{total}: {label}")


def setup_runtime():
    with LOCK:
        if SETUP["installing"]:
            return
        SETUP.update(installing=True, models_ready=False, error=None,
                     status="Checking server CPU/GPU and AI dependencies...")
    on_update(snapshot())
    try:
        hardware = _hardware()
        choice = settings.get_config()["compute_device"]
        device = _choose_device(choice, hardware)
        fallback = choice == "GPU" and not hardware["available"]
        with LOCK:
            SETUP.update(device=device, requested_device=choice, gpu_name=hardware["name"])
        if device == "GPU":
            _set_status(f"NVIDIA GPU detected: {hardware['name']}. Preparing GPU runtime...")
        elif fallback:
            _set_status(f"GPU was requested but is unavailable to the AI runtime: {hardware['reason']} Using CPU...")
        else:
            _set_status(f"CPU runtime selected. {hardware['reason']}")

        env = os.environ.copy()
        env.update({
            "TMPDIR": str(PIP_TEMP_DIR),
            "TMP": str(PIP_TEMP_DIR),
            "TEMP": str(PIP_TEMP_DIR),
            "AUDIO_SEPARATOR_MODEL_DIR": str(settings.MODEL_DIR),
        })
        executable = shutil.which("audio-separator")
        needs_install = not executable or _marker_device() != device
        if not needs_install:
            try:
                probe = _probe_runtime(env)
                if device == "GPU" and not probe["torch_cuda"]:
                    needs_install = True
            except Exception:
                needs_install = True

        if needs_install:
            extra = "gpu" if device == "GPU" else "cpu"
            if executable and _marker_device() != device:
                _run_streaming(
                    [sys.executable, "-m", "pip", "uninstall", "-y", "onnxruntime", "onnxruntime-gpu"],
                    env, f"Switching to the {device} runtime...",
                )
            _run_streaming(
                [sys.executable, "-m", "pip", "install", "--user", "--no-cache-dir", "--upgrade",
                 f"audio-separator[{extra}]", "audioread>=3,<4"],
                env, f"Installing audio-separator[{extra}] and audioread...",
            )
            executable = shutil.which("audio-separator")
            if not executable:
                raise RuntimeError("The install finished, but the audio-separator command was not found.")

        _set_status("Verifying the AI runtime...")
        try:
            probe = _probe_runtime(env)
        except Exception as exc:
            raise RuntimeError(f"Audio runtime verification failed: {exc}") from exc
        if device == "GPU" and not probe["torch_cuda"]:
            _set_status("GPU is visible, but PyTorch cannot access CUDA. Installing the CPU runtime instead...")
            _run_streaming(
                [sys.executable, "-m", "pip", "uninstall", "-y", "onnxruntime", "onnxruntime-gpu"],
                env, "Removing the unusable GPU runtime...",
            )
            _run_streaming(
                [sys.executable, "-m", "pip", "install", "--user", "--no-cache-dir", "--upgrade",
                 "audio-separator[cpu]", "audioread>=3,<4"],
                env, "Installing the CPU runtime...",
            )
            executable = shutil.which("audio-separator")
            if not executable:
                raise RuntimeError("The CPU fallback install did not provide audio-separator.")
            device = "CPU"
            fallback = True
            _set_status("Verifying the CPU runtime...")
            probe = _probe_runtime(env)

        _set_status(f"Runtime verified for {device}. Downloading all models shown in Separation...", device=device)
        _prepare_models(executable, env, device)
        message = f"Ready for {device}. All {len(MODEL_CATALOG)} separation models are downloaded."
        if fallback:
            message += " GPU access was unavailable, so the CPU runtime is active."
        DEVICE_MARKER.write_text(json.dumps({"device": device, "models": [m["file"] for m in MODEL_CATALOG]}),
                                 encoding="utf-8")
        with LOCK:
            SETUP.update(installing=False, installed=True, models_ready=True, device=device,
                         requested_device=choice, gpu_name=hardware["name"], status=message, error=None)
        on_update(snapshot())
    except Exception as exc:
        logger.error("AI runtime setup failed: %s", exc)
        with LOCK:
            SETUP.update(installing=False, installed=bool(shutil.which("audio-separator")),
                         models_ready=False, status="AI runtime setup failed.", error=str(exc)[-2500:])
        on_update(snapshot())


def start_setup():
    threading.Thread(target=setup_runtime, daemon=True, name="d2nc-ai-runtime-setup").start()
