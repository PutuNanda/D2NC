const queueRoot = document.querySelector("#manager-queue");
const statusLine = document.querySelector("#manager-status");
const uploadStore = window.D2NCUploadStore;
const uploadChannel = "BroadcastChannel" in window ? new BroadcastChannel("d2nc-audio-uploads") : null;
let signedInEmail = "";
let isProcessing = false;
let retryTimer = null;

function announce(task) {
  const summary = { ...task, files: task.files.map(({ name, size }) => ({ name, size })) };
  uploadChannel?.postMessage({ type: "upload-updated", task: summary });
}

async function updateTask(task, values) {
  const updated = { ...task, ...values, updated_at: new Date().toISOString() };
  await uploadStore.put(updated);
  announce(updated);
  renderQueue();
  return updated;
}

function renderQueue() {
  if (!signedInEmail) return;
  uploadStore.all().then((items) => {
    queueRoot.replaceChildren();
    items = items.filter((item) => item.owner_email?.toLowerCase() === signedInEmail.toLowerCase());
    const sorted = items.sort((a, b) => a.created_at.localeCompare(b.created_at));
    if (!sorted.length) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "No uploads are queued.";
      queueRoot.append(empty);
      statusLine.textContent = "Select files on the Audio separation page to add an upload.";
      return;
    }
    const active = sorted.filter((item) => ["queued", "uploading"].includes(item.status)).length;
    statusLine.textContent = active ? `${active} upload batch(es) are queued or running.` : "All queued uploads are finished.";
    for (const task of sorted) {
      const card = document.createElement("article");
      card.className = "manager-upload";
      const heading = document.createElement("div");
      heading.className = "manager-upload-heading";
      const name = document.createElement("strong");
      name.className = "manager-upload-name";
      name.textContent = task.files.map((file) => file.name).join(", ");
      const state = document.createElement("span");
      state.className = "manager-upload-state";
      state.textContent = task.status === "complete" ? "complete" : task.status;
      heading.append(name, state);
      card.append(heading);
      const summary = document.createElement("small");
      summary.textContent = `${task.files.length} file(s) | ${task.status === "uploading" ? `${task.progress || 0}% uploaded` : task.status}`;
      card.append(summary);
      if (["queued", "uploading"].includes(task.status)) {
        const progress = document.createElement("progress");
        progress.className = "manager-upload-progress";
        progress.max = 100;
        progress.value = task.status === "uploading" ? task.progress || 0 : 0;
        card.append(progress);
      }
      if (task.error) {
        const error = document.createElement("p");
        error.className = "manager-upload-error";
        error.textContent = task.error;
        card.append(error);
      }
      const actions = document.createElement("div");
      actions.className = "manager-upload-actions";
      if (["complete", "failed", "blocked"].includes(task.status)) {
        const remove = document.createElement("button");
        remove.className = "button button-subtle";
        remove.type = "button";
        remove.textContent = "Dismiss";
        remove.onclick = async () => { await uploadStore.remove(task.id); announce({ ...task, status: "removed" }); renderQueue(); };
        actions.append(remove);
      }
      if (["failed", "blocked"].includes(task.status)) {
        const retry = document.createElement("button");
        retry.className = "button";
        retry.type = "button";
        retry.textContent = "Retry";
        retry.onclick = async () => {
          await updateTask(task, { status: "queued", progress: 0, error: null });
          void processQueue();
        };
        actions.append(retry);
      }
      if (actions.childElementCount) card.append(actions);
      queueRoot.append(card);
    }
  }).catch((error) => { statusLine.textContent = error.message; });
}

