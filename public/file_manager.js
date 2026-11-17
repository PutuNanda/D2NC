const $ = (selector) => document.querySelector(selector);
const list = $("#manager-list");
const message = $("#message");
const menu = $("#context-menu");
let currentPath = "";
let selected = new Set();
let clipboard = [];

const formatBytes = (n) => {
  if (n == null) return "—";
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

function renderItems(items) {
  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "This folder is empty.";
    list.append(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "manager-row";
    row.dataset.path = item.path;
    const icon = document.createElement("span");
    icon.className = "file-icon";
    icon.textContent = item.type === "folder" ? "Folder" : (item.audio ? "Audio" : "File");
    const title = document.createElement("span");
    title.className = "file-title";
    const name = document.createElement("strong");
    name.textContent = item.name;
    const details = document.createElement("small");
    const date = item.uploaded_at || item.modified_at;
    details.textContent = `${item.type === "folder" ? "Folder" : item.extension || "File"} · ${item.type === "folder" ? "—" : formatBytes(item.size)} · ${date ? new Date(date).toLocaleString() : ""}`;
    title.append(name, details);
    row.append(icon, title);
    if (item.type === "file") {
      const size = document.createElement("span");
      size.className = "file-size";
      size.textContent = formatBytes(item.size);
      const download = document.createElement("a");
      download.className = "button button-subtle";
      download.href = `/api/files/download?path=${encodeURIComponent(item.path)}`;
      download.textContent = "Download";
      download.onclick = (event) => event.stopPropagation();
      row.append(size, download);
    }
    row.onclick = (event) => {
      if (event.ctrlKey || event.metaKey) return toggleSelection(item.path, row);
      if (item.type === "folder") openFolder(item.path);
      else if (item.audio) preview(item);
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
function preview(item) {
  $("#preview-name").textContent = item.name;
  const audio = $("#audio-preview");
  audio.src = `/api/files/preview?path=${encodeURIComponent(item.path)}`;
  audio.load();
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
$("#account-link").onclick = () => location.assign("/account");
$("#menu-toggle").onclick = () => $("#sidebar").classList.toggle("open");
requestJSON("/api/me").then((data) => {
  $("#username").textContent = data.user.username;
  $("#storage-short").textContent = data.storage.unlimited ? `${formatBytes(data.storage.used_bytes)} used` : `${formatBytes(data.storage.used_bytes)} / ${data.storage.capacity_gb} GB`;
  $("#monitor-link").classList.toggle("hidden", data.user.status !== "admin");
}).catch(() => {});
try { io({ transports: ["websocket"] }); } catch { /* active user presence is unavailable without Socket.IO */ }
openFolder("");
