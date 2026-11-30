const $ = (selector) => document.querySelector(selector);
const chatShell = $("#chat-shell");
const dropOverlay = $("#chat-drop-overlay");
const messagesRoot = $("#chat-messages");
const chatForm = $("#chat-form");
const chatInput = $("#chat-input");
const chatFileInput = $("#chat-file-input");
const attachBtn = $("#attach-btn");
const stickerBtn = $("#sticker-btn");
const sendButton = $("#chat-send");
const errorLine = $("#chat-error");
const replyBanner = $("#reply-banner");
const replyAuthor = $("#reply-banner-author");
const replyText = $("#reply-banner-text");
const attachmentTray = $("#attachment-tray");
const uploadProgress = $("#chat-upload-progress");
const uploadLabel = $("#chat-upload-label");
const uploadPercent = $("#chat-upload-percent");
const uploadBar = $("#chat-upload-bar");
const jumpLatest = $("#jump-latest");
const connectionBadge = $("#chat-connection");
const stickerPicker = $("#sticker-picker");
const stickerGrid = $("#sticker-grid");
const stickerStatus = $("#sticker-status");
const tabBuiltin = $("#tab-builtin");
const tabCustom = $("#tab-custom");
const uploadStickerBtn = $("#upload-sticker-btn");
const stickerUploadInput = $("#sticker-upload-input");
const closeStickerBtn = $("#close-sticker-picker");
const profileMenu = $("#profile-menu");
const profileMenuAvatar = $("#profile-menu-avatar");
const profileMenuName = $("#profile-menu-name");
const profileMenuRole = $("#profile-menu-role");
const profileMenuViewPhoto = $("#profile-menu-view-photo");
const lightbox = $("#chat-lightbox");
const lightboxTitle = $("#lightbox-title");
const lightboxStage = $("#lightbox-stage");
const lightboxImage = $("#lightbox-image");
const lightboxDownload = $("#lightbox-download");
const lightboxZoomOut = $("#lightbox-zoom-out");
const lightboxZoomReset = $("#lightbox-zoom-reset");
const lightboxZoomIn = $("#lightbox-zoom-in");

const MAX_ATTACHMENTS = 4;

const BUILTIN_STICKERS = [
  { id: "fire", label: "Fire", icon: "🔥", caption: "FIRE!", bg1: "#ff7b47", bg2: "#d93848" },
  { id: "studio", label: "Studio Mix", icon: "🎚️", caption: "MIXING", bg1: "#7f85ff", bg2: "#4b55c7" },
  { id: "headphones", label: "Headphones", icon: "🎧", caption: "LISTEN", bg1: "#4ecdc4", bg2: "#2c7da0" },
  { id: "gg", label: "GG", icon: "🏆", caption: "GG!", bg1: "#f5b841", bg2: "#d97706" },
  { id: "laugh", label: "Haha", icon: "😂", caption: "HAHA", bg1: "#f7c948", bg2: "#e07a24" },
  { id: "love", label: "Love", icon: "❤️", caption: "LOVE", bg1: "#ff6b9d", bg2: "#c92a5b" },
  { id: "thumbsup", label: "Nice", icon: "👍", caption: "NICE!", bg1: "#5ad8a6", bg2: "#1f9d74" },
  { id: "cool", label: "Cool", icon: "😎", caption: "COOL", bg1: "#63b3ed", bg2: "#3b5bdb" },
  { id: "wow", label: "Mind Blown", icon: "🤯", caption: "WHOA!", bg1: "#c084fc", bg2: "#7e22ce" },
  { id: "coffee", label: "Coffee", icon: "☕", caption: "COFFEE", bg1: "#c88a55", bg2: "#7c4a26" },
  { id: "party", label: "Party", icon: "🎉", caption: "PARTY!", bg1: "#ff7eb3", bg2: "#7c5cff" },
  { id: "wave", label: "Hello", icon: "👋", caption: "HELLO!", bg1: "#60d394", bg2: "#2d9cdb" },
  { id: "rocket", label: "Rocket", icon: "🚀", caption: "LET'S GO", bg1: "#6c8cff", bg2: "#4338ca" },
  { id: "hundred", label: "100%", icon: "💯", caption: "100%", bg1: "#ff6b6b", bg2: "#b91c1c" },
  { id: "music", label: "Vibes", icon: "🎵", caption: "VIBES", bg1: "#a78bfa", bg2: "#5b21b6" },
  { id: "sleepy", label: "Sleepy", icon: "😴", caption: "ZZZ...", bg1: "#64748b", bg2: "#334155" },
];

