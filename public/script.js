const $ = (selector) => document.querySelector(selector);
const fileInput = $("#audio-files");
const uploadMessage = $("#upload-message");
const uploadStaging = $("#upload-staging-list");
const jobMessage = $("#job-message");
const fileChoices = $("#file-choices");
const jobsList = $("#jobs-list");
const bulkModelBar = $("#bulk-model-bar");
const selectAllFiles = $("#select-all-files");
const bulkModelSelect = $("#bulk-model-select");
const applyModelAllBtn = $("#apply-model-all");
let catalog = [];
const jobs = new Map();
const chosenFiles = new Map();
const chosenModels = new Map();
const chosenChecked = new Map();
const pickerSelection = new Map();
let pickerItemsInFolder = [];
let bulkModelFile = "";
let pendingUploads = [];
let signedInEmail = "";
let pickerPath = "";
let dismissedJobs = new Set();
let dismissedJobsStorageKey = "";
let uploadInProgress = false;
let activeUploadId = null;
let uploadHideTimer = null;
let renderJobsFrame = null;
let refreshDebounceTimer = null;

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
    remove.disabled = uploadInProgress;
    remove.setAttribute("aria-label", `Remove ${file.name} from upload selection`);
    remove.onclick = () => {
      pendingUploads = pendingUploads.filter((_item, current) => current !== index);
      activeUploadId = null;
      renderStagedUploads();
    };
    row.append(title, remove);
    uploadStaging.append(row);
  }
  $("#upload-start").disabled = pendingUploads.length === 0 || uploadInProgress;
  fileInput.disabled = uploadInProgress;
}

