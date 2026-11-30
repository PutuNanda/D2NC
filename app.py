"""D2NC Studios web application."""

import functools
import hashlib
import json
import logging
import math
import os
import re
import secrets
import shutil
import sys
import sysconfig
import subprocess
import threading
import uuid
import zipfile
from datetime import datetime, timedelta
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken
from flask import Flask, abort, jsonify, make_response, redirect, request, send_file, send_from_directory, session
from flask_socketio import SocketIO, disconnect, emit, join_room
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.utils import secure_filename

import file_manager
import ai_runtime
import settings
import system_monitoring
import users as user_management
from worker import file_worker

BASE_DIR = Path(__file__).resolve().parent
LOCAL_SITE_PACKAGES = BASE_DIR / ".local" / "lib" / f"python{sys.version_info.major}.{sys.version_info.minor}" / "site-packages"
USER_BIN_DIR = (Path(sysconfig.get_path("scripts", scheme="nt_user")) if os.name == "nt"
                else Path.home() / ".local" / "bin")
if LOCAL_SITE_PACKAGES.is_dir():
    sys.path.insert(0, str(LOCAL_SITE_PACKAGES))
os.environ["PATH"] = str(USER_BIN_DIR) + os.pathsep + os.environ.get("PATH", "")
PUBLIC_DIR = BASE_DIR / "public"
CREDENTIALS_DIR = BASE_DIR / "credentials"
FEEDBACK_DIR = BASE_DIR / "feedback"
CHAT_DIR = BASE_DIR / "chat"
USERS_PATH = CREDENTIALS_DIR / "main_users.json"
TEMP_UUID_PATH = CREDENTIALS_DIR / "temporary_uuid.json"
LEGACY_FEEDBACK_PATH = CREDENTIALS_DIR / "feedback.json"
FEEDBACK_PATH = FEEDBACK_DIR / "feedback.json"
CHAT_PATH = CHAT_DIR / "messages.json"
CHAT_MEDIA_DIR = CHAT_DIR / "media"
CHAT_STICKERS_DIR = CHAT_DIR / "stickers"
CHAT_STICKERS_PATH = CHAT_DIR / "stickers.json"
MODEL_DIR = settings.MODEL_DIR
AUDIO_EXTENSIONS = {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".opus", ".aac", ".wma", ".aiff", ".alac"}
CHAT_IMAGE_EXTENSIONS = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}
CHAT_VIDEO_EXTENSIONS = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".m4v": "video/x-m4v",
    ".ogv": "video/ogg",
}
CHAT_AUDIO_EXTENSIONS = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/opus",
    ".m4a": "audio/mp4",
    ".flac": "audio/flac",
    ".aac": "audio/aac",
    ".webm": "audio/webm",
}
CHAT_BUILTIN_STICKERS = {
    "fire": "Fire",
    "studio": "Studio Mix",
    "headphones": "Headphones",
    "gg": "GG",
    "laugh": "Haha",
    "love": "Love",
    "thumbsup": "Nice",
    "cool": "Cool",
    "wow": "Mind Blown",
    "coffee": "Coffee",
    "party": "Party",
    "wave": "Hello",
    "rocket": "Rocket",
    "hundred": "100%",
    "music": "Vibes",
    "sleepy": "Sleepy",
}
FALLBACK_MODELS = ai_runtime.MODEL_CATALOG
UPLOAD_LOCK = threading.RLock()

CREDENTIALS_DIR.mkdir(parents=True, exist_ok=True)
PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
FEEDBACK_DIR.mkdir(parents=True, exist_ok=True)
CHAT_DIR.mkdir(parents=True, exist_ok=True)
CHAT_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
CHAT_STICKERS_DIR.mkdir(parents=True, exist_ok=True)
file_manager.WORKSPACE_DIR.mkdir(parents=True, exist_ok=True)
MODEL_DIR.mkdir(parents=True, exist_ok=True)
env_values = settings.ensure_env_file()
settings.ensure_model_properties_file()
if "ENCRYPTION_KEY" not in env_values:
    env_values["ENCRYPTION_KEY"] = Fernet.generate_key().decode("ascii")
if "FLASK_SECRET_KEY" not in env_values:
    env_values["FLASK_SECRET_KEY"] = secrets.token_urlsafe(48)
settings.write_env_file(env_values)
FERNET = Fernet(env_values["ENCRYPTION_KEY"].encode("ascii"))

app = Flask(__name__, static_folder=None)
app.config.update(
    SECRET_KEY=env_values["FLASK_SECRET_KEY"],
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("SESSION_COOKIE_SECURE", "").casefold() in {"1", "true", "yes"},
    MAX_CONTENT_LENGTH=int(os.environ.get("MAX_UPLOAD_MB", "500")) * 1024 * 1024,
)
socketio = SocketIO(app, async_mode="threading", cors_allowed_origins=None)
logger = logging.getLogger("d2nc")
USERS_LOCK = threading.RLock()
TEMP_LOCK = threading.RLock()
FEEDBACK_LOCK = threading.RLock()
CHAT_LOCK = threading.RLock()
ACTIVE_SOCKETS = {}
ACTIVE_STARTED = {}
ACTIVE_LOCK = threading.RLock()
MONITOR_SUBSCRIBERS = set()
MONITOR_LOCK = threading.RLock()


def _write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def _read_json(path, fallback):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return fallback


_write_json(TEMP_UUID_PATH, {})


def load_users():
    if not USERS_PATH.exists():
        return []
    with USERS_LOCK:
        try:
            encrypted = USERS_PATH.read_bytes()
            data = json.loads(FERNET.decrypt(encrypted).decode("utf-8"))
            return data if isinstance(data, list) else []
        except (InvalidToken, UnicodeDecodeError, json.JSONDecodeError) as exc:
            logger.error("Could not decrypt credentials/main_users.json: %s", exc)
            raise RuntimeError("The encrypted user database cannot be opened. Check credentials/.env.") from exc


def save_users(users):
    with USERS_LOCK:
        encrypted = FERNET.encrypt(json.dumps(users, ensure_ascii=False, indent=2).encode("utf-8"))
        temporary = USERS_PATH.with_suffix(".json.tmp")
        temporary.write_bytes(encrypted)
        temporary.replace(USERS_PATH)
        try:
            USERS_PATH.chmod(0o600)
        except OSError:
            pass


def _public_user(user):
    return {key: user.get(key) for key in ("email", "username", "status", "folder_name", "storage_capacity_gb", "created_at")}


def get_user_by_email(email):
    return next((user for user in load_users() if user.get("email", "").casefold() == str(email or "").casefold()), None)


