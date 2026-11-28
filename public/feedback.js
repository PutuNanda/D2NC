const $ = (selector) => document.querySelector(selector);

async function req(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function say(element, message, error = false) {
  element.textContent = message;
  element.classList.toggle("error", error);
}

function renderFeedback(items) {
  const root = $("#feedback-list");
  root.replaceChildren();
  $("#feedback-count").textContent = `${items.length} ${items.length === 1 ? "entry" : "entries"}`;
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No feedback has been received.";
    root.append(empty);
    return;
  }
  for (const item of [...items].reverse()) {
    const card = document.createElement("article");
    card.className = "user-row feedback-row";
    const heading = document.createElement("strong");
    heading.textContent = `${item.username} | ${item.email}`;
    const meta = document.createElement("div");
    meta.className = "feedback-meta";
    const time = document.createElement("small");
    time.className = "muted";
    time.textContent = new Date(item.created_at).toLocaleString();
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button button-subtle feedback-delete";
    remove.textContent = "Delete";
    remove.setAttribute("aria-label", `Delete feedback from ${item.username}`);
    remove.addEventListener("click", async () => {
      remove.disabled = true;
      remove.textContent = "Deleting...";
      try {
        const result = await req(`/api/admin/feedback/${encodeURIComponent(item.id)}`, { method: "DELETE" });
        renderFeedback(result.feedback);
        say($("#feedback-admin-result"), "Feedback deleted.");
      } catch (error) {
        remove.disabled = false;
        remove.textContent = "Delete";
        say($("#feedback-admin-result"), error.message, true);
      }
    });
    meta.append(time, remove);
    const body = document.createElement("p");
    body.textContent = item.message;
    card.append(heading, meta, body);
    root.append(card);
  }
}

async function load() {
  const data = await req("/api/feedback");
  $("#username").textContent = data.user.username;
  $("#monitor-link").classList.toggle("hidden", !data.can_manage);
  $("#users-link").classList.toggle("hidden", !data.can_manage);
  $("#user-feedback-section").classList.toggle("hidden", data.can_manage);
  $("#admin-feedback-section").classList.toggle("hidden", !data.can_manage);
  $("#feedback-subtitle").textContent = data.can_manage
    ? "Review feedback submitted by users and delete items once they are resolved."
    : "Share bug reports, ideas, or feature requests with the workspace administrator.";
  if (data.can_manage) {
    renderFeedback(data.feedback || []);
  }
}

$("#feedback-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await req("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: $("#feedback-message").value }),
    });
    $("#feedback-message").value = "";
    say($("#feedback-result"), "Thank you. Your feedback was sent.");
  } catch (error) {
    say($("#feedback-result"), error.message, true);
  }
});

$("#refresh-feedback").addEventListener("click", () => {
  load().then(() => say($("#feedback-admin-result"), "")).catch((error) => say($("#feedback-admin-result"), error.message, true));
});

load().catch((error) => {
  say($("#feedback-result"), error.message, true);
  say($("#feedback-admin-result"), error.message, true);
});
try { io({ transports: ["websocket"] }); } catch { /* socket.io may be offline */ }
