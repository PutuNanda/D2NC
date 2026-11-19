const $ = (selector) => document.querySelector(selector);
const list = $("#manager-list");
const message = $("#message");
const menu = $("#context-menu");
const desktopContextMenu = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
const actionDialog = $("#action-dialog");
const actionForm = $("#action-dialog-form");
const actionInput = $("#action-dialog-input");
let actionDialogResolve = null;
let currentPath = "";
let selected = new Set();
let clipboard = [];
let clipboardMode = "copy";

const formatBytes = (n) => {
  if (n == null) return "-";
  const units = ["B", "KB", "MB", "GB"];
  const index = n ? Math.min(Math.floor(Math.log(n) / Math.log(1024)), 3) : 0;
  return `${(n / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
};
async function requestJSON(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function showMessage(text, error = false) {
  message.textContent = text;
  message.classList.toggle("error", error);
}

function openActionDialog({ title, description = "", label = "", value = "", submitLabel = "Continue", hasInput = true, required = true, danger = false }) {
  $("#action-dialog-title").textContent = title;
  const descriptionElement = $("#action-dialog-description");
  descriptionElement.textContent = description;
  descriptionElement.hidden = !description;
  const labelElement = $("#action-dialog-label");
  labelElement.textContent = label;
  labelElement.hidden = !hasInput;
  actionInput.hidden = !hasInput;
  actionInput.value = value;
  actionInput.dataset.required = String(required);
  $("#action-dialog-error").hidden = true;
  const submit = $("#action-dialog-submit");
  submit.textContent = submitLabel;
  submit.classList.toggle("button-danger", danger);

  return new Promise((resolve) => {
    actionDialogResolve = resolve;
    actionDialog.showModal();
    requestAnimationFrame(() => (hasInput ? actionInput : $("#action-dialog-cancel")).focus());
  });
}

function finishActionDialog(value = null) {
  const resolve = actionDialogResolve;
  actionDialogResolve = null;
  if (actionDialog.open) actionDialog.close();
  if (resolve) resolve(value);
}

actionForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!actionInput.hidden) {
    const value = actionInput.value.trim();
    if (!value && actionInput.dataset.required === "true") {
      const error = $("#action-dialog-error");
      error.textContent = "Please enter a value.";
      error.hidden = false;
      actionInput.focus();
      return;
    }
    finishActionDialog(value);
    return;
  }
  finishActionDialog(true);
});
$("#action-dialog-cancel").onclick = () => finishActionDialog();
actionDialog.addEventListener("close", () => {
  if (actionDialogResolve) finishActionDialog();
});
actionDialog.addEventListener("click", (event) => {
  if (event.target === actionDialog) finishActionDialog();
});

function clearSelection() {
  selected.clear();
  for (const row of list.querySelectorAll(".manager-row")) row.classList.remove("selected");
}

function refreshCutStyles() {
  const cutPaths = new Set(clipboardMode === "move" ? clipboard : []);
  for (const row of list.querySelectorAll(".manager-row")) {
    row.classList.toggle("cut-pending", cutPaths.has(row.dataset.path));
  }
}

function clearClipboard() {
  clipboard = [];
  clipboardMode = "copy";
  refreshCutStyles();
}

$(".manager-list-wrap").addEventListener("click", (event) => {
  if (event.target.closest(".manager-row, .manager-columns")) return;
  clearSelection();
});

function renderBreadcrumbs() {
  const crumbs = $("#breadcrumbs");
  crumbs.replaceChildren();
  const root = document.createElement("button");
  root.textContent = "Workspace";
  root.onclick = () => openFolder("");
  crumbs.append(root);
  let accumulated = "";
  for (const part of currentPath.split("/").filter(Boolean)) {
    crumbs.append(document.createTextNode(" / "));
    accumulated = accumulated ? `${accumulated}/${part}` : part;
    const path = accumulated;
    const button = document.createElement("button");
    button.textContent = part;
    button.onclick = () => openFolder(path);
    crumbs.append(button);
  }
}

async function openFolder(path = currentPath) {
  try {
    const data = await requestJSON(`/api/files?path=${encodeURIComponent(path)}`);
    currentPath = path;
    selected.clear();
    renderBreadcrumbs();
    renderItems(data.items);
    showMessage("");
  } catch (error) {
    showMessage(error.message, true);
  }
}

function openAudioPreview(item) {
  const dialog = $("#audio-preview-dialog");
  const audio = $("#audio-preview");
  $("#audio-preview-name").textContent = item.name;
  audio.src = `/api/files/preview?path=${encodeURIComponent(item.path)}`;
  audio.load();
  if (!dialog.open) dialog.showModal();
  audio.play().catch(() => {});
}

function renderItems(items) {
  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "manager-empty";
    empty.textContent = "This folder is empty.";
    list.append(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "manager-row";
    row.dataset.path = item.path;
    row.setAttribute("role", "listitem");
    row.classList.toggle("cut-pending", clipboardMode === "move" && clipboard.includes(item.path));

    const nameCell = document.createElement("div");
    nameCell.className = "manager-name-cell";
    const icon = document.createElement("span");
    icon.className = "file-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = item.type === "folder" ? "\u{1F4C1}" : (item.audio ? "\u266B" : "\u25A4");
    const title = document.createElement("span");
    title.className = "file-title";
    const name = document.createElement("strong");
    name.textContent = item.name;
    title.append(name);
    nameCell.append(icon, title);

    const type = document.createElement("span");
    type.className = "manager-cell file-type";
    type.textContent = item.type === "folder" ? "File folder" : (item.extension ? item.extension.slice(1).toUpperCase() : (item.audio ? "Audio file" : "File"));

    const size = document.createElement("span");
    size.className = "manager-cell file-size";
    size.textContent = formatBytes(item.size);

    const modified = document.createElement("span");
    modified.className = "manager-cell file-date";
    const date = item.modified_at || item.uploaded_at;
    modified.textContent = date ? new Date(date).toLocaleString() : "\u2014";

    const actions = document.createElement("div");
    actions.className = "manager-actions";
    if (item.type === "file") {
      const download = document.createElement("a");
      download.className = "button button-subtle";
      download.href = `/api/files/download?path=${encodeURIComponent(item.path)}`;
      download.textContent = "Download";
      download.setAttribute("aria-label", `Download ${item.name}`);
      download.onclick = (event) => event.stopPropagation();
      actions.append(download);
    }

    row.append(nameCell, type, size, modified, actions);
    row.onclick = (event) => {
      if (event.ctrlKey || event.metaKey) return toggleSelection(item.path, row);
      selectOnly(item.path);
    };
    row.ondblclick = () => {
      if (item.type === "folder") {
        openFolder(item.path);
        return;
      }
      if (!item.audio) return;
      selected.delete(item.path);
      row.classList.remove("selected");
      openAudioPreview(item);
    };
    row.oncontextmenu = (event) => {
      if (!desktopContextMenu) return;
      event.preventDefault();
      event.stopPropagation();
      if (!selected.has(item.path)) selectOnly(item.path);
      showItemMenu(event.clientX, event.clientY, item);
    };
    list.append(row);
  }
}

function toggleSelection(path, row) {
  if (selected.has(path)) {
    selected.delete(path);
    row.classList.remove("selected");
  } else {
    selected.add(path);
    row.classList.add("selected");
  }
}
function selectOnly(path) {
  selected = new Set([path]);
  for (const row of list.querySelectorAll(".manager-row")) row.classList.toggle("selected", row.dataset.path === path);
}
function hideMenu() { menu.classList.add("hidden"); }
function showMenu(x, y, actions) {
  menu.replaceChildren();
  for (const [label, callback] of actions) {
    const button = document.createElement("button");
    button.textContent = label;
    button.onclick = () => { hideMenu(); callback(); };
    menu.append(button);
  }
  menu.style.left = "0px";
  menu.style.top = "0px";
  menu.classList.remove("hidden");
  const bounds = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - bounds.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - bounds.height - 8))}px`;
}

