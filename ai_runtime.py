"""Background installer and status for the audio-separator runtime."""

import os
import shutil
import subprocess
import sys
import threading
from pathlib import Path

import settings

BASE_DIR = Path(__file__).resolve().parent
PIP_TEMP_DIR = BASE_DIR / ".pip-tmp"
DEVICE_MARKER = BASE_DIR / ".ai-runtime-device"
PIP_TEMP_DIR.mkdir(parents=True, exist_ok=True)
SETUP = {"installing": False, "installed": bool(shutil.which("audio-separator")),
         "status": "AI runtime has not been checked yet.", "device": None, "error": None}
LOCK = threading.RLock()
on_update = lambda _state: None


def _gpu_available():
    try:
        result = subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True, timeout=3)
        if result.returncode == 0 and result.stdout.strip():
            return True
    except (OSError, subprocess.TimeoutExpired):
        pass
    try:
        import torch
        return bool(torch.cuda.is_available())
    except (ImportError, OSError):
        return False


def selected_device():
    choice = settings.get_config()["compute_device"]
    if choice == "GPU":
        return "GPU"
    if choice == "CPU":
        return "CPU"
    return "GPU" if _gpu_available() else "CPU"


def snapshot():
    with LOCK:
        return dict(SETUP)


def setup_runtime():
    with LOCK:
        if SETUP["installing"]:
            return
        SETUP.update(installing=True, error=None, status="Checking the AI runtime…")
    on_update(snapshot())
    try:
        device = selected_device()
        executable = shutil.which("audio-separator")
        installed_device = DEVICE_MARKER.read_text(encoding="utf-8").strip() if DEVICE_MARKER.is_file() else None
        if executable and installed_device == device:
            with LOCK:
                SETUP.update(installing=False, installed=True, device=device,
                             status=f"Audio separator is installed. Selected compute device: {device}.")
            on_update(snapshot())
            return
        extra = "gpu" if device == "GPU" else "cpu"
        env = os.environ.copy()
        env.update({"TMPDIR": str(PIP_TEMP_DIR), "TMP": str(PIP_TEMP_DIR), "TEMP": str(PIP_TEMP_DIR)})
        with LOCK:
            action = "Reconfiguring" if executable else "Installing"
            SETUP.update(status=f"{action} audio-separator[{extra}] for {device}…", device=device)
        on_update(snapshot())
        commands = []
        if executable and installed_device != device:
            commands.append([sys.executable, "-m", "pip", "uninstall", "-y", "onnxruntime", "onnxruntime-gpu"])
        commands.append([sys.executable, "-m", "pip", "install", "--user", "--no-cache-dir", "--upgrade",
                         f"audio-separator[{extra}]"])
        tail = []
        code = 0
        for command in commands:
            proc = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    text=True, bufsize=1, env=env)
            for line in proc.stdout:
                line = line.strip()
                if line:
                    tail.append(line)
                    tail = tail[-6:]
                    with LOCK:
                        SETUP["status"] = "\n".join(tail)
            code = proc.wait()
            if code:
                break
        installed = bool(shutil.which("audio-separator"))
        if code or not installed:
            raise RuntimeError("\n".join(tail) or f"Runtime installation exited with code {code}.")
        with LOCK:
            SETUP.update(installing=False, installed=True,
                         status=f"Audio separator is ready for {device}. Models download on first use.", error=None)
        DEVICE_MARKER.write_text(device, encoding="utf-8")
        on_update(snapshot())
    except Exception as exc:
        with LOCK:
            SETUP.update(installing=False, installed=bool(shutil.which("audio-separator")),
                         status="AI runtime setup failed.", error=str(exc)[-2500:])
        on_update(snapshot())


def start_setup():
    threading.Thread(target=setup_runtime, daemon=True, name="d2nc-ai-runtime-setup").start()
