const $ = (selector) => document.querySelector(selector);
let pendingDelete = null;

async function req(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function say(selector, message, error = false) {
  const element = $(selector);
  element.textContent = message;
  element.classList.toggle("error", error);
}

function formatBytes(value) {
  if (!value) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function jsonRequest(method, body) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function createUserRow(user) {
  const row = document.createElement("article");
  row.className = "admin-user-row";
  row.dataset.email = user.email;

  const identity = document.createElement("div");
  identity.className = "admin-user-identity";
  const name = document.createElement("strong");
  name.textContent = user.username;
  const email = document.createElement("small");
  email.className = "muted";
  email.textContent = user.email;
  identity.append(name, email);

  const roleField = document.createElement("label");
  roleField.className = "user-edit-field";
  roleField.innerHTML = '<span class="mobile-field-label">Role</span>';
  const role = document.createElement("select");
  role.add(new Option("User", "user"));
  role.add(new Option("Admin", "admin"));
  role.value = user.status;
  roleField.append(role);

  const storageField = document.createElement("label");
  storageField.className = "user-edit-field";
  storageField.innerHTML = '<span class="mobile-field-label">Storage limit (GB)</span>';
  const capacity = document.createElement("input");
  capacity.type = "number";
  capacity.min = "0";
  capacity.step = "0.1";
  capacity.value = user.storage_capacity_gb;
  capacity.title = "Storage capacity in GB; zero is unlimited";
  storageField.append(capacity);
  const storageSummary = document.createElement("small");
  storageSummary.className = "muted storage-summary";
  const storage = user.storage || {};
  storageSummary.textContent = storage.unlimited
    ? `${formatBytes(storage.used_bytes)} used · Unlimited`
    : `${formatBytes(storage.used_bytes)} used of ${user.storage_capacity_gb} GB`;
  storageField.append(storageSummary);

  const passwordField = document.createElement("label");
  passwordField.className = "user-edit-field";
  passwordField.innerHTML = '<span class="mobile-field-label">New password</span>';
  const password = document.createElement("input");
  password.type = "password";
  password.minLength = 8;
  password.autocomplete = "new-password";
  password.placeholder = "Leave blank to keep";
  passwordField.append(password);

  const actions = document.createElement("div");
  actions.className = "user-row-actions";
  const save = document.createElement("button");
  save.className = "button button-subtle";
  save.type = "button";
  save.textContent = "Save";
  save.addEventListener("click", async () => {
    const body = { status: role.value, storage_capacity_gb: Number(capacity.value) };
    if (password.value) body.password = password.value;
    save.disabled = true;
    try {
      await req(`/api/admin/users/${encodeURIComponent(user.email)}`, jsonRequest("PATCH", body));
      say("#users-message", `Updated ${user.username}.`);
      await loadUsers();
    } catch (error) {
      say("#users-message", error.message, true);
    } finally {
      save.disabled = false;
    }
  });

  const remove = document.createElement("button");
  remove.className = "button button-subtle danger-outline";
  remove.type = "button";
  remove.textContent = "Delete";
  remove.addEventListener("click", () => {
    pendingDelete = user;
    $("#delete-user-copy").textContent = `This removes ${user.username} (${user.email}) and their workspace files.`;
    $("#delete-user-dialog").showModal();
  });
  actions.append(save, remove);
  row.append(identity, roleField, storageField, passwordField, actions);
  return row;
}

async function loadUsers() {
  const data = await req("/api/admin/users");
  const root = $("#users-list");
  root.replaceChildren();
  $("#user-count").textContent = `${data.users.length} ${data.users.length === 1 ? "user" : "users"}`;
  if (!data.users.length) {
    const empty = document.createElement("p");
    empty.className = "muted users-empty";
    empty.textContent = "No user accounts found.";
    root.append(empty);
    return;
  }
  for (const user of data.users) root.append(createUserRow(user));
}

$("#add-user-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = {
    email: $("#new-email").value,
    username: $("#new-username").value,
    password: $("#new-password").value,
    status: $("#new-role").value,
  };
  if ($("#new-capacity").value !== "") body.storage_capacity_gb = Number($("#new-capacity").value);
  try {
    await req("/api/admin/users", jsonRequest("POST", body));
    event.target.reset();
    say("#user-result", "User account created.");
    await loadUsers();
  } catch (error) {
    say("#user-result", error.message, true);
  }
});

$("#confirm-delete").addEventListener("click", async (event) => {
  event.preventDefault();
  if (!pendingDelete) return;
  const user = pendingDelete;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await req(`/api/admin/users/${encodeURIComponent(user.email)}`, { method: "DELETE" });
    $("#delete-user-dialog").close();
    say("#users-message", `Deleted ${user.username} and their workspace.`);
    pendingDelete = null;
    await loadUsers();
  } catch (error) {
    $("#delete-user-dialog").close();
    say("#users-message", error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("#delete-user-dialog").addEventListener("close", () => { pendingDelete = null; });
$("#logout").addEventListener("click", async () => {
  try { await req("/api/logout", { method: "POST" }); }
  finally { location.replace("/"); }
});

req("/api/me").then((data) => {
  $("#username").textContent = data.user.username;
  $("#monitor-link").classList.toggle("hidden", !data.config);
  if (!data.config) location.replace("/");
}).catch(() => location.replace("/"));
loadUsers().catch((error) => say("#users-message", error.message, true));
(() => {
  const script = document.createElement("script");
  script.src = "/public/navigation.js";
  document.body.append(script);
})();
