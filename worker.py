"""Global FIFO audio separation queue."""

import os
import shutil
import subprocess
import threading
import uuid
from collections import deque
from datetime import datetime

import file_manager
import settings
import ai_runtime


class WorkerManager:
    def __init__(self, on_update=None):
        self.pending = deque()
        self.jobs = {}
        self.running = 0
        self.reserved = {}
        self.lock = threading.Condition()
        self.on_update = on_update or (lambda _job: None)
        self.started = False

    def start(self):
        with self.lock:
            if self.started:
                return
            self.started = True
        threading.Thread(target=self._dispatch, daemon=True, name="d2nc-worker-queue").start()

    def enqueue(self, user, entries, estimated_total=0, used_bytes=0, hard_limit=None):
        batch_id = uuid.uuid4().hex
        created = []
        with self.lock:
            folder = user["folder_name"]
            if hard_limit is not None and used_bytes + self.reserved.get(folder, 0) + estimated_total > hard_limit:
                raise ValueError("Estimated output exceeds your storage capacity and safety margin. Free space and try again.")
            self.reserved[folder] = self.reserved.get(folder, 0) + estimated_total
            for entry in entries:
                job_id = uuid.uuid4().hex
                job = {
                    "id": job_id,
                    "batch_id": batch_id,
                    "email": user["email"],
                    "username": user["username"],
                    "folder_name": user["folder_name"],
                    "input": entry["path"],
                    "model": entry["model"],
                    "estimated_bytes": entry.get("estimated_bytes", 0),
                    "status": "queued",
                    "message": "Queued for processing.",
                    "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                    "output_paths": [],
                    "error": None,
                }
                self.jobs[job_id] = job
                self.pending.append(job_id)
                created.append(dict(job))
            self.lock.notify_all()
        for job in created:
            self.on_update(job)
        return created

    def _dispatch(self):
        while True:
            with self.lock:
                limit = settings.get_config()["max_ai_running"]
                if self.pending and self.running < limit:
                    job_id = self.pending.popleft()
                    self.running += 1
                    job = self.jobs[job_id]
                    job.update(status="running", message="Starting audio separation.")
                    threading.Thread(target=self._run_job, args=(job_id,), daemon=True,
                                     name=f"audio-job-{job_id[:8]}").start()
                    snapshot = dict(job)
                    queued_snapshots = [dict(self.jobs[item]) for item in self.pending]
                else:
                    snapshot = None
                    queued_snapshots = []
                    self.lock.wait(timeout=1)
            if snapshot:
                self.on_update(snapshot)
                for queued in queued_snapshots:
                    self.on_update(queued)

    def _run_job(self, job_id):
        with self.lock:
            job = self.jobs[job_id]
        root = file_manager.WORKSPACE_DIR / job["folder_name"]
        source = file_manager.safe_path({"folder_name": job["folder_name"]}, job["input"])
        output = root / "workstation" / job_id
        try:
            executable = shutil.which("audio-separator")
            if not executable:
                raise RuntimeError("audio-separator is not installed on this server.")
            if not source.is_file() or source.suffix.lower() not in file_manager.AUDIO_EXTENSIONS:
                raise RuntimeError("The selected audio file no longer exists.")
            output.mkdir(parents=True, exist_ok=True)
            model_file = job["model"]
            model_path = settings.MODEL_DIR / model_file
            args = [executable, "--model_filename", model_file, "--output_dir", str(output),
                    "--output_format", "wav", "--model_file_dir", str(model_path.parent)]
            args.append(str(source))
            env = os.environ.copy()
            if ai_runtime.snapshot().get("device", "CPU") == "CPU":
                env["CUDA_VISIBLE_DEVICES"] = ""
            result = subprocess.run(args, capture_output=True, text=True, env=env)
            if result.returncode:
                detail = (result.stderr or result.stdout or "Audio separation failed.").strip()
                raise RuntimeError(detail[-2500:])
            files = [p.relative_to(root).as_posix() for p in output.rglob("*") if p.is_file()]
            if not files:
                raise RuntimeError("The separator completed without producing output files.")
            for relative in files:
                file_manager.record_upload({"folder_name": job["folder_name"]}, root / relative)
            self._update(job_id, status="complete", message="Audio separation complete.", output_paths=files)
        except Exception as exc:
            self._update(job_id, status="failed", message="Audio separation failed.", error=str(exc))
        finally:
            with self.lock:
                self.running = max(0, self.running - 1)
                folder = job["folder_name"]
                self.reserved[folder] = max(0, self.reserved.get(folder, 0) - job.get("estimated_bytes", 0))
                self.lock.notify_all()
                pending = [dict(self.jobs[item]) for item in self.pending]
            for queued in pending:
                self.on_update(queued)

    def _update(self, job_id, **values):
        with self.lock:
            job = self.jobs[job_id]
            job.update(values)
            snapshot = dict(job)
        self.on_update(snapshot)

    def list_for(self, email):
        with self.lock:
            return [dict(job) for job in self.jobs.values() if job["email"].casefold() == email.casefold()]

    def queue_position(self, job_id):
        with self.lock:
            if job_id not in self.pending:
                return 0
            return list(self.pending).index(job_id) + 1

    def reserved_bytes(self, folder_name):
        with self.lock:
            return self.reserved.get(folder_name, 0)

    def has_active_jobs(self, email):
        with self.lock:
            return any(job["email"].casefold() == email.casefold() and job["status"] in {"queued", "running"}
                       for job in self.jobs.values())


file_worker = WorkerManager()