const BUILTIN_STICKER_MAP = new Map(BUILTIN_STICKERS.map((s) => [s.id, s]));

function builtinStickerDataUri(stickerId) {
  const s = BUILTIN_STICKER_MAP.get(stickerId);
  if (!s) return "/public/default-avatar.svg";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${s.bg1}"/>
        <stop offset="100%" stop-color="${s.bg2}"/>
      </linearGradient>
    </defs>
    <rect x="10" y="10" width="140" height="140" rx="34" fill="url(#g)" stroke="#ffffff33" stroke-width="4"/>
    <text x="80" y="92" text-anchor="middle" font-size="64">${s.icon}</text>
    <rect x="28" y="114" width="104" height="24" rx="12" fill="#0d1017aa"/>
    <text x="80" y="131" text-anchor="middle" fill="#ffffff" font-family="Inter,Segoe UI,sans-serif" font-size="13" font-weight="800" letter-spacing="1">${s.caption}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

let selfAvatarId = "";
let canManage = false;
let replyTarget = null;
let pendingFiles = [];
let customStickers = [];
let activeStickerTab = "builtin";
let isSending = false;
let dragDepth = 0;
let activeProfileTarget = null;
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

const renderedIds = new Set();
const messageStore = new Map();
let lastRenderedDayKey = "";

const fmtBytes = (n) => {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${(n / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
};

async function req(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function showError(text = "") {
  errorLine.textContent = text;
  errorLine.classList.toggle("error", Boolean(text));
}

function showStickerStatus(text = "", isError = false) {
  stickerStatus.textContent = text;
  stickerStatus.classList.toggle("error", isError);
}

function isNearBottom() {
  return messagesRoot.scrollHeight - messagesRoot.scrollTop - messagesRoot.clientHeight < 90;
}

function scrollToBottom(smooth = false) {
  messagesRoot.scrollTo({
    top: messagesRoot.scrollHeight,
    behavior: smooth ? "smooth" : "auto",
  });
  jumpLatest.classList.add("hidden");
}

function formatDayLabel(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(date, now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

function dayKey(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function formatTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function summaryForMessage(msg) {
  const snippet = (msg.message || "").replace(/\s+/g, " ").trim();
  if (snippet) return snippet.length > 140 ? `${snippet.slice(0, 137)}...` : snippet;
  if (msg.sticker) return `[Sticker] ${msg.sticker.label || "Sticker"}`;
  if (msg.attachments?.length) {
    const first = msg.attachments[0];
    const kind = first.kind ? first.kind[0].toUpperCase() + first.kind.slice(1) : "Media";
    const extra = msg.attachments.length > 1 ? ` (+${msg.attachments.length - 1})` : "";
    return `[${kind}] ${first.name || ""}${extra}`.trim();
  }
  return "Message";
}

function setReply(message) {
  replyTarget = message;
  if (!message) {
    replyBanner.classList.add("hidden");
    return;
  }
  replyAuthor.textContent = `Replying to ${message.username}`;
  replyText.textContent = summaryForMessage(message);
  replyBanner.classList.remove("hidden");
  chatInput.focus();
}

function closeProfileMenu() {
  if (!profileMenu) return;
  if (activeProfileTarget?.triggerEl) {
    activeProfileTarget.triggerEl.setAttribute("aria-expanded", "false");
  }
  activeProfileTarget = null;
  profileMenu.classList.add("hidden");
}

function positionProfileMenu(triggerEl, alignRight = false) {
  const triggerRect = triggerEl.getBoundingClientRect();
  const menuRect = profileMenu.getBoundingClientRect();
  const margin = 10;
  let left = alignRight ? triggerRect.right - menuRect.width : triggerRect.left;
  left = Math.max(margin, Math.min(left, window.innerWidth - menuRect.width - margin));
  let top = triggerRect.bottom + 6;
  if (top + menuRect.height > window.innerHeight - margin) {
    top = Math.max(margin, triggerRect.top - menuRect.height - 6);
  }
  profileMenu.style.left = `${Math.round(left)}px`;
  profileMenu.style.top = `${Math.round(top)}px`;
}

function openProfileMenu(profile, triggerEl) {
  if (activeProfileTarget && activeProfileTarget.triggerEl === triggerEl && !profileMenu.classList.contains("hidden")) {
    closeProfileMenu();
    return;
  }
  closeProfileMenu();
  activeProfileTarget = { ...profile, triggerEl };
  profileMenuAvatar.src = profile.avatarUrl || "/public/default-avatar.svg";
  profileMenuName.textContent = profile.isSelf ? `${profile.username} (You)` : profile.username;
  profileMenuRole.classList.toggle("hidden", profile.role !== "admin");
  profileMenu.classList.remove("hidden");
  triggerEl.setAttribute("aria-expanded", "true");
  positionProfileMenu(triggerEl, Boolean(profile.isSelf));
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

function openLightbox(url, name, options = {}) {
  const isProfile = Boolean(options.isProfile);
  const titleText = name || (isProfile ? "Profile Photo" : "Image preview");
  const downloadName = options.downloadName || name || (isProfile ? "profile-photo.png" : "image");

  lightboxBaseWidth = 0;
  lightboxBaseHeight = 0;
  applyLightboxZoom(1, false);
  lightboxImage.classList.toggle("is-profile", isProfile);
  lightboxTitle.textContent = titleText;
  lightboxImage.src = url;
  lightboxImage.alt = titleText;
  lightboxDownload.href = url;
  lightboxDownload.setAttribute("download", downloadName);
  if (!lightbox.open) lightbox.showModal();
  if (lightboxImage.complete && lightboxImage.naturalWidth > 0) {
    requestAnimationFrame(measureLightboxBaseSize);
  }
}

function jumpToMessage(messageId) {
  const target = messagesRoot.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
  if (!target) return;
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.classList.remove("highlight");
  void target.offsetWidth;
  target.classList.add("highlight");
  setTimeout(() => target.classList.remove("highlight"), 1400);
}

function renderEmptyState() {
  if (renderedIds.size > 0) return;
  messagesRoot.replaceChildren();
  const empty = document.createElement("p");
  empty.className = "chat-empty";
  empty.textContent = "No messages yet. Say hello, share media, or send a sticker to start the conversation.";
  messagesRoot.append(empty);
  lastRenderedDayKey = "";
}

function renderMediaList(attachments) {
  if (!attachments || !attachments.length) return null;
  const wrap = document.createElement("div");
  const allImages = attachments.length > 1 && attachments.every((a) => a.kind === "image");
  wrap.className = `chat-media-list${allImages ? " multi-images" : ""}`;

  for (const att of attachments) {
    if (att.kind === "image") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chat-media-image-btn";
      btn.setAttribute("aria-label", `View ${att.name}`);
      const img = document.createElement("img");
      img.className = "chat-media-image";
      img.src = att.url;
      img.alt = att.name || "Shared image";
      img.loading = "lazy";
      btn.append(img);
      btn.addEventListener("click", () => openLightbox(att.url, att.name));
      wrap.append(btn);
    } else if (att.kind === "video") {
      const video = document.createElement("video");
      video.className = "chat-media-video";
      video.src = att.url;
      video.controls = true;
      video.playsInline = true;
      video.preload = "metadata";
      wrap.append(video);
    } else if (att.kind === "audio") {
      const card = document.createElement("div");
      card.className = "chat-media-audio";
      const head = document.createElement("div");
      head.className = "chat-audio-head";
      const title = document.createElement("span");
      title.className = "chat-audio-title";
      title.textContent = att.name || "Audio file";
      title.title = att.name || "";
      const meta = document.createElement("span");
      meta.className = "chat-audio-meta";
      const size = document.createElement("span");
      size.textContent = fmtBytes(att.size);
      const dl = document.createElement("a");
      dl.className = "chat-audio-download";
      dl.href = att.url;
      dl.setAttribute("download", att.name || "audio");
      dl.textContent = "Download";
      meta.append(size, dl);
      head.append(title, meta);
      const audio = document.createElement("audio");
      audio.src = att.url;
      audio.controls = true;
      audio.preload = "metadata";
      card.append(head, audio);
      wrap.append(card);
    }
  }
  return wrap;
}

function renderStickerElement(sticker) {
  if (!sticker || !sticker.id) return null;
  const wrap = document.createElement("div");
  wrap.className = "chat-sticker-wrap";
  const img = document.createElement("img");
  img.className = "chat-sticker-img";
  img.src = sticker.type === "custom" ? sticker.url : builtinStickerDataUri(sticker.id);
  img.alt = sticker.label || "Sticker";
  img.title = sticker.label || "Sticker";
  img.loading = "lazy";
  wrap.append(img);
  return wrap;
}

function appendMessageElement(msg) {
  if (!msg || !msg.id || renderedIds.has(msg.id)) return false;
  if (renderedIds.size === 0) messagesRoot.replaceChildren();
  renderedIds.add(msg.id);
  messageStore.set(msg.id, msg);

  const key = dayKey(msg.created_at);
  if (key && key !== lastRenderedDayKey) {
    const divider = document.createElement("div");
    divider.className = "chat-date-divider";
    divider.dataset.dayKey = key;
    divider.textContent = formatDayLabel(msg.created_at);
    messagesRoot.append(divider);
    lastRenderedDayKey = key;
  }

  const isSelf = Boolean(selfAvatarId && msg.avatar_id === selfAvatarId);
  const isPureSticker = Boolean(msg.sticker && !msg.message && !(msg.attachments && msg.attachments.length));
  const item = document.createElement("article");
  item.className = `chat-item${isSelf ? " self" : ""}${isPureSticker ? " is-sticker" : ""}`;
  item.dataset.messageId = msg.id;

  const profileInfo = {
    username: msg.username || "User",
    role: msg.role || "user",
    avatarUrl: msg.avatar_url || "/public/default-avatar.svg",
    isSelf,
  };

  const avatarBtn = document.createElement("button");
  avatarBtn.type = "button";
  avatarBtn.className = "chat-avatar-btn";
  avatarBtn.title = `View ${profileInfo.username} profile options`;
  avatarBtn.setAttribute("aria-label", `Open profile menu for ${profileInfo.username}`);
  avatarBtn.setAttribute("aria-haspopup", "menu");
  avatarBtn.setAttribute("aria-expanded", "false");

  const avatar = document.createElement("img");
  avatar.className = "chat-avatar";
  avatar.src = profileInfo.avatarUrl;
  avatar.alt = "";
  avatar.loading = "lazy";
  avatarBtn.append(avatar);
  avatarBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    openProfileMenu(profileInfo, avatarBtn);
  });

  const bubble = document.createElement("div");
  bubble.className = "chat-bubble";

  const meta = document.createElement("div");
  meta.className = "chat-meta";
  const author = document.createElement("button");
  author.type = "button";
  author.className = "chat-author";
  author.textContent = isSelf ? `${profileInfo.username} (You)` : profileInfo.username;
  author.title = `View ${profileInfo.username} profile options`;
  author.setAttribute("aria-haspopup", "menu");
  author.setAttribute("aria-expanded", "false");
  author.addEventListener("click", (event) => {
    event.stopPropagation();
    openProfileMenu(profileInfo, author);
  });
  meta.append(author);
  if (msg.role === "admin") {
    const badge = document.createElement("span");
    badge.className = "chat-role-badge";
    badge.textContent = "Admin";
    meta.append(badge);
  }
  const time = document.createElement("time");
  time.className = "chat-time";
  time.dateTime = msg.created_at;
  time.textContent = formatTime(msg.created_at);
  meta.append(time);
  bubble.append(meta);

  if (msg.reply_to && msg.reply_to.id) {
    const quote = document.createElement("button");
    quote.type = "button";
    quote.className = "chat-reply-quote";
    const quoteAuthor = document.createElement("strong");
    quoteAuthor.textContent = msg.reply_to.username;
    const quoteSnippet = document.createElement("span");
    quoteSnippet.textContent = msg.reply_to.message;
    quote.append(quoteAuthor, quoteSnippet);
    quote.addEventListener("click", () => jumpToMessage(msg.reply_to.id));
    bubble.append(quote);
  }

  const stickerEl = renderStickerElement(msg.sticker);
  if (stickerEl) bubble.append(stickerEl);

  const mediaEl = renderMediaList(msg.attachments);
  if (mediaEl) bubble.append(mediaEl);

  if (msg.message) {
    const body = document.createElement("p");
    body.className = "chat-text";
    body.textContent = msg.message;
    bubble.append(body);
  }

  const actions = document.createElement("div");
  actions.className = "chat-actions";
  const replyBtn = document.createElement("button");
  replyBtn.type = "button";
  replyBtn.className = "chat-action-btn";
  replyBtn.textContent = "Reply";
  replyBtn.addEventListener("click", () => setReply(msg));
  actions.append(replyBtn);

  if (isSelf || canManage) {
    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "chat-action-btn danger";
    deleteBtn.textContent = "Delete";
    deleteBtn.addEventListener("click", async () => {
      deleteBtn.disabled = true;
      deleteBtn.textContent = "Deleting…";
      try {
        await req(`/api/chat/messages/${encodeURIComponent(msg.id)}`, { method: "DELETE" });
        removeMessage(msg.id);
      } catch (error) {
        deleteBtn.disabled = false;
        deleteBtn.textContent = "Delete";
        showError(error.message);
      }
    });
    actions.append(deleteBtn);
  }

  bubble.append(actions);
  item.append(avatarBtn, bubble);
  messagesRoot.append(item);
  return true;
}

function rebuildMessageList() {
  const ordered = [...messageStore.values()];
  renderedIds.clear();
  lastRenderedDayKey = "";
  messagesRoot.replaceChildren();
  if (!ordered.length) {
    renderEmptyState();
    return;
  }
  for (const msg of ordered) appendMessageElement(msg);
}

function removeMessage(messageId) {
  if (!renderedIds.has(messageId)) return;
  messageStore.delete(messageId);
  if (replyTarget && replyTarget.id === messageId) setReply(null);
  rebuildMessageList();
}

function resizeInput() {
  chatInput.style.height = "auto";
  chatInput.style.height = `${Math.min(chatInput.scrollHeight, 130)}px`;
}

function revokePendingUrls() {
  for (const item of pendingFiles) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }
}

function renderAttachmentTray() {
  attachmentTray.replaceChildren();
  attachmentTray.classList.toggle("hidden", pendingFiles.length === 0);
  pendingFiles.forEach((item, index) => {
    const chip = document.createElement("div");
    chip.className = "staged-media-chip";

    let thumb;
    if (item.kind === "image" && item.previewUrl) {
      thumb = document.createElement("img");
      thumb.className = "staged-media-thumb";
      thumb.src = item.previewUrl;
      thumb.alt = "";
    } else {
      thumb = document.createElement("span");
      thumb.className = "staged-media-thumb";
      thumb.textContent = item.kind === "video" ? "🎬" : "🎵";
      thumb.setAttribute("aria-hidden", "true");
    }

    const info = document.createElement("div");
    info.className = "staged-media-info";
    const name = document.createElement("strong");
    name.textContent = item.file.name;
    name.title = item.file.name;
    const size = document.createElement("small");
    size.textContent = `${item.kind.toUpperCase()} · ${fmtBytes(item.file.size)}`;
    info.append(name, size);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "staged-media-remove";
    remove.textContent = "✕";
    remove.setAttribute("aria-label", `Remove ${item.file.name}`);
    remove.disabled = isSending;
    remove.addEventListener("click", () => {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      pendingFiles = pendingFiles.filter((_entry, i) => i !== index);
      renderAttachmentTray();
    });

    chip.append(thumb, info, remove);
    attachmentTray.append(chip);
  });
}

function detectFileKind(file) {
  const mime = (file.type || "").toLowerCase();
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (mime.startsWith("image/") || ["png", "jpg", "jpeg", "webp", "gif"].includes(ext)) return "image";
  if (mime.startsWith("audio/") || ["mp3", "wav", "ogg", "opus", "m4a", "flac", "aac"].includes(ext)) return "audio";
  if (mime.startsWith("video/") || ["mp4", "webm", "mov", "m4v", "ogv"].includes(ext)) return "video";
  return null;
}

function stageFiles(fileList) {
  showError("");
  const incoming = [...fileList];
  if (!incoming.length) return;
  for (const file of incoming) {
    if (pendingFiles.length >= MAX_ATTACHMENTS) {
      showError(`You can attach up to ${MAX_ATTACHMENTS} files per message.`);
      break;
    }
    const kind = detectFileKind(file);
    if (!kind) {
      showError(`Unsupported file: ${file.name}. Use image, video, or audio files.`);
      continue;
    }
    pendingFiles.push({
      file,
      kind,
      previewUrl: kind === "image" ? URL.createObjectURL(file) : null,
    });
  }
  renderAttachmentTray();
}

function setComposerDisabled(disabled) {
  isSending = disabled;
  sendButton.disabled = disabled;
  chatInput.disabled = disabled;
  attachBtn.disabled = disabled;
  stickerBtn.disabled = disabled;
  renderAttachmentTray();
}

function postMultipartMessage(formData) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/chat/messages");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
      uploadLabel.textContent = "Uploading media…";
      uploadPercent.textContent = `${pct}%`;
      uploadBar.style.width = `${pct}%`;
    };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* handled below */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || `Upload failed (${xhr.status}).`));
    };
    xhr.onerror = () => reject(new Error("Connection interrupted while uploading media."));
    xhr.send(formData);
  });
}

