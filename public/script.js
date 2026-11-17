const $ = (selector) => document.querySelector(selector);
const fileInput = $("#audio-files");
const uploadMessage = $("#upload-message");
const jobMessage = $("#job-message");
const fileChoices = $("#file-choices");
const jobsList = $("#jobs-list");
let catalog = [];
const jobs = new Map();
const chosenFiles = new Map();
const pickerSelection = new Map();
let pickerPath = "";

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

function renderFiles() {
  fileChoices.replaceChildren();
  const audioFiles = [...chosenFiles.values()].filter((item) => item.type === "file" && item.audio);
  if (!audioFiles.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "There are no audio files in uploads yet.";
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
    meta.textContent = `${fmtBytes(file.size)} · ${file.extension} · ${file.uploaded_at ? new Date(file.uploaded_at).toLocaleDateString() : "Audio file"}`;
    title.append(name, meta);
    const select = document.createElement("select");
    select.dataset.modelFor = file.path;
    for (const model of catalog) {
      select.add(new Option(`${model.name}${model.downloaded ? "" : " · downloads on first use"}`, model.file));
    }
    row.append(checkbox, title, select);
    fileChoices.append(row);
  }
}

function renderJobs(items) {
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
    const position = job.status === "queued" ? ` · Queue ${job.queue_position || "…"}` : "";
    detail.textContent = `${job.model}${position}${job.error ? ` · ${job.error}` : ""}`;
    meta.append(name, detail);
    const state = document.createElement("span");
    state.className = `job-state ${job.status}`;
    state.textContent = job.status;
    row.append(meta, state);
    for (const path of job.output_paths || []) {
      const link = document.createElement("a");
      link.className = "button button-subtle";
      link.href = `/api/files/download?path=${encodeURIComponent(path)}`;
      link.textContent = "Download";
      row.append(link);
    }
    jobsList.append(row);
  }
}

async function refresh() {
  const [data, files] = await Promise.all([req("/api/dashboard"), req("/api/files?path=uploads")]);
  $("#username").textContent = data.user.username;
  $("#monitor-link").classList.toggle("hidden", data.user.status !== "admin");
  updateStorage(data.storage);
  $("#active-users").textContent = `${data.active_users} active user${data.active_users === 1 ? "" : "s"}`;
  $("#active-card").textContent = data.active_users;
  $("#active-time").textContent = data.active_time;
  catalog = data.models;
  const globalModel = $("#global-model");
  globalModel.replaceChildren(...catalog.map((model) => new Option(model.name, model.file)));
  for (const file of files.items) chosenFiles.set(file.path, file);
  renderFiles();
  for (const job of data.jobs) jobs.set(job.id, job);
  renderJobs([...jobs.values()]);
  $("#ai-status").textContent = data.ai_setup?.error || data.ai_setup?.status || "AI runtime is not ready.";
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
  for (const [path, file] of pickerSelection) chosenFiles.set(path, file);
  renderFiles();
  $("#audio-picker").close();
});

fileInput.addEventListener("change", async () => {
  if (!fileInput.files.length) return;
  const files = [...fileInput.files].map((file) => ({ name: file.name, size: file.size }));
  try {
    const result = await req("/api/storage/check-upload", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ files }),
    });
    if (!result.allowed) throw new Error(result.error || "Not enough storage available.");
    uploadFiles([...fileInput.files]);
  } catch (error) {
    showMessage(uploadMessage, error.message, true);
    fileInput.value = "";
  }
});

function uploadFiles(files) {
  const body = new FormData();
  for (const file of files) body.append("files", file);
  const wrap = $("#upload-progress-wrap");
  const bar = $("#upload-progress-bar");
  const label = $("#upload-progress-label");
  const percent = $("#upload-progress-percent");
  wrap.hidden = false;
  bar.style.width = "0%";
  percent.textContent = "0%";
  label.textContent = "Uploading audio files…";
  showMessage(uploadMessage, "");
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/upload");
  xhr.upload.onprogress = (event) => {
    if (!event.lengthComputable) return;
    const value = Math.round(event.loaded / event.total * 100);
    bar.style.width = `${value}%`;
    percent.textContent = `${value}%`;
    label.textContent = `${fmtBytes(event.loaded)} of ${fmtBytes(event.total)}`;
  };
  xhr.onload = async () => {
    let data = {};
    try { data = JSON.parse(xhr.responseText); } catch { /* response may be empty */ }
    if (xhr.status < 200 || xhr.status >= 300) {
      showMessage(uploadMessage, data.error || `Upload failed (${xhr.status}).`, true);
      label.textContent = "Upload failed";
      return;
    }
    bar.style.width = "100%";
    percent.textContent = "100%";
    label.textContent = "Upload complete";
    showMessage(uploadMessage, `${data.files.length} file(s) added to uploads.`);
    fileInput.value = "";
    await refresh();
  };
  xhr.onerror = () => showMessage(uploadMessage, "Upload failed because the connection was interrupted.", true);
  xhr.send(body);
}

$("#refresh-files").addEventListener("click", () => refresh().catch((error) => showMessage(jobMessage, error.message, true)));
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
$("#account-link").addEventListener("click", () => location.assign("/account"));
$("#menu-toggle").addEventListener("click", () => $("#sidebar").classList.toggle("open"));

try {
  const socket = io({ transports: ["websocket"] });
  socket.on("connect", () => refresh().catch(() => {}));
  socket.on("presence:update", (data) => {
    $("#active-users").textContent = `${data.active_users} active user${data.active_users === 1 ? "" : "s"}`;
    $("#active-card").textContent = data.active_users;
  });
  socket.on("active-time:update", (data) => { $("#active-time").textContent = data.active_time; });
  socket.on("job:update", (job) => {
    jobs.set(job.id, job);
    renderJobs([...jobs.values()]);
    if (job.status === "complete") refresh().catch(() => {});
  });
  socket.on("ai:status", (state) => { $("#ai-status").textContent = state.error || state.status; });
} catch { /* the REST API remains usable when a browser blocks the websocket client */ }

refresh().catch((error) => showMessage(jobMessage, error.message, true));
