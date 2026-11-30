"""Safe per-user file operations and metadata tracking."""

import json
import shutil
import threading
import zipfile
from datetime import datetime
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
WORKSPACE_DIR = BASE_DIR / "workspace"
PROFILE_DIR = BASE_DIR / "credentials" / "file_and_profile"
PUBLIC_PROJECT_DIRNAME = "Public Project"
AUDIO_EXTENSIONS = {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".aac", ".wma", ".aiff", ".alac"}
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
VIDEO_EXTENSIONS = {".mp4", ".webm", ".mov", ".m4v", ".ogv"}
METADATA_LOCK = threading.RLock()


def user_root(user):
    root = WORKSPACE_DIR / user["folder_name"]
    root.mkdir(parents=True, exist_ok=True)
    for name in ("uploads", "workstation", PUBLIC_PROJECT_DIRNAME):
        (root / name).mkdir(exist_ok=True)
    return root.resolve()


def public_project_root(user):
    root = user_root(user)
    pub = root / PUBLIC_PROJECT_DIRNAME
    pub.mkdir(exist_ok=True)
    return pub.resolve()


def safe_public_project_path(user, relative=""):
    pub_root = public_project_root(user)
    raw = str(relative or "").replace("\\", "/").lstrip("/")
    joined = pub_root / raw if raw else pub_root
    # Reject symlinks anywhere along the path before resolving
    check = pub_root
    for part in Path(raw).parts:
        if part in ("", "."):
            continue
        if part == "..":
            raise ValueError("That path is outside Public Project.")
        check = check / part
        if check.is_symlink():
            raise ValueError("Symbolic links are not accessible.")
    candidate = joined.resolve()
    try:
        candidate.relative_to(pub_root)
    except ValueError as exc:
        raise ValueError("That path is outside Public Project.") from exc
    if candidate.name == "profile.png":
        raise ValueError("Profile images are stored separately.")
    return candidate


def _preview_kind(ext):
    ext = (ext or "").lower()
    if ext in AUDIO_EXTENSIONS:
        return "audio"
    if ext in IMAGE_EXTENSIONS:
        return "image"
    if ext in VIDEO_EXTENSIONS:
        return "video"
    return ""


def list_public_project(user, relative=""):
    pub_root = public_project_root(user)
    folder = safe_public_project_path(user, relative)
    if not folder.exists() or not folder.is_dir():
        raise FileNotFoundError("Folder not found.")
    norm_rel = folder.relative_to(pub_root).as_posix()
    if norm_rel == ".":
        norm_rel = ""
    items = []
    for item in sorted(folder.iterdir(), key=lambda p: (not p.is_dir(), p.name.casefold())):
        if item.name == "profile.png" or item.is_symlink():
            continue
        try:
            stat = item.stat()
        except OSError:
            continue
        rel = item.relative_to(pub_root).as_posix()
        ext = item.suffix.lower() if item.is_file() else ""
        items.append({
            "name": item.name,
            "path": rel,
            "type": "folder" if item.is_dir() else "file",
            "size": _folder_size(item) if item.is_dir() else stat.st_size,
            "modified_at": datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(timespec="seconds"),
            "extension": ext,
            "preview_kind": _preview_kind(ext) if item.is_file() else "",
        })
    parent = Path(norm_rel).parent.as_posix() if norm_rel else ""
    if parent == ".":
        parent = ""
    return {"path": norm_rel, "parent": parent, "items": items}


def count_public_project_files(user):
    pub_root = public_project_root(user)
    count = 0
    pending = [pub_root]
    while pending:
        current = pending.pop()
        try:
            for child in current.iterdir():
                try:
                    if child.name == "profile.png" or child.is_symlink():
                        continue
                    if child.is_dir():
                        pending.append(child)
                    elif child.is_file():
                        count += 1
                except OSError:
                    continue
        except OSError:
            continue
    return count


def public_item_size(source_user, relative):
    pub_root = public_project_root(source_user)
    source = safe_public_project_path(source_user, relative)
    if source == pub_root:
        raise ValueError("Select a file or folder to copy.")
    if not source.exists():
        raise FileNotFoundError("The requested file or folder was not found.")
    if source.is_dir():
        return source, _folder_size(source)
    return source, source.stat().st_size