async function sendMessage() {
  if (isSending) return;
  const text = chatInput.value.trim();
  if (!text && pendingFiles.length === 0) return;

  showError("");
  closeStickerPicker();
  setComposerDisabled(true);

  try {
    let result;
    if (pendingFiles.length > 0) {
      const body = new FormData();
      if (text) body.append("message", text);
      if (replyTarget?.id) body.append("reply_to_id", replyTarget.id);
      for (const item of pendingFiles) body.append("files", item.file, item.file.name);
      uploadProgress.classList.remove("hidden");
      uploadPercent.textContent = "0%";
      uploadBar.style.width = "0%";
      result = await postMultipartMessage(body);
    } else {
      const payload = { message: text };
      if (replyTarget?.id) payload.reply_to_id = replyTarget.id;
      result = await req("/api/chat/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    }
    chatInput.value = "";
    resizeInput();
    revokePendingUrls();
    pendingFiles = [];
    setReply(null);
    if (result.message) {
      appendMessageElement(result.message);
      scrollToBottom(true);
    }
  } catch (error) {
    showError(error.message);
  } finally {
    uploadProgress.classList.add("hidden");
    setComposerDisabled(false);
    chatInput.focus();
  }
}

async function sendSticker(stickerType, stickerId) {
  if (isSending) return;
  showError("");
  closeStickerPicker();
  setComposerDisabled(true);
  try {
    const payload = { sticker_type: stickerType, sticker_id: stickerId };
    if (replyTarget?.id) payload.reply_to_id = replyTarget.id;
    const result = await req("/api/chat/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    setReply(null);
    if (result.message) {
      appendMessageElement(result.message);
      scrollToBottom(true);
    }
  } catch (error) {
    showError(error.message);
  } finally {
    setComposerDisabled(false);
    chatInput.focus();
  }
}

function renderStickerGrid() {
  stickerGrid.replaceChildren();
  showStickerStatus("");
  tabBuiltin.classList.toggle("active", activeStickerTab === "builtin");
  tabBuiltin.setAttribute("aria-selected", String(activeStickerTab === "builtin"));
  tabCustom.classList.toggle("active", activeStickerTab === "custom");
  tabCustom.setAttribute("aria-selected", String(activeStickerTab === "custom"));

  if (activeStickerTab === "builtin") {
    for (const s of BUILTIN_STICKERS) {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "sticker-tile";
      tile.title = s.label;
      const img = document.createElement("img");
      img.src = builtinStickerDataUri(s.id);
      img.alt = s.label;
      const label = document.createElement("span");
      label.textContent = s.label;
      tile.append(img, label);
      tile.addEventListener("click", () => void sendSticker("builtin", s.id));
      stickerGrid.append(tile);
    }
    return;
  }

  if (!customStickers.length) {
    const empty = document.createElement("p");
    empty.className = "sticker-empty";
    empty.textContent = "No custom stickers yet. Click “+ Add sticker” to upload PNG, WEBP, or GIF stickers.";
    stickerGrid.append(empty);
    return;
  }

  for (const s of [...customStickers].reverse()) {
    const tile = document.createElement("div");
    tile.className = "sticker-tile";
    tile.setAttribute("role", "button");
    tile.tabIndex = 0;
    tile.title = s.label;
    const img = document.createElement("img");
    img.src = s.url;
    img.alt = s.label;
    img.loading = "lazy";
    const label = document.createElement("span");
    label.textContent = s.label;
    tile.append(img, label);
    tile.addEventListener("click", () => void sendSticker("custom", s.id));
    tile.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        void sendSticker("custom", s.id);
      }
    });

    if (canManage || (selfAvatarId && s.owner_avatar_id === selfAvatarId)) {
      const del = document.createElement("button");
      del.type = "button";
      del.className = "sticker-tile-delete";
      del.textContent = "✕";
      del.title = "Delete custom sticker";
      del.setAttribute("aria-label", `Delete sticker ${s.label}`);
      del.addEventListener("click", async (event) => {
        event.stopPropagation();
        del.disabled = true;
        try {
          const data = await req(`/api/chat/stickers/${encodeURIComponent(s.id)}`, { method: "DELETE" });
          customStickers = data.custom_stickers || [];
          renderStickerGrid();
        } catch (error) {
          showStickerStatus(error.message, true);
          del.disabled = false;
        }
      });
      tile.append(del);
    }
    stickerGrid.append(tile);
  }
}

