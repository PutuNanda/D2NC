const $ = (selector) => document.querySelector(selector);

const directoryView = $("#directory-view");
const profileView = $("#profile-view");
const usersCount = $("#users-count");
const userSearchInput = $("#user-search");
const clearSearchBtn = $("#clear-search");
const refreshUsersBtn = $("#refresh-users");
const directoryMessage = $("#directory-message");
const usersGrid = $("#global-users-grid");

const backToUsersBtn = $("#back-to-users");
const profileAvatarBtn = $("#profile-avatar-btn");
const profileAvatarImg = $("#profile-avatar");
const profileUsernameEl = $("#profile-username");
const profileRoleBadge = $("#profile-role-badge");
const profileSelfBadge = $("#profile-self-badge");
const profileSummaryEl = $("#profile-summary");
const viewProfilePhotoBtn = $("#view-profile-photo-btn");
const manageOwnFilesLink = $("#manage-own-files-link");

const projectRefreshBtn = $("#project-refresh");
const projectUpBtn = $("#project-up");
const projectBreadcrumbs = $("#project-breadcrumbs");
const projectList = $("#project-list");
const projectMessage = $("#project-message");

const lightbox = $("#photo-lightbox");
const lightboxTitle = $("#lightbox-title");
const lightboxStage = $("#lightbox-stage");
const lightboxImage = $("#lightbox-image");
const lightboxDownload = $("#lightbox-download");
const lightboxZoomOut = $("#lightbox-zoom-out");
const lightboxZoomReset = $("#lightbox-zoom-reset");
const lightboxZoomIn = $("#lightbox-zoom-in");

const mediaDialog = $("#media-preview-dialog");
const mediaTitle = $("#media-preview-title");
const mediaDownload = $("#media-preview-download");
const mediaBody = $("#media-preview-body");

let allUsers = [];
let currentProfile = null;
let currentProjectPath = "";
let currentProjectParent = "";

let lightboxZoom = 1;
let lightboxBaseWidth = 0;
let lightboxBaseHeight = 0;
let lightboxDragging = false;
let lightboxDidDrag = false;
let lightboxDragStartX = 0;
let lightboxDragStartY = 0;
let lightboxStartScrollLeft = 0;
let lightboxStartScrollTop = 0;
const LIGHTBOX_MIN_ZOOM = 1;
const LIGHTBOX_MAX_ZOOM = 4;