def _unique_destination(dest_dir, name, is_dir):
    candidate = dest_dir / name
    if not candidate.exists():
        return candidate
    if is_dir:
        stem, suffix = name, ""
    else:
        parsed = Path(name)
        stem, suffix = parsed.stem, parsed.suffix
    number = 2
    while True:
        candidate = dest_dir / f"{stem} ({number}){suffix}"
        if not candidate.exists():
            return candidate
        number += 1


def copy_public_item_to_workstation(source_user, viewer_user, relative):
    source, _size = public_item_size(source_user, relative)
    viewer_root = user_root(viewer_user)
    workstation_dir = safe_path(viewer_user, "workstation")
    workstation_dir.mkdir(exist_ok=True)
    target = _unique_destination(workstation_dir, source.name, source.is_dir())
    safe_path(viewer_user, target.relative_to(viewer_root).as_posix())

    if source.is_dir() and (target == source or source in target.parents):
        raise ValueError("A folder cannot be copied into itself.")

    copied_files = 0
    copied_bytes = 0

    if source.is_file():
        shutil.copy2(source, target)
        record_upload(viewer_user, target)
        copied_files = 1
        copied_bytes = target.stat().st_size
    else:
        target.mkdir(parents=True, exist_ok=False)
        pending = [(source, target)]
        while pending:
            src_dir, dst_dir = pending.pop()
            for child in sorted(src_dir.iterdir(), key=lambda p: p.name.casefold()):
                if child.name == "profile.png" or child.is_symlink():
                    continue
                dst_child = dst_dir / child.name
                if child.is_dir():
                    dst_child.mkdir(exist_ok=True)
                    pending.append((child, dst_child))
                elif child.is_file():
                    shutil.copy2(child, dst_child)
                    record_upload(viewer_user, dst_child)
                    copied_files += 1
                    copied_bytes += dst_child.stat().st_size

    return {
        "name": target.name,
        "type": "folder" if target.is_dir() else "file",
        "path": target.relative_to(viewer_root).as_posix(),
        "size": copied_bytes,
        "files_copied": copied_files,
    }


def metadata_path(user):
    folder = PROFILE_DIR / user["folder_name"]
    folder.mkdir(parents=True, exist_ok=True)
    return folder / "file_manager_metadata.json"


def profile_path(user):
    folder = PROFILE_DIR / user["folder_name"]
    folder.mkdir(parents=True, exist_ok=True)
    return folder / "profile.png"


def _read_metadata(user):
    path = metadata_path(user)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def _metadata_relocate(user, old_rel, new_rel, copy=False):
    with METADATA_LOCK:
        metadata = _read_metadata(user)
        updates = {}
        for key, value in list(metadata.items()):
            if key == old_rel or key.startswith(old_rel.rstrip("/") + "/"):
                suffix = key[len(old_rel):].lstrip("/")
                target = new_rel if not suffix else f"{new_rel.rstrip('/')}/{suffix}"
                updated = dict(value)
                path = user_root(user) / target
                if path.is_file():
                    updated.update(name=path.name, size=path.stat().st_size, extension=path.suffix.lower())
                updates[target] = updated
                if not copy:
                    metadata.pop(key, None)
        metadata.update(updates)
        metadata_path(user).write_text(json.dumps(metadata, indent=2), encoding="utf-8")


def _metadata_delete(user, relative):
    with METADATA_LOCK:
        metadata = _read_metadata(user)
        for key in list(metadata):
            if key == relative or key.startswith(relative.rstrip("/") + "/"):
                metadata.pop(key, None)
        metadata_path(user).write_text(json.dumps(metadata, indent=2), encoding="utf-8")


def record_upload(user, path, extra=None):
    with METADATA_LOCK:
        root = user_root(user)
        relative = path.resolve().relative_to(root).as_posix()
        metadata = _read_metadata(user)
        metadata[relative] = {
            "name": path.name,
            "size": path.stat().st_size,
            "extension": path.suffix.lower(),
            "uploaded_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            **(extra or {}),
        }
        metadata_path(user).write_text(json.dumps(metadata, indent=2), encoding="utf-8")


def remove_metadata(user, path):
    root = user_root(user)
    relative = path.resolve().relative_to(root).as_posix()
    _metadata_delete(user, relative)


def find_upload(user, upload_id, upload_index):
    with METADATA_LOCK:
        for relative, details in _read_metadata(user).items():
            if details.get("upload_id") != upload_id or details.get("upload_index") != upload_index:
                continue
            path = safe_path(user, relative)
            if path.is_file():
                return {"name": path.name, "path": path.relative_to(user_root(user)).as_posix()}
    return None


