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
    const time = document.createElement("small");
    time.className = "muted";
    time.textContent = new Date(item.created_at).toLocaleString();
    const body = document.createElement("p");
    body.textContent = item.message;
    card.append(heading, time, body);
    root.append(card);
  }
}

const modelProfiles = [
  { file: "htdemucs_6s.yaml", name: "Demucs v4 · htdemucs_6s.yaml", architecture: "demucs" },
  { file: "MDX23C-8KFFT-InstVoc_HQ.ckpt", name: "MDX23C · InstVoc HQ", architecture: "mdxc", batchMax: 8 },
  { file: "melband_roformer_inst_v2.ckpt", name: "MelBand Roformer · Inst V2", architecture: "mdxc", batchMax: 4 },
];

function addModelField(grid, file, profile, key, label, options = {}) {
  const field = document.createElement("div");
  field.className = "field model-property-field";
  const inputId = `property-${file.replace(/[^a-z0-9]/gi, "-")}-${key}`;
  const labelElement = document.createElement("label");
  labelElement.htmlFor = inputId;
  labelElement.textContent = label;

  let input;
  if (options.type === "select") {
    input = document.createElement("select");
    for (const option of options.options) input.add(new Option(option.label, option.value));
  } else {
    input = document.createElement("input");
    input.type = options.type || "number";
    for (const attribute of ["min", "max", "step"]) {
      if (options[attribute] !== undefined) input[attribute] = options[attribute];
    }
  }

  input.id = inputId;
  input.dataset.property = key;
  if (options.numeric) input.dataset.numeric = "true";
  if (options.type === "checkbox") input.checked = profile[key];
  else input.value = profile[key];
  field.append(labelElement, input);
  if (options.hint) {
    const hint = document.createElement("small");
    hint.className = "muted";
    hint.textContent = options.hint;
    field.append(hint);
  }
  grid.append(field);
}

function renderModelProperties(profiles) {
  const root = $("#model-properties-list");
  root.replaceChildren();
  for (const model of modelProfiles) {
    const profile = profiles[model.file];
    const card = document.createElement("section");
    card.className = "model-property-card";
    card.dataset.modelProfile = model.file;
    const title = document.createElement("h3");
    title.textContent = model.name;
    const filename = document.createElement("small");
    filename.className = "muted model-property-filename";
    filename.textContent = model.file;
    const grid = document.createElement("div");
    grid.className = "form-grid model-property-grid";
    card.append(title, filename, grid);

    addModelField(grid, model.file, profile, "output_format", "Output format", {
      type: "select",
      options: ["WAV", "FLAC", "MP3"].map((value) => ({ label: value, value })),
    });
    addModelField(grid, model.file, profile, "sample_rate", "Output sample rate", {
      type: "select",
      numeric: true,
      options: [{ label: "44,100 Hz", value: 44100 }, { label: "48,000 Hz", value: 48000 }],
    });
    addModelField(grid, model.file, profile, "normalization", "Normalization (0–1)", { min: 0, max: 1, step: 0.05 });
    addModelField(grid, model.file, profile, "invert_spect", "Invert secondary stem using spectrogram", { type: "checkbox" });

    if (model.architecture === "demucs") {
      const segments = [
        { label: "Default (model optimal)", value: "Default" },
        { label: "1", value: "1" },
        ...Array.from({ length: 20 }, (_, index) => {
          const value = (index + 1) * 5;
          return { label: String(value), value: String(value) };
        }),
      ];
      addModelField(grid, model.file, profile, "demucs_overlap", "Overlap (0.001–0.999)", { min: 0.001, max: 0.999, step: 0.001 });
      addModelField(grid, model.file, profile, "demucs_shifts", "Shifts (0–10)", { min: 0, max: 10, step: 1 });
      addModelField(grid, model.file, profile, "demucs_segment_size", "Segment size", {
        type: "select",
        options: segments,
        hint: "Default keeps the model's own segment setting.",
      });
      const note = document.createElement("p");
      note.className = "muted model-property-note";
      note.textContent = "This Demucs CLI profile has no batch-size option; shifts and segment size control its workload.";
      card.append(note);
    } else {
      addModelField(grid, model.file, profile, "mdxc_overlap", "Overlap (2–50)", { min: 2, max: 50, step: 1 });
      addModelField(grid, model.file, profile, "mdxc_segment_size", "Segment size", {
        type: "select",
        numeric: true,
        options: [256, 512, 1024].map((value) => ({ label: String(value), value })),
      });
      addModelField(grid, model.file, profile, "mdxc_batch_size", `Batch size (1–${model.batchMax})`, {
        min: 1, max: model.batchMax, step: 1,
      });
      addModelField(grid, model.file, profile, "mdxc_override_model_segment_size", "Override model segment size", {
        type: "checkbox",
        hint: "Turn on to apply the segment size above; otherwise the model YAML value is used.",
      });
    }
    root.append(card);
  }
}

