const $ = (selector) => document.querySelector(selector);
const fileInput = $("#audio-files");
const uploadMessage = $("#upload-message");
const uploadStaging = $("#upload-staging-list");
const uploadQueueList = $("#upload-queue-list");
const jobMessage = $("#job-message");
const fileChoices = $("#file-choices");
const jobsList = $("#jobs-list");
const uploadStore = window.D2NCUploadStore;
const uploadChannel = "BroadcastChannel" in window ? new BroadcastChannel("d2nc-audio-uploads") : null;
let catalog = [];
const jobs = new Map();
const chosenFiles = new Map();
const pickerSelection = new Map();
const hiddenFilePaths = new Set();
let pendingUploads = [];
let signedInEmail = "";
let pickerPath = "";
let dismissedJobs = new Set();
let dismissedJobsStorageKey = "";

const fmtBytes = (n) => {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${(n / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
};

async function req(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function showMessage(element, text, isError = false) {
  element.textContent = text;
  element.classList.toggle("error", isError);
}

function updateStorage(storage) {
  const used = storage.used_bytes || 0;
  const capacity = storage.capacity_bytes || 0;
  $("#storage-label").textContent = storage.unlimited
    ? `${fmtBytes(used)} used`
    : `${fmtBytes(used)} / ${storage.capacity_gb} GB`;
  $("#storage-detail").textContent = storage.unlimited ? "Unlimited storage" : "Workspace storage capacity";
  $("#storage-meter").style.width = storage.unlimited ? "0%" : `${Math.min(100, used / Math.max(capacity, 1) * 100)}%`;
}

function loadDismissedJobs(email) {
  dismissedJobsStorageKey = `d2nc-dismissed-jobs:${email.toLowerCase()}`;
  try {
    const saved = JSON.parse(localStorage.getItem(dismissedJobsStorageKey) || "[]");
    dismissedJobs = new Set(Array.isArray(saved) ? saved : []);
  } catch {
    dismissedJobs = new Set();
  }
}

function dismissJob(jobId) {
  dismissedJobs.add(jobId);
  jobs.delete(jobId);
  try {
    localStorage.setItem(dismissedJobsStorageKey, JSON.stringify([...dismissedJobs]));
  } catch { /* the notification is still dismissed for this page session */ }
  renderJobs([...jobs.values()]);
}

function openUploadManager() {
  const manager = window.open("/upload-manager", "d2nc-upload-manager", "popup=yes,width=620,height=760,resizable=yes,scrollbars=yes");
  if (manager) manager.focus();
  return Boolean(manager);
}

function renderStagedUploads() {
  uploadStaging.replaceChildren();
  for (const [index, file] of pendingUploads.entries()) {
    const row = document.createElement("div");
    row.className = "file-choice upload-staged-row";
    const title = document.createElement("span");
    title.className = "file-title";
    const name = document.createElement("strong");
    name.textContent = file.name;
    const meta = document.createElement("small");
    meta.textContent = fmtBytes(file.size);
    title.append(name, meta);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button button-subtle";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${file.name} from upload selection`);
    remove.onclick = () => {
      pendingUploads = pendingUploads.filter((_item, current) => current !== index);
      renderStagedUploads();
    };
    row.append(title, remove);
    uploadStaging.append(row);
  }
  $("#upload-start").disabled = pendingUploads.length === 0;
}

async function renderUploadQueue() {
  if (!uploadStore) return;
  try {
    const items = (await uploadStore.all()).filter((item) => item.owner_email?.toLowerCase() === signedInEmail.toLowerCase());
    uploadQueueList.replaceChildren();
    const active = items.filter((item) => ["queued", "uploading"].includes(item.status));
    const current = active.find((item) => item.status === "uploading") || active[0];
    const wrap = $("#upload-progress-wrap");
    if (current) {
      wrap.hidden = false;
      $("#upload-progress-label").textContent = current.status === "uploading"
        ? `Uploading ${current.files[0]?.name || "files"} in the upload window...`
        : "Upload queued; starting the upload window...";
      $("#upload-progress-percent").textContent = current.status === "uploading" ? `${current.progress || 0}%` : "Queued";
      $("#upload-progress-bar").style.width = `${current.progress || 0}%`;
    } else {
      wrap.hidden = true;
    }
    for (const task of items.sort((a, b) => b.created_at.localeCompare(a.created_at))) {
      const row = document.createElement("div");
      row.className = "job-row upload-queue-row";
      const details = document.createElement("div");
      details.className = "job-meta";
      const title = document.createElement("strong");
      title.textContent = task.files.map((file) => file.name).join(", ");
      const status = document.createElement("small");
      status.className = "muted";
      status.textContent = task.status === "uploading" ? `Uploading | ${task.progress || 0}%` : (task.error || task.status);
      details.append(title, status);
      row.append(details);
      const badge = document.createElement("span");
      badge.className = `job-state ${task.status === "complete" ? "complete" : task.status === "failed" ? "failed" : ""}`;
      badge.textContent = task.status === "complete" ? "uploaded" : task.status;
      row.append(badge);
      if (["complete", "failed", "blocked"].includes(task.status)) {
        const dismiss = document.createElement("button");
        dismiss.type = "button";
        dismiss.className = "button button-subtle";
        dismiss.textContent = "Dismiss";
        dismiss.onclick = async () => {
          await uploadStore.remove(task.id);
          uploadChannel?.postMessage({ type: "upload-updated" });
          void renderUploadQueue();
        };
        row.append(dismiss);
      }
      uploadQueueList.append(row);
    }
  } catch (error) {
    showMessage(uploadMessage, `Could not read the upload queue: ${error.message}`, true);
  }
}

function updateAiStatus(state) {
  $("#ai-status").textContent = state?.error || state?.status || "AI runtime is not ready.";
  $("#start-jobs").disabled = !state?.models_ready;
}

function renderFiles() {
  fileChoices.replaceChildren();
  const audioFiles = [...chosenFiles.values()].filter((item) => item.type === "file" && item.audio);
  if (!audioFiles.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No audio files are selected. Use Browse files to choose audio from anywhere in your workspace.";
    fileChoices.append(empty);
    return;
  }
  for (const file of audioFiles) {
    const row = document.createElement("label");
    row.className = "file-choice";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.dataset.path = file.path;
    const title = document.createElement("span");
    title.className = "file-title";
    const name = document.createElement("strong");
    name.textContent = file.name;
    const meta = document.createElement("small");
    meta.textContent = `${fmtBytes(file.size)} | ${file.extension} | ${file.uploaded_at ? new Date(file.uploaded_at).toLocaleDateString() : "Audio file"}`;
    title.append(name, meta);
    const select = document.createElement("select");
    select.dataset.modelFor = file.path;
    for (const model of catalog) {
      select.add(new Option(`${model.name}${model.downloaded ? "" : " | preparing at startup"}`, model.file));
    }
    row.append(checkbox, title, select);
    fileChoices.append(row);
  }
}

function renderJobs(items) {
  items = items.filter((job) => !dismissedJobs.has(job.id));
  jobsList.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No jobs yet.";
    jobsList.append(empty);
    return;
  }
  for (const job of [...items].reverse()) {
    const row = document.createElement("article");
    row.className = "job-row";
    const meta = document.createElement("div");
    meta.className = "job-meta";
    const name = document.createElement("strong");
    name.textContent = job.input.split("/").pop();
    const detail = document.createElement("small");
    detail.className = "muted";
    const position = job.status === "queued" ? ` | Queue ${job.queue_position || "..."}` : "";
    detail.textContent = `${job.model}${position}${job.error ? ` | ${job.error}` : ""}`;
    meta.append(name, detail);
    const state = document.createElement("span");
    state.className = `job-state ${job.status}`;
    state.textContent = job.status;
    row.append(meta, state);
    if (["complete", "failed"].includes(job.status)) {
      const dismiss = document.createElement("button");
      dismiss.className = "button button-subtle";
      dismiss.type = "button";
      dismiss.textContent = "Dismiss";
      dismiss.onclick = () => dismissJob(job.id);
      row.append(dismiss);
    }
    jobsList.append(row);
  }
}

async function refresh() {
  const [data, files] = await Promise.all([req("/api/dashboard"), req("/api/files?path=uploads")]);
  $("#username").textContent = data.user.username;
  const accountChanged = signedInEmail.toLowerCase() !== data.user.email.toLowerCase();
  signedInEmail = data.user.email;
  if (accountChanged) {
    loadDismissedJobs(signedInEmail);
    hiddenFilePaths.clear();
    chosenFiles.clear();
    jobs.clear();
  }
  $("#monitor-link").classList.toggle("hidden", data.user.status !== "admin");
  updateStorage(data.storage);
  $("#active-users").textContent = `${data.active_users} active user${data.active_users === 1 ? "" : "s"}`;
  $("#active-card").textContent = data.active_users;
  $("#active-time").textContent = data.active_time;
  catalog = data.models;
  const globalModel = $("#global-model");
  globalModel.replaceChildren(...catalog.map((model) => new Option(model.name, model.file)));
  const existingFiles = [...chosenFiles].filter(([path]) => !hiddenFilePaths.has(path));
  chosenFiles.clear();
  for (const [path, file] of existingFiles) chosenFiles.set(path, file);
  for (const file of files.items) {
    if (!hiddenFilePaths.has(file.path)) chosenFiles.set(file.path, file);
  }
  renderFiles();
  for (const job of data.jobs) {
    if (!dismissedJobs.has(job.id)) jobs.set(job.id, job);
  }
  renderJobs([...jobs.values()]);
  updateAiStatus(data.ai_setup);
  await renderUploadQueue();
}

function drawPickerBreadcrumbs(path) {
  const crumbs = $("#picker-crumbs");
  crumbs.replaceChildren();
  const root = document.createElement("button");
  root.textContent = "Workspace";
  root.onclick = () => loadPicker("");
  crumbs.append(root);
  let accumulated = "";
  for (const part of path.split("/").filter(Boolean)) {
    crumbs.append(document.createTextNode(" / "));
    accumulated = accumulated ? `${accumulated}/${part}` : part;
    const target = accumulated;
    const button = document.createElement("button");
    button.textContent = part;
    button.onclick = () => loadPicker(target);
    crumbs.append(button);
  }
}

async function loadPicker(path) {
  const data = await req(`/api/files?path=${encodeURIComponent(path)}`);
  pickerPath = path;
  drawPickerBreadcrumbs(path);
  const root = $("#picker-list");
  root.replaceChildren();
  for (const item of data.items) {
    if (item.type === "file" && !item.audio) continue;
    const row = document.createElement("div");
    row.className = "picker-item";
    if (item.type === "folder") {
      const open = document.createElement("button");
      open.className = "text-button";
      open.textContent = `Open ${item.name}`;
      open.onclick = () => loadPicker(item.path);
      row.append(open);
    } else {
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = pickerSelection.has(item.path);
      check.onchange = () => {
        if (check.checked) pickerSelection.set(item.path, item);
        else pickerSelection.delete(item.path);
        $("#picker-count").textContent = `${pickerSelection.size} file(s) selected`;
      };
      const name = document.createElement("span");
      name.textContent = item.name;
      const size = document.createElement("small");
      size.textContent = fmtBytes(item.size);
      row.append(check, name, size);
      row.onclick = (event) => { if (event.target !== check) check.click(); };
    }
    root.append(row);
  }
  $("#picker-count").textContent = `${pickerSelection.size} file(s) selected`;
}

$("#choose-files").addEventListener("click", async () => {
  try {
    pickerSelection.clear();
    for (const [path, file] of chosenFiles) pickerSelection.set(path, file);
    await loadPicker("");
    $("#audio-picker").showModal();
  } catch (error) {
    showMessage(jobMessage, error.message, true);
  }
});
$("#close-picker").addEventListener("click", () => $("#audio-picker").close());
$("#add-picked-files").addEventListener("click", () => {
  chosenFiles.clear();
  for (const [path, file] of pickerSelection) {
    hiddenFilePaths.delete(path);
    chosenFiles.set(path, file);
  }
  renderFiles();
  $("#audio-picker").close();
});

fileInput.addEventListener("change", () => {
  if (fileInput.files.length) {
    pendingUploads.push(...fileInput.files);
    fileInput.value = "";
    showMessage(uploadMessage, `${pendingUploads.length} file(s) selected. Remove any file before uploading if needed.`);
    renderStagedUploads();
  }
});

$("#open-upload-manager").addEventListener("click", () => {
  if (!openUploadManager()) showMessage(uploadMessage, "Allow pop-ups for this site to open the upload manager.", true);
});

$("#upload-start").addEventListener("click", async () => {
  if (!pendingUploads.length) return;
  const managerOpened = openUploadManager();
  try {
    if (!uploadStore) throw new Error("This browser cannot save the upload queue. Use a recent version of Chrome, Edge, or Firefox.");
    if (!signedInEmail) signedInEmail = (await req("/api/me")).user.email;
    const files = pendingUploads.map((file) => ({ name: file.name, size: file.size }));
    const id = crypto.randomUUID?.().replaceAll("-", "")
      || `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.padEnd(32, "0").slice(0, 32);
    const task = {
      id,
      owner_email: signedInEmail,
      status: "queued",
      progress: 0,
      error: null,
      created_at: new Date().toISOString(),
      files: pendingUploads.map((file) => ({
        name: file.name, type: file.type, size: file.size, lastModified: file.lastModified, blob: file,
      })),
    };
    await uploadStore.put(task);
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    pendingUploads = [];
    renderStagedUploads();
    await renderUploadQueue();
    uploadChannel?.postMessage({ type: "upload-queued" });
    showMessage(uploadMessage, managerOpened
      ? `${files.length} file(s) queued. They will keep uploading in the separate upload window while you browse or refresh this page.`
      : `${files.length} file(s) are saved in the queue. Allow pop-ups, then click Open upload manager to start them.`);
    refresh().catch(() => {});
  } catch (error) {
    showMessage(uploadMessage, error.message, true);
  }
});

uploadChannel?.addEventListener("message", (event) => {
  void renderUploadQueue();
  if (event.data?.task?.status === "complete") refresh().catch(() => {});
});
window.addEventListener("storage", () => void renderUploadQueue());

$("#remove-selected-files").addEventListener("click", () => {
  const selected = [...fileChoices.querySelectorAll("input[type=checkbox]:checked")];
  if (!selected.length) return showMessage(jobMessage, "Select one or more files to remove from this list.", true);
  for (const checkbox of selected) {
    const path = checkbox.dataset.path;
    hiddenFilePaths.add(path);
    chosenFiles.delete(path);
  }
  renderFiles();
  showMessage(jobMessage, `${selected.length} file(s) removed from this list. The files remain in your workspace.`);
});
$("#apply-global-model").addEventListener("click", () => {
  for (const select of fileChoices.querySelectorAll("select[data-model-for]")) select.value = $("#global-model").value;
});
$("#start-jobs").addEventListener("click", async () => {
  const selected = [...fileChoices.querySelectorAll("input[type=checkbox]:checked")];
  if (!selected.length) return showMessage(jobMessage, "Select one or more audio files first.", true);
  const files = selected.map((checkbox) => ({
    path: checkbox.dataset.path,
    model: fileChoices.querySelector(`select[data-model-for="${CSS.escape(checkbox.dataset.path)}"]`).value,
  }));
  try {
    const result = await req("/api/separate", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ files }),
    });
    for (const job of result.jobs) jobs.set(job.id, job);
    renderJobs([...jobs.values()]);
    showMessage(jobMessage, `${result.jobs.length} job(s) added to the global queue.`);
  } catch (error) {
    showMessage(jobMessage, error.message, true);
  }
});

$("#logout").addEventListener("click", async () => {
  try { await req("/api/logout", { method: "POST" }); } finally { location.replace("/"); }
});

try {
  const socket = io({ transports: ["websocket"] });
  socket.on("connect", () => refresh().catch(() => {}));
  socket.on("presence:update", (data) => {
    $("#active-users").textContent = `${data.active_users} active user${data.active_users === 1 ? "" : "s"}`;
    $("#active-card").textContent = data.active_users;
  });
  socket.on("active-time:update", (data) => { $("#active-time").textContent = data.active_time; });
  socket.on("job:update", (job) => {
    if (!dismissedJobs.has(job.id)) jobs.set(job.id, job);
    renderJobs([...jobs.values()]);
    if (job.status === "complete") refresh().catch(() => {});
  });
  socket.on("ai:status", (state) => {
    updateAiStatus(state);
    if (state.models_ready) refresh().catch(() => {});
  });
} catch { /* the REST API remains usable when a browser blocks the websocket client */ }

refresh().catch((error) => showMessage(jobMessage, error.message, true));
(() => { const script = document.createElement("script"); script.src = "/public/navigation.js"; document.body.append(script); })();

