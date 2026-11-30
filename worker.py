"""Global FIFO audio separation queue."""

import os
import errno
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from collections import deque
from datetime import datetime
from pathlib import Path

import file_manager
import settings
import ai_runtime


class JobCancelled(Exception):
    """Raised inside a worker when a user cancels a separation job."""


class WorkerManager:
    def __init__(self, on_update=None):
        self.pending = deque()
        self.jobs = {}
        self.running = 0
        self.reserved = {}
        self.disk_reserved = 0
        self.processes = {}
        self.cancel_requested = set()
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
            started_snapshots = []
            queued_snapshots = []
            with self.lock:
                limit = max(1, settings.get_config()["max_ai_running"])
                while self.pending and self.running < limit:
                    job_id = self.pending.popleft()
                    self.running += 1
                    job = self.jobs[job_id]
                    job.update(status="running", message="Starting audio separation.")
                    threading.Thread(target=self._run_job, args=(job_id,), daemon=True,
                                     name=f"audio-job-{job_id[:8]}").start()
                    started_snapshots.append(dict(job))
                if started_snapshots:
                    queued_snapshots = [dict(self.jobs[item]) for item in self.pending]
                else:
                    self.lock.wait(timeout=1)
            for snapshot in started_snapshots:
                self.on_update(snapshot)
            for queued in queued_snapshots:
                self.on_update(queued)

    def _transcode_to_wav(self, source, input_stage, sample_rate, job_id):
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            return None, "ffmpeg is not available on this server."
        clean_wav = Path(input_stage) / f"{source.stem}.wav"
        cmd = [
            ffmpeg,
            "-hide_banner",
            "-loglevel", "error",
            "-y",
            "-threads", "2",
            "-err_detect", "ignore_err",
            "-i", str(source),
            "-vn", "-sn", "-dn",
            "-c:a", "pcm_s24le",
            "-ar", str(sample_rate),
            str(clean_wav),
        ]
        self._raise_if_cancelled(job_id)
        with tempfile.TemporaryFile(mode="w+b", dir=input_stage) as ff_log:
            proc = subprocess.Popen(cmd, stdout=ff_log, stderr=subprocess.STDOUT)
            with self.lock:
                self.processes[job_id] = proc
                cancel_on_start = job_id in self.cancel_requested
            if cancel_on_start:
                try:
                    proc.terminate()
                except OSError:
                    pass
            try:
                while proc.poll() is None:
                    if self._is_cancel_requested(job_id):
                        try:
                            proc.terminate()
                        except OSError:
                            pass
                        try:
                            proc.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            proc.kill()
                            proc.wait()
                        raise JobCancelled()
                    try:
                        proc.wait(timeout=0.5)
                    except subprocess.TimeoutExpired:
                        continue
            finally:
                with self.lock:
                    if self.processes.get(job_id) is proc:
                        self.processes.pop(job_id, None)
            self._raise_if_cancelled(job_id)
            if proc.returncode != 0 or not clean_wav.is_file() or clean_wav.stat().st_size == 0:
                detail = self._process_log_tail(ff_log, limit=800) or "ffmpeg failed to decode this audio file."
                try:
                    clean_wav.unlink(missing_ok=True)
                except OSError:
                    pass
                return None, detail
        return clean_wav, None

    @staticmethod
    def _is_libsndfile_input_error(detail):
        lower = (detail or "").casefold()
        return any(
            marker in lower
            for marker in (
                "libsndfileerror",
                "file is malformed",
                "format not recognised",
                "error opening",
                "supported file format",
            )
        )

    def _run_separator_subprocess(self, args, env, input_stage, temporary_output, job_id, model_file, device, disk_reservation):
        with tempfile.TemporaryFile(mode="w+b", dir=input_stage) as process_log:
            self._raise_if_cancelled(job_id)
            process = subprocess.Popen(args, stdout=process_log, stderr=subprocess.STDOUT, env=env)
            with self.lock:
                self.processes[job_id] = process
                cancel_on_start = job_id in self.cancel_requested
            if cancel_on_start:
                try:
                    process.terminate()
                except OSError:
                    pass
            started = time.monotonic()
            last_update = -30
            last_space_check = -5
            observed_staged_bytes = 0
            try:
                while process.poll() is None:
                    if self._is_cancel_requested(job_id):
                        try:
                            process.terminate()
                        except OSError:
                            pass
                        try:
                            process.wait(timeout=10)
                        except subprocess.TimeoutExpired:
                            process.kill()
                            process.wait()
                        raise JobCancelled()
                    elapsed = int(time.monotonic() - started)
                    if elapsed - last_space_check >= 5:
                        staged_bytes = self._directory_size(Path(temporary_output))
                        growth = max(0, staged_bytes - observed_staged_bytes)
                        if growth:
                            with self.lock:
                                self.disk_reserved = max(0, self.disk_reserved - growth)
                                disk_reservation = max(0, disk_reservation - growth)
                        observed_staged_bytes = max(observed_staged_bytes, staged_bytes)
                        last_space_check = elapsed
                    if elapsed - last_update >= 30:
                        self._update(
                            job_id,
                            message=f"Running {model_file} on {device}. Elapsed {elapsed // 60}m {elapsed % 60:02d}s.",
                        )
                        last_update = elapsed
                    try:
                        process.wait(timeout=1)
                    except subprocess.TimeoutExpired:
                        continue
            finally:
                with self.lock:
                    if self.processes.get(job_id) is process:
                        self.processes.pop(job_id, None)
            self._raise_if_cancelled(job_id)
            if process.returncode:
                detail = self._process_log_tail(process_log) or "Audio separation failed."
                if process.returncode in (-9, 137):
                    detail = (
                        "Process was terminated by the server (Out of Memory / OOM killer). "
                        "Lower 'Maximum AI jobs running' in Settings or increase server RAM. "
                        f"Last log: {detail[-600:]}"
                    )
                return False, detail[-2500:], disk_reservation
        return True, "", disk_reservation

    def _run_job(self, job_id):
        with self.lock:
            job = self.jobs[job_id]
        root = file_manager.WORKSPACE_DIR / job["folder_name"]
        moved_outputs = []
        disk_reservation = 0
        try:
            source = file_manager.safe_path({"folder_name": job["folder_name"]}, job["input"])
            workstation = file_manager.safe_path({"folder_name": job["folder_name"]}, "workstation")
            self._raise_if_cancelled(job_id)
            executable = shutil.which("audio-separator")
            if not executable:
                raise RuntimeError("audio-separator is not installed on this server.")
            if not source.is_file() or source.suffix.lower() not in file_manager.AUDIO_EXTENSIONS:
                raise RuntimeError("The selected audio file no longer exists.")
            model_file = job["model"]
            model_path = settings.MODEL_DIR / model_file
            env = os.environ.copy()
            device = ai_runtime.snapshot().get("device", "CPU")
            limit = max(1, settings.get_config()["max_ai_running"])
            if device == "CPU":
                env["CUDA_VISIBLE_DEVICES"] = ""
                cpu_count = os.cpu_count() or 4
                per_job_threads = max(1, cpu_count // limit)
                for key in (
                    "OMP_NUM_THREADS",
                    "MKL_NUM_THREADS",
                    "OPENBLAS_NUM_THREADS",
                    "NUMEXPR_NUM_THREADS",
                    "VECLIB_MAXIMUM_THREADS",
                    "TORCH_NUM_THREADS",
                ):
                    env[key] = str(per_job_threads)
                env["OMP_WAIT_POLICY"] = "PASSIVE"
                env["OMP_PROC_BIND"] = "FALSE"
                env["MKL_DYNAMIC"] = "FALSE"
            env["PYTHONUNBUFFERED"] = "1"
            self._update(job_id, message=f"Preparing {model_file} on {device}. Large models can take longer.")
            staging_root = file_manager.WORKSPACE_DIR / ".d2nc-temp"
            staging_root.mkdir(parents=True, exist_ok=True)
            required_bytes = max(0, int(job.get("estimated_bytes", 0)))
            with self.lock:
                free_bytes = shutil.disk_usage(staging_root).free
                if free_bytes - self.disk_reserved < required_bytes:
                    raise RuntimeError(
                        "Not enough free space on the workspace disk for the estimated WAV stems. "
                        "Free server disk space and try again."
                    )
                self.disk_reserved += required_bytes
                disk_reservation = required_bytes
            with (
                tempfile.TemporaryDirectory(prefix=f"d2nc-input-{job_id[:8]}-", dir=staging_root) as input_stage,
                tempfile.TemporaryDirectory(prefix=f"d2nc-separation-{job_id[:8]}-", dir=staging_root) as temporary_output,
            ):
                env["TMPDIR"] = input_stage
                env["TMP"] = input_stage
                env["TEMP"] = input_stage
                profile = settings.get_model_properties()["models"][model_file]
                base_args = [
                    executable, "--model_filename", model_file, "--output_dir", temporary_output,
                    "--output_format", profile["output_format"],
                    "--model_file_dir", str(model_path.parent),
                    "--sample_rate", str(profile["sample_rate"]),
                    "--normalization", str(profile["normalization"]),
                ]
                if profile["invert_spect"]:
                    base_args.append("--invert_spect")
                if model_file == "htdemucs_6s.yaml":
                    base_args.extend(["--demucs_overlap", str(profile["demucs_overlap"]),
                                      "--demucs_shifts", str(profile["demucs_shifts"])])
                    if profile["demucs_segment_size"] != "Default":
                        base_args.extend(["--demucs_segment_size", profile["demucs_segment_size"]])
                else:
                    base_args.extend(["--mdxc_overlap", str(profile["mdxc_overlap"]),
                                      "--mdxc_batch_size", str(profile["mdxc_batch_size"])])
                    if profile["mdxc_override_model_segment_size"]:
                        base_args.extend(["--mdxc_segment_size", str(profile["mdxc_segment_size"]),
                                          "--mdxc_override_model_segment_size"])

                # Pre-decode compressed / container formats (e.g. WhatsApp .ogg Opus, .m4a, .aac)
                # into clean PCM WAV so libsndfile never fails with "file is malformed".
                input_audio = source
                already_transcoded = False
                if source.suffix.lower() != ".wav" and shutil.which("ffmpeg"):
                    self._update(job_id, message=f"Converting {source.name} to clean WAV before {model_file}…")
                    clean_wav, ff_err = self._transcode_to_wav(source, input_stage, profile["sample_rate"], job_id)
                    if clean_wav is not None:
                        input_audio = clean_wav
                        already_transcoded = True
                    elif ff_err:
                        # Fall back to original source if ffmpeg had an unexpected error;
                        # if audio-separator also fails we will report the root cause.
                        pass

                ok, detail, disk_reservation = self._run_separator_subprocess(
                    [*base_args, str(input_audio)], env, input_stage, temporary_output,
                    job_id, model_file, device, disk_reservation,
                )
                if not ok and not already_transcoded and self._is_libsndfile_input_error(detail) and shutil.which("ffmpeg"):
                    self._update(job_id, message=f"Repairing audio container for {source.name} and retrying…")
                    clean_wav, _ff_err = self._transcode_to_wav(source, input_stage, profile["sample_rate"], job_id)
                    if clean_wav is not None:
                        ok, detail, disk_reservation = self._run_separator_subprocess(
                            [*base_args, str(clean_wav)], env, input_stage, temporary_output,
                            job_id, model_file, device, disk_reservation,
                        )
                if not ok:
                    raise RuntimeError(detail)

                generated = [path for path in Path(temporary_output).rglob("*") if path.is_file()]
                if not generated:
                    raise RuntimeError("The separator completed without producing output files.")
                output_paths = []
                reserved_names = set()
                for generated_file in generated:
                    self._raise_if_cancelled(job_id)
                    with self.lock:
                        target = self._output_target(workstation, generated_file.name, job_id, reserved_names)
                        shutil.move(str(generated_file), str(target))
                    moved_outputs.append(target)
                    output_paths.append(target.relative_to(root).as_posix())
                self._raise_if_cancelled(job_id)
                for target in moved_outputs:
                    self._raise_if_cancelled(job_id)
                    file_manager.record_upload({"folder_name": job["folder_name"]}, target)
            with self.lock:
                if job_id in self.cancel_requested:
                    completed = False
                else:
                    self.jobs[job_id].update(status="complete", message="Audio separation complete.",
                                             output_paths=output_paths)
                    snapshot = dict(self.jobs[job_id])
                    completed = True
            if not completed:
                raise JobCancelled()
            self.on_update(snapshot)
        except JobCancelled:
            self._cleanup_outputs(job, moved_outputs)
            self._update(job_id, status="cancelled", message="Separation cancelled.", error=None)
        except Exception as exc:
            if self._is_cancel_requested(job_id):
                self._cleanup_outputs(job, moved_outputs)
                self._update(job_id, status="cancelled", message="Separation cancelled.", error=None)
            else:
                detail = str(exc)
                no_space = (isinstance(exc, OSError) and exc.errno == errno.ENOSPC) or any(
                    marker in detail.casefold() for marker in ("no space left on device", "errno 28")
                )
                if no_space:
                    detail = "The workspace disk ran out of space while writing audio stems. Free server disk space and try again."
                self._update(job_id, status="failed", message="Audio separation failed.", error=detail)
        finally:
            with self.lock:
                self.processes.pop(job_id, None)
                self.cancel_requested.discard(job_id)
                self.running = max(0, self.running - 1)
                folder = job["folder_name"]
                self.reserved[folder] = max(0, self.reserved.get(folder, 0) - job.get("estimated_bytes", 0))
                self.disk_reserved = max(0, self.disk_reserved - disk_reservation)
                self.lock.notify_all()
                pending = [dict(self.jobs[item]) for item in self.pending]
            for queued in pending:
                self.on_update(queued)

    @staticmethod
    def _cleanup_outputs(job, paths):
        user = {"folder_name": job["folder_name"]}
        for path in paths:
            try:
                path.unlink(missing_ok=True)
                file_manager.remove_metadata(user, path)
            except OSError:
                continue

    def _is_cancel_requested(self, job_id):
        with self.lock:
            return job_id in self.cancel_requested

    def _raise_if_cancelled(self, job_id):
        if self._is_cancel_requested(job_id):
            raise JobCancelled()

    @staticmethod
    def _process_log_tail(log_file, limit=2500):
        log_file.flush()
        log_file.seek(0, os.SEEK_END)
        length = log_file.tell()
        log_file.seek(max(0, length - limit * 2))
        return log_file.read().decode("utf-8", errors="replace")[-limit:].strip()

    @staticmethod
    def _directory_size(folder):
        total = 0
        try:
            for path in folder.rglob("*"):
                if path.is_file():
                    try:
                        total += path.stat().st_size
                    except OSError:
                        continue
        except OSError:
            pass
        return total

    @staticmethod
    def _output_target(workstation, filename, job_id, reserved_names):
        target = workstation / filename
        key = target.name.casefold()
        if key not in reserved_names and not target.exists():
            reserved_names.add(key)
            return target
        original = Path(filename)
        stem, suffix = original.stem, original.suffix
        candidate = workstation / f"{stem}_{job_id[:8]}{suffix}"
        index = 2
        while candidate.name.casefold() in reserved_names or candidate.exists():
            candidate = workstation / f"{stem}_{job_id[:8]}_{index}{suffix}"
            index += 1
        reserved_names.add(candidate.name.casefold())
        return candidate

    def _update(self, job_id, **values):
        with self.lock:
            job = self.jobs[job_id]
            if job.get("status") == "cancelling" and "status" not in values:
                return
            job.update(values)
            snapshot = dict(job)
        self.on_update(snapshot)

    def cancel(self, job_id, email):
        process = None
        queued_updates = []
        with self.lock:
            job = self.jobs.get(job_id)
            if not job or job["email"].casefold() != email.casefold():
                return None

            if job["status"] == "queued":
                self.pending.remove(job_id)
                job.update(status="cancelled", message="Cancelled before processing.", error=None)
                folder = job["folder_name"]
                self.reserved[folder] = max(0, self.reserved.get(folder, 0) - job.get("estimated_bytes", 0))
                snapshot = dict(job)
                queued_updates = [dict(self.jobs[item]) for item in self.pending]
                self.lock.notify_all()
            elif job["status"] == "running":
                self.cancel_requested.add(job_id)
                job.update(status="cancelling", message="Cancelling separation...", error=None)
                snapshot = dict(job)
                process = self.processes.get(job_id)
            else:
                return dict(job)

        self.on_update(snapshot)
        for queued in queued_updates:
            self.on_update(queued)
        if process:
            try:
                process.terminate()
            except OSError:
                pass
        return snapshot

    def list_for(self, email):
        with self.lock:
            return [dict(job) for job in self.jobs.values() if job["email"].casefold() == email.casefold()]

    def queue_position(self, job_id):
        with self.lock:
            if job_id not in self.pending:
                return 0
            raw_position = list(self.pending).index(job_id) + 1
            available = max(0, settings.get_config()["max_ai_running"] - self.running)
            return max(0, raw_position - available)

    def queue_count_for(self, email):
        with self.lock:
            available = max(0, settings.get_config()["max_ai_running"] - self.running)
            waiting = list(self.pending)[available:]
            return sum(self.jobs[job_id]["email"].casefold() == email.casefold() for job_id in waiting)

    def reserved_bytes(self, folder_name):
        with self.lock:
            return self.reserved.get(folder_name, 0)

    def has_active_jobs(self, email):
        with self.lock:
            return any(job["email"].casefold() == email.casefold() and job["status"] in {"queued", "running", "cancelling"}
                       for job in self.jobs.values())


file_worker = WorkerManager()