async function load() {
  const device = $("#compute-device");
  device.options[1].value = "CPU";
  device.options[1].textContent = "CPU";
  device.options[2].value = "GPU";
  device.options[2].textContent = "GPU";
  const data = await req("/api/settings");
  $("#username").textContent = data.user.username;
  $("#monitor-link").classList.toggle("hidden", !data.can_manage);
  $("#users-link").classList.toggle("hidden", !data.can_manage);
  $("#user-settings").classList.toggle("hidden", data.can_manage);
  $("#admin-settings").classList.toggle("hidden", !data.can_manage);
  if (!data.can_manage) return;

  $("#new-user-storage").value = data.config.new_user_storage_gb;
  $("#safety-margin").value = data.config.safety_margin_gb;
  $("#max-ai").value = data.config.max_ai_running;
  $("#compute-device").value = data.config.compute_device;
  renderModelProperties(data.model_properties);
  renderFeedback(data.feedback);
}

$("#config-form").onsubmit = async (event) => {
  event.preventDefault();
  try {
    const data = await req("/api/admin/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        new_user_storage_gb: Number($("#new-user-storage").value),
        safety_margin_gb: Number($("#safety-margin").value),
        max_ai_running: Number($("#max-ai").value),
        compute_device: $("#compute-device").value,
      }),
    });
    say($("#config-result"), data.restart_required
      ? "Configuration saved. Restart the server to apply the compute device change."
      : "Configuration saved.");
    $("#max-ai").value = data.config.max_ai_running;
  } catch (error) {
    say($("#config-result"), error.message, true);
  }
};

$("#save-model-properties").onclick = async () => {
  const models = {};
  for (const card of $("#model-properties-list").querySelectorAll("[data-model-profile]")) {
    const profile = {};
    for (const input of card.querySelectorAll("[data-property]")) {
      profile[input.dataset.property] = input.type === "checkbox"
        ? input.checked
        : input.dataset.numeric === "true" || input.type === "number" ? Number(input.value) : input.value;
    }
    models[card.dataset.modelProfile] = profile;
  }
  try {
    const data = await req("/api/admin/model-properties", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: 2, models }),
    });
    renderModelProperties(data.model_properties);
    say($("#model-properties-result"), "Model profiles saved. New jobs use these values when processing starts.");
  } catch (error) {
    say($("#model-properties-result"), error.message, true);
  }
};

$("#feedback-form").onsubmit = async (event) => {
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
};

$("#logout").onclick = async () => {
  try { await req("/api/logout", { method: "POST" }); }
  finally { location.replace("/"); }
};

load().catch((error) => say($("#config-result"), error.message, true));
try { io({ transports: ["websocket"] }); } catch { /* socket.io may be offline */ }
(() => {
  const script = document.createElement("script");
  script.src = "/public/navigation.js";
  document.body.append(script);
})();
