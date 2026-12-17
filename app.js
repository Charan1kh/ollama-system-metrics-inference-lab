const state = {
  ollamaUrl: localStorage.getItem("ollamaUrl") || "http://127.0.0.1:11434",
  bridgeUrl: localStorage.getItem("bridgeUrl") || "http://127.0.0.1:8080/metrics",
  themeMode: localStorage.getItem("dashboardThemeMode") || "dark",
  darkTheme: localStorage.getItem("dashboardDarkTheme") || "midnight-navy",
  dayTheme: localStorage.getItem("dashboardDayTheme") || "legacy-white",
  autoRefresh: true,
  intervalMs: 5000,
  lastNonZeroIntervalMs: 5000,
  timerId: null,
  installedModels: [],
  history: { gpuTemp: [], gpuPower: [], cpuUtil: [] },
  benchLogs: JSON.parse(localStorage.getItem("ollamaBenchLogs") || "[]"),
  selectedHwPanel: null, // 'cpu' | 'ram' | 'vram' | null
  latestMetrics: null,
};

const THEME_CATALOG = {
  day: [
    { id: "legacy-white", label: "Legacy White" },
    { id: "modern-beige", label: "Modern Beige" },
    { id: "greek-harbour", label: "Greek Harbour" },
    { id: "tropical-autumn", label: "Tropical Autumn" },
  ],
  dark: [
    { id: "midnight-navy", label: "Midnight Navy" },
    { id: "space-black", label: "Space Black" },
    { id: "midnight-horizon", label: "Midnight Horizon" },
  ],
};

const MAX_POINTS = 28;
const fmtBytes = (b) => b ? (b / (1024 ** 3)).toFixed(2) + " GB" : "0.00 GB";
const tempClass = (t) => t == null ? "" : (t >= 82 ? "text-red" : t >= 68 ? "text-amber" : "text-green");
const barColor = (pct) => pct >= 88 ? "var(--accent-red)" : pct >= 70 ? "var(--accent-amber)" : "var(--accent-green)";

function applyTheme(mode, themeId) {
  const validList = THEME_CATALOG[mode] || THEME_CATALOG.dark;
  const chosen = validList.some(t => t.id === themeId) ? themeId : validList[0].id;

  state.themeMode = mode;
  if (mode === "dark") {
    state.darkTheme = chosen;
    localStorage.setItem("dashboardDarkTheme", chosen);
  } else {
    state.dayTheme = chosen;
    localStorage.setItem("dashboardDayTheme", chosen);
  }
  localStorage.setItem("dashboardThemeMode", mode);
  document.documentElement.setAttribute("data-theme", chosen);

  const icon = document.getElementById("theme-icon");
  if (mode === "dark") {
    icon.innerHTML = `<circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>`;
  } else {
    icon.innerHTML = `<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>`;
  }

  const sel = document.getElementById("theme-select");
  sel.innerHTML = validList
    .map(t => `<option value="${t.id}" ${t.id === chosen ? "selected" : ""}>${t.label}</option>`)
    .join("");
}

function pushHistory(arr, val) {
  if (val == null || isNaN(val)) return;
  arr.push(val);
  if (arr.length > MAX_POINTS) arr.shift();
}