async function sendTask(task) {
  if (!signedInEmail) {
    await updateTask(task, { status: "blocked", error: "Sign in to the account that selected these files, then retry." });
    return "blocked";
  }
  if (task.owner_email.toLowerCase() !== signedInEmail.toLowerCase()) {
    await updateTask(task, { status: "blocked", error: "This upload belongs to a different signed-in account." });
    return "blocked";
  }
  await updateTask(task, { status: "uploading", progress: 0, error: null });
  return new Promise((resolve) => {
    const body = new FormData();
    body.append("upload_id", task.id);
    task.files.forEach((file, index) => {
      body.append("files", file.blob, file.name);
      body.append("upload_index", String(index));
    });
    const xhr = new XMLHttpRequest();
    let lastSavedProgress = task.progress || 0;
    xhr.open("POST", "/api/upload");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const progress = Math.min(99, Math.round(event.loaded / event.total * 100));
      if (progress >= lastSavedProgress + 5 || progress === 99) {
        task.progress = progress;
        lastSavedProgress = progress;
        uploadStore.put({ ...task, updated_at: new Date().toISOString() }).then(() => announce(task));
        renderQueue();
      }
    };
    xhr.onload = async () => {
      let result = {};
      try { result = JSON.parse(xhr.responseText); } catch { /* show the HTTP status below */ }
      if (xhr.status >= 200 && xhr.status < 300) {
        await updateTask(task, { status: "complete", progress: 100, error: null, result: result.files || [] });
        resolve("complete");
      } else if (xhr.status >= 500 || xhr.status === 0) {
        await updateTask(task, { status: "queued", error: result.error || `Server error ${xhr.status}; retrying shortly.` });
        resolve("retry");
      } else {
        await updateTask(task, { status: "failed", error: result.error || `Upload failed (${xhr.status}).` });
        resolve("failed");
      }
    };
    xhr.onerror = async () => {
      await updateTask(task, { status: "queued", error: "Connection interrupted; retrying shortly." });
      resolve("retry");
    };
    xhr.onabort = async () => {
      await updateTask(task, { status: "queued", error: "Upload window was interrupted; it can be resumed." });
      resolve("retry");
    };
    xhr.send(body);
  });
}

async function processQueue() {
  if (isProcessing || !signedInEmail) return;
  isProcessing = true;
  clearTimeout(retryTimer);
  try {
    let items = (await uploadStore.all()).filter((item) => item.owner_email?.toLowerCase() === signedInEmail.toLowerCase());
    for (const stale of items.filter((item) => item.status === "uploading")) {
      await updateTask(stale, { status: "queued", error: "Resuming an interrupted upload." });
    }
    while (true) {
      items = (await uploadStore.all()).filter((item) => item.owner_email?.toLowerCase() === signedInEmail.toLowerCase());
      const task = items.sort((a, b) => a.created_at.localeCompare(b.created_at)).find((item) => item.status === "queued");
      if (!task) break;
      const result = await sendTask(task);
      if (result === "retry") {
        retryTimer = setTimeout(() => void processQueue(), 5000);
        break;
      }
    }
  } catch (error) {
    statusLine.textContent = `Upload queue error: ${error.message}`;
  } finally {
    isProcessing = false;
    renderQueue();
  }
}

async function start() {
  try {
    const response = await fetch("/api/me", { credentials: "same-origin", cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Sign in to use the upload manager.");
    signedInEmail = data.user.email;
    const username = document.querySelector("#username");
    if (username) username.textContent = data.user.username;
    document.querySelector("#users-link")?.classList.toggle("hidden", !data.config);
    document.querySelector("#monitor-link")?.classList.toggle("hidden", !data.config);
    for (const task of (await uploadStore.all()).filter((item) => item.owner_email?.toLowerCase() === signedInEmail.toLowerCase())) {
      if (task.status === "blocked" && task.owner_email.toLowerCase() === signedInEmail.toLowerCase()) {
        await updateTask(task, { status: "queued", error: null });
      }
    }
    renderQueue();
    void processQueue();
  } catch (error) {
    statusLine.textContent = error.message;
  }
}

uploadChannel?.addEventListener("message", (event) => {
  if (event.data?.type === "upload-queued") void processQueue();
  renderQueue();
});
window.addEventListener("storage", renderQueue);
void start();
setInterval(() => { if (!isProcessing) void processQueue(); else renderQueue(); }, 2000);