function showItemMenu(x, y, item) {
  const paths = [...selected];
  const multiple = paths.length > 1;
  const actions = [];
  if (!multiple) actions.push(["Rename", () => renameItem(item.path)]);
  actions.push(
    [multiple ? "Move selected" : "Move", () => cutItems(paths)],
    [multiple ? "Copy selected" : "Copy", () => copyItems(paths)],
    [multiple ? "ZIP selected" : "ZIP", () => zipItems(paths)],
  );
  if (!multiple && item.extension === ".zip") {
    actions.push(["Extract", () => runAction("unzip", { path: item.path, destination: currentPath })]);
  }
  actions.push([multiple ? "Delete selected" : "Delete", () => deleteItems(paths)]);
  showMenu(x, y, actions);
}

function showEmptyMenu(x, y) {
  const actions = [["New Folder", createFolder]];
  if (clipboard.length) actions.push(["Paste", pasteClipboard]);
  showMenu(x, y, actions);
}

$(".manager-list-wrap").addEventListener("contextmenu", (event) => {
  if (!desktopContextMenu || event.target.closest(".manager-row")) return;
  event.preventDefault();
  showEmptyMenu(event.clientX, event.clientY);
});

document.addEventListener("click", (event) => { if (!menu.contains(event.target)) hideMenu(); });

