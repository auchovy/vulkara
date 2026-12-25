import {
  state,
  $,
  esc,
  pad2,
  formatSize,
  formatStamp,
  findArtifact,
  iconMarkup,
  KIND_LABEL,
  toast,
} from "./core.js";
import { requestJson } from "./api.js";

/* ============ 健康检查 ============ */

const formatClock = (date) => (date ? `${formatStamp(date)}:${pad2(date.getSeconds())}` : "—");

function renderHealth() {
  const health = state.health;
  const dotClass = health.online === false ? "bad" : health.online === true ? "live" : "amber";
  const dot = $("#health-dot");
  if (dot) dot.className = `dot ${dotClass}`;
  const chipDot = $("#health-chip-dot");
  if (chipDot) chipDot.className = `dot ${dotClass}`;
  const title = $("#health-title");
  if (title) title.textContent = health.online === false ? "服务离线" : health.online === true ? "服务在线" : "检测中…";
  const chipLabel = $("#health-chip-label");
  if (chipLabel) chipLabel.textContent = health.online === false ? "服务离线" : "服务在线";
  const version = $("#health-version");
  if (version) version.textContent = health.version ? `v${health.version}` : "—";
  const time = $("#health-time");
  if (time) time.textContent = formatClock(health.checkedAt);
  const latency = $("#health-latency");
  if (latency) latency.textContent = health.online ? `${health.latency} ms` : "—";
}

async function checkHealth({ silent = false } = {}) {
  const started = performance.now();
  try {
    const response = await fetch("/api/v1/health", { cache: "no-store" });
    const latency = Math.max(1, Math.round(performance.now() - started));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    state.health = { online: true, version: body.version || "", latency, checkedAt: new Date() };
    if (!silent) toast(`服务健康，/api/v1/health 返回 ${body.status || "ok"}`, "ok");
  } catch (error) {
    state.health = { online: false, version: "", latency: 0, checkedAt: new Date() };
    if (!silent) toast(`健康检查失败：${error?.message || "无法连接服务"}`, "bad");
  }
  renderHealth();
}

/* ============ 运行状态 ============ */

function renderRuntime() {
  const node = $("#status-runtime");
  if (!node) return;
  const system = state.system;
  if (!system) {
    node.innerHTML = state.authorized
      ? `<div><dt>运行参数</dt></div><div><dd>读取中…</dd></div>`
      : `
        <div><dt>公开地址</dt></div><div><dd>输入管理令牌后显示</dd></div>
        <div><dt>数据目录</dt></div><div><dd>输入管理令牌后显示</dd></div>
        <div><dt>服务版本</dt></div><div><dd><code>${esc(state.health.version || "—")}</code></dd></div>
        <div><dt>分块上传</dt></div><div><dd>由服务端配置决定，输入管理令牌后显示</dd></div>
        <div><dt>下载并发上限</dt></div><div><dd>由服务端配置决定，输入管理令牌后显示</dd></div>`;
    return;
  }
  const upload = system.upload || {};
  const storage = system.storage || {};
  node.innerHTML = `
    <div><dt>公开地址</dt></div><div><dd>${system.publicUrl ? `<code>${esc(system.publicUrl)}</code>` : "未设置（返回相对路径）"}</dd></div>
    <div><dt>数据目录</dt></div><div><dd><code>${esc(system.dataDir || "—")}</code> · SQLite + 制品文件</dd></div>
    <div><dt>服务版本</dt></div><div><dd><code>${esc(system.version || "—")}</code></dd></div>
    <div><dt>单文件上限</dt></div><div><dd><code>${formatSize(upload.maxFileBytes)}</code></dd></div>
    <div><dt>分块上传</dt></div><div><dd>超过 <code>${formatSize(upload.multipartThresholdBytes)}</code> 自动切换 · ${upload.concurrency} 路并发 · 每片 <code>${formatSize(upload.chunkBytes)}</code>（${formatSize(upload.minChunkBytes)}–${formatSize(upload.maxChunkBytes)}）</dd></div>
    <div><dt>下载并发上限</dt></div><div><dd>Tomcat 线程池 <code>${system.threadsMax}</code> · 最大连接 <code>${system.maxConnections}</code></dd></div>
    <div><dt>存储占用</dt></div><div><dd>数据目录 <code>${formatSize(storage.dataDirBytes)}</code> · 制品 <code>${formatSize(storage.artifactBytes)}</code>（${storage.artifactCount ?? 0} 条）· 磁盘可用 <code>${formatSize(storage.diskUsableBytes)}</code> / <code>${formatSize(storage.diskTotalBytes)}</code></dd></div>
    <div><dt>只读 CORS</dt></div><div><dd><code>/api/v1/**</code> 开放 <code>GET / HEAD / OPTIONS</code></dd></div>`;
}

