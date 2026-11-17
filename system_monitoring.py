"""Server resource readings used by the admin monitoring page."""

import os
import shutil
import subprocess
import platform
import time
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
_last_network = None


def _gpu_info():
    try:
        result = subprocess.run(
            ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,memory.total,name", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=2,
        )
        if result.returncode == 0 and result.stdout.strip():
            rows = []
            for line in result.stdout.splitlines():
                parts = [part.strip() for part in line.split(",")]
                if len(parts) >= 4:
                    rows.append({"load_percent": float(parts[0]), "vram_used_mb": float(parts[1]),
                                 "vram_total_mb": float(parts[2]), "name": ", ".join(parts[3:])})
            return {"available": bool(rows), "devices": rows}
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    return {"available": False, "devices": []}


def snapshot():
    global _last_network
    result = {"cpu_percent": None, "cpu_cores": os.cpu_count() or 1,
              "cpu_model": platform.processor() or "Unknown",
              "ram_used_bytes": None, "ram_total_bytes": None,
              "disk_used_bytes": None, "disk_total_bytes": None,
              "network_rx_bytes_per_second": 0, "network_tx_bytes_per_second": 0,
              "gpu": _gpu_info(), "timestamp": time.time()}
    try:
        import psutil
        result["cpu_percent"] = psutil.cpu_percent(interval=None)
        memory = psutil.virtual_memory()
        result["ram_used_bytes"], result["ram_total_bytes"] = memory.used, memory.total
        current = psutil.net_io_counters()
        now = time.monotonic()
        if _last_network:
            previous_time, previous = _last_network
            elapsed = max(now - previous_time, 0.01)
            result["network_rx_bytes_per_second"] = max(0, current.bytes_recv - previous.bytes_recv) / elapsed
            result["network_tx_bytes_per_second"] = max(0, current.bytes_sent - previous.bytes_sent) / elapsed
        _last_network = (now, current)
    except ImportError:
        pass
    usage = shutil.disk_usage(BASE_DIR)
    result["disk_used_bytes"], result["disk_total_bytes"] = usage.used, usage.total
    result["cuda_available"] = False
    try:
        import torch
        result["cuda_available"] = bool(torch.cuda.is_available())
        if result["cuda_available"]:
            result["gpu_count"] = torch.cuda.device_count()
    except (ImportError, OSError):
        result["cuda_available"] = False
    result["cpu_only_support"] = True
    return result