$("#close-audio-preview").onclick = () => $("#audio-preview-dialog").close();
$("#audio-preview-dialog").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) event.currentTarget.close();
});
$("#audio-preview-dialog").addEventListener("close", () => {
  const audio = $("#audio-preview");
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
});

async function runAction(action, data = {}) {
  try {
    const result = await requestJSON("/api/files/action", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...data }),
    });
    if (Array.isArray(result.clipboard)) {
      clipboard = result.clipboard;
      clipboardMode = "copy";
      refreshCutStyles();
    }
    if (action === "paste") clearClipboard();
    if (action === "copy") showMessage(`${clipboard.length} item(s) copied.`);
    else {
      showMessage("Changes saved.");
      await openFolder(currentPath);
    }
    return true;
  } catch (error) {
    showMessage(error.message, true);
    return false;
  }
}
async function renameItem(path) {
  const name = await openActionDialog({
    title: "Rename item",
    description: "Enter a new name for this item.",
    label: "New name",
    value: path.split("/").pop(),
    submitLabel: "Rename",
  });
  if (name) await runAction("rename", { path, name });
}
function cutItems(paths) {
  clipboard = [...new Set(paths)];
  clipboardMode = "move";
  clearSelection();
  refreshCutStyles();
  showMessage(`${clipboard.length} item(s) marked to move. Open a destination folder and choose Paste.`);
}
async function copyItems(paths) { await runAction("copy", { paths }); }
async function pasteClipboard() {
  const paths = [...clipboard];
  if (!paths.length) return;
  const success = clipboardMode === "move"
    ? await runAction("move", { paths, destination: currentPath })
    : await runAction("paste", { destination: currentPath, clipboard: paths });
  if (success) clearClipboard();
}
async function zipItems(paths) {
  if (!paths.length) return;
  const existingNames = new Set([...list.querySelectorAll(".manager-row .file-title strong")].map((node) => node.textContent.toLocaleLowerCase()));
  let name = "archive.zip";
  let index = 1;
  while (existingNames.has(name.toLocaleLowerCase())) name = `archive-${index++}.zip`;
  name = await openActionDialog({
    title: paths.length > 1 ? "ZIP selected items" : "Create ZIP archive",
    description: `The archive will contain ${paths.length} selected item${paths.length === 1 ? "" : "s"}.`,
    label: "Archive name",
    value: name,
    submitLabel: "Create ZIP",
  });
  if (name) await runAction("zip", { paths, destination: currentPath, name });
}
async function deleteItems(paths) {
  const confirmed = await openActionDialog({
    title: paths.length > 1 ? "Delete selected items?" : "Delete item?",
    description: `This will permanently delete ${paths.length} selected item${paths.length === 1 ? "" : "s"}. This action cannot be undone.`,
    hasInput: false,
    submitLabel: "Delete",
    danger: true,
  });
  if (!confirmed) return;
  for (const path of paths) await runAction("delete", { path });
}

async function createFolder() {
  const name = await openActionDialog({
    title: "Create new folder",
    description: `Create a folder in ${currentPath || "Workspace"}.`,
    label: "Folder name",
    submitLabel: "Create folder",
  });
  if (name) await runAction("mkdir", { path: currentPath, name });
}
$("#logout").onclick = async () => { try { await requestJSON("/api/logout", { method: "POST" }); } finally { location.replace("/"); } };


requestJSON("/api/me").then((data) => {
  $("#username").textContent = data.user.username;
  $("#storage-short").textContent = data.storage.unlimited ? `${formatBytes(data.storage.used_bytes)} used` : `${formatBytes(data.storage.used_bytes)} / ${data.storage.capacity_gb} GB`;
  $("#monitor-link").classList.toggle("hidden", !data.config);
  $("#users-link").classList.toggle("hidden", !data.config);
}).catch(() => {});
try { io({ transports: ["websocket"] }); } catch { /* active user presence is unavailable without Socket.IO */ }
openFolder("");
(() => { const script = document.createElement("script"); script.src = "/public/navigation.js"; document.body.append(script); })();