function openStickerPicker() {
  stickerPicker.classList.remove("hidden");
  stickerBtn.classList.add("active");
  stickerBtn.setAttribute("aria-expanded", "true");
  renderStickerGrid();
}

function closeStickerPicker() {
  stickerPicker.classList.add("hidden");
  stickerBtn.classList.remove("active");
  stickerBtn.setAttribute("aria-expanded", "false");
}

async function loadMessages(scrollDown = true) {
  const data = await req("/api/chat/messages");
  selfAvatarId = data.user.folder_name || "";
  canManage = Boolean(data.can_manage);
  customStickers = data.custom_stickers || [];
  $("#username").textContent = data.user.username;
  $("#users-link").classList.toggle("hidden", !canManage);
  $("#monitor-link").classList.toggle("hidden", !canManage);
  $("#active-users").textContent = `${data.active_users} active user${data.active_users === 1 ? "" : "s"}`;

  messageStore.clear();
  for (const msg of data.messages || []) {
    messageStore.set(msg.id, msg);
  }
  rebuildMessageList();
  if (!stickerPicker.classList.contains("hidden")) renderStickerGrid();
  if (scrollDown) scrollToBottom(false);
}

chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void sendMessage();
});

chatInput.addEventListener("input", resizeInput);
chatInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    void sendMessage();
  }
});