def safe_path(user, relative=""):
    root = user_root(user)
    raw = str(relative or "").replace("\\", "/")
    candidate = (root / raw).resolve()
    try:
        candidate.relative_to(root)
    except ValueError as exc:
        raise ValueError("That path is outside your workspace.") from exc
    if candidate.name == "profile.png":
        raise ValueError("Profile images are stored separately.")
    return candidate


def _folder_size(folder):
    if folder.is_symlink():
        return 0
    total = 0
    pending = [folder]
    while pending:
        current = pending.pop()
        try:
            children = current.iterdir()
            for child in children:
                try:
                    if child.name == "profile.png" or child.is_symlink():
                        continue
                    if child.is_dir():
                        pending.append(child)
                    elif child.is_file():
                        total += child.stat().st_size
                except OSError:
                    continue
        except OSError:
            continue
    return total


def list_directory(user, relative=""):
    folder = safe_path(user, relative)
    if not folder.exists() or not folder.is_dir():
        raise FileNotFoundError("Folder not found.")
    root = user_root(user)
    metadata = _read_metadata(user)
    items = []
    for item in sorted(folder.iterdir(), key=lambda p: (not p.is_dir(), p.name.casefold())):
        if item.name == "profile.png":
            continue
        rel = item.relative_to(root).as_posix()
        stat = item.stat()
        items.append({
            "name": item.name,
            "path": rel,
            "type": "folder" if item.is_dir() else "file",
            "size": _folder_size(item) if item.is_dir() else stat.st_size,
            "modified_at": datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(timespec="seconds"),
            "uploaded_at": metadata.get(rel, {}).get("uploaded_at"),
            "extension": item.suffix.lower() if item.is_file() else "",
            "audio": item.suffix.lower() in {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".aac", ".wma", ".aiff", ".alac"},
        })
    parent = Path(relative).parent.as_posix() if relative else ""
    if parent == ".":
        parent = ""
    return {"path": str(relative or ""), "parent": parent, "items": items}


def usage_bytes(user):
    total = 0
    for path in user_root(user).rglob("*"):
        if path.is_file() and path.name != "profile.png":
            try:
                total += path.stat().st_size
            except OSError:
                pass
    return total