def get_user_by_folder_id(folder_id):
    fid = str(folder_id or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{4,64}", fid):
        return None
    return next((user for user in load_users() if str(user.get("folder_name") or "") == fid), None)


def _public_directory_user(user, viewer=None):
    folder_id = str(user.get("folder_name") or "")
    file_manager.public_project_root(user)
    return {
        "id": folder_id,
        "username": str(user.get("username") or "User"),
        "role": "admin" if user.get("status") == "admin" else "user",
        "avatar_url": f"/api/chat/avatar/{folder_id}" if folder_id else "/public/default-avatar.svg",
        "is_self": bool(viewer and folder_id and viewer.get("folder_name") == folder_id),
        "public_files_count": file_manager.count_public_project_files(user),
    }


def current_user():
    email = session.get("email")
    if not email:
        return None
    return get_user_by_email(email)


def require_user(view):
    @functools.wraps(view)
    def wrapped(*args, **kwargs):
        user = current_user()
        if user is None:
            if request.path.startswith("/api/"):
                return jsonify(error="Please sign in to continue."), 401
            return redirect("/")
        return view(*args, **kwargs)
    return wrapped


def issue_temporary_uuid(user):
    token = str(uuid.uuid4())
    now = datetime.now().astimezone()
    expiry = now + timedelta(days=1)
    with TEMP_LOCK:
        records = _read_json(TEMP_UUID_PATH, {})
        records[token] = {
            "email": user["email"],
            "created_at": now.isoformat(timespec="seconds"),
            "expires_at": expiry.isoformat(timespec="seconds"),
            "status": user["status"],
        }
        _write_json(TEMP_UUID_PATH, records)
    session["temporary_uuid"] = token
    return token


def active_temporary_uuid(user):
    token = session.get("temporary_uuid")
    with TEMP_LOCK:
        records = _read_json(TEMP_UUID_PATH, {})
        record = records.get(token) if token else None
        expired = False
        if record:
            try:
                expired = datetime.fromisoformat(record["expires_at"]) < datetime.now().astimezone()
            except (KeyError, TypeError, ValueError):
                expired = True
        if record and not expired and record.get("email", "").casefold() == user["email"].casefold():
            return token, record
    token = issue_temporary_uuid(user)
    with TEMP_LOCK:
        record = _read_json(TEMP_UUID_PATH, {}).get(token)
    return token, record


def is_verified_admin(user):
    token, record = active_temporary_uuid(user)
    return bool(record and record.get("email", "").casefold() == user["email"].casefold()
                and record.get("status") == "admin" and user.get("status") == "admin")


def require_admin(view):
    @functools.wraps(view)
    @require_user
    def wrapped(*args, **kwargs):
        user = current_user()
        if not is_verified_admin(user):
            return jsonify(error="Administrator verification failed."), 403
        return view(*args, **kwargs)
    return wrapped


def _valid_username(username):
    value = str(username or "")
    return bool(value.strip() and re.fullmatch(r"[A-Za-z0-9_ ]{1,40}", value))


def _valid_email(email):
    return bool(re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", str(email or "")))


def _folder_id(username, email):
    value = f"{username.casefold()}|{email.casefold()}|{uuid.uuid4().hex}".encode("utf-8")
    return hashlib.sha256(value).hexdigest()[:16]


def _new_user(email, username, password, status="user", capacity=None):
    email = str(email or "").strip()
    username = str(username or "").strip()
    password = str(password or "")
    if not _valid_email(email):
        raise ValueError("Enter a valid email address.")
    if not _valid_username(username):
        raise ValueError("Username may contain letters, numbers, spaces, and underscores only.")
    if len(str(password or "")) < 8:
        raise ValueError("Password must be at least 8 characters long.")
    with USERS_LOCK:
        users = load_users()
        if any(u["email"].casefold() == email.casefold() for u in users):
            raise ValueError("That email address is already registered.")
        if any(u["username"].casefold() == username.casefold() for u in users):
            raise ValueError("That username is already in use.")
        if status not in {"admin", "user"}:
            raise ValueError("Status must be admin or user.")
        if capacity is None:
            capacity = settings.get_config()["new_user_storage_gb"]
        capacity = float(capacity)
        if not math.isfinite(capacity) or capacity < 0:
            raise ValueError("Storage capacity must be zero or greater.")
        user = {
            "email": email.strip(),
            "username": username.strip(),
            "status": status,
            "password_hash": generate_password_hash(password),
            "folder_name": _folder_id(username, email),
            "storage_capacity_gb": capacity,
            "created_at": datetime.now().astimezone().strftime("%A, %d %B %Y. %H:%M"),
        }
        users.append(user)
        save_users(users)
    root = file_manager.user_root(user)
    root.joinpath("uploads").mkdir(exist_ok=True)
    root.joinpath("workstation").mkdir(exist_ok=True)
    root.joinpath(file_manager.PUBLIC_PROJECT_DIRNAME).mkdir(exist_ok=True)
    return user


def _used_bytes(user):
    return file_manager.usage_bytes(user)


def _storage_info(user):
    used = _used_bytes(user)
    capacity = float(user.get("storage_capacity_gb", 10))
    return {
        "used_bytes": used,
        "capacity_gb": capacity,
        "capacity_bytes": 0 if capacity == 0 else int(capacity * (1024 ** 3)),
        "unlimited": capacity == 0,
        "used_gb": used / (1024 ** 3),
        "remaining_bytes": 0 if capacity == 0 else max(0, int(capacity * (1024 ** 3)) - used),
    }


def _safe_audio_name(raw_name):
    name = secure_filename(Path(str(raw_name or "")).name)
    if not name or Path(name).suffix.lower() not in AUDIO_EXTENSIONS:
        return None
    return name


def _model_catalog():
    catalog = []
    for model in FALLBACK_MODELS:
        path = MODEL_DIR / model["file"]
        catalog.append({**model, "downloaded": path.is_file() and path.stat().st_size > 0})
    return catalog


def _format_active_time(email):
    with ACTIVE_LOCK:
        started = ACTIVE_STARTED.get(email.casefold())
    if not started:
        return "0m"
    minutes = max(0, int((datetime.now().timestamp() - started) // 60))
    days, minutes = divmod(minutes, 24 * 60)
    hours, minutes = divmod(minutes, 60)
    pieces = []
    if days:
        pieces.append(f"{days}d")
    if hours or days:
        pieces.append(f"{hours}h")
    pieces.append(f"{minutes}m")
    return " ".join(pieces)


def _active_count():
    with ACTIVE_LOCK:
        return len({item["email"] for item in ACTIVE_SOCKETS.values()})


def _is_supported_audio_upload(item, extension):
    item.stream.seek(0)
    head = item.stream.read(16)
    item.stream.seek(0)
    if extension == ".wav":
        return head.startswith(b"RIFF") and head[8:12] == b"WAVE"
    if extension == ".mp3":
        return head.startswith(b"ID3") or (len(head) > 1 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0)
    if extension == ".flac":
        return head.startswith(b"fLaC")
    if extension in {".ogg", ".opus"}:
        return head.startswith(b"OggS")
    if extension in {".m4a", ".alac"}:
        return head[4:8] == b"ftyp"
    if extension == ".aac":
        return len(head) > 1 and head[0] == 0xFF and head[1] & 0xF6 == 0xF0
    if extension == ".wma":
        return head.startswith(bytes.fromhex("3026b2758e66cf11a6d900aa0062ce6c"))
    if extension == ".aiff":
        return head.startswith(b"FORM") and head[8:12] in {b"AIFF", b"AIFC"}
    return False


def _push_job(job):
    payload = {key: value for key, value in job.items() if key != "folder_name"}
    payload["queue_position"] = file_worker.queue_position(job["id"])
    payload["queue_count"] = file_worker.queue_count_for(job["email"])
    socketio.emit("job:update", payload,
                  to=f"user:{job['email'].casefold()}")


file_worker.on_update = _push_job


def _push_ai_setup(state):
    socketio.emit("ai:status", state)


ai_runtime.on_update = _push_ai_setup


def _probe_audio_file(ffprobe, source):
    try:
        probe = subprocess.run(
            [ffprobe, "-v", "error", "-select_streams", "a:0", "-show_entries",
             "format=duration:stream=channels", "-of", "json", str(source)],
            capture_output=True, text=True, timeout=8, check=True,
        )
        details = json.loads(probe.stdout)
        duration = float(details.get("format", {}).get("duration", 0))
        streams = details.get("streams", [])
        channels = int(streams[0].get("channels", 2)) if streams else 2
        return duration, channels
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError, json.JSONDecodeError):
        return 0.0, 0


def _verify_batch_and_enqueue(user, entries):
    if not isinstance(entries, list) or not entries:
        raise ValueError("Choose at least one audio file to separate.")
    if len(entries) > 500:
        raise ValueError("Choose no more than 500 files in one batch.")
    allowed_models = {item["file"] for item in FALLBACK_MODELS}
    model_map = {item["file"]: item for item in FALLBACK_MODELS}
    model_profiles = settings.get_model_properties()["models"]
    validated = []
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("Invalid file selection.")
        source = file_manager.safe_path(user, entry.get("path", ""))
        model = entry.get("model")
        if not isinstance(model, str):
            raise ValueError("Choose a supported separation model for every file.")
        if not source.is_file() or source.suffix.lower() not in AUDIO_EXTENSIONS:
            raise ValueError("A selected audio file is missing or unsupported.")
        if model not in allowed_models:
            raise ValueError("Choose a supported separation model for every file.")
        validated.append((source, model))

    ffprobe = shutil.which("ffprobe")
    probe_results = {}
    if ffprobe and validated:
        unique_sources = list(dict.fromkeys(source for source, _model in validated))
        if len(unique_sources) == 1:
            probe_results[unique_sources[0]] = _probe_audio_file(ffprobe, unique_sources[0])
        else:
            from concurrent.futures import ThreadPoolExecutor
            with ThreadPoolExecutor(max_workers=min(8, len(unique_sources))) as pool:
                futures = {src: pool.submit(_probe_audio_file, ffprobe, src) for src in unique_sources}
                for src, fut in futures.items():
                    probe_results[src] = fut.result()

    user_root = file_manager.user_root(user)
    normalized = []
    estimated = 0
    for source, model in validated:
        model_info = model_map[model]
        outputs = model_info["outputs"]
        source_bytes = source.stat().st_size
        estimated_file_bytes = source_bytes * outputs
        if source.suffix.lower() not in {".wav", ".aiff"}:
            estimated_file_bytes *= 12
        duration, channels = probe_results.get(source, (0.0, 0))
        sample_rate = model_profiles[model]["sample_rate"]
        if math.isfinite(duration) and duration > 0 and channels > 0:
            estimated_file_bytes = max(
                estimated_file_bytes,
                math.ceil(duration * sample_rate * min(max(channels, 2), 6) * 4 * outputs),
            )
        elif source.suffix.lower() not in {".wav", ".aiff"}:
            estimated_file_bytes = max(estimated_file_bytes, source_bytes * outputs * 12)
        estimated += estimated_file_bytes
        normalized.append({"path": source.relative_to(user_root).as_posix(), "model": model,
                           "estimated_bytes": estimated_file_bytes})
    storage = _storage_info(user)
    hard_limit = None
    if not storage["unlimited"]:
        hard_limit = storage["capacity_bytes"] + int(settings.get_config()["safety_margin_gb"] * (1024 ** 3))
        if storage["used_bytes"] + file_worker.reserved_bytes(user["folder_name"]) >= storage["capacity_bytes"]:
            raise ValueError("Your workspace is over its storage capacity. Remove files before starting another separation.")
        if storage["used_bytes"] + file_worker.reserved_bytes(user["folder_name"]) + estimated > hard_limit:
            raise ValueError("Estimated output exceeds your storage capacity and safety margin. Free space and try again.")
    return file_worker.enqueue(user, normalized, estimated_total=estimated,
                               used_bytes=storage["used_bytes"], hard_limit=hard_limit)


@app.get("/")
def index():
    user = current_user()
    filename = "index.html" if user else "login.html"
    return send_from_directory(PUBLIC_DIR, filename)


@app.get("/upload-manager")
@require_user
def upload_manager_page():
    return send_from_directory(PUBLIC_DIR, "upload_manager.html")


@app.get("/public/<path:filename>")
def public_file(filename):
    return send_from_directory(PUBLIC_DIR, filename)


@app.get("/file-manager")
@require_user
def file_manager_page():
    return send_from_directory(PUBLIC_DIR, "file_manager.html")


@app.get("/chat")
@require_user
def chat_page():
    return send_from_directory(PUBLIC_DIR, "chat.html")


@app.get("/global-users")
@app.get("/global-users/<folder_id>")
@require_user
def global_users_page(folder_id=None):
    return send_from_directory(PUBLIC_DIR, "global_users.html")


@app.get("/feedback")
@require_user
def feedback_page():
    return send_from_directory(PUBLIC_DIR, "feedback.html")


@app.get("/settings")
@require_user
def settings_page():
    return send_from_directory(PUBLIC_DIR, "settings.html")


@app.get("/account")
@require_user
def account_page():
    return send_from_directory(PUBLIC_DIR, "account.html")


@app.get("/system-monitor")
@require_user
def system_monitor_page():
    user = current_user()
    if not is_verified_admin(user):
        return redirect("/")
    return send_from_directory(PUBLIC_DIR, "system_monitor.html")


@app.get("/api/bootstrap")
def bootstrap():
    return jsonify(has_users=bool(load_users()))


@app.post("/api/register")
def register():
    data = request.get_json(silent=True) or {}
    with USERS_LOCK:
        if load_users():
            return jsonify(error="Initial registration is closed. Sign in with an existing account."), 409
        try:
            user = _new_user(data.get("email", ""), data.get("username", ""), data.get("password", ""), "admin")
        except (ValueError, TypeError) as exc:
            return jsonify(error=str(exc)), 400
    session.clear()
    session["email"] = user["email"]
    session["login_at"] = datetime.now().timestamp()
    issue_temporary_uuid(user)
    return jsonify(user=_public_user(user)), 201


@app.post("/api/login")
def login():
    data = request.get_json(silent=True) or {}
    identifier = str(data.get("identifier", "")).strip()
    password = str(data.get("password", ""))
    users = load_users()
    user = next((u for u in users if u["email"].casefold() == identifier.casefold()
                 or u["username"].casefold() == identifier.casefold()), None)
    if not user or not check_password_hash(user["password_hash"], password):
        return jsonify(error="The username, email, or password is incorrect."), 401
    session.clear()
    session["email"] = user["email"]
    session["login_at"] = datetime.now().timestamp()
    issue_temporary_uuid(user)
    return jsonify(user=_public_user(user)), 200


@app.post("/api/logout")
@require_user
def logout():
    token = session.get("temporary_uuid")
    with TEMP_LOCK:
        records = _read_json(TEMP_UUID_PATH, {})
        if token:
            records.pop(token, None)
            _write_json(TEMP_UUID_PATH, records)
    session.clear()
    return jsonify(ok=True)


@app.get("/api/me")
@require_user
def api_me():
    user = current_user()
    token, _record = active_temporary_uuid(user)
    return jsonify(user=_public_user(user), storage=_storage_info(user), active_time=_format_active_time(user["email"]),
                   active_users=_active_count(), temporary_uuid=token, config=settings.get_config() if is_verified_admin(user) else None)


@app.get("/api/dashboard")
@require_user
def dashboard():
    user = current_user()
    jobs = file_worker.list_for(user["email"])
    for job in jobs:
        job["queue_position"] = file_worker.queue_position(job["id"])
        job.pop("folder_name", None)
    return jsonify(user=_public_user(user), storage=_storage_info(user), active_users=_active_count(),
                   active_time=_format_active_time(user["email"]), models=_model_catalog(), jobs=jobs,
                   queue_count=file_worker.queue_count_for(user["email"]),
                   ai_installed=bool(__import__("shutil").which("audio-separator")), ai_setup=ai_runtime.snapshot(), config=settings.get_config() if is_verified_admin(user) else None)


@app.post("/api/storage/check-upload")
@require_user
def check_upload_storage():
    user = current_user()
    data = request.get_json(silent=True) or {}
    files = data.get("files") or []
    if not files:
        return jsonify(allowed=False, error="Choose at least one audio file."), 400
    total = 0
    for item in files:
        if not isinstance(item, dict):
            return jsonify(allowed=False, error="Invalid file selection."), 400
        name = _safe_audio_name(item.get("name"))
        size = item.get("size")
        if not name or not isinstance(size, int) or size < 0:
            return jsonify(allowed=False, error="Only supported audio files can be uploaded."), 400
        total += size
    storage = _storage_info(user)
    if not storage["unlimited"] and storage["used_bytes"] + file_worker.reserved_bytes(user["folder_name"]) + total > storage["capacity_bytes"]:
        return jsonify(allowed=False, storage=storage, error="Not enough storage available for this upload."), 413
    return jsonify(allowed=True, storage=storage, incoming_bytes=total)


@app.post("/api/upload")
@require_user
def upload_audio():
    user = current_user()
    incoming = request.files.getlist("files") or request.files.getlist("file")
    if not incoming:
        return jsonify(error="Choose audio files before uploading."), 400
    upload_id = str(request.form.get("upload_id", "")).strip()
    if upload_id:
        try:
            upload_id = uuid.UUID(upload_id).hex
        except ValueError:
            return jsonify(error="Invalid upload identifier."), 400
        indexes = request.form.getlist("upload_index")
        try:
            upload_indexes = [int(value) for value in indexes]
        except ValueError:
            return jsonify(error="Invalid upload file index."), 400
        if len(upload_indexes) != len(incoming) or len(set(upload_indexes)) != len(incoming) or any(index < 0 for index in upload_indexes):
            return jsonify(error="Upload file indexes do not match the selected files."), 400
    else:
        upload_indexes = list(range(len(incoming)))

    with UPLOAD_LOCK:
        folder = file_manager.safe_path(user, "uploads")
        used = _used_bytes(user)
        capacity = float(user.get("storage_capacity_gb", 10))
        capacity_bytes = 0 if capacity == 0 else int(capacity * (1024 ** 3))
        prepared = []
        saved_by_index = {}
        for item, index in zip(incoming, upload_indexes):
            if upload_id:
                prior = file_manager.find_upload(user, upload_id, index)
                if prior:
                    saved_by_index[index] = prior
                    prepared.append((item, index, None, 0))
                    continue
            filename = _safe_audio_name(item.filename)
            if not filename:
                return jsonify(error="Only supported audio files are allowed."), 400
            item.stream.seek(0, os.SEEK_END)
            size = item.stream.tell()
            item.stream.seek(0)
            if not _is_supported_audio_upload(item, Path(filename).suffix.lower()):
                return jsonify(error=f"{filename} does not contain a supported audio file format."), 400
            prepared.append((item, index, filename, size))
        incoming_size = sum(size for _item, _index, filename, size in prepared if filename)
        if capacity_bytes and incoming_size and used + file_worker.reserved_bytes(user["folder_name"]) + incoming_size > capacity_bytes:
            return jsonify(error="Not enough storage available for this upload."), 413
        for item, index, filename, _size in prepared:
            if not filename:
                continue
            target = folder / filename
            stem, suffix, number = target.stem, target.suffix, 2
            while target.exists():
                target = folder / f"{stem}_{number}{suffix}"
                number += 1
            item.save(target)
            file_manager.record_upload(user, target, {"upload_id": upload_id, "upload_index": index} if upload_id else None)
            saved_by_index[index] = {"name": target.name, "path": target.relative_to(file_manager.user_root(user)).as_posix()}
        saved = [saved_by_index[index] for index in upload_indexes]
        return jsonify(files=saved, storage=_storage_info(user)), 201


@app.get("/api/files")
@require_user
def list_files():
    user = current_user()
    try:
        return jsonify(file_manager.list_directory(user, request.args.get("path", "")))
    except (ValueError, FileNotFoundError) as exc:
        return jsonify(error=str(exc)), 400


@app.get("/api/files/preview")
@require_user
def preview_file():
    user = current_user()
    try:
        path = file_manager.safe_path(user, request.args.get("path", ""))
        if not path.is_file():
            abort(404)
        return send_file(path, conditional=True, as_attachment=False)
    except ValueError:
        abort(404)


@app.get("/api/files/download")
@require_user
def download_user_file():
    user = current_user()
    try:
        path = file_manager.safe_path(user, request.args.get("path", ""))
        if not path.is_file():
            abort(404)
        return send_file(path, conditional=True, as_attachment=True)
    except ValueError:
        abort(404)


@app.post("/api/files/action")
@require_user
def file_action():
    user = current_user()
    data = request.get_json(silent=True) or {}
    action = data.get("action")
    data["clipboard"] = session.get("clipboard", [])
    try:
        capacity = float(user.get("storage_capacity_gb", 10))
        if capacity:
            used = _used_bytes(user)
            growth = 0
            if action == "zip":
                paths = data.get("paths") or [data.get("path", "")]
                for relative in paths:
                    source = file_manager.safe_path(user, relative)
                    growth += sum(p.stat().st_size for p in ([source] if source.is_file() else source.rglob("*") if source.is_dir() else []) if p.is_file())
            elif action == "paste":
                for relative in data["clipboard"]:
                    source = file_manager.safe_path(user, relative)
                    growth += sum(p.stat().st_size for p in ([source] if source.is_file() else source.rglob("*") if source.is_dir() else []) if p.is_file())
            elif action == "unzip":
                archive = file_manager.safe_path(user, data.get("path", ""))
                with zipfile.ZipFile(archive) as zf:
                    growth = sum(member.file_size for member in zf.infolist() if not member.is_dir())
            if used + file_worker.reserved_bytes(user["folder_name"]) + growth > int(capacity * (1024 ** 3)):
                return jsonify(error="This file operation would exceed your storage capacity."), 413
        result = file_manager.perform(user, action, data)
        if action == "copy":
            session["clipboard"] = result.get("clipboard", [])
        elif action == "paste":
            session.pop("clipboard", None)
        return jsonify({**result, "storage": _storage_info(user)})
    except (ValueError, OSError, FileNotFoundError, FileExistsError, zipfile.BadZipFile) as exc:
        return jsonify(error=str(exc)), 400


@app.get("/api/models")
@require_user
def models():
    return jsonify(models=_model_catalog(), ai_installed=bool(__import__("shutil").which("audio-separator")), ai_setup=ai_runtime.snapshot())


@app.post("/api/separate")
@require_user
def separate_audio():
    user = current_user()
    data = request.get_json(silent=True) or {}
    runtime = ai_runtime.snapshot()
    if runtime["installing"]:
        return jsonify(error=runtime.get("status") or "AI runtime setup is still in progress."), 409
    if not runtime["installed"]:
        detail = runtime.get("error") or runtime.get("status") or "AI runtime is unavailable."
        return jsonify(error=detail), 409
    if not runtime.get("models_ready"):
        detail = runtime.get("error") or runtime.get("status") or "Separation models are still being prepared."
        return jsonify(error=detail), 409
    requested_device = ai_runtime.selected_device()
    if runtime.get("device") and runtime["device"] != requested_device:
        return jsonify(error="The compute device setting has changed. Restart the server to apply it before starting new jobs."), 409
    try:
        jobs = _verify_batch_and_enqueue(user, data.get("files"))
        payload_jobs = []
        current_jobs = {item["id"]: item for item in file_worker.list_for(user["email"])}
        for job in jobs:
            current = current_jobs.get(job["id"], job)
            payload = {key: value for key, value in current.items() if key != "folder_name"}
            payload["queue_position"] = file_worker.queue_position(job["id"])
            payload_jobs.append(payload)
        return jsonify(jobs=payload_jobs, queue_count=file_worker.queue_count_for(user["email"])), 202
    except (ValueError, OSError) as exc:
        return jsonify(error=str(exc)), 400


@app.post("/api/jobs/<job_id>/cancel")
@require_user
def cancel_separation_job(job_id):
    job = file_worker.cancel(job_id, current_user()["email"])
    if not job:
        return jsonify(error="Separation job not found."), 404
    payload = {key: value for key, value in job.items() if key != "folder_name"}
    payload["queue_position"] = file_worker.queue_position(job_id)
    return jsonify(job=payload, queue_count=file_worker.queue_count_for(current_user()["email"]))


@app.post("/api/account/username")
@require_user
def change_username():
    user = current_user()
    data = request.get_json(silent=True) or {}
    username = str(data.get("username", "")).strip()
    if not check_password_hash(user["password_hash"], str(data.get("password", ""))):
        return jsonify(error="Password is incorrect."), 403
    if not _valid_username(username):
        return jsonify(error="Username may contain letters, numbers, spaces, and underscores only."), 400
    with USERS_LOCK:
        users = load_users()
        if any(other["email"].casefold() != user["email"].casefold() and other["username"].casefold() == username.casefold() for other in users):
            return jsonify(error="That username is already in use."), 409
        for other in users:
            if other["email"].casefold() == user["email"].casefold():
                other["username"] = username
        save_users(users)
    return jsonify(user=_public_user(get_user_by_email(user["email"])))


@app.post("/api/account/password")
@require_user
def change_password():
    user = current_user()
    data = request.get_json(silent=True) or {}
    if not check_password_hash(user["password_hash"], str(data.get("current_password", ""))):
        return jsonify(error="Current password is incorrect."), 403
    password = str(data.get("new_password", ""))
    if len(password) < 8:
        return jsonify(error="New password must be at least 8 characters long."), 400
    with USERS_LOCK:
        users = load_users()
        for other in users:
            if other["email"].casefold() == user["email"].casefold():
                other["password_hash"] = generate_password_hash(password)
        save_users(users)
    return jsonify(ok=True)


@app.post("/api/account/profile")
@require_user
def change_profile():
    user = current_user()
    image = request.files.get("profile")
    if not image or not image.filename:
        return jsonify(error="Choose an image file for your profile photo."), 400
    image.stream.seek(0, os.SEEK_END)
    size = image.stream.tell()
    image.stream.seek(0)
    if size > 10 * 1024 * 1024:
        return jsonify(error="Profile image must be 10 MB or smaller."), 413
    from io import BytesIO
    from PIL import Image, ImageOps, UnidentifiedImageError
    try:
        with Image.open(image.stream) as source:
            if source.width * source.height > 50_000_000:
                return jsonify(error="This image is too large to use as a profile photo."), 413
            source.load()
            normalized = ImageOps.exif_transpose(source)
            normalized.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
            mode = "RGBA" if "A" in normalized.getbands() or "transparency" in normalized.info else "RGB"
            converted = normalized.convert(mode)
            output = BytesIO()
            converted.save(output, format="PNG", optimize=True)
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        return jsonify(error="The selected file is not a supported image."), 400
    target = file_manager.profile_path(user)
    target.write_bytes(output.getvalue())
    return jsonify(ok=True, format="png")


@app.get("/api/account/profile")
@require_user
def get_profile():
    user = current_user()
    path = file_manager.profile_path(user)
    if not path.is_file():
        response = send_file(PUBLIC_DIR / "default-avatar.svg", mimetype="image/svg+xml")
    else:
        response = send_file(path, mimetype="image/png", conditional=False)
    response.headers["Cache-Control"] = "private, no-store"
    return response


def _load_feedback():
    with FEEDBACK_LOCK:
        FEEDBACK_DIR.mkdir(parents=True, exist_ok=True)
        migrated = False
        if not FEEDBACK_PATH.exists() and LEGACY_FEEDBACK_PATH.is_file():
            raw = _read_json(LEGACY_FEEDBACK_PATH, [])
            migrated = True
        else:
            raw = _read_json(FEEDBACK_PATH, [])
        entries = raw if isinstance(raw, list) else []
        changed = migrated
        normalized = []
        for entry in entries:
            if not isinstance(entry, dict):
                changed = True
                continue
            item = dict(entry)
            if not isinstance(item.get("id"), str) or not item["id"].strip():
                item["id"] = uuid.uuid4().hex
                changed = True
            normalized.append(item)
        if changed:
            _write_json(FEEDBACK_PATH, normalized)
        return normalized


@app.get("/api/feedback")
@require_user
def get_feedback():
    user = current_user()
    can_manage = is_verified_admin(user)
    result = {"user": _public_user(user), "can_manage": can_manage}
    if can_manage:
        result["feedback"] = _load_feedback()
    return jsonify(result)


@app.post("/api/feedback")
@require_user
def feedback():
    user = current_user()
    data = request.get_json(silent=True) or {}
    message = str(data.get("message", "")).strip()
    if not message or len(message) > 5000:
        return jsonify(error="Feedback must be between 1 and 5,000 characters."), 400
    entry = {
        "id": uuid.uuid4().hex,
        "email": user["email"],
        "username": user["username"],
        "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "message": message,
    }
    with FEEDBACK_LOCK:
        entries = _load_feedback()
        entries.append(entry)
        _write_json(FEEDBACK_PATH, entries)
    return jsonify(ok=True, entry=entry), 201


@app.delete("/api/admin/feedback/<feedback_id>")
@require_admin
def delete_feedback(feedback_id):
    with FEEDBACK_LOCK:
        entries = _load_feedback()
        remaining = [entry for entry in entries if entry.get("id") != feedback_id]
        if len(remaining) == len(entries):
            return jsonify(error="Feedback entry not found."), 404
        _write_json(FEEDBACK_PATH, remaining)
    return jsonify(ok=True, feedback=remaining)


def _load_chat_messages():
    with CHAT_LOCK:
        CHAT_DIR.mkdir(parents=True, exist_ok=True)
        raw = _read_json(CHAT_PATH, [])
        entries = raw if isinstance(raw, list) else []
        changed = False
        normalized = []
        for entry in entries:
            if not isinstance(entry, dict):
                changed = True
                continue
            item = dict(entry)
            if not isinstance(item.get("id"), str) or not item["id"].strip():
                item["id"] = uuid.uuid4().hex
                changed = True
            normalized.append(item)
        if changed:
            _write_json(CHAT_PATH, normalized)
        return normalized


def _load_chat_stickers():
    with CHAT_LOCK:
        CHAT_STICKERS_DIR.mkdir(parents=True, exist_ok=True)
        raw = _read_json(CHAT_STICKERS_PATH, [])
        entries = raw if isinstance(raw, list) else []
        valid = []
        changed = False
        for entry in entries:
            if not isinstance(entry, dict):
                changed = True
                continue
            filename = str(entry.get("filename") or "")
            if not re.fullmatch(r"[a-f0-9]{32}\.[a-z0-9]{2,5}", filename) or not (CHAT_STICKERS_DIR / filename).is_file():
                changed = True
                continue
            valid.append(entry)
        if changed:
            _write_json(CHAT_STICKERS_PATH, valid)
        return valid


def _public_chat_sticker(entry):
    filename = str(entry.get("filename") or "")
    return {
        "id": str(entry.get("id") or ""),
        "label": str(entry.get("label") or "Sticker"),
        "url": f"/api/chat/stickers/file/{filename}",
        "owner_avatar_id": str(entry.get("owner_avatar_id") or ""),
        "created_at": str(entry.get("created_at") or ""),
    }


def _chat_file_size(upload):
    upload.stream.seek(0, os.SEEK_END)
    size = upload.stream.tell()
    upload.stream.seek(0)
    return size


def _is_valid_chat_media(upload, kind, extension):
    upload.stream.seek(0)
    head = upload.stream.read(32)
    upload.stream.seek(0)
    if kind == "image":
        if extension == ".png":
            return head.startswith(b"\x89PNG\r\n\x1a\n")
        if extension in {".jpg", ".jpeg"}:
            return head.startswith(b"\xff\xd8\xff")
        if extension == ".gif":
            return head.startswith((b"GIF87a", b"GIF89a"))
        if extension == ".webp":
            return head.startswith(b"RIFF") and head[8:12] == b"WEBP"
        return False
    if kind == "video":
        if extension in {".mp4", ".mov", ".m4v"}:
            return len(head) >= 12 and head[4:8] == b"ftyp"
        if extension == ".webm":
            return head.startswith(b"\x1a\x45\xdf\xa3")
        if extension == ".ogv":
            return head.startswith(b"OggS")
        return False
    if kind == "audio":
        if extension in {".webm"}:
            return head.startswith(b"\x1a\x45\xdf\xa3")
        if extension in {".opus", ".ogg"}:
            return head.startswith(b"OggS")
        return _is_supported_audio_upload(upload, extension)
    return False


def _save_chat_attachment(upload):
    original = Path(str(upload.filename or "")).name
    safe_name = secure_filename(original) or "attachment"
    extension = Path(safe_name).suffix.lower()
    if extension in CHAT_IMAGE_EXTENSIONS:
        kind, mime, max_bytes = "image", CHAT_IMAGE_EXTENSIONS[extension], 25 * 1024 * 1024
    elif extension == ".webm" and (upload.mimetype or "").lower().startswith("audio/"):
        kind, mime, max_bytes = "audio", CHAT_AUDIO_EXTENSIONS[extension], 50 * 1024 * 1024
    elif extension in CHAT_VIDEO_EXTENSIONS:
        kind, mime, max_bytes = "video", CHAT_VIDEO_EXTENSIONS[extension], 100 * 1024 * 1024
    elif extension in CHAT_AUDIO_EXTENSIONS:
        kind, mime, max_bytes = "audio", CHAT_AUDIO_EXTENSIONS[extension], 50 * 1024 * 1024
    else:
        raise ValueError("Unsupported file type. Supported: PNG, JPG, WEBP, GIF, MP4, WEBM, MOV, MP3, WAV, OGG, M4A, FLAC, AAC.")

    size = _chat_file_size(upload)
    if size <= 0:
        raise ValueError(f"'{original or safe_name}' is empty.")
    if size > max_bytes:
        limit_mb = max_bytes // (1024 * 1024)
        raise ValueError(f"'{original or safe_name}' exceeds the {limit_mb} MB limit for {kind} files.")
    if not _is_valid_chat_media(upload, kind, extension):
        raise ValueError(f"'{original or safe_name}' is not a valid {kind} file.")

    CHAT_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    stored_name = f"{uuid.uuid4().hex}{extension}"
    target = CHAT_MEDIA_DIR / stored_name
    upload.stream.seek(0)
    upload.save(target)
    return {
        "kind": kind,
        "name": original[:140] or safe_name,
        "filename": stored_name,
        "mime": mime,
        "size": target.stat().st_size,
    }


def _reply_summary_for(target):
    snippet = str(target.get("message") or "").replace("\r\n", "\n").replace("\n", " ").strip()
    if snippet:
        return snippet[:177] + "..." if len(snippet) > 180 else snippet
    sticker = target.get("sticker")
    if isinstance(sticker, dict) and sticker.get("id"):
        return f"[Sticker] {sticker.get('label') or 'Sticker'}"
    attachments = target.get("attachments") or []
    if attachments:
        first = attachments[0]
        kind = str(first.get("kind") or "media").capitalize()
        name = str(first.get("name") or "")
        extra = f" (+{len(attachments) - 1})" if len(attachments) > 1 else ""
        return f"[{kind}] {name}{extra}".strip()
    return "Message"


def _public_chat_message(entry):
    avatar_id = str(entry.get("avatar_id") or "")
    reply_to = entry.get("reply_to")
    public_reply = None
    if isinstance(reply_to, dict) and reply_to.get("id"):
        public_reply = {
            "id": str(reply_to.get("id")),
            "username": str(reply_to.get("username") or "Unknown"),
            "message": str(reply_to.get("message") or ""),
        }
    public_attachments = []
    for att in entry.get("attachments") or []:
        if not isinstance(att, dict):
            continue
        fname = str(att.get("filename") or "")
        if not re.fullmatch(r"[a-f0-9]{32}\.[a-z0-9]{2,5}", fname):
            continue
        public_attachments.append({
            "kind": str(att.get("kind") or "file"),
            "name": str(att.get("name") or fname),
            "url": f"/api/chat/media/{fname}",
            "mime": str(att.get("mime") or "application/octet-stream"),
            "size": int(att.get("size") or 0),
        })
    sticker = entry.get("sticker")
    public_sticker = None
    if isinstance(sticker, dict) and sticker.get("id"):
        stype = str(sticker.get("type") or "builtin")
        if stype == "custom":
            sfname = str(sticker.get("filename") or "")
            if re.fullmatch(r"[a-f0-9]{32}\.[a-z0-9]{2,5}", sfname):
                public_sticker = {
                    "type": "custom",
                    "id": str(sticker.get("id")),
                    "label": str(sticker.get("label") or "Sticker"),
                    "url": f"/api/chat/stickers/file/{sfname}",
                }
        elif str(sticker.get("id")) in CHAT_BUILTIN_STICKERS:
            sid = str(sticker.get("id"))
            public_sticker = {
                "type": "builtin",
                "id": sid,
                "label": CHAT_BUILTIN_STICKERS[sid],
            }
    return {
        "id": str(entry.get("id") or ""),
        "username": str(entry.get("username") or "User"),
        "role": "admin" if entry.get("role") == "admin" else "user",
        "avatar_id": avatar_id,
        "avatar_url": f"/api/chat/avatar/{avatar_id}" if avatar_id else "/public/default-avatar.svg",
        "message": str(entry.get("message") or ""),
        "attachments": public_attachments,
        "sticker": public_sticker,
        "created_at": str(entry.get("created_at") or ""),
        "reply_to": public_reply,
    }


@app.get("/api/chat/avatar/<folder_id>")
@require_user
def get_chat_avatar(folder_id):
    target_user = next((item for item in load_users() if item.get("folder_name") == folder_id), None)
    path = file_manager.profile_path(target_user) if target_user else None
    if not path or not path.is_file():
        response = send_file(PUBLIC_DIR / "default-avatar.svg", mimetype="image/svg+xml")
    else:
        response = send_file(path, mimetype="image/png", conditional=False)
    response.headers["Cache-Control"] = "private, max-age=60"
    return response


@app.get("/api/chat/media/<filename>")
@require_user
def get_chat_media(filename):
    if not re.fullmatch(r"[a-f0-9]{32}\.[a-z0-9]{2,5}", filename):
        abort(404)
    path = CHAT_MEDIA_DIR / filename
    if not path.is_file():
        abort(404)
    ext = path.suffix.lower()
    mime = CHAT_IMAGE_EXTENSIONS.get(ext) or CHAT_VIDEO_EXTENSIONS.get(ext) or CHAT_AUDIO_EXTENSIONS.get(ext)
    if not mime:
        abort(404)
    response = send_file(path, mimetype=mime, conditional=True)
    response.headers["Cache-Control"] = "private, max-age=3600"
    return response


@app.get("/api/chat/stickers/file/<filename>")
@require_user
def get_chat_sticker_file(filename):
    if not re.fullmatch(r"[a-f0-9]{32}\.[a-z0-9]{2,5}", filename):
        abort(404)
    path = CHAT_STICKERS_DIR / filename
    if not path.is_file():
        abort(404)
    mime = CHAT_IMAGE_EXTENSIONS.get(path.suffix.lower())
    if not mime:
        abort(404)
    response = send_file(path, mimetype=mime, conditional=True)
    response.headers["Cache-Control"] = "private, max-age=3600"
    return response


@app.get("/api/chat/stickers")
@require_user
def get_chat_stickers():
    return jsonify(custom_stickers=[_public_chat_sticker(item) for item in _load_chat_stickers()])


@app.post("/api/chat/stickers")
@require_user
def upload_chat_sticker():
    user = current_user()
    upload = request.files.get("sticker")
    if not upload or not upload.filename:
        return jsonify(error="Choose a PNG, WEBP, or GIF image for the sticker."), 400
    size = _chat_file_size(upload)
    if size <= 0:
        return jsonify(error="The selected sticker file is empty."), 400
    if size > 5 * 1024 * 1024:
        return jsonify(error="Sticker image must be 5 MB or smaller."), 413
    raw_name = Path(upload.filename).stem
    label = str(request.form.get("label") or raw_name or "Sticker").strip()[:40] or "Sticker"
    ext = Path(secure_filename(upload.filename) or "").suffix.lower()
    if ext not in {".png", ".webp", ".gif", ".jpg", ".jpeg"}:
        return jsonify(error="Stickers must be PNG, WEBP, GIF, or JPG images."), 400
    if not _is_valid_chat_media(upload, "image", ext):
        return jsonify(error="The selected file is not a valid image."), 400

    CHAT_STICKERS_DIR.mkdir(parents=True, exist_ok=True)
    sticker_id = uuid.uuid4().hex
    from io import BytesIO
    from PIL import Image, ImageOps, UnidentifiedImageError
    try:
        upload.stream.seek(0)
        with Image.open(upload.stream) as source:
            if source.width * source.height > 25_000_000:
                return jsonify(error="Sticker dimensions are too large."), 413
            is_animated = bool(getattr(source, "is_animated", False)) and ext in {".gif", ".webp"}
            if is_animated:
                stored_name = f"{sticker_id}{ext}"
                upload.stream.seek(0)
                upload.save(CHAT_STICKERS_DIR / stored_name)
            else:
                source.load()
                normalized = ImageOps.exif_transpose(source)
                normalized.thumbnail((512, 512), Image.Resampling.LANCZOS)
                mode = "RGBA" if "A" in normalized.getbands() or "transparency" in normalized.info else "RGB"
                output = BytesIO()
                normalized.convert(mode).save(output, format="WEBP" if ext == ".webp" else "PNG", optimize=True)
                stored_name = f"{sticker_id}{'.webp' if ext == '.webp' else '.png'}"
                (CHAT_STICKERS_DIR / stored_name).write_bytes(output.getvalue())
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        return jsonify(error="The selected file is not a supported image."), 400

    entry = {
        "id": sticker_id,
        "label": label,
        "filename": stored_name,
        "owner_email": user["email"],
        "owner_avatar_id": user.get("folder_name", ""),
        "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
    }
    with CHAT_LOCK:
        stickers = _load_chat_stickers()
        stickers.append(entry)
        _write_json(CHAT_STICKERS_PATH, stickers)
        public_list = [_public_chat_sticker(item) for item in stickers]
    socketio.emit("chat:stickers-updated", {"custom_stickers": public_list})
    return jsonify(ok=True, sticker=_public_chat_sticker(entry), custom_stickers=public_list), 201


@app.delete("/api/chat/stickers/<sticker_id>")
@require_user
def delete_chat_sticker(sticker_id):
    user = current_user()
    can_manage = is_verified_admin(user)
    with CHAT_LOCK:
        stickers = _load_chat_stickers()
        target = next((item for item in stickers if item.get("id") == sticker_id), None)
        if not target:
            return jsonify(error="Sticker not found."), 404
        is_owner = str(target.get("owner_email") or "").casefold() == user["email"].casefold()
        if not (is_owner or can_manage):
            return jsonify(error="You can only delete stickers you uploaded."), 403
        remaining = [item for item in stickers if item.get("id") != sticker_id]
        _write_json(CHAT_STICKERS_PATH, remaining)
        public_list = [_public_chat_sticker(item) for item in remaining]
    fname = str(target.get("filename") or "")
    if re.fullmatch(r"[a-f0-9]{32}\.[a-z0-9]{2,5}", fname):
        try:
            (CHAT_STICKERS_DIR / fname).unlink(missing_ok=True)
        except OSError:
            pass
    socketio.emit("chat:stickers-updated", {"custom_stickers": public_list})
    return jsonify(ok=True, custom_stickers=public_list)


@app.get("/api/chat/messages")
@require_user
def get_chat_messages():
    user = current_user()
    can_manage = is_verified_admin(user)
    entries = _load_chat_messages()
    stickers = _load_chat_stickers()
    return jsonify(
        user=_public_user(user),
        can_manage=can_manage,
        active_users=_active_count(),
        messages=[_public_chat_message(entry) for entry in entries],
        custom_stickers=[_public_chat_sticker(item) for item in stickers],
    )


@app.post("/api/chat/messages")
@require_user
def post_chat_message():
    user = current_user()
    is_multipart = (request.content_type or "").startswith("multipart/form-data")
    if is_multipart:
        message = str(request.form.get("message", "")).strip()
        reply_to_id = str(request.form.get("reply_to_id") or "").strip()
        sticker_type = ""
        sticker_id = ""
        uploads = [item for item in request.files.getlist("files") if item and item.filename]
    else:
        data = request.get_json(silent=True) or {}
        message = str(data.get("message", "")).strip()
        reply_to_id = str(data.get("reply_to_id") or "").strip()
        sticker_type = str(data.get("sticker_type") or "").strip()
        sticker_id = str(data.get("sticker_id") or "").strip()
        uploads = []

    if len(message) > 2000:
        return jsonify(error="Message must be 2,000 characters or fewer."), 400
    if len(uploads) > 4:
        return jsonify(error="You can attach up to 4 media files per message."), 400

    sticker_entry = None
    if sticker_id:
        if sticker_type == "custom":
            custom = next((item for item in _load_chat_stickers() if item.get("id") == sticker_id), None)
            if not custom:
                return jsonify(error="That custom sticker could not be found."), 404
            sticker_entry = {
                "type": "custom",
                "id": custom["id"],
                "label": custom.get("label") or "Sticker",
                "filename": custom["filename"],
            }
        elif sticker_id in CHAT_BUILTIN_STICKERS:
            sticker_entry = {
                "type": "builtin",
                "id": sticker_id,
                "label": CHAT_BUILTIN_STICKERS[sticker_id],
            }
        else:
            return jsonify(error="Unknown sticker."), 400

    saved_attachments = []
    if uploads:
        try:
            for upload in uploads:
                saved_attachments.append(_save_chat_attachment(upload))
        except ValueError as exc:
            for saved in saved_attachments:
                try:
                    (CHAT_MEDIA_DIR / saved["filename"]).unlink(missing_ok=True)
                except OSError:
                    pass
            return jsonify(error=str(exc)), 400

    if not message and not saved_attachments and not sticker_entry:
        return jsonify(error="Write a message, choose a sticker, or attach media to send."), 400

    with CHAT_LOCK:
        entries = _load_chat_messages()
        reply_to = None
        if reply_to_id:
            target = next((item for item in entries if item.get("id") == reply_to_id), None)
            if target:
                reply_to = {
                    "id": target["id"],
                    "username": str(target.get("username") or "User"),
                    "message": _reply_summary_for(target),
                }
        entry = {
            "id": uuid.uuid4().hex,
            "email": user["email"],
            "username": user["username"],
            "role": "admin" if is_verified_admin(user) else "user",
            "avatar_id": user.get("folder_name", ""),
            "message": message,
            "attachments": saved_attachments,
            "sticker": sticker_entry,
            "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "reply_to": reply_to,
        }
        entries.append(entry)
        _write_json(CHAT_PATH, entries)
    public_entry = _public_chat_message(entry)
    socketio.emit("chat:message", public_entry)
    return jsonify(ok=True, message=public_entry), 201


@app.delete("/api/chat/messages/<message_id>")
@require_user
def delete_chat_message(message_id):
    user = current_user()
    can_manage = is_verified_admin(user)
    with CHAT_LOCK:
        entries = _load_chat_messages()
        target = next((item for item in entries if item.get("id") == message_id), None)
        if not target:
            return jsonify(error="Message not found."), 404
        is_owner = str(target.get("email") or "").casefold() == user["email"].casefold()
        if not (is_owner or can_manage):
            return jsonify(error="You can only delete your own messages."), 403
        remaining = [item for item in entries if item.get("id") != message_id]
        _write_json(CHAT_PATH, remaining)
    for att in target.get("attachments") or []:
        fname = str(att.get("filename") or "")
        if re.fullmatch(r"[a-f0-9]{32}\.[a-z0-9]{2,5}", fname):
            try:
                (CHAT_MEDIA_DIR / fname).unlink(missing_ok=True)
            except OSError:
                pass
    socketio.emit("chat:deleted", {"id": message_id})
    return jsonify(ok=True, id=message_id)


SAFE_PUBLIC_PREVIEW_EXTENSIONS = (
    file_manager.AUDIO_EXTENSIONS
    | file_manager.IMAGE_EXTENSIONS
    | file_manager.VIDEO_EXTENSIONS
)


@app.get("/api/global-users")
@require_user
def get_global_users():
    viewer = current_user()
    query = str(request.args.get("q") or "").strip().casefold()
    users = load_users()
    matched = []
    for entry in sorted(users, key=lambda u: str(u.get("username") or "").casefold()):
        username = str(entry.get("username") or "")
        if query and query not in username.casefold():
            continue
        matched.append(_public_directory_user(entry, viewer))
    return jsonify(
        user=_public_user(viewer),
        can_manage=is_verified_admin(viewer),
        active_users=_active_count(),
        users=matched,
        total=len(users),
    )


@app.get("/api/global-users/<folder_id>")
@require_user
def get_global_user_profile(folder_id):
    viewer = current_user()
    target = get_user_by_folder_id(folder_id)
    if not target:
        return jsonify(error="User not found."), 404
    rel_path = request.args.get("path", "")
    try:
        listing = file_manager.list_public_project(target, rel_path)
    except (ValueError, FileNotFoundError) as exc:
        return jsonify(error=str(exc)), 400
    return jsonify(
        user=_public_user(viewer),
        can_manage=is_verified_admin(viewer),
        active_users=_active_count(),
        profile=_public_directory_user(target, viewer),
        project=listing,
    )


@app.get("/api/global-users/<folder_id>/download")
@require_user
def download_global_user_file(folder_id):
    target = get_user_by_folder_id(folder_id)
    if not target:
        abort(404)
    try:
        path = file_manager.safe_public_project_path(target, request.args.get("path", ""))
    except ValueError:
        abort(404)
    if not path.is_file():
        abort(404)
    response = send_file(path, conditional=True, as_attachment=True)
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.get("/api/global-users/<folder_id>/preview")
@require_user
def preview_global_user_file(folder_id):
    target = get_user_by_folder_id(folder_id)
    if not target:
        abort(404)
    try:
        path = file_manager.safe_public_project_path(target, request.args.get("path", ""))
    except ValueError:
        abort(404)
    if not path.is_file():
        abort(404)
    allow_inline = path.suffix.lower() in SAFE_PUBLIC_PREVIEW_EXTENSIONS
    response = send_file(path, conditional=True, as_attachment=not allow_inline)
    response.headers["X-Content-Type-Options"] = "nosniff"
    if not allow_inline:
        response.headers["Content-Security-Policy"] = "sandbox"
    return response


@app.post("/api/global-users/<folder_id>/copy")
@require_user
def copy_global_user_item(folder_id):
    viewer = current_user()
    target = get_user_by_folder_id(folder_id)
    if not target:
        return jsonify(error="User not found."), 404
    data = request.get_json(silent=True) or {}
    rel_path = str(data.get("path") or "").strip()
    if not rel_path:
        return jsonify(error="Select a file or folder to add to your workspace."), 400
    with UPLOAD_LOCK:
        try:
            _source, incoming_size = file_manager.public_item_size(target, rel_path)
            capacity = float(viewer.get("storage_capacity_gb", 10))
            if capacity:
                used = _used_bytes(viewer)
                if used + file_worker.reserved_bytes(viewer["folder_name"]) + incoming_size > int(capacity * (1024 ** 3)):
                    return jsonify(error="Not enough storage available in your workspace for this copy."), 413
            copied = file_manager.copy_public_item_to_workstation(target, viewer, rel_path)
        except FileNotFoundError as exc:
            return jsonify(error=str(exc)), 404
        except (ValueError, OSError) as exc:
            return jsonify(error=str(exc)), 400
    return jsonify(ok=True, copied=copied, storage=_storage_info(viewer)), 201


@app.get("/api/settings")
@require_user
def get_settings():
    user = current_user()
    result = {"user": _public_user(user), "can_manage": is_verified_admin(user)}
    if result["can_manage"]:
        result["config"] = settings.get_config()
        result["model_properties"] = settings.get_model_properties()["models"]
    return jsonify(result)


user_management.register_routes(app, {
    "require_user": require_user,
    "require_admin": require_admin,
    "current_user": current_user,
    "is_verified_admin": is_verified_admin,
    "public_user": _public_user,
    "storage_info": _storage_info,
    "load_users": load_users,
    "save_users": save_users,
    "new_user": _new_user,
    "users_lock": USERS_LOCK,
    "temp_lock": TEMP_LOCK,
    "temp_uuid_path": TEMP_UUID_PATH,
    "read_json": _read_json,
    "write_json": _write_json,
    "file_worker": file_worker,
    "file_manager": file_manager,
    "active_lock": ACTIVE_LOCK,
    "active_sockets": ACTIVE_SOCKETS,
    "socketio": socketio,
    "logger": logger,
    "public_dir": PUBLIC_DIR,
})


@app.post("/api/admin/config")
@require_admin
def update_settings():
    data = request.get_json(silent=True) or {}
    try:
        before = settings.get_config()
        config = settings.update_config(data)
        return jsonify(config=config, restart_required=before["compute_device"] != config["compute_device"])
    except (ValueError, TypeError) as exc:
        return jsonify(error=str(exc)), 400


@app.post("/api/admin/model-properties")
@require_admin
def update_model_properties():
    data = request.get_json(silent=True) or {}
    try:
        properties = settings.update_model_properties(data)
        return jsonify(model_properties=properties["models"])
    except (ValueError, TypeError) as exc:
        return jsonify(error=str(exc)), 400


@app.get("/api/admin/system")
@require_admin
def system_status():
    return jsonify(system_monitoring.snapshot())


@socketio.on("connect")
def socket_connect(auth=None):
    user = current_user()
    if not user:
        return False
    token, _ = active_temporary_uuid(user)
    join_room(f"user:{user['email'].casefold()}")
    with ACTIVE_LOCK:
        was_active = user["email"].casefold() in ACTIVE_STARTED
        ACTIVE_SOCKETS[request.sid] = {"email": user["email"].casefold(), "token": token}
        ACTIVE_STARTED.setdefault(user["email"].casefold(), datetime.now().timestamp())
        count = len({item["email"] for item in ACTIVE_SOCKETS.values()})
    if not was_active:
        socketio.emit("presence:update", {"active_users": count})


@socketio.on("disconnect")
def socket_disconnect(reason=None):
    with MONITOR_LOCK:
        MONITOR_SUBSCRIBERS.discard(request.sid)
    with ACTIVE_LOCK:
        socket_info = ACTIVE_SOCKETS.pop(request.sid, None)
        email = socket_info["email"] if socket_info else None
        token = socket_info["token"] if socket_info else None
        still_active = any(item["email"] == email for item in ACTIVE_SOCKETS.values()) if email else False
        token_still_active = any(item["token"] == token for item in ACTIVE_SOCKETS.values()) if token else False
        if email and not still_active:
            ACTIVE_STARTED.pop(email, None)
            count = len({item["email"] for item in ACTIVE_SOCKETS.values()})
        else:
            count = None
    if token and not token_still_active:
        with TEMP_LOCK:
            records = _read_json(TEMP_UUID_PATH, {})
            records.pop(token, None)
            _write_json(TEMP_UUID_PATH, records)
    if email and count is not None:
        socketio.emit("presence:update", {"active_users": count})


@socketio.on("monitor:subscribe")
def monitor_subscribe():
    user = current_user()
    if not user or not is_verified_admin(user):
        emit("monitor:error", {"error": "Administrator verification failed."})
        return
    with MONITOR_LOCK:
        MONITOR_SUBSCRIBERS.add(request.sid)
    emit("monitor:update", system_monitoring.snapshot())


@socketio.on("monitor:unsubscribe")
def monitor_unsubscribe():
    with MONITOR_LOCK:
        MONITOR_SUBSCRIBERS.discard(request.sid)


def _monitor_loop():
    next_active_push = datetime.now().timestamp() + 60
    while True:
        with MONITOR_LOCK:
            subscribers = tuple(MONITOR_SUBSCRIBERS)
        if subscribers:
            sample = system_monitoring.snapshot()
            for sid in subscribers:
                socketio.emit("monitor:update", sample, to=sid)
        now = datetime.now().timestamp()
        if now >= next_active_push:
            with ACTIVE_LOCK:
                emails = list(ACTIVE_STARTED)
            for email in emails:
                socketio.emit("active-time:update", {"active_time": _format_active_time(email)},
                              to=f"user:{email}")
            next_active_push = now + 60
        socketio.sleep(1)


@app.errorhandler(404)
def not_found(_error):
    if request.path.startswith("/api/"):
        return jsonify(error="The requested resource was not found."), 404
    page = PUBLIC_DIR / "404.html"
    return (send_file(page), 404) if page.exists() else ("Not found", 404)


@app.errorhandler(413)
def upload_too_large(_error):
    if request.path.startswith("/api/"):
        return jsonify(error="The request exceeds the upload size limit."), 413
    page = PUBLIC_DIR / "413.html"
    return (send_file(page), 413) if page.exists() else ("Request too large", 413)


@app.errorhandler(403)
def access_denied(_error):
    if request.path.startswith("/api/"):
        return jsonify(error="You do not have permission to access this resource."), 403
    page = PUBLIC_DIR / "403.html"
    return (send_file(page), 403) if page.exists() else ("Access denied", 403)


@app.errorhandler(500)
def internal_error(error):
    logger.exception("Unhandled web error: %s", error)
    if request.path.startswith("/api/"):
        return jsonify(error="An internal server error occurred."), 500
    page = PUBLIC_DIR / "500.html"
    return (send_file(page), 500) if page.exists() else ("Internal server error", 500)


def start_services():
    file_worker.start()
    ai_runtime.start_setup()
    socketio.start_background_task(_monitor_loop)


if __name__ == "__main__":
    port = int(os.environ.get("SERVER_PORT", os.environ.get("PORT", "5000")))
    start_services()
    print(f"D2NC Studios is listening on port {port}.", flush=True)
    socketio.run(app, host="0.0.0.0", port=port, debug=False, use_reloader=False, allow_unsafe_werkzeug=True)