chatInput.addEventListener("paste", (event) => {
  const items = event.clipboardData?.files;
  if (items && items.length) {
    event.preventDefault();
    stageFiles(items);
  }
});

attachBtn.addEventListener("click", () => chatFileInput.click());
chatFileInput.addEventListener("change", () => {
  if (chatFileInput.files?.length) {
    stageFiles(chatFileInput.files);
    chatFileInput.value = "";
  }
});

stickerBtn.addEventListener("click", () => {
  if (stickerPicker.classList.contains("hidden")) openStickerPicker();
  else closeStickerPicker();
});
closeStickerBtn.addEventListener("click", closeStickerPicker);
tabBuiltin.addEventListener("click", () => { activeStickerTab = "builtin"; renderStickerGrid(); });
tabCustom.addEventListener("click", () => { activeStickerTab = "custom"; renderStickerGrid(); });
uploadStickerBtn.addEventListener("click", () => stickerUploadInput.click());

stickerUploadInput.addEventListener("change", async () => {
  const file = stickerUploadInput.files?.[0];
  stickerUploadInput.value = "";
  if (!file) return;
  showStickerStatus("Uploading sticker…");
  uploadStickerBtn.disabled = true;
  try {
    const body = new FormData();
    body.append("sticker", file, file.name);
    const data = await req("/api/chat/stickers", { method: "POST", body });
    customStickers = data.custom_stickers || [];
    activeStickerTab = "custom";
    renderStickerGrid();
    showStickerStatus("Sticker added.");
  } catch (error) {
    showStickerStatus(error.message, true);
  } finally {
    uploadStickerBtn.disabled = false;
  }
});

