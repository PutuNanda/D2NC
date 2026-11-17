"""Configuration helpers for D2NC."""

import os
import math
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
MODEL_DIR = Path(os.environ.get("MODEL_FILE_DIR", str(BASE_DIR / "models"))).expanduser().resolve()
CREDENTIALS_DIR = BASE_DIR / "credentials"
ENV_PATH = CREDENTIALS_DIR / ".env"

DEFAULTS = {
    "NEW_USER_STORAGE_GB": "10",
    "SAFETY_MARGIN_GB": "1",
    "MAX_AI_RUNNING": "4",
    "COMPUTE_DEVICE": "Auto",
}


def read_env_file():
    values = {}
    if ENV_PATH.is_file():
        for raw in ENV_PATH.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def ensure_env_file():
    CREDENTIALS_DIR.mkdir(parents=True, exist_ok=True)
    values = read_env_file()
    changed = False
    for key, value in DEFAULTS.items():
        if key not in values:
            values[key] = value
            changed = True
    if changed or not ENV_PATH.exists():
        write_env_file(values)
    for key, value in values.items():
        os.environ.setdefault(key, value)
    return values


def write_env_file(values):
    CREDENTIALS_DIR.mkdir(parents=True, exist_ok=True)
    lines = [f"{key}={value}" for key, value in sorted(values.items())]
    ENV_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    try:
        ENV_PATH.chmod(0o600)
    except OSError:
        pass


def get_config():
    values = read_env_file()
    for key, value in DEFAULTS.items():
        if key not in values:
            values[key] = value
        if key in os.environ:
            values[key] = os.environ[key]
    try:
        new_user_storage = max(0.0, float(values.get("NEW_USER_STORAGE_GB", "10")))
    except ValueError:
        new_user_storage = 10.0
    try:
        safety_margin = max(0.0, float(values.get("SAFETY_MARGIN_GB", "1")))
    except ValueError:
        safety_margin = 1.0
    try:
        max_running = max(1, int(values.get("MAX_AI_RUNNING", "4")))
    except ValueError:
        max_running = 4
    device = str(values.get("COMPUTE_DEVICE", "Auto")).casefold()
    device = {"auto": "Auto", "cpu": "CPU", "gpu": "GPU"}.get(device, "Auto")
    return {
        "new_user_storage_gb": new_user_storage,
        "safety_margin_gb": safety_margin,
        "max_ai_running": max_running,
        "compute_device": device,
    }


def update_config(data):
    values = read_env_file()
    if "new_user_storage_gb" in data:
        value = float(data["new_user_storage_gb"])
        if not math.isfinite(value) or value < 0:
            raise ValueError("New user storage must be zero or greater.")
        values["NEW_USER_STORAGE_GB"] = str(value)
    if "safety_margin_gb" in data:
        value = float(data["safety_margin_gb"])
        if not math.isfinite(value) or value < 0:
            raise ValueError("Safety margin must be zero or greater.")
        values["SAFETY_MARGIN_GB"] = str(value)
    if "max_ai_running" in data:
        value = int(data["max_ai_running"])
        if value < 1:
            raise ValueError("Max AI running must be at least 1.")
        values["MAX_AI_RUNNING"] = str(value)
    if "compute_device" in data:
        value = str(data["compute_device"]).upper()
        if value not in {"AUTO", "CPU", "GPU"}:
            raise ValueError("Compute device must be Auto, CPU, or GPU.")
        values["COMPUTE_DEVICE"] = value.capitalize() if value == "AUTO" else value
    write_env_file(values)
    for env_key in ("NEW_USER_STORAGE_GB", "SAFETY_MARGIN_GB", "MAX_AI_RUNNING", "COMPUTE_DEVICE"):
        if env_key in values:
            os.environ[env_key] = values[env_key]
    return get_config()