const fmtBytes = (n) => {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${(n / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
};

const fmtDate = (iso) => {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

async function req(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function applyShellUser(data) {
  if (data.user?.username) $("#username").textContent = data.user.username;
  if (typeof data.can_manage === "boolean") {
    $("#users-link")?.classList.toggle("hidden", !data.can_manage);
    $("#monitor-link")?.classList.toggle("hidden", !data.can_manage);
  }
  if (typeof data.active_users === "number") {
    $("#active-users").textContent = `${data.active_users} active user${data.active_users === 1 ? "" : "s"}`;
  }
}

function setMessage(el, text = "", tone = "") {
  el.textContent = text;
  const isError = tone === true || tone === "error";
  const isSuccess = tone === "success";
  el.classList.toggle("error", isError && Boolean(text));
  el.classList.toggle("success", isSuccess && Boolean(text));
}

async function copyItemToWorkspace(profile, item, buttonEl) {
  const originalText = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = "Copying…";
  setMessage(projectMessage, `Copying "${item.name}" to your Workstation…`);
  try {
    const result = await req(`/api/global-users/${encodeURIComponent(profile.id)}/copy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: item.path }),
    });
    const copied = result.copied || {};
    const destPath = copied.path || `workstation/${item.name}`;
    const label = copied.type === "folder"
      ? `Copied folder "${copied.name || item.name}" (${copied.files_copied || 0} file${copied.files_copied === 1 ? "" : "s"}) to ${destPath}.`
      : `Copied "${copied.name || item.name}" to ${destPath}.`;
    setMessage(projectMessage, label, "success");
    buttonEl.textContent = "Added ✓";
    buttonEl.classList.add("added");
    setTimeout(() => {
      buttonEl.textContent = originalText;
      buttonEl.classList.remove("added");
      buttonEl.disabled = false;
    }, 2400);
  } catch (error) {
    setMessage(projectMessage, error.message, "error");
    buttonEl.textContent = originalText;
    buttonEl.disabled = false;
  }
}

function fileIconFor(item) {
  if (item.type === "folder") return "📁";
  if (item.preview_kind === "audio") return "🎵";
  if (item.preview_kind === "image") return "🖼️";
  if (item.preview_kind === "video") return "🎬";
  if ([".zip", ".rar", ".7z", ".tar", ".gz"].includes(item.extension)) return "🗜️";
  if ([".pdf", ".txt", ".md", ".doc", ".docx"].includes(item.extension)) return "📄";
  return "📦";
}

function extractUserIdFromUrl() {
  const match = window.location.pathname.match(/^\/global-users\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : null;
}

function measureLightboxBaseSize() {
  const wasZoomed = lightboxImage.classList.contains("is-zoomed");
  if (wasZoomed) {
    lightboxImage.classList.remove("is-zoomed");
    lightboxImage.style.width = "";
    lightboxImage.style.height = "";
  }
  const rect = lightboxImage.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    lightboxBaseWidth = rect.width;
    lightboxBaseHeight = rect.height;
  } else {
    lightboxBaseWidth = lightboxImage.naturalWidth || 360;
    lightboxBaseHeight = lightboxImage.naturalHeight || 360;
  }
}

function applyLightboxZoom(nextZoom, preserveCenter = true) {
  const clamped = Math.max(LIGHTBOX_MIN_ZOOM, Math.min(LIGHTBOX_MAX_ZOOM, Math.round(nextZoom * 100) / 100));
  let ratioX = 0.5;
  let ratioY = 0.5;
  if (preserveCenter && lightboxStage.scrollWidth > 0 && lightboxStage.scrollHeight > 0 && lightboxZoom > 1) {
    ratioX = (lightboxStage.scrollLeft + lightboxStage.clientWidth / 2) / lightboxStage.scrollWidth;
    ratioY = (lightboxStage.scrollTop + lightboxStage.clientHeight / 2) / lightboxStage.scrollHeight;
  }

  lightboxZoom = clamped;
  lightboxZoomReset.textContent = `${Math.round(lightboxZoom * 100)}%`;
  lightboxZoomOut.disabled = lightboxZoom <= LIGHTBOX_MIN_ZOOM;
  lightboxZoomIn.disabled = lightboxZoom >= LIGHTBOX_MAX_ZOOM;

  if (lightboxZoom <= LIGHTBOX_MIN_ZOOM) {
    lightboxImage.classList.remove("is-zoomed");
    lightboxStage.classList.remove("is-zoomed", "is-dragging");
    lightboxImage.style.width = "";
    lightboxImage.style.height = "";
    lightboxStage.scrollLeft = 0;
    lightboxStage.scrollTop = 0;
    return;
  }

  if (!lightboxBaseWidth || !lightboxBaseHeight) measureLightboxBaseSize();
  lightboxImage.classList.add("is-zoomed");
  lightboxStage.classList.add("is-zoomed");
  lightboxImage.style.width = `${Math.round(lightboxBaseWidth * lightboxZoom)}px`;
  lightboxImage.style.height = `${Math.round(lightboxBaseHeight * lightboxZoom)}px`;

  requestAnimationFrame(() => {
    lightboxStage.scrollLeft = Math.max(0, ratioX * lightboxStage.scrollWidth - lightboxStage.clientWidth / 2);
    lightboxStage.scrollTop = Math.max(0, ratioY * lightboxStage.scrollHeight - lightboxStage.clientHeight / 2);
  });
}

function openPhotoLightbox(url, title, options = {}) {
  const isProfile = Boolean(options.isProfile);
  lightboxBaseWidth = 0;
  lightboxBaseHeight = 0;
  applyLightboxZoom(1, false);
  lightboxImage.classList.toggle("is-profile", isProfile);
  lightboxTitle.textContent = title || "Photo preview";
  lightboxImage.src = url;
  lightboxImage.alt = title || "Photo preview";
  lightboxDownload.href = options.downloadUrl || url;
  lightboxDownload.setAttribute("download", options.downloadName || "image.png");
  if (!lightbox.open) lightbox.showModal();
  if (lightboxImage.complete && lightboxImage.naturalWidth > 0) {
    requestAnimationFrame(measureLightboxBaseSize);
  }
}

function openMediaPreview(kind, previewUrl, downloadUrl, name) {
  mediaTitle.textContent = name || "File preview";
  mediaDownload.href = downloadUrl;
  mediaDownload.setAttribute("download", name || "file");
  mediaBody.replaceChildren();
  if (kind === "audio") {
    const audio = document.createElement("audio");
    audio.src = previewUrl;
    audio.controls = true;
    audio.autoplay = false;
    mediaBody.append(audio);
  } else if (kind === "video") {
    const video = document.createElement("video");
    video.src = previewUrl;
    video.controls = true;
    video.playsInline = true;
    mediaBody.append(video);
  }
  if (!mediaDialog.open) mediaDialog.showModal();
}

function renderDirectory() {
  const query = userSearchInput.value.trim().toLowerCase();
  clearSearchBtn.classList.toggle("hidden", !query);

  const filtered = query
    ? allUsers.filter((u) => (u.username || "").toLowerCase().includes(query))
    : allUsers;

  if (query) {
    usersCount.textContent = `${filtered.length} of ${allUsers.length} user${allUsers.length === 1 ? "" : "s"}`;
  } else {
    usersCount.textContent = `${allUsers.length} registered user${allUsers.length === 1 ? "" : "s"}`;
  }

  usersGrid.replaceChildren();

  if (!filtered.length) {
    const empty = document.createElement("p");
    empty.className = "gu-empty";
    empty.textContent = query
      ? `No users matched "${userSearchInput.value.trim()}".`
      : "No registered users found.";
    usersGrid.append(empty);
    return;
  }

  for (const user of filtered) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "gu-user-card";
    card.setAttribute("aria-label", `Open public profile of ${user.username}`);

    const avatar = document.createElement("img");
    avatar.className = "gu-user-avatar";
    avatar.src = user.avatar_url || "/public/default-avatar.svg";
    avatar.alt = "";
    avatar.loading = "lazy";

    const body = document.createElement("div");
    body.className = "gu-user-card-body";

    const nameRow = document.createElement("div");
    nameRow.className = "gu-user-name-row";
    const nameEl = document.createElement("span");
    nameEl.className = "gu-user-name";
    nameEl.textContent = user.username;
    nameEl.title = user.username;
    nameRow.append(nameEl);

    if (user.role === "admin") {
      const badge = document.createElement("span");
      badge.className = "gu-role-badge";
      badge.textContent = "Admin";
      nameRow.append(badge);
    }
    if (user.is_self) {
      const selfBadge = document.createElement("span");
      selfBadge.className = "gu-self-badge";
      selfBadge.textContent = "You";
      nameRow.append(selfBadge);
    }

    const meta = document.createElement("span");
    meta.className = "gu-user-meta";
    const count = Number(user.public_files_count || 0);
    meta.textContent = count > 0
      ? `Public Project · ${count} file${count === 1 ? "" : "s"}`
      : "Public Project · Empty";

    body.append(nameRow, meta);

    const arrow = document.createElement("span");
    arrow.className = "gu-card-arrow";
    arrow.textContent = "→";
    arrow.setAttribute("aria-hidden", "true");

    card.append(avatar, body, arrow);
    card.addEventListener("click", () => {
      openUserProfile(user.id, "", true);
    });
    usersGrid.append(card);
  }
}

async function loadDirectory(showLoading = false) {
  if (showLoading) setMessage(directoryMessage, "Loading users…");
  else setMessage(directoryMessage, "");
  try {
    const data = await req("/api/global-users");
    applyShellUser(data);
    allUsers = Array.isArray(data.users) ? data.users : [];
    setMessage(directoryMessage, "");
    renderDirectory();
  } catch (error) {
    setMessage(directoryMessage, error.message, true);
  }
}

function renderBreadcrumbs(relPath) {
  projectBreadcrumbs.replaceChildren();
  const segments = relPath ? relPath.split("/").filter(Boolean) : [];

  const rootBtn = document.createElement("button");
  rootBtn.type = "button";
  rootBtn.className = `gu-crumb${segments.length === 0 ? " current" : ""}`;
  rootBtn.textContent = "Public Project";
  if (segments.length > 0) {
    rootBtn.addEventListener("click", () => {
      if (currentProfile) void loadPublicProfile(currentProfile.id, "");
    });
  } else {
    rootBtn.disabled = true;
  }
  projectBreadcrumbs.append(rootBtn);

  let running = "";
  segments.forEach((segment, index) => {
    running = running ? `${running}/${segment}` : segment;
    const targetPath = running;
    const sep = document.createElement("span");
    sep.className = "gu-crumb-sep";
    sep.textContent = "/";
    sep.setAttribute("aria-hidden", "true");
    projectBreadcrumbs.append(sep);

    const btn = document.createElement("button");
    btn.type = "button";
    const isLast = index === segments.length - 1;
    btn.className = `gu-crumb${isLast ? " current" : ""}`;
    btn.textContent = segment;
    if (!isLast) {
      btn.addEventListener("click", () => {
        if (currentProfile) void loadPublicProfile(currentProfile.id, targetPath);
      });
    } else {
      btn.disabled = true;
    }
    projectBreadcrumbs.append(btn);
  });
}

function renderProjectListing(profile, project) {
  currentProjectPath = project.path || "";
  currentProjectParent = project.parent || "";
  projectUpBtn.disabled = !currentProjectPath;
  renderBreadcrumbs(currentProjectPath);

  projectList.replaceChildren();
  const items = Array.isArray(project.items) ? project.items : [];

  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "gu-empty";
    empty.textContent = currentProjectPath
      ? "This subfolder is empty."
      : profile.is_self
        ? "Your Public Project folder is empty. Add files to \"Public Project\" in File Manager to share them here."
        : `${profile.username} hasn't shared any files in Public Project yet.`;
    projectList.append(empty);
    return;
  }

  for (const item of items) {
    const row = document.createElement("div");
    row.className = "gu-file-row";

    const nameCell = document.createElement("div");
    nameCell.className = "gu-file-name-cell";

    const icon = document.createElement("span");
    icon.className = "gu-file-icon";
    icon.textContent = fileIconFor(item);
    icon.setAttribute("aria-hidden", "true");

    if (item.type === "folder") {
      const folderBtn = document.createElement("button");
      folderBtn.type = "button";
      folderBtn.className = "gu-file-name-btn";
      folderBtn.textContent = item.name;
      folderBtn.title = `Open folder ${item.name}`;
      folderBtn.addEventListener("click", () => {
        void loadPublicProfile(profile.id, item.path);
      });
      nameCell.append(icon, folderBtn);
    } else {
      const nameSpan = document.createElement("span");
      nameSpan.className = "gu-file-name-text";
      nameSpan.textContent = item.name;
      nameSpan.title = item.name;
      nameCell.append(icon, nameSpan);
    }

    const sizeCell = document.createElement("span");
    sizeCell.className = "gu-file-cell-muted";
    sizeCell.textContent = fmtBytes(item.size);

    const modCell = document.createElement("span");
    modCell.className = "gu-file-cell-muted";
    modCell.textContent = fmtDate(item.modified_at);

    const actions = document.createElement("div");
    actions.className = "gu-file-actions";

    const addWorkspaceBtn = document.createElement("button");
    addWorkspaceBtn.type = "button";
    addWorkspaceBtn.className = "button button-subtle gu-add-workspace-btn";
    addWorkspaceBtn.textContent = "Add to My Workspace";
    addWorkspaceBtn.title = `Copy "${item.name}" directly to your Workstation folder`;
    addWorkspaceBtn.addEventListener("click", () => {
      void copyItemToWorkspace(profile, item, addWorkspaceBtn);
    });

    if (item.type === "folder") {
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "button button-subtle";
      openBtn.textContent = "Open";
      openBtn.addEventListener("click", () => {
        void loadPublicProfile(profile.id, item.path);
      });
      actions.append(openBtn, addWorkspaceBtn);
    } else {
      const encodedId = encodeURIComponent(profile.id);
      const encodedPath = encodeURIComponent(item.path);
      const downloadUrl = `/api/global-users/${encodedId}/download?path=${encodedPath}`;
      const previewUrl = `/api/global-users/${encodedId}/preview?path=${encodedPath}`;

      if (item.preview_kind === "image") {
        const previewBtn = document.createElement("button");
        previewBtn.type = "button";
        previewBtn.className = "button button-subtle";
        previewBtn.textContent = "Preview";
        previewBtn.addEventListener("click", () => {
          openPhotoLightbox(previewUrl, item.name, {
            isProfile: false,
            downloadUrl,
            downloadName: item.name,
          });
        });
        actions.append(previewBtn);
      } else if (item.preview_kind === "audio" || item.preview_kind === "video") {
        const previewBtn = document.createElement("button");
        previewBtn.type = "button";
        previewBtn.className = "button button-subtle";
        previewBtn.textContent = "Play";
        previewBtn.addEventListener("click", () => {
          openMediaPreview(item.preview_kind, previewUrl, downloadUrl, item.name);
        });
        actions.append(previewBtn);
      }

      const dlLink = document.createElement("a");
      dlLink.className = "button";
      dlLink.href = downloadUrl;
      dlLink.setAttribute("download", item.name);
      dlLink.textContent = "Download";
      actions.append(addWorkspaceBtn, dlLink);
    }

    row.append(nameCell, sizeCell, modCell, actions);
    projectList.append(row);
  }
}

async function loadPublicProfile(folderId, relPath = "") {
  setMessage(projectMessage, "Loading Public Project…");
  try {
    const query = relPath ? `?path=${encodeURIComponent(relPath)}` : "";
    const data = await req(`/api/global-users/${encodeURIComponent(folderId)}${query}`);
    applyShellUser(data);
    const profile = data.profile;
    currentProfile = profile;

    document.title = `${profile.username} · Global Users · D2NC Studios`;
    profileAvatarImg.src = profile.avatar_url || "/public/default-avatar.svg";
    profileAvatarImg.alt = `${profile.username} profile photo`;
    profileUsernameEl.textContent = profile.username;
    profileRoleBadge.classList.toggle("hidden", profile.role !== "admin");
    profileSelfBadge.classList.toggle("hidden", !profile.is_self);
    manageOwnFilesLink.classList.toggle("hidden", !profile.is_self);

    const count = Number(profile.public_files_count || 0);
    profileSummaryEl.textContent = count > 0
      ? `Public Project contains ${count} file${count === 1 ? "" : "s"} available to view and download (read-only).`
      : "No files in Public Project yet (read-only public view).";

    setMessage(projectMessage, "");
    renderProjectListing(profile, data.project || { path: "", parent: "", items: [] });
  } catch (error) {
    setMessage(projectMessage, error.message, true);
    projectList.replaceChildren();
  }
}

function showDirectoryView(pushUrl = false) {
  currentProfile = null;
  currentProjectPath = "";
  currentProjectParent = "";
  profileView.classList.add("hidden");
  directoryView.classList.remove("hidden");
  document.title = "Global Users · D2NC Studios";
  if (pushUrl && window.location.pathname !== "/global-users") {
    history.pushState({ view: "directory" }, "", "/global-users");
  }
  void loadDirectory(allUsers.length === 0);
}

function openUserProfile(folderId, relPath = "", pushUrl = false) {
  directoryView.classList.add("hidden");
  profileView.classList.remove("hidden");
  const targetUrl = `/global-users/${encodeURIComponent(folderId)}`;
  if (pushUrl && window.location.pathname !== targetUrl) {
    history.pushState({ view: "profile", userId: folderId }, "", targetUrl);
  }
  void loadPublicProfile(folderId, relPath);
}

function triggerCurrentProfilePhoto() {
  if (!currentProfile) return;
  const avatarUrl = currentProfile.avatar_url || "/public/default-avatar.svg";
  const safeName = (currentProfile.username || "user")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-|-$/g, "") || "user";
  const ext = avatarUrl.endsWith(".svg") ? "svg" : "png";
  openPhotoLightbox(avatarUrl, `${currentProfile.username} — Profile Photo`, {
    isProfile: true,
    downloadUrl: avatarUrl,
    downloadName: `${safeName}-profile.${ext}`,
  });
}

userSearchInput.addEventListener("input", renderDirectory);
clearSearchBtn.addEventListener("click", () => {
  userSearchInput.value = "";
  renderDirectory();
  userSearchInput.focus();
});
refreshUsersBtn.addEventListener("click", () => void loadDirectory(true));

backToUsersBtn.addEventListener("click", () => showDirectoryView(true));
profileAvatarBtn.addEventListener("click", triggerCurrentProfilePhoto);
viewProfilePhotoBtn.addEventListener("click", triggerCurrentProfilePhoto);

projectRefreshBtn.addEventListener("click", () => {
  if (currentProfile) void loadPublicProfile(currentProfile.id, currentProjectPath);
});
projectUpBtn.addEventListener("click", () => {
  if (currentProfile && currentProjectPath) {
    void loadPublicProfile(currentProfile.id, currentProjectParent);
  }
});

lightboxImage.addEventListener("load", () => {
  if (lightbox.open && lightboxZoom <= 1) measureLightboxBaseSize();
});
lightboxZoomIn.addEventListener("click", () => applyLightboxZoom(lightboxZoom + 0.5));
lightboxZoomOut.addEventListener("click", () => applyLightboxZoom(lightboxZoom - 0.5));
lightboxZoomReset.addEventListener("click", () => applyLightboxZoom(1));

lightboxImage.addEventListener("click", () => {
  if (lightboxDidDrag) {
    lightboxDidDrag = false;
    return;
  }
  applyLightboxZoom(lightboxZoom <= 1 ? 2 : 1);
});

lightboxStage.addEventListener("wheel", (event) => {
  if (!lightbox.open) return;
  event.preventDefault();
  applyLightboxZoom(lightboxZoom + (event.deltaY < 0 ? 0.25 : -0.25));
}, { passive: false });

lightboxStage.addEventListener("pointerdown", (event) => {
  lightboxDidDrag = false;
  if (lightboxZoom <= 1 || event.button !== 0) return;
  lightboxDragging = true;
  lightboxDragStartX = event.clientX;
  lightboxDragStartY = event.clientY;
  lightboxStartScrollLeft = lightboxStage.scrollLeft;
  lightboxStartScrollTop = lightboxStage.scrollTop;
  lightboxStage.classList.add("is-dragging");
  lightboxStage.setPointerCapture(event.pointerId);
});

lightboxStage.addEventListener("pointermove", (event) => {
  if (!lightboxDragging) return;
  const dx = event.clientX - lightboxDragStartX;
  const dy = event.clientY - lightboxDragStartY;
  if (Math.abs(dx) > 4 || Math.abs(dy) > 4) lightboxDidDrag = true;
  lightboxStage.scrollLeft = lightboxStartScrollLeft - dx;
  lightboxStage.scrollTop = lightboxStartScrollTop - dy;
});

function stopLightboxDrag(event) {
  if (!lightboxDragging) return;
  lightboxDragging = false;
  lightboxStage.classList.remove("is-dragging");
  if (event?.pointerId !== undefined && lightboxStage.hasPointerCapture?.(event.pointerId)) {
    lightboxStage.releasePointerCapture(event.pointerId);
  }
}

lightboxStage.addEventListener("pointerup", stopLightboxDrag);
lightboxStage.addEventListener("pointercancel", stopLightboxDrag);

lightbox.addEventListener("close", () => {
  lightboxDragging = false;
  lightboxDidDrag = false;
  applyLightboxZoom(1, false);
});

$("#lightbox-close").addEventListener("click", () => lightbox.close());
lightbox.addEventListener("click", (event) => {
  if (event.target === lightbox) lightbox.close();
});

document.addEventListener("keydown", (event) => {
  if (!lightbox.open) return;
  if (event.key === "+" || event.key === "=") {
    event.preventDefault();
    applyLightboxZoom(lightboxZoom + 0.5);
  } else if (event.key === "-" || event.key === "_") {
    event.preventDefault();
    applyLightboxZoom(lightboxZoom - 0.5);
  } else if (event.key === "0") {
    event.preventDefault();
    applyLightboxZoom(1);
  }
});

$("#media-preview-close").addEventListener("click", () => mediaDialog.close());
mediaDialog.addEventListener("click", (event) => {
  if (event.target === mediaDialog) mediaDialog.close();
});
mediaDialog.addEventListener("close", () => {
  mediaBody.replaceChildren();
});

window.addEventListener("popstate", () => {
  const userId = extractUserIdFromUrl();
  if (userId) openUserProfile(userId, "", false);
  else showDirectoryView(false);
});

const initialUserId = extractUserIdFromUrl();
if (initialUserId) {
  openUserProfile(initialUserId, "", false);
} else {
  showDirectoryView(false);
}