def perform(user, action, data):
    root = user_root(user)
    source = safe_path(user, data.get("path", ""))
    if action == "mkdir":
        name = str(data.get("name", "")).strip()
        if not name or name in {".", ".."} or "/" in name or "\\" in name:
            raise ValueError("Enter a valid folder name.")
        target = safe_path(user, str(Path(data.get("path", "")) / name))
        target.mkdir()
        return {"path": target.relative_to(root).as_posix()}
    if action == "rename":
        name = str(data.get("name", "")).strip()
        if not name or name in {".", ".."} or "/" in name or "\\" in name:
            raise ValueError("Enter a valid name.")
        target = source.with_name(name)
        safe_path(user, target.relative_to(root).as_posix())
        if target.exists():
            raise FileExistsError("An item with that name already exists.")
        old_rel = source.relative_to(root).as_posix()
        source.rename(target)
        _metadata_relocate(user, old_rel, target.relative_to(root).as_posix())
        return {"path": target.relative_to(root).as_posix()}
    if action == "delete":
        if source == root:
            raise ValueError("The workspace root cannot be deleted.")
        relative = source.relative_to(root).as_posix()
        if source.is_dir():
            shutil.rmtree(source)
        else:
            source.unlink()
        _metadata_delete(user, relative)
        return {"deleted": True}
    if action == "move":
        paths = list(dict.fromkeys(data.get("paths") or [data.get("path", "")]))
        sources = [safe_path(user, relative) for relative in paths]
        if not sources or any(not path.exists() or path == root for path in sources):
            raise FileNotFoundError("A selected item no longer exists.")
        destination = safe_path(user, data.get("destination", ""))
        if not destination.is_dir():
            raise ValueError("Choose an existing destination folder.")
        plans = []
        target_paths = set()
        for path in sources:
            if path.is_dir() and (destination == path or path in destination.parents):
                raise ValueError("A folder cannot be moved into itself.")
            target = destination / path.name
            safe_path(user, target.relative_to(root).as_posix())
            if path.parent == destination:
                plans.append((path, path, path.relative_to(root).as_posix()))
                continue
            target_relative = target.relative_to(root).as_posix()
            if target.exists() or target_relative in target_paths:
                raise FileExistsError(f"{target.name} already exists in the destination.")
            target_paths.add(target_relative)
            plans.append((path, target, path.relative_to(root).as_posix()))
        moved_paths = []
        for path, target, old_relative in plans:
            if path != target:
                shutil.move(str(path), str(target))
                _metadata_relocate(user, old_relative, target.relative_to(root).as_posix())
            moved_paths.append(target.relative_to(root).as_posix())
        return {"paths": moved_paths}
    if action == "zip":
        paths = list(dict.fromkeys(data.get("paths") or [data.get("path", "")]))
        selected = [safe_path(user, p) for p in paths]
        if not selected or any(not p.exists() for p in selected):
            raise FileNotFoundError("A selected item no longer exists.")
        destination = safe_path(user, data.get("destination", ""))
        if not destination.is_dir():
            raise ValueError("Choose an existing destination folder.")
        name = str(data.get("name", "archive.zip")).strip() or "archive.zip"
        if not name.lower().endswith(".zip"):
            name += ".zip"
        archive = safe_path(user, str(Path(data.get("destination", "")) / name))
        if archive.exists():
            raise FileExistsError("An archive with that name already exists.")
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zf:
            added = set()
            for item in selected:
                if item.is_file():
                    relative = item.relative_to(root).as_posix()
                    if relative not in added and item.resolve() != archive.resolve():
                        zf.write(item, relative)
                        added.add(relative)
                    continue
                if not item.is_dir() or item.is_symlink():
                    continue
                item_relative = item.relative_to(root).as_posix()
                directory_entry = f"{item_relative.rstrip('/')}/"
                if directory_entry not in added:
                    zf.write(item, directory_entry)
                    added.add(directory_entry)
                pending = [item]
                while pending:
                    current = pending.pop()
                    try:
                        children = sorted(current.iterdir(), key=lambda child: child.name.casefold())
                    except OSError:
                        continue
                    for child in children:
                        if child.name == "profile.png" or child.is_symlink():
                            continue
                        relative = child.relative_to(root).as_posix()
                        if child.is_dir():
                            directory_entry = f"{relative.rstrip('/')}/"
                            if directory_entry not in added:
                                zf.write(child, directory_entry)
                                added.add(directory_entry)
                            pending.append(child)
                        elif child.is_file() and child.resolve() != archive.resolve() and relative not in added:
                            zf.write(child, relative)
                            added.add(relative)
        return {"path": archive.relative_to(root).as_posix()}
    if action == "unzip":
        if not source.is_file() or source.suffix.lower() != ".zip":
            raise ValueError("Choose a ZIP archive to extract.")
        destination = safe_path(user, data.get("destination", str(Path(data.get("path", "")).parent)))
        with zipfile.ZipFile(source) as zf:
            for member in zf.infolist():
                target = (destination / member.filename).resolve()
                try:
                    target.relative_to(root)
                except ValueError as exc:
                    raise ValueError("The archive contains an unsafe path.") from exc
            zf.extractall(destination)
        for extracted in destination.rglob("*"):
            if extracted.is_file():
                record_upload(user, extracted)
        return {"path": destination.relative_to(root).as_posix()}
    if action == "copy":
        session_data = []
        paths = data.get("paths") or [data.get("path", "")]
        for relative in paths:
            path = safe_path(user, relative)
            if not path.exists() or path == root:
                raise FileNotFoundError("A selected item no longer exists.")
            session_data.append(path.relative_to(root).as_posix())
        return {"clipboard": list(dict.fromkeys(session_data))}
    if action == "paste":
        destination = safe_path(user, data.get("destination", ""))
        results = []
        for relative in data.get("clipboard", []):
            source_path = safe_path(user, relative)
            target = destination / source_path.name
            safe_path(user, target.relative_to(root).as_posix())
            if source_path.is_dir() and (target == source_path or source_path in target.parents):
                raise ValueError("A folder cannot be copied into itself.")
            if target.exists():
                raise FileExistsError(f"{target.name} already exists in the destination.")
            if source_path.is_dir():
                shutil.copytree(source_path, target)
            else:
                shutil.copy2(source_path, target)
            _metadata_relocate(user, source_path.relative_to(root).as_posix(), target.relative_to(root).as_posix(), copy=True)
            results.append(target.relative_to(root).as_posix())
        return {"paths": results}
    raise ValueError("Unknown file manager action.")