function renderSparkline(arr, color) {
  if (arr.length < 2) return `<svg class="sparkline"></svg>`;
  const min = Math.min(...arr) * 0.95;
  const max = Math.max(...arr) * 1.05 || 1;
  const span = (max - min) || 1;
  const pts = arr.map((v, i) => {
    const x = (i / (MAX_POINTS - 1)) * 100;
    const y = 28 - ((v - min) / span) * 24;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  return `<svg class="sparkline" viewBox="0 0 100 30" preserveAspectRatio="none">
    <polyline fill="none" stroke="${color}" stroke-width="1.8" points="${pts}" />
  </svg>`;
}

function toggleHwPanel(panelKey) {
  state.selectedHwPanel = state.selectedHwPanel === panelKey ? null : panelKey;
  if (state.latestMetrics) {
    renderHardware(state.latestMetrics);
  }
}

async function fetchInstalledModels() {
  try {
    const res = await fetch(`${state.ollamaUrl}/api/tags`);
    if (!res.ok) throw new Error("Failed");
    const data = await res.json();
    state.installedModels = data.models || [];
    const totalSize = state.installedModels.reduce((acc, m) => acc + (m.size || 0), 0);
    document.getElementById("installed-count").textContent = `Installed: ${state.installedModels.length} models (${fmtBytes(totalSize)} on disk)`;

    const sel = document.getElementById("bench-model-select");
    const current = sel.value;
    sel.innerHTML = state.installedModels.length
      ? state.installedModels.map(m => `<option value="${m.name}">${m.name}</option>`).join("")
      : `<option value="">No local models found</option>`;
    if (current && state.installedModels.some(m => m.name === current)) sel.value = current;
  } catch {
    document.getElementById("installed-count").textContent = "Installed: Offline";
  }
}

function renderActiveModels(psData, online) {
  const dot = document.getElementById("ollama-dot");
  dot.className = "dot " + (online ? "online" : "offline");
  const grid = document.getElementById("active-models-grid");

  if (!online) {
    grid.innerHTML = `<div class="card"><div class="card-label text-red">Ollama API unreachable at ${state.ollamaUrl}</div><div class="card-sub">Ensure Ollama is running and OLLAMA_ORIGINS="*" is set if opening directly from file://</div></div>`;
    return;
  }

  const models = (psData && psData.models) || [];
  if (!models.length) {
    grid.innerHTML = `<div class="card"><div class="card-top"><span class="card-label">Runtime Status</span><span class="card-sub">Idle</span></div><div class="metric-big" style="font-size:1.15rem;">No Model Loaded in VRAM</div><div class="card-sub">Models load automatically on prompt or via "Run Test Probe" below.</div></div>`;
    return;
  }

  grid.innerHTML = models.map(m => {
    const total = m.size || 1;
    const vram = m.size_vram || 0;
    const cpu = Math.max(0, total - vram);
    const gpuPct = Math.round((vram / total) * 100);
    const cpuPct = 100 - gpuPct;
    const details = m.details || {};
    const exp = m.expires_at ? new Date(m.expires_at).toLocaleTimeString() : "--";

    return `<div class="card">
      <div class="card-top">
        <div>
          <div style="font-weight:700; font-size:0.98rem;">${m.name}</div>
          <div class="card-sub">${details.family || ""} • ${details.parameter_size || ""} • ${details.quantization_level || ""}</div>
        </div>
        <span class="tag gpu">${gpuPct}% VRAM</span>
      </div>
      <div>
        <div style="display:flex; justify-content:space-between; font-size:0.75rem; margin-bottom:5px; font-family:var(--font-mono);">
          <span class="text-green">VRAM: ${fmtBytes(vram)}</span>
          <span class="${cpuPct > 0 ? 'text-amber' : 'text-muted'}">RAM Offload: ${fmtBytes(cpu)} (${cpuPct}%)</span>
        </div>
        <div class="bar-track"><div class="bar-fill" style="width:${gpuPct}%; background:var(--accent-green);"></div></div>
      </div>
      <div class="pill-row">
        <span class="tag">Ctx: ${m.context_length || "--"}</span>
        <span class="tag">Expires: ${exp}</span>
      </div>
    </div>`;
  }).join("");
}

function renderCalloutDrawer(metrics) {
  const drawer = document.getElementById("hw-callout-drawer");
  const panel = state.selectedHwPanel;
  if (!panel || !metrics) {
    drawer.classList.remove("open");
    drawer.innerHTML = "";
    return;
  }

  const sys = metrics.system || {};
  const gpu = (metrics.gpus && metrics.gpus[0]) || null;

  if (panel === "cpu") {
    const cores = sys.cpu_per_core || [];
    const coreCells = cores.length
      ? cores.map((pct, idx) => `
          <div class="core-cell">
            <div class="core-cell-top">
              <span style="color:var(--text-secondary);">Core ${idx}</span>
              <span style="font-weight:700; color:${barColor(pct)};">${pct.toFixed(0)}%</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%; background:${barColor(pct)};"></div></div>
          </div>`).join("")
      : `<div class="card-sub">Per-core data requires psutil active in collector.py</div>`;

    drawer.innerHTML = `
      <div class="callout-header">
        <span class="callout-title">↳ Dedicated Core Utilization (${cores.length} Logical Threads)</span>
        <button class="btn" style="padding:3px 9px; font-size:0.72rem;" onclick="toggleHwPanel('cpu')">Close ✕</button>
      </div>
      <div class="core-grid">${coreCells}</div>`;
    drawer.classList.add("open");
  } else if (panel === "ram") {
    const total = sys.ram_total_gb || 1;
    const ollamaGb = sys.ram_ollama_gb != null ? sys.ram_ollama_gb : 0;
    const otherGb = sys.ram_other_gb != null ? sys.ram_other_gb : (sys.ram_used_gb || 0);
    const freeGb = Math.max(total - (ollamaGb + otherGb), 0);

    const ollamaPct = sys.ram_ollama_percent != null ? sys.ram_ollama_percent : 0;
    const otherPct = sys.ram_other_percent != null ? sys.ram_other_percent : 0;
    const freePct = Math.max(100 - ollamaPct - otherPct, 0).toFixed(1);

    drawer.innerHTML = `
      <div class="callout-header">
        <span class="callout-title">↳ System RAM Allocation Breakdown (${total} GB Total)</span>
        <button class="btn" style="padding:3px 9px; font-size:0.72rem;" onclick="toggleHwPanel('ram')">Close ✕</button>
      </div>
      <div class="split-bar-track">
        <div class="split-seg-ollama" style="width:${ollamaPct}%;" title="Ollama: ${ollamaGb} GB"></div>
        <div class="split-seg-other" style="width:${otherPct}%;" title="System & Other Apps: ${otherGb} GB"></div>
      </div>
      <div class="split-grid">
        <div class="split-stat-box">
          <div class="split-stat-label"><span class="swatch" style="background:var(--accent-blue);"></span>Ollama Engine &amp; CPU Offload</div>
          <div class="metric-big" style="font-size:1.25rem;">${ollamaGb.toFixed(2)} GB <span class="metric-unit">(${ollamaPct}%)</span></div>
          <div class="card-sub">Active ollama.exe / runner host memory</div>
        </div>
        <div class="split-stat-box">
          <div class="split-stat-label"><span class="swatch" style="background:var(--accent-amber);"></span>System &amp; Other Apps</div>
          <div class="metric-big" style="font-size:1.25rem;">${otherGb.toFixed(2)} GB <span class="metric-unit">(${otherPct}%)</span></div>
          <div class="card-sub">OS kernel, cache &amp; background apps</div>
        </div>
        <div class="split-stat-box">
          <div class="split-stat-label"><span class="swatch" style="background:var(--border-strong);"></span>Available Headroom</div>
          <div class="metric-big" style="font-size:1.25rem;">${freeGb.toFixed(2)} GB <span class="metric-unit">(${freePct}%)</span></div>
          <div class="card-sub">Free physical RAM available</div>
        </div>
      </div>`;
    drawer.classList.add("open");
  } else if (panel === "vram" && gpu) {
    const total = gpu.vram_total_gb || 1;
    const ollamaGb = gpu.vram_ollama_gb != null ? gpu.vram_ollama_gb : 0;
    const otherGb = gpu.vram_other_gb != null ? gpu.vram_other_gb : (gpu.vram_used_gb || 0);
    const freeGb = Math.max(total - (ollamaGb + otherGb), 0);

    const ollamaPct = gpu.vram_ollama_percent != null ? gpu.vram_ollama_percent : 0;
    const otherPct = gpu.vram_other_percent != null ? gpu.vram_other_percent : 0;
    const freePct = Math.max(100 - ollamaPct - otherPct, 0).toFixed(1);

    drawer.innerHTML = `
      <div class="callout-header">
        <span class="callout-title">↳ Dedicated VRAM Allocation Split (${total} GB GDDR)</span>
        <button class="btn" style="padding:3px 9px; font-size:0.72rem;" onclick="toggleHwPanel('vram')">Close ✕</button>
      </div>
      <div class="split-bar-track">
        <div class="split-seg-ollama" style="width:${ollamaPct}%;" title="Ollama Models: ${ollamaGb} GB"></div>
        <div class="split-seg-other" style="width:${otherPct}%;" title="Display & Other GPU Apps: ${otherGb} GB"></div>
      </div>
      <div class="split-grid">
        <div class="split-stat-box">
          <div class="split-stat-label"><span class="swatch" style="background:var(--accent-blue);"></span>Ollama Model Weights &amp; KV Cache</div>
          <div class="metric-big" style="font-size:1.25rem;">${ollamaGb.toFixed(2)} GB <span class="metric-unit">(${ollamaPct}%)</span></div>
          <div class="card-sub">Dedicated inference VRAM footprint</div>
        </div>
        <div class="split-stat-box">
          <div class="split-stat-label"><span class="swatch" style="background:var(--accent-amber);"></span>Desktop &amp; Other GPU Apps</div>
          <div class="metric-big" style="font-size:1.25rem;">${otherGb.toFixed(2)} GB <span class="metric-unit">(${otherPct}%)</span></div>
          <div class="card-sub">Windows DWM, browser &amp; display buffers</div>
        </div>
        <div class="split-stat-box">
          <div class="split-stat-label"><span class="swatch" style="background:var(--border-strong);"></span>Free VRAM Capacity</div>
          <div class="metric-big" style="font-size:1.25rem;">${freeGb.toFixed(2)} GB <span class="metric-unit">(${freePct}%)</span></div>
          <div class="card-sub">Remaining headroom for larger context</div>
        </div>
      </div>`;
    drawer.classList.add("open");
  } else {
    drawer.classList.remove("open");
  }
}

function renderHardware(metrics) {
  state.latestMetrics = metrics;
  const hwGrid = document.getElementById("hardware-grid");
  if (!metrics) {
    hwGrid.innerHTML = `<div class="card"><div class="card-label text-amber">Hardware Bridge Offline</div><div class="card-sub">Run collector.py to view GPU thermals, memory controller load, CPU &amp; RAM metrics.</div></div>`;
    renderCalloutDrawer(null);
    return;
  }

  const sys = metrics.system || {};
  const gpus = metrics.gpus || [];
  document.getElementById("sys-os-label").textContent = `${sys.os || ""} (${sys.arch || ""}) • ${sys.cpu_model || ""}`;

  let cardsHtml = "";

  if (gpus.length) {
    const g = gpus[0];
    pushHistory(state.history.gpuTemp, g.temp_c);
    pushHistory(state.history.gpuPower, g.power_w);
    const vramPct = g.vram_percent || 0;
    const vramSelected = state.selectedHwPanel === "vram" ? "is-selected" : "";
    const limitW = g.power_limit_w || 180;
    const modW = Math.round(limitW * 0.7);
    const highW = Math.round(limitW * 0.9);

    cardsHtml += `
      <div class="card has-hover-tile">
        <div class="hover-tile">
          <div class="hover-tile-title">GPU Core Thermal Zones</div>
          <div class="hover-range-row">
            <span class="hover-range-label text-green"><span class="swatch" style="background:var(--accent-green);"></span>Best Range</span>
            <span class="text-green">&lt; 68°C</span>
          </div>
          <div class="hover-range-row">
            <span class="hover-range-label text-amber"><span class="swatch" style="background:var(--accent-amber);"></span>Moderate Load</span>
            <span class="text-amber">68°C – 81°C</span>
          </div>
          <div class="hover-range-row">
            <span class="hover-range-label text-red"><span class="swatch" style="background:var(--accent-red);"></span>Hot / Throttle</span>
            <span class="text-red">&ge; 82°C</span>
          </div>
        </div>
        <div class="card-top"><span class="card-label">GPU 0 Core &amp; Temp</span><span class="card-sub">${g.vendor}</span></div>
        <div class="metric-big ${tempClass(g.temp_c)}">${g.temp_c ?? "--"}°C <span class="metric-unit">(${g.gpu_util_percent ?? "--"}%)</span></div>
        <div class="card-sub">${g.name} • Core: ${g.clock_core_mhz ?? "--"} MHz</div>
        ${renderSparkline(state.history.gpuTemp, "var(--accent-green)")}
      </div>
      <div class="card clickable ${vramSelected}" onclick="toggleHwPanel('vram')" title="Click to expand Ollama vs. System VRAM split">
        <div class="card-top">
          <span class="card-label">Dedicated VRAM &amp; Bus <span style="font-size:0.68rem;">${state.selectedHwPanel === 'vram' ? '▲' : '▼'}</span></span>
          <span class="card-sub">Mem Ctrl: ${g.mem_ctrl_util_percent ?? "--"}%</span>
        </div>
        <div class="metric-big">${g.vram_used_gb ?? "--"} <span class="metric-unit">/ ${g.vram_total_gb ?? "--"} GB</span></div>
        <div class="bar-track"><div class="bar-fill" style="width:${vramPct}%; background:${barColor(vramPct)};"></div></div>
        <div class="card-sub">Mem Clock: ${g.clock_mem_mhz ?? "--"} MHz • Click for split</div>
      </div>
      <div class="card has-hover-tile">
        <div class="hover-tile">
          <div class="hover-tile-title">Board Power Draw Ranges</div>
          <div class="hover-range-row">
            <span class="hover-range-label text-green"><span class="swatch" style="background:var(--accent-green);"></span>Efficient / Idle</span>
            <span class="text-green">&lt; ${modW} W</span>
          </div>
          <div class="hover-range-row">
            <span class="hover-range-label text-amber"><span class="swatch" style="background:var(--accent-amber);"></span>Sustained Load</span>
            <span class="text-amber">${modW} – ${highW - 1} W</span>
          </div>
          <div class="hover-range-row">
            <span class="hover-range-label text-red"><span class="swatch" style="background:var(--accent-red);"></span>Near TDP Cap</span>
            <span class="text-red">&ge; ${highW} W</span>
          </div>
        </div>
        <div class="card-top"><span class="card-label">GPU Board Power</span><span class="card-sub">TDP Cap</span></div>
        <div class="metric-big">${g.power_w ?? "--"} <span class="metric-unit">W</span></div>
        <div class="card-sub">Limit: ${g.power_limit_w ?? "--"} W</div>
        ${renderSparkline(state.history.gpuPower, "var(--accent-purple)")}
      </div>`;
  }

  pushHistory(state.history.cpuUtil, sys.cpu_percent);
  const ramPct = sys.ram_percent || 0;
  const cpuTempTag = sys.cpu_temp_c != null
    ? `<span class="metric-unit ${tempClass(sys.cpu_temp_c)}" style="font-weight:700;">• ${sys.cpu_temp_c}°C</span>`
    : ``;

  const boardExtras = [];
  if (sys.mobo_temp_c != null) boardExtras.push(`Board: ${sys.mobo_temp_c}°C`);
  if (sys.vcore_v != null) boardExtras.push(`Vcore: ${sys.vcore_v}V`);
  if (sys.cpu_power_w != null) boardExtras.push(`CPU Pwr: ${sys.cpu_power_w}W`);
  const extraSub = boardExtras.length
    ? boardExtras.join(" • ")
    : (sys.lhm_active ? `Click card for ${sys.cpu_cores_logical} cores` : `Run LibreHardwareMonitor (:8085) for CPU temp`);

  const cpuSelected = state.selectedHwPanel === "cpu" ? "is-selected" : "";
  const ramSelected = state.selectedHwPanel === "ram" ? "is-selected" : "";

  cardsHtml += `
    <div class="card clickable ${cpuSelected}" onclick="toggleHwPanel('cpu')" title="Click to toggle per-core CPU breakdown">
      <div class="card-top">
        <span class="card-label">CPU Utilization &amp; Temp <span style="font-size:0.68rem;">${state.selectedHwPanel === 'cpu' ? '▲' : '▼'}</span></span>
        <span class="card-sub">${sys.cpu_cores_physical}C / ${sys.cpu_cores_logical}T</span>
      </div>
      <div class="metric-big">${sys.cpu_percent ?? "--"}% ${cpuTempTag}</div>
      <div class="card-sub">Clock: ${sys.cpu_freq_mhz ?? "--"} MHz</div>
      ${renderSparkline(state.history.cpuUtil, "var(--accent-blue)")}
      <div class="card-sub">${extraSub}</div>
    </div>
    <div class="card clickable ${ramSelected}" onclick="toggleHwPanel('ram')" title="Click to expand Ollama vs. System RAM split">
      <div class="card-top">
        <span class="card-label">System RAM <span style="font-size:0.68rem;">${state.selectedHwPanel === 'ram' ? '▲' : '▼'}</span></span>
        <span class="card-sub">${ramPct}% Used</span>
      </div>
      <div class="metric-big">${sys.ram_used_gb ?? "--"} <span class="metric-unit">/ ${sys.ram_total_gb ?? "--"} GB</span></div>
      <div class="bar-track"><div class="bar-fill" style="width:${ramPct}%; background:${barColor(ramPct)};"></div></div>
      <div class="card-sub">Ollama: ${sys.ram_ollama_gb ?? "0.00"} GB • Click for split</div>
    </div>`;

  hwGrid.innerHTML = cardsHtml;
  renderCalloutDrawer(metrics);
}

async function pollAll() {
  let bridgeOk = false;
  let metricsData = null;

  try {
    const res = await fetch(state.bridgeUrl, { cache: "no-store" });
    if (res.ok) {
      metricsData = await res.json();
      bridgeOk = true;
    }
  } catch {}

  document.getElementById("bridge-dot").className = "dot " + (bridgeOk ? "online" : "offline");
  renderHardware(metricsData);

  if (metricsData && metricsData.ollama) {
    renderActiveModels(metricsData.ollama.ps, metricsData.ollama.online);
  } else {
    try {
      const psRes = await fetch(`${state.ollamaUrl}/api/ps`);
      renderActiveModels(await psRes.json(), psRes.ok);
    } catch {
      renderActiveModels(null, false);
    }
  }

  document.getElementById("last-updated").textContent = "Updated: " + new Date().toLocaleTimeString();
}

async function runBenchmark() {
  const model = document.getElementById("bench-model-select").value;
  const prompt = document.getElementById("bench-prompt").value.trim();
  if (!model || !prompt) return;

  const btn = document.getElementById("btn-run-bench");
  btn.disabled = true;
  btn.textContent = "Running Probe...";

  try {
    const res = await fetch(`${state.ollamaUrl}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt, stream: false })
    });
    const data = await res.json();

    const evalCount = data.eval_count || 0;
    const evalSec = (data.eval_duration || 1) / 1e9;
    const promptCount = data.prompt_eval_count || 0;
    const promptSec = (data.prompt_eval_duration || 1) / 1e9;
    const loadSec = (data.load_duration || 0) / 1e9;
    const ttftSec = loadSec + promptSec;

    const tg = +(evalCount / evalSec).toFixed(2);
    const pp = +(promptCount / promptSec).toFixed(1);

    const meta = state.installedModels.find(m => m.name === model);
    const sizeGb = meta ? (meta.size / (1024 ** 3)) : 0;
    const estBw = sizeGb ? +(sizeGb * tg).toFixed(1) : null;

    document.getElementById("latest-tg").innerHTML = `${tg} <span class="metric-unit">tok/s</span>`;
    document.getElementById("latest-tg-sub").textContent = `${evalCount} tokens in ${evalSec.toFixed(2)}s`;
    document.getElementById("latest-pp").innerHTML = `${pp} <span class="metric-unit">tok/s</span>`;
    document.getElementById("latest-pp-sub").textContent = `Prompt tokens: ${promptCount}`;
    document.getElementById("latest-ttft").innerHTML = `${ttftSec.toFixed(2)} <span class="metric-unit">s</span>`;
    document.getElementById("latest-load-sub").textContent = `Model load: ${loadSec.toFixed(2)}s`;
    document.getElementById("latest-bw").innerHTML = `${estBw ?? "--"} <span class="metric-unit">GB/s</span>`;

    state.benchLogs.unshift({
      time: new Date().toLocaleTimeString(),
      model, tg, pp,
      ttft: ttftSec.toFixed(2) + "s",
      bw: estBw ? estBw + " GB/s" : "--",
      tokens: `${promptCount} / ${evalCount}`
    });
    if (state.benchLogs.length > 25) state.benchLogs.pop();
    localStorage.setItem("ollamaBenchLogs", JSON.stringify(state.benchLogs));
    renderBenchTable();
    pollAll();
  } catch (err) {
    alert("Benchmark failed: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Run Test Probe";
  }
}

function renderBenchTable() {
  const tbody = document.getElementById("bench-tbody");
  if (!state.benchLogs.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="color:var(--text-muted);">No inference runs recorded yet. Click "Run Test Probe" above to measure live throughput.</td></tr>`;
    return;
  }
  tbody.innerHTML = state.benchLogs.map(r => `
    <tr>
      <td>${r.time}</td>
      <td style="font-weight:600;">${r.model}</td>
      <td class="text-green">${r.tg} tok/s</td>
      <td>${r.pp} tok/s</td>
      <td>${r.ttft}</td>
      <td class="text-blue">${r.bw}</td>
      <td>${r.tokens}</td>
    </tr>`).join("");
}

function syncAutoUI() {
  const box = document.getElementById("auto-split-box");
  const sel = document.getElementById("interval-select");
  if (state.autoRefresh && state.intervalMs > 0) {
    box.classList.add("is-active");
    sel.value = String(state.intervalMs);
  } else {
    box.classList.remove("is-active");
    sel.value = "0";
  }
}

function resetTimer() {
  if (state.timerId) clearInterval(state.timerId);
  state.timerId = null;
  syncAutoUI();
  if (state.autoRefresh && state.intervalMs > 0) {
    state.timerId = setInterval(pollAll, state.intervalMs);
  }
}

// Event Bindings
document.getElementById("btn-theme").onclick = () => {
  const nextMode = state.themeMode === "dark" ? "day" : "dark";
  const nextTheme = nextMode === "dark" ? state.darkTheme : state.dayTheme;
  applyTheme(nextMode, nextTheme);
};

document.getElementById("theme-select").onchange = (e) => {
  applyTheme(state.themeMode, e.target.value);
};

document.getElementById("btn-auto-toggle").onclick = () => {
  if (state.autoRefresh && state.intervalMs > 0) {
    state.autoRefresh = false;
    state.intervalMs = 0;
  } else {
    state.autoRefresh = true;
    state.intervalMs = state.lastNonZeroIntervalMs || 5000;
  }
  resetTimer();
  if (state.autoRefresh) pollAll();
};

document.getElementById("interval-select").onchange = (e) => {
  const val = Number(e.target.value);
  if (val === 0) {
    state.autoRefresh = false;
    state.intervalMs = 0;
  } else {
    state.autoRefresh = true;
    state.intervalMs = val;
    state.lastNonZeroIntervalMs = val;
  }
  resetTimer();
  if (state.autoRefresh) pollAll();
};

document.getElementById("btn-refresh").onclick = () => { fetchInstalledModels(); pollAll(); };
document.getElementById("btn-run-bench").onclick = runBenchmark;
document.getElementById("btn-clear-logs").onclick = () => {
  state.benchLogs = [];
  localStorage.removeItem("ollamaBenchLogs");
  renderBenchTable();
};
document.getElementById("btn-export-csv").onclick = () => {
  if (!state.benchLogs.length) return;
  const csv = ["Time,Model,TG_tok_s,PP_tok_s,TTFT,Est_BW,Tokens"]
    .concat(state.benchLogs.map(r => `"${r.time}","${r.model}",${r.tg},${r.pp},"${r.ttft}","${r.bw}","${r.tokens}"`))
    .join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `ollama_telemetry_${Date.now()}.csv`;
  a.click();
};

document.getElementById("btn-config").onclick = () => {
  document.getElementById("cfg-ollama-url").value = state.ollamaUrl;
  document.getElementById("cfg-bridge-url").value = state.bridgeUrl;
  document.getElementById("config-modal").classList.add("open");
};
document.getElementById("btn-cfg-cancel").onclick = () => document.getElementById("config-modal").classList.remove("open");
document.getElementById("btn-cfg-save").onclick = () => {
  state.ollamaUrl = document.getElementById("cfg-ollama-url").value.trim().replace(/\/$/, "");
  state.bridgeUrl = document.getElementById("cfg-bridge-url").value.trim();
  localStorage.setItem("ollamaUrl", state.ollamaUrl);
  localStorage.setItem("bridgeUrl", state.bridgeUrl);
  document.getElementById("config-modal").classList.remove("open");
  fetchInstalledModels();
  pollAll();
};

// Init
applyTheme(state.themeMode, state.themeMode === "dark" ? state.darkTheme : state.dayTheme);
renderBenchTable();
fetchInstalledModels();
pollAll();
resetTimer();