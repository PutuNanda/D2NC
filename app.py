"""Small Pterodactyl web server for audio uploads and CPU separation."""

import os
import re
import sys
import shutil
import subprocess
import threading
import uuid
import importlib.util
import logging
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
LOCAL_SITE_PACKAGES = BASE_DIR / ".local" / "lib" / f"python{sys.version_info.major}.{sys.version_info.minor}" / "site-packages"
if LOCAL_SITE_PACKAGES.is_dir():
    sys.path.insert(0, str(LOCAL_SITE_PACKAGES))

from flask import Flask, jsonify, request, send_from_directory
from werkzeug.utils import secure_filename

PUBLIC_DIR = BASE_DIR / "public"
UPLOAD_DIR = BASE_DIR / "uploads"
DOWNLOAD_DIR = BASE_DIR / "downloads"
MODEL_DIR = Path(os.environ.get("MODEL_FILE_DIR", str(BASE_DIR / "models")))
PIP_TEMP_DIR = BASE_DIR / ".pip-tmp"
USER_BIN_DIR = Path.home() / ".local" / "bin"
AUDIO_EXTENSIONS = {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".aac", ".wma", ".aiff", ".alac"}

# Hide any host GPU from PyTorch and ONNX Runtime. The AI always runs on CPU.
os.environ["CUDA_VISIBLE_DEVICES"] = ""
os.environ["PATH"] = str(USER_BIN_DIR) + os.pathsep + os.environ.get("PATH", "")

for folder in (PUBLIC_DIR, UPLOAD_DIR, DOWNLOAD_DIR, MODEL_DIR, PIP_TEMP_DIR):
    folder.mkdir(parents=True, exist_ok=True)

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = int(os.environ.get("MAX_UPLOAD_MB", "500")) * 1024 * 1024


class DashboardPollLogFilter(logging.Filter):
    def filter(self, record):
        return "/api/dashboard" not in record.getMessage()


logging.getLogger("werkzeug").addFilter(DashboardPollLogFilter())

JOB = {"running": False, "status": "Siap.", "input": None, "error": None}
JOB_LOCK = threading.Lock()
AI_SETUP = {"installing": False, "installed": bool(shutil.which("audio-separator")), "status": "Siap."}
AI_SETUP_LOCK = threading.Lock()
FALLBACK_MODELS = [
    {"file": "htdemucs_6s.yaml", "arch": "Demucs", "name": "Demucs v4: htdemucs_6s", "featured": True, "stems": "vocals, drums, bass, guitar, piano, other"},
    {"file": "MDX23C-8KFFT-InstVoc_HQ.ckpt", "arch": "MDXC", "name": "MDX23C Model: MDX23C-InstVoc HQ", "featured": True, "stems": "vocals, instrumental"},
    {"file": "melband_roformer_inst_v2.ckpt", "arch": "MDXC", "name": "Roformer Model: MelBand Roformer Kim | Inst V2 by Unwa", "featured": True, "stems": "instrumental, vocals"},
]
MODEL_SETUP = {"running": False, "ready": False, "status": "Menunggu server dimulai.", "current": None, "error": None}
MODEL_SETUP_LOCK = threading.Lock()


def safe_audio_name(raw_name):
    name = secure_filename(Path(raw_name or "").name)
    if not name or Path(name).suffix.lower() not in AUDIO_EXTENSIONS:
        return None
    return name


def read_model_catalog():
    return [dict(model) for model in FALLBACK_MODELS]


def install_ai_runtime():
    """Install CPU-only PyTorch and audio-separator without stopping the web server."""
    try:
        pip_env = os.environ.copy()
        # Pterodactyl mounts the server volume at BASE_DIR; /tmp may be a smaller container layer.
        pip_env.update({"TMPDIR": str(PIP_TEMP_DIR), "TMP": str(PIP_TEMP_DIR), "TEMP": str(PIP_TEMP_DIR)})
        with AI_SETUP_LOCK:
            AI_SETUP.update(installing=True, status="Memasang PyTorch CPU...")
        commands = [
            [sys.executable, "-m", "pip", "install", "--user", "--no-cache-dir", "--index-url", "https://download.pytorch.org/whl/cpu", "torch>=2.3,<3"],
            [sys.executable, "-m", "pip", "install", "--user", "--no-cache-dir", "audio-separator[cpu]"],
        ]
        for command in commands:
            proc = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1, env=pip_env)
            tail = []
            for line in proc.stdout:
                line = line.rstrip()
                if line:
                    tail.append(line)
                    tail = tail[-5:]
                    with AI_SETUP_LOCK:
                        AI_SETUP["status"] = "\n".join(tail)
            code = proc.wait()
            if code:
                raise RuntimeError("\n".join(tail) or f"pip keluar dengan kode {code}")
        installed = bool(shutil.which("audio-separator"))
        if not installed:
            raise RuntimeError("Instalasi selesai tetapi perintah audio-separator tidak ditemukan di PATH.")
        with AI_SETUP_LOCK:
            AI_SETUP.update(installing=False, installed=True, status="AI CPU siap. Model akan diunduh saat pertama kali dipakai.")
    except Exception as exc:
        with AI_SETUP_LOCK:
            AI_SETUP.update(installing=False, installed=bool(shutil.which("audio-separator")), status=f"Instalasi gagal: {exc}")