function createUploadId() {
  return crypto.randomUUID?.().replaceAll("-", "")
    || `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.padEnd(32, "0").slice(0, 32);
}

function uploadFiles(files, uploadId) {
  return new Promise((resolve, reject) => {
    const body = new FormData();
    body.append("upload_id", uploadId);
    files.forEach((file, index) => {
      body.append("files", file, file.name);
      body.append("upload_index", String(index));
    });

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/upload");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.min(99, Math.round(event.loaded / event.total * 100));
      $("#upload-progress-label").textContent = files.length === 1
        ? `Uploading ${files[0].name}`
        : `Uploading ${files.length} audio files`;
      $("#upload-progress-percent").textContent = `${percent}%`;
      $("#upload-progress-bar").style.width = `${percent}%`;
    };
    xhr.onload = () => {
      let result = {};
      try { result = JSON.parse(xhr.responseText); } catch { /* show the HTTP status below */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(result);
      else reject(new Error(result.error || `Upload failed (${xhr.status}).`));
    };
    xhr.onerror = () => reject(new Error("Connection interrupted. Your files are still selected; retry the upload when the connection returns."));
    xhr.onabort = () => reject(new Error("Upload was interrupted. Your files are still selected; retry to resume it."));
    xhr.send(body);
  });
}

async function startUpload() {
  if (uploadInProgress || !pendingUploads.length) return;
  clearTimeout(uploadHideTimer);
  uploadInProgress = true;
  renderStagedUploads();
  const files = [...pendingUploads];
  const progressWrap = $("#upload-progress-wrap");
  progressWrap.hidden = false;
  $("#upload-progress-label").textContent = "Checking storage...";
  $("#upload-progress-percent").textContent = "0%";
  $("#upload-progress-bar").style.width = "0%";
  try {
    const check = await req("/api/storage/check-upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ files: files.map((file) => ({ name: file.name, size: file.size })) }),
    });
    activeUploadId ||= createUploadId();
    const result = await uploadFiles(files, activeUploadId);
    pendingUploads = [];
    activeUploadId = null;
    renderStagedUploads();
    updateStorage(result.storage || check.storage);
    $("#upload-progress-label").textContent = `${result.files?.length || files.length} file(s) uploaded`;
    $("#upload-progress-percent").textContent = "100%";
    $("#upload-progress-bar").style.width = "100%";
    showMessage(uploadMessage, `${result.files?.length || files.length} file(s) uploaded to Uploads. Use Browse files to add them to Separation.`);
    refresh().catch(() => {});
    uploadHideTimer = setTimeout(() => { progressWrap.hidden = true; }, 2500);
  } catch (error) {
    showMessage(uploadMessage, error.message, true);
    progressWrap.hidden = true;
  } finally {
    uploadInProgress = false;
    renderStagedUploads();
  }
}

function updateAiStatus(state) {
  const status = $("#ai-status");
  const ready = Boolean(state?.models_ready);
  status.textContent = ready
    ? ""
    : state?.error
      ? "AI runtime setup failed. Check the server console for details."
      : state?.status || "AI runtime is not ready.";
  status.title = state?.error || "";
  status.hidden = ready;
  $("#start-jobs").disabled = !state?.models_ready;
}

function getModelDisplayName(modelFile) {
  const found = catalog.find((m) => m.file === modelFile);
  return found ? found.name : (modelFile || "model");
}

function updateSelectAllCheckbox(audioFiles) {
  if (!selectAllFiles) return;
  if (!audioFiles.length) {
    selectAllFiles.checked = false;
    selectAllFiles.indeterminate = false;
    return;
  }
  const checkedCount = audioFiles.filter((file) => chosenChecked.get(file.path) !== false).length;
  selectAllFiles.checked = checkedCount === audioFiles.length;
  selectAllFiles.indeterminate = checkedCount > 0 && checkedCount < audioFiles.length;
}

function syncBulkModelControls(audioFiles) {
  if (!bulkModelBar) return;
  const showBulk = audioFiles.length > 1;
  bulkModelBar.classList.toggle("hidden", !showBulk);
  if (!showBulk) return;

  if (!bulkModelFile || !catalog.some((m) => m.file === bulkModelFile)) {
    const firstFile = audioFiles[0];
    bulkModelFile = (firstFile && chosenModels.get(firstFile.path)) || catalog[0]?.file || "";
  }

  bulkModelSelect.replaceChildren();
  for (const model of catalog) {
    bulkModelSelect.add(new Option(`${model.name}${model.downloaded ? "" : " | preparing at startup"}`, model.file));
  }
  if (bulkModelFile) bulkModelSelect.value = bulkModelFile;

  const modelName = getModelDisplayName(bulkModelSelect.value || bulkModelFile);
  applyModelAllBtn.textContent = `Apply ${modelName} to all audio`;
  updateSelectAllCheckbox(audioFiles);
}

function applyModelToAllAudio(modelFile, announce = true) {
  if (!modelFile) return;
  bulkModelFile = modelFile;
  const audioFiles = [...chosenFiles.values()].filter((item) => item.type === "file" && item.audio);
  for (const file of audioFiles) {
    chosenModels.set(file.path, modelFile);
    const select = fileChoices.querySelector(`select[data-model-for="${CSS.escape(file.path)}"]`);
    if (select) select.value = modelFile;
  }
  if (bulkModelSelect) bulkModelSelect.value = modelFile;
  const modelName = getModelDisplayName(modelFile);
  if (applyModelAllBtn) applyModelAllBtn.textContent = `Apply ${modelName} to all audio`;
  if (announce && audioFiles.length > 1) {
    showMessage(jobMessage, `Applied ${modelName} to all ${audioFiles.length} audio files.`);
  }
}

function renderFiles() {
  fileChoices.replaceChildren();
  const audioFiles = [...chosenFiles.values()].filter((item) => item.type === "file" && item.audio);
  syncBulkModelControls(audioFiles);
  if (!audioFiles.length) {
    const empty = document.createElement("p");
    empty.className = "file-choice-empty";
    empty.textContent = "No files added. Use Browse files to choose audio from your workspace.";
    fileChoices.append(empty);
    return;
  }
  const defaultModel = bulkModelFile || catalog[0]?.file || "";
  for (const file of audioFiles) {
    if (!chosenChecked.has(file.path)) chosenChecked.set(file.path, true);
    const savedModel = chosenModels.get(file.path);
    const selectedModel = catalog.some((m) => m.file === savedModel) ? savedModel : defaultModel;
    if (selectedModel) chosenModels.set(file.path, selectedModel);

    const row = document.createElement("label");
    row.className = "file-choice";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.dataset.path = file.path;
    checkbox.checked = chosenChecked.get(file.path) !== false;
    checkbox.addEventListener("change", () => {
      chosenChecked.set(file.path, checkbox.checked);
      updateSelectAllCheckbox(audioFiles);
    });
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
    if (selectedModel) select.value = selectedModel;
    select.addEventListener("change", () => {
      chosenModels.set(file.path, select.value);
      bulkModelFile = select.value;
      if (audioFiles.length > 1) {
        bulkModelSelect.value = select.value;
        applyModelAllBtn.textContent = `Apply ${getModelDisplayName(select.value)} to all audio`;
      }
    });
    row.append(checkbox, title, select);
    fileChoices.append(row);
  }
  updateSelectAllCheckbox(audioFiles);
}

function scheduleRenderJobs() {
  if (renderJobsFrame !== null) return;
  renderJobsFrame = requestAnimationFrame(() => {
    renderJobsFrame = null;
    renderJobs([...jobs.values()]);
  });
}

function scheduleRefresh() {
  clearTimeout(refreshDebounceTimer);
  refreshDebounceTimer = setTimeout(() => {
    refresh().catch(() => {});
  }, 500);
}

function renderJobs(items) {
  const queueCount = items.filter((job) => job.status === "queued" && (job.queue_position || 0) > 0).length;
  $("#queue-count").textContent = queueCount;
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
    const position = job.status === "queued"
      ? job.queue_position ? `Queue ${job.queue_position}` : "Starting when capacity is available"
      : "";
    detail.textContent = [job.model, position, job.message, job.error].filter(Boolean).join(" | ");
    meta.append(name, detail);
    const state = document.createElement("span");
    state.className = `job-state ${job.status}`;
    state.textContent = job.status;
    row.append(meta, state);
    if (["queued", "running", "cancelling"].includes(job.status)) {
      const cancel = document.createElement("button");
      cancel.className = "button button-subtle";
      cancel.type = "button";
      cancel.textContent = job.status === "cancelling" ? "Cancelling..." : "Cancel";
      cancel.disabled = job.status === "cancelling";
      cancel.onclick = () => cancelJob(job.id);
      row.append(cancel);
    } else if (["complete", "failed", "cancelled"].includes(job.status)) {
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

async function cancelJob(jobId) {
  try {
    const result = await req(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" });
    jobs.set(result.job.id, result.job);
    $("#queue-count").textContent = result.queue_count;
    renderJobs([...jobs.values()]);
  } catch (error) {
    showMessage(jobMessage, error.message, true);
  }
}

async function refresh() {
  const data = await req("/api/dashboard");
  $("#username").textContent = data.user.username;
  const accountChanged = signedInEmail.toLowerCase() !== data.user.email.toLowerCase();
  signedInEmail = data.user.email;
  if (accountChanged) {
    loadDismissedJobs(signedInEmail);
    chosenFiles.clear();
    chosenModels.clear();
    chosenChecked.clear();
    jobs.clear();
  }
  $("#monitor-link").classList.toggle("hidden", !data.config);
  $("#users-link").classList.toggle("hidden", !data.config);
  updateStorage(data.storage);
  $("#active-users").textContent = `${data.active_users} active user${data.active_users === 1 ? "" : "s"}`;
  $("#active-card").textContent = data.active_users;
  $("#active-time").textContent = data.active_time;
  $("#queue-count").textContent = data.queue_count || 0;
  catalog = data.models;
  const existingFiles = [...chosenFiles];
  chosenFiles.clear();
  for (const [path, file] of existingFiles) chosenFiles.set(path, file);
  renderFiles();
  for (const job of data.jobs) {
    if (!dismissedJobs.has(job.id)) jobs.set(job.id, job);
  }
  renderJobs([...jobs.values()]);
  updateAiStatus(data.ai_setup);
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
  pickerItemsInFolder = [];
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
      pickerItemsInFolder.push(item);
      const check = document.createElement("input");
      check.type = "checkbox";
      check.dataset.pickerPath = item.path;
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

$("#picker-select-all")?.addEventListener("click", () => {
  if (!pickerItemsInFolder.length) return;
  const allSelected = pickerItemsInFolder.every((item) => pickerSelection.has(item.path));
  for (const item of pickerItemsInFolder) {
    if (allSelected) pickerSelection.delete(item.path);
    else pickerSelection.set(item.path, item);
  }
  for (const box of $("#picker-list").querySelectorAll("input[type=checkbox]")) {
    box.checked = pickerSelection.has(box.dataset.pickerPath);
  }
  $("#picker-count").textContent = `${pickerSelection.size} file(s) selected`;
});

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
    chosenFiles.set(path, file);
    if (!chosenChecked.has(path)) chosenChecked.set(path, true);
  }
  for (const path of [...chosenModels.keys()]) {
    if (!chosenFiles.has(path)) chosenModels.delete(path);
  }
  for (const path of [...chosenChecked.keys()]) {
    if (!chosenFiles.has(path)) chosenChecked.delete(path);
  }
  renderFiles();
  $("#audio-picker").close();
});

selectAllFiles?.addEventListener("change", () => {
  const checked = selectAllFiles.checked;
  const audioFiles = [...chosenFiles.values()].filter((item) => item.type === "file" && item.audio);
  for (const file of audioFiles) chosenChecked.set(file.path, checked);
  for (const box of fileChoices.querySelectorAll("input[type=checkbox]")) box.checked = checked;
  selectAllFiles.indeterminate = false;
});

bulkModelSelect?.addEventListener("change", () => {
  applyModelToAllAudio(bulkModelSelect.value, true);
});

applyModelAllBtn?.addEventListener("click", () => {
  applyModelToAllAudio(bulkModelSelect.value, true);
});

fileInput.addEventListener("change", () => {
  if (fileInput.files.length) {
    pendingUploads.push(...fileInput.files);
    activeUploadId = null;
    fileInput.value = "";
    showMessage(uploadMessage, `${pendingUploads.length} file(s) selected. Remove any file before uploading if needed.`);
    renderStagedUploads();
  }
});

$("#upload-start").addEventListener("click", startUpload);

$("#remove-selected-files").addEventListener("click", () => {
  const selected = [...fileChoices.querySelectorAll("input[type=checkbox]:checked")];
  if (!selected.length) return showMessage(jobMessage, "Select one or more files to remove from this list.", true);
  for (const checkbox of selected) {
    const path = checkbox.dataset.path;
    chosenFiles.delete(path);
    chosenModels.delete(path);
    chosenChecked.delete(path);
  }
  renderFiles();
  showMessage(jobMessage, `${selected.length} file(s) removed from this list. The files remain in your workspace.`);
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
    $("#queue-count").textContent = job.queue_count ?? $("#queue-count").textContent;
    scheduleRenderJobs();
    if (job.status === "complete") scheduleRefresh();
  });
  socket.on("ai:status", (state) => {
    updateAiStatus(state);
    if (state.models_ready) refresh().catch(() => {});
  });
} catch { /* the REST API remains usable when a browser blocks the websocket client */ }

refresh().catch((error) => showMessage(jobMessage, error.message, true));

