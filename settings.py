"""Configuration helpers for D2NC."""

import os
import math
import json
import threading
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
MODEL_DIR = Path(os.environ.get("MODEL_FILE_DIR", str(BASE_DIR / "models"))).expanduser().resolve()
CREDENTIALS_DIR = BASE_DIR / "credentials"
ENV_PATH = CREDENTIALS_DIR / ".env"
MODEL_PROPERTIES_PATH = CREDENTIALS_DIR / "model_properties.json"
MODEL_PROPERTIES_LOCK = threading.RLock()

DEFAULTS = {
    "NEW_USER_STORAGE_GB": "10",
    "SAFETY_MARGIN_GB": "1",
    "MAX_AI_RUNNING": "4",
    "COMPUTE_DEVICE": "Auto",
}

MODEL_PROPERTIES_VERSION = 3

MODEL_PROPERTIES_DEFAULTS = {
    "htdemucs_6s.yaml": {
        "output_format": "WAV",
        "sample_rate": 48000,
        "normalization": 0.9,
        "invert_spect": False,
        "demucs_overlap": 0.25,
        "demucs_shifts": 2,
        "demucs_segment_size": "Default",
    },
    "MDX23C-8KFFT-InstVoc_HQ.ckpt": {
        "output_format": "WAV",
        "sample_rate": 48000,
        "normalization": 0.9,
        "invert_spect": True,
        "mdxc_overlap": 8,
        "mdxc_segment_size": 1024,
        "mdxc_batch_size": 1,
        "mdxc_override_model_segment_size": False,
    },
    "melband_roformer_inst_v2.ckpt": {
        "output_format": "WAV",
        "sample_rate": 48000,
        "normalization": 0.9,
        "invert_spect": True,
        "mdxc_overlap": 8,
        "mdxc_segment_size": 1024,
        "mdxc_batch_size": 1,
        "mdxc_override_model_segment_size": False,
    },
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


def _write_model_properties_file(value):
    CREDENTIALS_DIR.mkdir(parents=True, exist_ok=True)
    temporary = MODEL_PROPERTIES_PATH.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")
    temporary.replace(MODEL_PROPERTIES_PATH)
    try:
        MODEL_PROPERTIES_PATH.chmod(0o600)
    except OSError:
        pass


def _normalize_model_properties(data):
    if not isinstance(data, dict):
        raise ValueError("Model properties must be a JSON object.")
    profiles = data.get("models")
    if not isinstance(profiles, dict):
        raise ValueError("Model properties must include a models object.")
    unknown_models = set(profiles) - set(MODEL_PROPERTIES_DEFAULTS)
    if unknown_models:
        raise ValueError("Model properties contain an unsupported model.")

    normalized = {}
    for filename, defaults in MODEL_PROPERTIES_DEFAULTS.items():
        supplied = profiles.get(filename, {})
        if not isinstance(supplied, dict):
            raise ValueError(f"Settings for {filename} must be an object.")
        unknown_fields = set(supplied) - set(defaults)
        if unknown_fields:
            raise ValueError(f"Settings for {filename} contain an unsupported option.")
        profile = {**defaults, **supplied}

        output_format = str(profile["output_format"]).upper()
        if output_format not in {"WAV", "FLAC", "MP3"}:
            raise ValueError("Output format must be WAV, FLAC, or MP3.")
        profile["output_format"] = output_format

        sample_rate = profile["sample_rate"]
        if isinstance(sample_rate, bool) or sample_rate not in {44100, 48000}:
            raise ValueError("Sample rate must be 44100 or 48000 Hz.")
        profile["sample_rate"] = int(sample_rate)

        try:
            normalization = float(profile["normalization"])
        except (TypeError, ValueError) as exc:
            raise ValueError("Normalization must be a number from 0 to 1.") from exc
        if not math.isfinite(normalization) or not 0 <= normalization <= 1:
            raise ValueError("Normalization must be a number from 0 to 1.")
        profile["normalization"] = normalization

        if not isinstance(profile["invert_spect"], bool):
            raise ValueError("Invert spectrogram must be true or false.")

        if filename == "htdemucs_6s.yaml":
            try:
                overlap = float(profile["demucs_overlap"])
            except (TypeError, ValueError) as exc:
                raise ValueError("Demucs overlap must be from 0.001 to 0.999.") from exc
            if not math.isfinite(overlap) or not 0.001 <= overlap <= 0.999:
                raise ValueError("Demucs overlap must be from 0.001 to 0.999.")
            profile["demucs_overlap"] = overlap
            shifts = profile["demucs_shifts"]
            if isinstance(shifts, bool) or not isinstance(shifts, int) or not 0 <= shifts <= 10:
                raise ValueError("Demucs shifts must be an integer from 0 to 10.")
            segment_size = profile["demucs_segment_size"]
            valid_segments = {"Default", "1", *(str(size) for size in range(5, 101, 5))}
            if str(segment_size) not in valid_segments:
                raise ValueError("Demucs segment size must be Default or one of the supported values from 1 to 100.")
            profile["demucs_segment_size"] = str(segment_size)
        else:
            overlap = profile["mdxc_overlap"]
            if isinstance(overlap, bool) or not isinstance(overlap, int) or not 2 <= overlap <= 50:
                raise ValueError("MDXC overlap must be an integer from 2 to 50.")
            segment_size = profile["mdxc_segment_size"]
            if isinstance(segment_size, bool) or segment_size not in {256, 512, 1024}:
                raise ValueError("MDXC segment size must be 256, 512, or 1024.")
            batch_size = profile["mdxc_batch_size"]
            maximum_batch = 8 if filename == "MDX23C-8KFFT-InstVoc_HQ.ckpt" else 4
            if isinstance(batch_size, bool) or not isinstance(batch_size, int) or not 1 <= batch_size <= maximum_batch:
                raise ValueError(f"Batch size must be an integer from 1 to {maximum_batch}.")
            if not isinstance(profile["mdxc_override_model_segment_size"], bool):
                raise ValueError("Override model segment size must be true or false.")

        normalized[filename] = profile
    return {"version": MODEL_PROPERTIES_VERSION, "models": normalized}


def ensure_model_properties_file():
    with MODEL_PROPERTIES_LOCK:
        if not MODEL_PROPERTIES_PATH.is_file():
            _write_model_properties_file({"version": MODEL_PROPERTIES_VERSION, "models": MODEL_PROPERTIES_DEFAULTS})
            return
        try:
            saved = json.loads(MODEL_PROPERTIES_PATH.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return
        if not isinstance(saved, dict):
            return
        try:
            version = int(saved.get("version", 1))
            if version >= MODEL_PROPERTIES_VERSION:
                return
        except (TypeError, ValueError):
            return
        profiles = saved.get("models", {})
        if not isinstance(profiles, dict):
            return
        migrated = {}
        for filename, defaults in MODEL_PROPERTIES_DEFAULTS.items():
            profile = dict(profiles.get(filename, {})) if isinstance(profiles.get(filename, {}), dict) else {}
            if version < 2 and profile.get("output_format", "FLAC") == "FLAC" and profile.get("sample_rate", 44100) == 44100:
                profile["output_format"] = "WAV"
                profile["sample_rate"] = 48000
            if version < 3:
                if filename == "htdemucs_6s.yaml" and profile.get("demucs_shifts", 1) == 1:
                    profile["demucs_shifts"] = 2
                elif filename == "MDX23C-8KFFT-InstVoc_HQ.ckpt":
                    if profile.get("mdxc_overlap", 2) == 2:
                        profile["mdxc_overlap"] = 8
                    if profile.get("mdxc_segment_size", 256) == 256:
                        profile["mdxc_segment_size"] = 1024
                    if profile.get("mdxc_override_model_segment_size", True) is True:
                        profile["mdxc_override_model_segment_size"] = False
                elif filename == "melband_roformer_inst_v2.ckpt":
                    if profile.get("mdxc_overlap", 2) == 2:
                        profile["mdxc_overlap"] = 8
                    if profile.get("mdxc_segment_size", 256) == 256:
                        profile["mdxc_segment_size"] = 1024
            migrated[filename] = {**defaults, **profile}
        _write_model_properties_file({"version": MODEL_PROPERTIES_VERSION, "models": migrated})


def get_model_properties():
    with MODEL_PROPERTIES_LOCK:
        ensure_model_properties_file()
        try:
            data = json.loads(MODEL_PROPERTIES_PATH.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ValueError("credentials/model_properties.json is unreadable or invalid JSON.") from exc
        return _normalize_model_properties(data)


def update_model_properties(data):
    with MODEL_PROPERTIES_LOCK:
        normalized = _normalize_model_properties(data)
        _write_model_properties_file(normalized)
        return normalized