def prepare_models_on_startup():
    """Install the CPU runtime if needed, then fetch only the three configured models."""
    with MODEL_SETUP_LOCK:
        MODEL_SETUP.update(running=True, ready=False, status="Memeriksa runtime dan model...", error=None)
    if not shutil.which("audio-separator"):
        with AI_SETUP_LOCK:
            AI_SETUP.update(installing=True, status="Runtime belum ada; memasang PyTorch CPU dan audio-separator...")
        install_ai_runtime()
    executable = shutil.which("audio-separator")
    if not executable:
        with AI_SETUP_LOCK:
            error = AI_SETUP["status"]
        with MODEL_SETUP_LOCK:
            MODEL_SETUP.update(running=False, ready=False, status="Runtime AI belum siap.", error=error)
        return

    # The CLI imports audioread even though current package metadata omits it.
    if importlib.util.find_spec("audioread") is None:
        with MODEL_SETUP_LOCK:
            MODEL_SETUP.update(current="audioread", status="Memasang dependensi audio yang terlewat (audioread)...")
        pip_env = os.environ.copy()
        pip_env.update({"TMPDIR": str(PIP_TEMP_DIR), "TMP": str(PIP_TEMP_DIR), "TEMP": str(PIP_TEMP_DIR)})
        result = subprocess.run(
            [sys.executable, "-m", "pip", "install", "--user", "--no-cache-dir", "audioread"],
            capture_output=True, text=True, env=pip_env,
        )
        if result.returncode or importlib.util.find_spec("audioread") is None:
            error = (result.stderr or result.stdout or "Gagal memasang audioread.").strip()
            with MODEL_SETUP_LOCK:
                MODEL_SETUP.update(running=False, ready=False, status="Dependensi audioread gagal dipasang.", current=None, error=error[-2000:])
            return

    failures = []
    for model in FALLBACK_MODELS:
        model_path = MODEL_DIR / model["file"]
        with MODEL_SETUP_LOCK:
            MODEL_SETUP["current"] = model["file"]
        if model_path.is_file() and model_path.stat().st_size > 0:
            with MODEL_SETUP_LOCK:
                MODEL_SETUP["status"] = f"Model sudah tersedia: {model['name']}"
            continue
        with MODEL_SETUP_LOCK:
            MODEL_SETUP["status"] = f"Mengunduh model: {model['name']}"
        command = [executable, "-m", model["file"], "--model_file_dir", str(MODEL_DIR), "--download_model_only"]
        try:
            result = subprocess.run(command, capture_output=True, text=True, env=os.environ.copy())
            if result.returncode or not model_path.is_file() or model_path.stat().st_size == 0:
                detail = (result.stderr or result.stdout or "File model tidak ditemukan setelah unduhan.").strip()
                failures.append(f"{model['file']}: {detail[-1000:]}")
            else:
                with MODEL_SETUP_LOCK:
                    MODEL_SETUP["status"] = f"Selesai mengunduh: {model['name']}"
        except Exception as exc:
            failures.append(f"{model['file']}: {exc}")

    ready = all((MODEL_DIR / model["file"]).is_file() and (MODEL_DIR / model["file"]).stat().st_size > 0 for model in FALLBACK_MODELS)
    with MODEL_SETUP_LOCK:
        MODEL_SETUP.update(
            running=False,
            ready=ready,
            current=None,
            status="Ketiga model siap digunakan." if ready else f"Sebagian model belum siap ({len(failures)} gagal).",
            error="\n".join(failures) if failures else None,
        )


@app.get("/")
def index():
    return send_from_directory(PUBLIC_DIR, "index.html")


@app.get("/public/<path:filename>")
def public_file(filename):
    return send_from_directory(PUBLIC_DIR, filename)


@app.post("/api/upload")
def upload_audio():
    incoming = request.files.getlist("files") or request.files.getlist("file")
    if not incoming:
        return jsonify(error="Pilih file audio terlebih dahulu."), 400

    saved = []
    for item in incoming:
        filename = safe_audio_name(item.filename)
        if not filename:
            continue
        target = UPLOAD_DIR / filename
        stem, suffix = target.stem, target.suffix
        number = 2
        while target.exists():
            target = UPLOAD_DIR / f"{stem}_{number}{suffix}"
            number += 1
        item.save(target)
        saved.append(target.name)

    if not saved:
        return jsonify(error="Tidak ada file audio yang valid."), 400
    return jsonify(files=saved)


@app.get("/api/uploads")
def list_uploads():
    files = sorted(p.name for p in UPLOAD_DIR.iterdir() if p.is_file() and p.suffix.lower() in AUDIO_EXTENSIONS)
    return jsonify(files=files)


@app.get("/api/models")
def models():
    catalog = []
    for model in read_model_catalog():
        item = dict(model)
        path = MODEL_DIR / item["file"]
        item["downloaded"] = path.is_file() and path.stat().st_size > 0
        catalog.append(item)
    with MODEL_SETUP_LOCK:
        setup = dict(MODEL_SETUP)
    return jsonify(models=catalog, installed=bool(shutil.which("audio-separator")), setup=setup)