function renderCredentials() {
  const node = $("#status-credentials");
  if (!node) return;
  const credentials = state.system?.credentials;
  if (!credentials) {
    node.innerHTML = `
      <div><dt>下载令牌</dt></div><div><dd>输入管理令牌后显示</dd></div>
      <div><dt>跨机令牌</dt></div><div><dd>输入管理令牌后显示</dd></div>`;
    return;
  }
  node.innerHTML = `
    <div><dt>下载令牌</dt></div><div><dd><code>STORE_DOWNLOAD_TOKEN</code> · ${credentials.downloadToken ? "已配置" : "未配置"}</dd></div>
    <div><dt>跨机令牌</dt></div><div><dd><code>STORE_FLEET_TOKEN</code> · ${credentials.fleetToken ? "已配置" : "未配置"}</dd></div>`;
}

/* ============ 活跃传输 ============ */

function updateTransferSpeeds(downloads) {
  const now = performance.now();
  const next = {};
  for (const transfer of downloads) {
    const previous = state.transferSpeeds[transfer.id];
    const speed =
      previous && now > previous.at
        ? Math.max(0, ((transfer.sent - previous.sent) * 1000) / (now - previous.at))
        : 0;
    next[transfer.id] = { sent: transfer.sent, at: now, speed };
  }
  state.transferSpeeds = next;
}

function transferRow({ kind, title, meta, percent, speed, extra = "" }) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return `
    <div class="transfer-row" data-kind="${kind}">
      <div class="transfer-row-head">
        <strong title="${esc(title)}">${esc(title)}</strong>
        <small title="${esc(meta)}">${esc(meta)}</small>
        <span class="transfer-row-meta">
          ${speed ? `<span class="transfer-speed">${esc(speed)}</span>` : ""}
          <span>${clamped}%</span>
          ${extra}
        </span>
      </div>
      <div class="transfer-track"><i style="width: ${clamped}%"></i></div>
    </div>`;
}

function renderTransfers() {
  const node = $("#status-transfers");
  if (!node) return;

  const serverDownloads = state.authorized ? state.transfers.downloads || [] : [];
  const serverUploads = state.authorized ? state.transfers.uploads || state.uploads || [] : [];
  const local = Object.values(state.downloads);

  const groups = [];

  if (serverDownloads.length > 0) {
    groups.push(`
      <div class="transfer-group">
        <div class="transfer-group-head"><strong>服务端下载连接</strong><span>${serverDownloads.length} 条活跃连接</span></div>
        <div class="transfer-list">
          ${serverDownloads
            .map((transfer) => {
              const length = Math.max(1, transfer.end - transfer.start + 1);
              const percent = (transfer.sent / length) * 100;
              const speed = state.transferSpeeds[transfer.id]?.speed;
              return transferRow({
                kind: "download",
                title: transfer.fileName || transfer.name,
                meta: `${KIND_LABEL[transfer.kind] || transfer.kind} · ${transfer.client || "—"} · bytes ${transfer.start}-${transfer.end}`,
                percent,
                speed: speed > 0 ? `${formatSize(speed)}/s` : "",
              });
            })
            .join("")}
        </div>
      </div>`);
  }

  if (serverUploads.length > 0) {
    groups.push(`
      <div class="transfer-group">
        <div class="transfer-group-head"><strong>未完成的上传会话</strong><span>${serverUploads.length} 个会话</span></div>
        <div class="transfer-list">
          ${serverUploads
            .map((session) => {
              const percent = session.chunks > 0 ? (session.received / session.chunks) * 100 : 0;
              return transferRow({
                kind: "upload",
                title: session.fileName,
                meta: `${KIND_LABEL[session.kind] || session.kind} · 分片 ${session.received}/${session.chunks} · ${formatSize(session.size)}`,
                percent,
                extra: `
                  <button type="button" class="row-link" data-action="resume-upload" data-session="${esc(session.id)}">继续上传</button>
                  <button type="button" class="row-link danger" data-action="discard-upload" data-session="${esc(session.id)}">放弃</button>`,
              });
            })
            .join("")}
        </div>
      </div>`);
  }

  if (local.length > 0) {
    groups.push(`
      <div class="transfer-group">
        <div class="transfer-group-head"><strong>浏览器下载任务</strong><span>${local.length} 个任务</span></div>
        <div class="transfer-list">
          ${local
            .map((task) => {
              const percent = task.total > 0 ? (task.received / task.total) * 100 : 0;
              const stateText = { downloading: "下载中", paused: "已暂停", done: "已完成", error: "下载失败" }[task.state] || "准备中";
              const speed = task.state === "downloading" && task.speed > 0 ? `${formatSize(task.speed)}/s` : "";
              const toggle =
                task.state === "downloading"
                  ? `<button type="button" class="row-link" data-action="pause-download" data-key="${esc(task.key)}">暂停</button>`
                  : task.state === "paused"
                    ? `<button type="button" class="row-link" data-action="resume-download" data-key="${esc(task.key)}">继续</button>`
                    : "";
              return transferRow({
                kind: "download",
                title: task.fileName,
                meta: `${stateText} · ${formatSize(task.received)} / ${formatSize(task.total)} · ${task.connections} 路并发${task.error ? ` · ${task.error}` : ""}`,
                percent: task.state === "done" ? 100 : percent,
                speed,
                extra: `${toggle}<button type="button" class="row-link danger" data-action="cancel-download" data-key="${esc(task.key)}">放弃</button>`,
              });
            })
            .join("")}
        </div>
      </div>`);
  }

  node.innerHTML =
    groups.length > 0
      ? groups.join("")
      : `<div class="transfer-empty">当前没有活跃传输。服务端下载连接、未完成的上传会话与浏览器下载任务会显示在这里。</div>`;
}

