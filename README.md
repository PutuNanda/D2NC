# D2NC Studios

D2NC Studios is a private audio separation workspace built with Flask and Socket.IO. Each account has a server-side workspace, storage quota, upload area, and separation results folder.

## Run locally

1. Install Python 3.10 or newer.
2. Install the web application dependencies with `python -m pip install -r requirements.txt`.
3. Start the server with `python app.py` and open `http://localhost:5000`.
4. On the first visit, create the administrator account. Later visits show the sign-in form.

The first server start installs the audio-separator runtime in the background. It chooses the CPU or GPU package from the `COMPUTE_DEVICE` setting. The three separation models are downloaded by audio-separator when they are first used. GPU installs require a compatible NVIDIA driver and CUDA environment; Auto falls back to CPU if a CUDA device is not detected.

When serving the app through HTTPS, set the process environment variable `SESSION_COOKIE_SECURE=1` so browsers only send the login cookie over HTTPS.

## Data layout

- `workspace/<user-id>/uploads` stores audio uploaded by that account.
- `workspace/<user-id>/workstation` stores separation outputs and other files managed by the user.
- `credentials/main_users.json` stores the encrypted account database. Passwords are stored as password hashes inside that encrypted database.
- `credentials/.env` stores the encryption key, Flask session key, and private server settings. Keep a protected backup of this file; the account database cannot be decrypted without its encryption key.
- `credentials/file_and_profile/<user-id>` stores profile pictures and file metadata outside the quota calculation.

The user database is encrypted with Fernet. The `status` field remains `admin` or `user` so authorization checks can be made; the encrypted database protects that field at rest.

## Administrator settings

The administrator can set default storage for new accounts, each user's capacity, the output safety margin, the global concurrent AI job limit, and the compute device (`Auto`, `CPU`, or `GPU`). A capacity of `0` means unlimited. Changes to the compute device are applied after restarting the server. Storage quota values are configured in GB and calculated using binary gigabytes in the application.

File uploads accept WAV, MP3, M4A, FLAC, OGG, AAC, WMA, AIFF, and ALAC filename extensions, then check the uploaded audio signature on the server. Separation output estimates use six times the source size for htdemucs_6s and two times for the other configured models.

## Realtime features

Socket.IO pushes queue updates and active-user counts. System monitoring streams CPU, RAM, GPU, VRAM, disk, and network readings while an administrator has the monitoring page open. The browser loads the Socket.IO client from `cdn.socket.io`.