@app.get("/api/dashboard")
def dashboard():
    catalog = []
    for model in read_model_catalog():
        item = dict(model)
        path = MODEL_DIR / item["file"]
        item["downloaded"] = path.is_file() and path.stat().st_size > 0
        catalog.append(item)
    with MODEL_SETUP_LOCK:
        setup = dict(MODEL_SETUP)
    with JOB_LOCK:
        job = dict(JOB)
    return jsonify(models=catalog, installed=bool(shutil.which("audio-separator")), setup=setup, job=job, cpu_only=True)


@app.get("/api/ai/status")
def ai_status():
    with AI_SETUP_LOCK:
        AI_SETUP["installed"] = bool(shutil.which("audio-separator"))
        ai = dict(AI_SETUP)
    with MODEL_SETUP_LOCK:
        setup = dict(MODEL_SETUP)
    return jsonify(dict(ai, models=setup))


@app.get("/api/downloads")
def list_downloads():
    files = sorted(p.name for p in DOWNLOAD_DIR.iterdir() if p.is_file())
    return jsonify(files=files)


@app.get("/downloads/<path:filename>")
def download_file(filename):
    return send_from_directory(DOWNLOAD_DIR, filename, as_attachment=True)


def run_separation(input_name, model_names):
    try:
        executable = shutil.which("audio-separator")
        if not executable:
            raise RuntimeError(
                "audio-separator belum terpasang. Server tetap aktif; pasang dependensi AI "
                "dan pastikan storage Pterodactyl cukup, lalu coba lagi."
            )

        source = UPLOAD_DIR / input_name
        if not source.is_file():
            raise RuntimeError("File audio tidak ditemukan di folder uploads.")

        for model_name in model_names:
            with JOB_LOCK:
                JOB["status"] = f"Memproses {source.name} dengan {model_name}..."
            output_folder = DOWNLOAD_DIR / f"job_{uuid.uuid4().hex[:8]}"
            output_folder.mkdir(parents=True, exist_ok=True)
            command = [executable, "-m", model_name, "--output_dir", str(output_folder),
                       "--output_format", "wav", "--model_file_dir", str(MODEL_DIR), str(source)]
            result = subprocess.run(command, capture_output=True, text=True, env=os.environ.copy())
            if result.returncode:
                details = (result.stderr or result.stdout or "Proses AI gagal.").strip()
                raise RuntimeError(f"{model_name}: {details[-2500:]}")
            for generated in output_folder.rglob("*"):
                if generated.is_file():
                    dest = DOWNLOAD_DIR / generated.name
                    if dest.exists():
                        dest = DOWNLOAD_DIR / f"{generated.stem}_{uuid.uuid4().hex[:6]}{generated.suffix}"
                    shutil.move(str(generated), str(dest))
            shutil.rmtree(output_folder, ignore_errors=True)
        with JOB_LOCK:
            JOB.update(running=False, status="Selesai. Hasil tersedia di downloads.", error=None)
    except Exception as exc:
        with JOB_LOCK:
            JOB.update(running=False, status="Gagal memproses audio.", error=str(exc))


@app.post("/api/separate")
def separate_audio():
    data = request.get_json(silent=True) or {}
    input_name = safe_audio_name(data.get("file", ""))
    model_names = data.get("models") or ([data.get("model")] if data.get("model") else [])
    if not input_name:
        return jsonify(error="Nama file audio tidak valid."), 400
    allowed_models = {model["file"] for model in FALLBACK_MODELS}
    if not isinstance(model_names, list) or not model_names or any(name not in allowed_models for name in model_names):
        return jsonify(error="Pilih minimal satu dari tiga model yang tersedia."), 400
    if not all((MODEL_DIR / name).is_file() and (MODEL_DIR / name).stat().st_size > 0 for name in model_names):
        return jsonify(error="Model masih diunduh saat server mulai. Tunggu sampai semua model siap."), 409
    with JOB_LOCK:
        if JOB["running"]:
            return jsonify(error="AI sedang memproses file lain."), 409
        JOB.update(running=True, status="Memulai AI CPU...", input=input_name, error=None)
    threading.Thread(target=run_separation, args=(input_name, model_names), daemon=True).start()
    return jsonify(status="started"), 202


@app.get("/api/status")
def status():
    with JOB_LOCK:
        return jsonify(dict(JOB, cpu_only=True))


@app.errorhandler(413)
def upload_too_large(_error):
    return jsonify(error="File melewati batas ukuran upload."), 413


if __name__ == "__main__":
    port = int(os.environ.get("SERVER_PORT", os.environ.get("PORT", "5000")))
    threading.Thread(target=prepare_models_on_startup, daemon=True, name="model-bootstrap").start()
    print(f"Web server siap pada port {port}; memeriksa runtime dan tiga model CPU di latar belakang.", flush=True)
    app.run(host="0.0.0.0", port=port, debug=False, use_reloader=False, threaded=True)