/* ============ 下载统计 ============ */

function renderStats() {
  const node = $("#status-stats");
  const totalNode = $("#stats-total");
  if (!node) return;
  if (!state.authorized) {
    if (totalNode) totalNode.textContent = "";
    node.innerHTML = `<div class="empty">输入管理令牌后可查看下载统计。</div>`;
    return;
  }
  const items = state.stats.items || [];
  if (totalNode) {
    totalNode.textContent = `累计 ${state.stats.requests || 0} 次请求 · ${formatSize(state.stats.bytes)}`;
  }
  if (items.length === 0) {
    node.innerHTML = `<div class="empty">还没有下载记录。</div>`;
    return;
  }
  const locate = (artifactId) =>
    state.artifacts.find((entry) => entry.id === artifactId) ||
    state.artifacts.find((entry) => entry.artifactId === artifactId);
  node.innerHTML = `
    <table class="table">
      <thead>
        <tr><th>制品</th><th>类型</th><th>请求次数</th><th>发送字节</th><th>最近下载</th></tr>
      </thead>
      <tbody>
        ${items
          .map((stat) => {
            const item = locate(stat.artifactId);
            const name = item ? item.name : stat.artifactId;
            return `
              <tr>
                <td>
                  <div class="file-cell" data-aux="false">
                    ${item ? iconMarkup(item, "mini-icon") : ""}
                    <strong title="${esc(name)}">${esc(name)}</strong>
                  </div>
                </td>
                <td>${esc(item ? KIND_LABEL[item.kind] : "—")}</td>
                <td class="cell-num">${stat.requests}</td>
                <td class="cell-num">${formatSize(stat.bytes)}</td>
                <td class="cell-num">${esc(formatStamp(stat.lastAt) || "—")}</td>
              </tr>`;
          })
          .join("")}
      </tbody>
    </table>`;
}

function renderStatus() {
  renderHealth();
  renderRuntime();
  renderCredentials();
  renderTransfers();
  renderStats();
}

async function refreshStatus({ full = false } = {}) {
  if (!state.authorized) {
    if (full || state.page === "status") renderStatus();
    return;
  }
  if (state.statusBusy) return;
  state.statusBusy = true;
  try {
    const [transfers, stats, system] = await Promise.all([
      requestJson("/api/admin/transfers"),
      full || state.statusTick % 4 === 0 ? requestJson("/api/admin/stats") : Promise.resolve(state.stats),
      full || !state.system || state.statusTick % 8 === 0
        ? requestJson("/api/admin/system")
        : Promise.resolve(state.system),
    ]);
    state.transfers = {
      downloads: transfers.downloads || [],
      uploads: transfers.uploads || [],
    };
    state.uploads = state.transfers.uploads;
    updateTransferSpeeds(state.transfers.downloads);
    state.stats = stats || { items: [], requests: 0, bytes: 0 };
    if (system) state.system = system;
    state.statusTick += 1;
  } catch (error) {
    if (error.status !== 401 && error.status !== 403 && state.page === "status") {
      toast(`状态刷新失败：${error.message || error}`, "bad");
    }
  } finally {
    state.statusBusy = false;
    if (state.page === "status") renderStatus();
  }
}

function startStatusPolling() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(() => {
    if (state.page === "status") void refreshStatus();
    state.pollTick += 1;
    if (state.pollTick % 8 === 0) void checkHealth({ silent: true });
  }, 1500);
}

export {
  renderHealth,
  renderStatus,
  renderTransfers,
  refreshStatus,
  startStatusPolling,
  checkHealth,
};
