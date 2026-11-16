const uploadForm = document.querySelector("#upload-form");
const fileInput = document.querySelector("#audio-files");
const message = document.querySelector("#message");
const inputSelect = document.querySelector("#input-file");
const separateButton = document.querySelector("#separate");
const jobStatus = document.querySelector("#job-status");
const downloads = document.querySelector("#downloads");
const modelList = document.querySelector("#model-list");
const installStatus = document.querySelector("#install-status");
const selectedFiles = document.querySelector("#selected-files");
const uploadProgressWrap = document.querySelector("#upload-progress-wrap");
const uploadProgressBar = document.querySelector("#upload-progress-bar");
const uploadProgressLabel = document.querySelector("#upload-progress-label");
const uploadProgressPercent = document.querySelector("#upload-progress-percent");
let modelsReady = false;
let jobRunning = false;
let lastJobStatus = "";

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / (1024 ** index)).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

async function requestJSON(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Permintaan gagal.");
  return data;
}

async function refreshUploads() {
  const data = await requestJSON("/api/uploads");
  inputSelect.replaceChildren();
  if (!data.files.length) {
    inputSelect.add(new Option("Belum ada file", ""));
    return;
  }
  for (const name of data.files) inputSelect.add(new Option(name, name));
}

async function refreshDownloads() {
  const data = await requestJSON("/api/downloads");
  downloads.replaceChildren();
  if (!data.files.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "Belum ada hasil.";
    downloads.append(empty);
    return;
  }
  for (const name of data.files) {
    const row = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = name;
    const link = document.createElement("a");
    link.href = `/downloads/${encodeURIComponent(name)}`;
    link.textContent = "Unduh";
    row.append(label, link);
    downloads.append(row);
  }
}

async function refreshModels(data = null) {
  if (!data) data = await requestJSON("/api/models");
  const hasExistingOptions = modelList.children.length > 0;
  const selected = new Set([...modelList.querySelectorAll("input:checked")].map((input) => input.value));
  modelList.replaceChildren();
  for (const model of data.models) {
    const label = document.createElement("label");
    label.className = "model-option";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = model.file;
    checkbox.checked = hasExistingOptions ? selected.has(model.file) : true;
    checkbox.disabled = !model.downloaded || !data.setup.ready;
    const details = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = model.name;
    const description = document.createElement("small");
    description.textContent = `${model.file} · ${model.arch} · ${model.stems}${model.downloaded ? " · siap" : " · menunggu unduhan"}`;
    details.append(title, description);
    label.append(checkbox, details);
    modelList.append(label);
  }
  const setup = data.setup;
  modelsReady = setup.ready;
  installStatus.textContent = setup.error ? `${setup.status}\n${setup.error}` : setup.status;
  separateButton.disabled = jobRunning || !modelsReady;
}

async function refreshStatus(data = null) {
  if (!data) data = await requestJSON("/api/status");
  if (data.job) data = data.job;
  jobStatus.textContent = data.error ? `${data.status} ${data.error}` : data.status;
  jobRunning = data.running;
  separateButton.disabled = jobRunning || !modelsReady;
  if (!data.running && data.status.startsWith("Selesai") && lastJobStatus !== data.status) await refreshDownloads();
  lastJobStatus = data.status;
}

async function refreshDashboard() {
  const data = await requestJSON("/api/dashboard");
  await Promise.all([refreshModels(data), refreshStatus(data)]);
}

fileInput.addEventListener("change", () => {
  const names = [...fileInput.files].map((file) => `${file.name} (${formatBytes(file.size)})`);
  selectedFiles.textContent = names.length ? names.join(" · ") : "Belum ada file yang dipilih.";
});

uploadForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!fileInput.files.length) return;
  const body = new FormData();
  for (const file of fileInput.files) body.append("files", file);
  message.textContent = "Mengupload...";
  uploadProgressWrap.hidden = false;
  uploadProgressBar.style.width = "0%";
  uploadProgressPercent.textContent = "0%";
  uploadProgressLabel.textContent = "Mengirim file...";
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/upload");
  xhr.upload.addEventListener("progress", (progress) => {
    if (!progress.lengthComputable) {
      uploadProgressLabel.textContent = `Mengirim ${formatBytes(progress.loaded)}...`;
      return;
    }
    const percent = Math.round((progress.loaded / progress.total) * 100);
    uploadProgressBar.style.width = `${percent}%`;
    uploadProgressPercent.textContent = `${percent}%`;
    uploadProgressLabel.textContent = `${formatBytes(progress.loaded)} dari ${formatBytes(progress.total)}`;
  });
  xhr.addEventListener("load", async () => {
    let data;
    try { data = JSON.parse(xhr.responseText); } catch (_) { data = {}; }
    if (xhr.status < 200 || xhr.status >= 300) {
      message.textContent = data.error || `Upload gagal (HTTP ${xhr.status}).`;
      uploadProgressLabel.textContent = "Upload gagal.";
      return;
    }
    uploadProgressBar.style.width = "100%";
    uploadProgressPercent.textContent = "100%";
    uploadProgressLabel.textContent = "Upload selesai.";
    message.textContent = `Tersimpan di uploads: ${data.files.join(", ")}`;
    fileInput.value = "";
    selectedFiles.textContent = "Upload selesai.";
    await refreshUploads();
  });
  xhr.addEventListener("error", () => {
    message.textContent = "Upload gagal karena koneksi terputus.";
    uploadProgressLabel.textContent = "Upload gagal.";
  });
  xhr.send(body);
});

separateButton.addEventListener("click", async () => {
  if (!inputSelect.value) {
    jobStatus.textContent = "Upload dan pilih file audio terlebih dahulu.";
    return;
  }
  const selectedModels = [...modelList.querySelectorAll("input:checked")].map((input) => input.value);
  if (!selectedModels.length) {
    jobStatus.textContent = "Pilih minimal satu model.";
    return;
  }
  try {
    await requestJSON("/api/separate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file: inputSelect.value, models: selectedModels }),
    });
    await refreshStatus();
  } catch (error) {
    jobStatus.textContent = error.message;
  }
});

document.querySelector("#refresh").addEventListener("click", () => refreshDownloads().catch((e) => { message.textContent = e.message; }));
refreshUploads().catch((e) => { message.textContent = e.message; });
refreshDownloads().catch((e) => { message.textContent = e.message; });
refreshDashboard().catch((e) => {
  jobStatus.textContent = e.message;
  installStatus.textContent = e.message;
});
setInterval(() => refreshDashboard().catch(() => {}), 5000);