chatShell.addEventListener("dragenter", (event) => {
  if (!event.dataTransfer?.types?.includes("Files")) return;
  event.preventDefault();
  dragDepth += 1;
  dropOverlay.classList.remove("hidden");
});
chatShell.addEventListener("dragover", (event) => {
  if (!event.dataTransfer?.types?.includes("Files")) return;
  event.preventDefault();
});
chatShell.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlay.classList.add("hidden");
});
chatShell.addEventListener("drop", (event) => {
  event.preventDefault();
  dragDepth = 0;
  dropOverlay.classList.add("hidden");
  if (event.dataTransfer?.files?.length) stageFiles(event.dataTransfer.files);
});

$("#cancel-reply").addEventListener("click", () => setReply(null));
jumpLatest.addEventListener("click", () => scrollToBottom(true));
messagesRoot.addEventListener("scroll", () => {
  closeProfileMenu();
  if (isNearBottom()) jumpLatest.classList.add("hidden");
});

profileMenuViewPhoto.addEventListener("click", () => {
  if (!activeProfileTarget) return;
  const { username, avatarUrl } = activeProfileTarget;
  closeProfileMenu();
  const safeName = (username || "user").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "") || "user";
  const ext = avatarUrl.endsWith(".svg") ? "svg" : "png";
  openLightbox(avatarUrl, `${username} — Profile Photo`, {
    isProfile: true,
    downloadName: `${safeName}-profile.${ext}`,
  });
});

