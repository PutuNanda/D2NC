"""Administrator user-management page and API routes."""

import math
import shutil

from flask import jsonify, redirect, request, send_from_directory
from werkzeug.security import generate_password_hash


def register_routes(app, services):
    """Register user-management routes with the app's account services."""
    require_user = services["require_user"]
    require_admin = services["require_admin"]
    current_user = services["current_user"]
    is_verified_admin = services["is_verified_admin"]
    public_user = services["public_user"]
    storage_info = services["storage_info"]
    load_users = services["load_users"]
    save_users = services["save_users"]
    new_user = services["new_user"]
    users_lock = services["users_lock"]
    temp_lock = services["temp_lock"]
    temp_uuid_path = services["temp_uuid_path"]
    read_json = services["read_json"]
    write_json = services["write_json"]
    file_worker = services["file_worker"]
    file_manager = services["file_manager"]
    active_lock = services["active_lock"]
    active_sockets = services["active_sockets"]
    socketio = services["socketio"]
    logger = services["logger"]
    public_dir = services["public_dir"]

    @app.get("/users")
    @require_user
    def users_page():
        if not is_verified_admin(current_user()):
            return redirect("/")
        return send_from_directory(public_dir, "users.html")

    @app.get("/api/admin/users")
    @require_admin
    def list_users():
        return jsonify(users=[{**public_user(user), "storage": storage_info(user)} for user in load_users()])

    @app.post("/api/admin/users")
    @require_admin
    def add_user():
        data = request.get_json(silent=True) or {}
        try:
            user = new_user(data.get("email", ""), data.get("username", ""), data.get("password", ""),
                            data.get("status", "user"), data.get("storage_capacity_gb"))
            return jsonify(user=public_user(user)), 201
        except (ValueError, TypeError) as exc:
            return jsonify(error=str(exc)), 400

    @app.patch("/api/admin/users/<path:email>")
    @require_admin
    def update_user(email):
        data = request.get_json(silent=True) or {}
        with users_lock:
            users = load_users()
            user = next((item for item in users if item["email"].casefold() == email.casefold()), None)
            if not user:
                return jsonify(error="User not found."), 404
            if "status" in data:
                if data["status"] not in {"admin", "user"}:
                    return jsonify(error="Status must be admin or user."), 400
                if user["status"] == "admin" and data["status"] == "user" and sum(
                    item["status"] == "admin" for item in users
                ) <= 1:
                    return jsonify(error="At least one administrator account must remain."), 409
                user["status"] = data["status"]
            if "storage_capacity_gb" in data:
                try:
                    capacity = float(data["storage_capacity_gb"])
                    if not math.isfinite(capacity) or capacity < 0:
                        raise ValueError
                    user["storage_capacity_gb"] = capacity
                except (ValueError, TypeError):
                    return jsonify(error="Storage capacity must be zero or greater."), 400
            if data.get("password"):
                if len(str(data["password"])) < 8:
                    return jsonify(error="Password must be at least 8 characters long."), 400
                user["password_hash"] = generate_password_hash(str(data["password"]))
            save_users(users)

        if "status" in data:
            with temp_lock:
                records = read_json(temp_uuid_path, {})
                for token in [key for key, value in records.items()
                              if value.get("email", "").casefold() == user["email"].casefold()]:
                    records.pop(token, None)
                write_json(temp_uuid_path, records)
        return jsonify(user=public_user(user), storage=storage_info(user))

    @app.delete("/api/admin/users/<path:email>")
    @require_admin
    def delete_user(email):
        with users_lock:
            users = load_users()
            target = next((user for user in users if user["email"].casefold() == email.casefold()), None)
            if not target:
                return jsonify(error="User not found."), 404
            if target["status"] == "admin" and sum(user["status"] == "admin" for user in users) <= 1:
                return jsonify(error="Create another administrator before deleting or demoting this account."), 409
            if file_worker.has_active_jobs(target["email"]):
                return jsonify(error="This account has queued or running separation jobs. Try deleting it after they finish."), 409
            save_users([user for user in users if user["email"].casefold() != email.casefold()])

        shutil.rmtree(file_manager.WORKSPACE_DIR / target["folder_name"], ignore_errors=True)
        shutil.rmtree(file_manager.PROFILE_DIR / target["folder_name"], ignore_errors=True)
        with temp_lock:
            records = read_json(temp_uuid_path, {})
            for token in [key for key, value in records.items()
                          if value.get("email", "").casefold() == target["email"].casefold()]:
                records.pop(token, None)
            write_json(temp_uuid_path, records)
        with active_lock:
            sessions = [sid for sid, item in active_sockets.items()
                        if item["email"] == target["email"].casefold()]
        for sid in sessions:
            try:
                socketio.server.disconnect(sid, namespace="/")
            except Exception:
                logger.info("Could not close deleted user's socket %s", sid)
        return jsonify(ok=True)
