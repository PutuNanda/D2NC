const $ = (selector) => document.querySelector(selector);
const list = $("#manager-list");
const message = $("#message");
const menu = $("#context-menu");
let currentPath = "";
let selected = new Set();
let clipboard = [];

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

function clearSelection() {
  selected.clear();
  for (const row of list.querySelectorAll(".manager-row")) row.classList.remove("selected");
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
      event.preventDefault();
      if (!selected.has(item.path)) {
        selected.clear();
        selectOnly(item.path);
      }
      showMenu(event.clientX, event.clientY, item);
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
function showMenu(x, y, item) {
  menu.replaceChildren();
  const actions = [
    ["Rename", () => renameItem(item.path)], ["Move", () => moveItems([item.path])],
    ["Copy", () => copyItems([item.path])], ["Zip", () => zipItems([item.path])],
    ...(item.extension === ".zip" ? [["Extract", () => runAction("unzip", { path: item.path, destination: currentPath })]] : []),
    ["Delete", () => deleteItems([item.path])],
  ];
  for (const [label, callback] of actions) {
    const button = document.createElement("button");
    button.textContent = label;
    button.onclick = () => { hideMenu(); callback(); };
    menu.append(button);
  }
  menu.style.left = `${Math.min(x, innerWidth - 185)}px`;
  menu.style.top = `${Math.min(y, innerHeight - 210)}px`;
  menu.classList.remove("hidden");
}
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
    if (result.clipboard) clipboard = result.clipboard;
    if (action === "copy") showMessage(`${clipboard.length} item(s) copied.`);
    else {
      showMessage("Changes saved.");
      await openFolder(currentPath);
    }
  } catch (error) {
    showMessage(error.message, true);
  }
}
async function renameItem(path) {
  const name = prompt("New name", path.split("/").pop());
  if (name) await runAction("rename", { path, name });
}
async function moveItems(paths) {
  const destination = prompt("Destination folder path (for example uploads or workstation)", currentPath);
  if (destination !== null) for (const path of paths) await runAction("move", { path, destination });
}
async function copyItems(paths) { await runAction("copy", { paths }); }
async function zipItems(paths) {
  const name = prompt("Archive name", "archive.zip");
  if (name) await runAction("zip", { paths, destination: currentPath, name });
}
async function deleteItems(paths) {
  if (!confirm(`Delete ${paths.length} selected item(s)?`)) return;
  for (const path of paths) await runAction("delete", { path });
}

$("#new-folder").onclick = async () => {
  const name = prompt("Folder name");
  if (name) await runAction("mkdir", { path: currentPath, name });
};
$("#paste").onclick = () => runAction("paste", { destination: currentPath, clipboard });
$("#zip-selected").onclick = () => selected.size ? zipItems([...selected]) : showMessage("Select one or more items first.", true);
$("#move-selected").onclick = () => selected.size ? moveItems([...selected]) : showMessage("Select one or more items first.", true);
$("#delete-selected").onclick = () => selected.size ? deleteItems([...selected]) : showMessage("Select one or more items first.", true);
$("#logout").onclick = async () => { try { await requestJSON("/api/logout", { method: "POST" }); } finally { location.replace("/"); } };


requestJSON("/api/me").then((data) => {
  $("#username").textContent = data.user.username;
  $("#storage-short").textContent = data.storage.unlimited ? `${formatBytes(data.storage.used_bytes)} used` : `${formatBytes(data.storage.used_bytes)} / ${data.storage.capacity_gb} GB`;
  $("#monitor-link").classList.toggle("hidden", data.user.status !== "admin");
}).catch(() => {});
try { io({ transports: ["websocket"] }); } catch { /* active user presence is unavailable without Socket.IO */ }
openFolder("");
(() => { const script = document.createElement("script"); script.src = "/public/navigation.js"; document.body.append(script); })();