document.addEventListener("click", (event) => {
  if (!profileMenu.classList.contains("hidden") && !profileMenu.contains(event.target)) {
    closeProfileMenu();
  }
});

window.addEventListener("resize", closeProfileMenu);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !profileMenu.classList.contains("hidden")) {
    closeProfileMenu();
    return;
  }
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
  const delta = event.deltaY < 0 ? 0.25 : -0.25;
  applyLightboxZoom(lightboxZoom + delta);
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

function setConnectionState(live, label) {
  connectionBadge.textContent = label;
  connectionBadge.classList.toggle("live", live);
}

try {
  const socket = io({ transports: ["websocket"] });
  socket.on("connect", () => {
    setConnectionState(true, "Live");
    loadMessages(isNearBottom()).catch(() => {});
  });
  socket.on("disconnect", () => setConnectionState(false, "Reconnecting…"));
  socket.on("connect_error", () => setConnectionState(false, "Offline mode"));
  socket.on("presence:update", (data) => {
    $("#active-users").textContent = `${data.active_users} active user${data.active_users === 1 ? "" : "s"}`;
  });
  socket.on("chat:message", (msg) => {
    const shouldScroll = isNearBottom() || (selfAvatarId && msg.avatar_id === selfAvatarId);
    const added = appendMessageElement(msg);
    if (!added) return;
    if (shouldScroll) scrollToBottom(true);
    else jumpLatest.classList.remove("hidden");
  });
  socket.on("chat:deleted", (data) => {
    if (data?.id) removeMessage(data.id);
  });
  socket.on("chat:stickers-updated", (data) => {
    if (Array.isArray(data?.custom_stickers)) {
      customStickers = data.custom_stickers;
      if (!stickerPicker.classList.contains("hidden") && activeStickerTab === "custom") {
        renderStickerGrid();
      }
    }
  });
} catch {
  setConnectionState(false, "REST mode");
}

loadMessages(true).catch((error) => showError(error.message));
