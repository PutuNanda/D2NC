const $ = (selector) => document.querySelector(selector);
const messagesRoot = $("#chat-messages");
const chatForm = $("#chat-form");
const chatInput = $("#chat-input");
const sendButton = $("#chat-send");
const errorLine = $("#chat-error");
const replyBanner = $("#reply-banner");
const replyAuthor = $("#reply-banner-author");
const replyText = $("#reply-banner-text");
const jumpLatest = $("#jump-latest");
const connectionBadge = $("#chat-connection");

let selfAvatarId = "";
let canManage = false;
let replyTarget = null;
const renderedIds = new Set();
const messageStore = new Map();
let lastRenderedDayKey = "";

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

function setReply(message) {
  replyTarget = message;
  if (!message) {
    replyBanner.classList.add("hidden");
    return;
  }
  const snippet = message.message.replace(/\s+/g, " ").trim();
  replyAuthor.textContent = `Replying to ${message.username}`;
  replyText.textContent = snippet.length > 140 ? `${snippet.slice(0, 137)}...` : snippet;
  replyBanner.classList.remove("hidden");
  chatInput.focus();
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
  empty.textContent = "No messages yet. Say hello to start the conversation.";
  messagesRoot.append(empty);
  lastRenderedDayKey = "";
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
  const item = document.createElement("article");
  item.className = `chat-item${isSelf ? " self" : ""}`;
  item.dataset.messageId = msg.id;

  const avatar = document.createElement("img");
  avatar.className = "chat-avatar";
  avatar.src = msg.avatar_url || "/public/default-avatar.svg";
  avatar.alt = "";
  avatar.loading = "lazy";

  const bubble = document.createElement("div");
  bubble.className = "chat-bubble";

  const meta = document.createElement("div");
  meta.className = "chat-meta";
  const author = document.createElement("span");
  author.className = "chat-author";
  author.textContent = isSelf ? `${msg.username} (You)` : msg.username;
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

  const body = document.createElement("p");
  body.className = "chat-text";
  body.textContent = msg.message;
  bubble.append(body);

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
  item.append(avatar, bubble);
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
  chatInput.style.height = `${Math.min(chatInput.scrollHeight, 150)}px`;
}

async function loadMessages(scrollDown = true) {
  const data = await req("/api/chat/messages");
  selfAvatarId = data.user.folder_name || "";
  canManage = Boolean(data.can_manage);
  $("#username").textContent = data.user.username;
  $("#users-link").classList.toggle("hidden", !canManage);
  $("#monitor-link").classList.toggle("hidden", !canManage);
  $("#active-users").textContent = `${data.active_users} active user${data.active_users === 1 ? "" : "s"}`;

  messageStore.clear();
  for (const msg of data.messages || []) {
    messageStore.set(msg.id, msg);
  }
  rebuildMessageList();
  if (scrollDown) scrollToBottom(false);
}

async function sendMessage() {
  const text = chatInput.value.trim();
  if (!text) return;
  showError("");
  sendButton.disabled = true;
  chatInput.disabled = true;
  try {
    const payload = { message: text };
    if (replyTarget?.id) payload.reply_to_id = replyTarget.id;
    const result = await req("/api/chat/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    chatInput.value = "";
    resizeInput();
    setReply(null);
    if (result.message) {
      appendMessageElement(result.message);
      scrollToBottom(true);
    }
  } catch (error) {
    showError(error.message);
  } finally {
    sendButton.disabled = false;
    chatInput.disabled = false;
    chatInput.focus();
  }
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

$("#cancel-reply").addEventListener("click", () => setReply(null));
jumpLatest.addEventListener("click", () => scrollToBottom(true));
messagesRoot.addEventListener("scroll", () => {
  if (isNearBottom()) jumpLatest.classList.add("hidden");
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
} catch {
  setConnectionState(false, "REST mode");
}

loadMessages(true).catch((error) => showError(error.message));
