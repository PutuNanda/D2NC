const $ = (selector) => document.querySelector(selector);
const historyData = { cpu: [], ram: [], gpu: [], vram: [], disk: [], network: [] };
const sampleLimit = 50;

function pushSample(key, value) {
  const samples = historyData[key];
  samples.push(value);
  if (samples.length > sampleLimit) samples.shift();
}

function formatBytes(value) {
  if (value == null) return "Unavailable";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = value ? Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1) : 0;
  return `${(value / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function drawChart(selector, values, color = "#9696ff", maximum = 100) {
  const canvas = $(selector);
  const context = canvas.getContext("2d");
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  context.scale(ratio, ratio);
  context.clearRect(0, 0, width, height);
  context.strokeStyle = "#2a3344";
  context.lineWidth = 1;
  for (let index = 1; index < 4; index += 1) {
    const y = height * index / 4;
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(width, y);
    context.stroke();
  }
  if (values.length < 2) return;
  context.beginPath();
  values.forEach((value, index) => {
    const x = index * width / (sampleLimit - 1);
    const y = height - 6 - Math.min(1, Math.max(0, value / maximum)) * (height - 12);
    if (index) context.lineTo(x, y);
    else context.moveTo(x, y);
  });
  context.strokeStyle = color;
  context.lineWidth = 2;
  context.stroke();
  context.lineTo(width, height);
  context.lineTo(0, height);
  context.closePath();
  context.fillStyle = `${color}22`;
  context.fill();
}

function detail(label, value) {
  const cell = document.createElement("div");
  cell.className = "detail-cell";
  const caption = document.createElement("small");
  caption.textContent = label;
  const content = document.createElement("strong");
  content.textContent = value;
  cell.append(caption, content);
  return cell;
}

function update(data) {
  const gpuDevices = data.gpu?.devices || [];
  const cpuLoad = data.cpu_percent ?? 0;
  const ramLoad = data.ram_total_bytes ? data.ram_used_bytes / data.ram_total_bytes * 100 : 0;
  const diskLoad = data.disk_total_bytes ? data.disk_used_bytes / data.disk_total_bytes * 100 : 0;
  const gpuLoad = gpuDevices.length ? Math.max(...gpuDevices.map((device) => device.load_percent)) : 0;
  const vramUsed = gpuDevices.reduce((sum, device) => sum + device.vram_used_mb, 0) * 1024 ** 2;
  const vramTotal = gpuDevices.reduce((sum, device) => sum + device.vram_total_mb, 0) * 1024 ** 2;
  const vramLoad = vramTotal ? vramUsed / vramTotal * 100 : 0;
  const network = (data.network_rx_bytes_per_second || 0) + (data.network_tx_bytes_per_second || 0);

  pushSample("cpu", cpuLoad);
  pushSample("ram", ramLoad);
  pushSample("gpu", gpuLoad);
  pushSample("vram", vramLoad);
  pushSample("disk", diskLoad);
  pushSample("network", network);
  drawChart("#cpu-chart", historyData.cpu);
  drawChart("#ram-chart", historyData.ram, "#65d8b2");
  drawChart("#gpu-chart", historyData.gpu, "#f2b46d");
  drawChart("#vram-chart", historyData.vram, "#71c7ef");
  drawChart("#disk-chart", historyData.disk, "#ce91ef");
  drawChart("#network-chart", historyData.network, "#65d8b2", Math.max(1, ...historyData.network));

  $("#cpu-value").textContent = `${cpuLoad.toFixed(1)}%`;
  $("#ram-value").textContent = `${formatBytes(data.ram_used_bytes)} / ${formatBytes(data.ram_total_bytes)}`;
  $("#gpu-value").textContent = gpuDevices.length ? `${gpuLoad.toFixed(1)}%` : "No GPU detected";
  $("#vram-value").textContent = gpuDevices.length ? `${formatBytes(vramUsed)} / ${formatBytes(vramTotal)}` : "Unavailable";
  $("#disk-value").textContent = `${formatBytes(data.disk_used_bytes)} / ${formatBytes(data.disk_total_bytes)}`;
  $("#network-value").textContent = `Down ${formatBytes(data.network_rx_bytes_per_second)}/s | Up ${formatBytes(data.network_tx_bytes_per_second)}/s`;
  $("#updated-at").textContent = `Updated ${new Date(data.timestamp * 1000).toLocaleTimeString()}`;

  const details = $("#device-details");
  details.replaceChildren(
    detail("CPU model", data.cpu_model || "Unknown"),
    detail("CPU cores", String(data.cpu_cores)),
    detail("CPU-only support", data.cpu_only_support ? "Available" : "Not detected"),
    detail("CUDA support", data.cuda_available ? "Available" : "Not detected"),
    detail("GPU devices", String(gpuDevices.length)),
    detail("GPU models", gpuDevices.map((device) => device.name).join(", ") || "None detected"),
    detail("GPU memory", gpuDevices.map((device) => `${device.vram_total_mb} MB`).join(", ") || "Unavailable"),
    detail("CUDA cores", "Not reported by current host telemetry"),
  );
}

async function requestJSON(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

requestJSON("/api/me").then((data) => {
  $("#username").textContent = data.user.username;
  $("#users-link").classList.toggle("hidden", !data.config);
}).catch(() => {});
try {
  const socket = io({ transports: ["websocket"] });
  socket.on("connect", () => socket.emit("monitor:subscribe"));
  socket.on("monitor:update", update);
  socket.on("monitor:error", (data) => { $("#monitor-error").textContent = data.error; });
  socket.on("connect_error", () => { $("#monitor-error").textContent = "Live monitoring connection failed."; });
} catch {
  $("#monitor-error").textContent = "Socket.IO client is unavailable.";
}
$("#logout").onclick = async () => {
  try { await requestJSON("/api/logout", { method: "POST" }); }
  finally { location.replace("/"); }
};


(() => { const script = document.createElement("script"); script.src = "/public/navigation.js"; document.body.append(script); })();

