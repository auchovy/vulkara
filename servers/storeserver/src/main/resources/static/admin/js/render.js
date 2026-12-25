import {
  CHANNELS,
  KIND_LABEL,
  KIND_PAGE,
  PLATFORMS,
  $,
  $$,
  esc,
  formatSize,
  platformLabel,
  iconMeta,
  iconMarkup,
  findArtifact,
  latestFor,
  isAuxAppFile,
  loadingNotice,
  errorNotice,
  readStoredToken,
  state,
  hooks,
  closeModal,
} from "./core.js";
import { ensureReadme } from "./api.js";
import { downloadKey, downloadUrlFor, downloadActionLabel, renderDrawerDownload } from "./download.js";
import { renderStatus, renderHealth } from "./status.js";
/* ============ 公共渲染 ============ */

function renderChrome() {
  const counts = { plugin: 0, skill: 0, app: 0 };
  for (const item of state.artifacts) counts[item.kind] += 1;
  $("#count-plugin").textContent = counts.plugin;
  $("#count-skill").textContent = counts.skill;
  $("#count-app").textContent = counts.app;

  document.body.classList.toggle("is-readonly", !state.authorized);
  $("#readonly-banner").hidden = state.authorized;

  const chip = $("#token-chip");
  chip.dataset.authorized = String(state.authorized);
  $("#token-chip-label").textContent = state.authorized ? "已授权" : "只读";

  $("#rail-token-dot").className = `dot ${state.authorized ? "live" : "amber"}`;
  $("#rail-token-label").textContent = state.authorized ? "管理令牌已授权" : "只读浏览";
  $("#rail-token-value").textContent = state.authorized ? "ADMIN" : "READ";

  const tokenState = $("#status-token-state");
  if (tokenState) {
    tokenState.dataset.state = state.authorized ? "published" : "draft";
    tokenState.innerHTML = `<span class="dot"></span>${state.authorized ? "已授权" : "只读"}`;
  }
  const statusInput = $("#status-token");
  if (statusInput && document.activeElement !== statusInput) {
    statusInput.value = readStoredToken() || "";
  }
}

const statusPill = (published) =>
  `<span class="status" data-state="${published ? "published" : "draft"}"><span class="dot"></span>${published ? "已发布" : "已下架"}</span>`;

const channelTag = (channel) =>
  `<span class="tag channel-${channel}">${esc(channel)}</span>`;

/* ============ 概览 ============ */

function renderOverview() {
  const live = state.artifacts.filter((item) => item.published);
  const publishedBytes = live.reduce((sum, item) => sum + item.size, 0);
  const counts = { plugin: 0, skill: 0, app: 0 };
  for (const item of live) counts[item.kind] += 1;

  $("#overview-ledger").innerHTML = `
    <div class="ledger-cell">
      <span>已发布制品</span>
      <strong>${live.length}<em>条</em></strong>
      <small>插件 ${counts.plugin}、技能 ${counts.skill}、安装包 ${counts.app}</small>
    </div>
    <div class="ledger-cell">
      <span>插件版本</span>
      <strong>${counts.plugin}<em>已发布</em></strong>
      <small>${state.artifacts.filter((i) => i.kind === "plugin").length} 个版本记录</small>
    </div>
    <div class="ledger-cell">
      <span>技能条目</span>
      <strong>${counts.skill}<em>个</em></strong>
      <small>目录内联正文，随目录更新</small>
    </div>
    <div class="ledger-cell" data-tone="ember">
      <span>分发占用</span>
      <strong>${formatSize(publishedBytes)}</strong>
      <small>${state.artifacts.filter((i) => !i.published).length} 条已下架记录不计入</small>
    </div>
  `;

  $("#overview-matrix").innerHTML = matrixMarkup();

  const recent = [...state.artifacts]
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
    .slice(0, 6);
  $("#overview-recent").innerHTML =
    recent.length > 0 ? recent.map(recentRow).join("") : loadingNotice() || errorNotice() || `<div class="card-empty">还没有任何制品。</div>`;

  $("#overview-endpoints").innerHTML = `
    <div class="quick-endpoint">
      <span>目录</span>
      <code>/api/v1/catalog</code>
      <button type="button" class="icon-btn" data-copy="/api/v1/catalog" aria-label="复制目录地址">
        <svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
      </button>
    </div>
    <div class="quick-endpoint">
      <span>更新源</span>
      <code>/api/v1/updates/latest/</code>
      <button type="button" class="icon-btn" data-copy="/api/v1/updates/latest/" aria-label="复制更新源地址">
        <svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
      </button>
    </div>
    <div class="quick-endpoint">
      <span>下载清单</span>
      <code>/api/v1/apps/latest</code>
      <button type="button" class="icon-btn" data-copy="/api/v1/apps/latest" aria-label="复制下载清单地址">
        <svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
      </button>
    </div>
    <div class="quick-endpoint">
      <span>健康检查</span>
      <code>/api/v1/health</code>
      <button type="button" class="icon-btn" data-copy="/api/v1/health" aria-label="复制健康检查地址">
        <svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
      </button>
    </div>
  `;

  const totals = { plugin: 0, skill: 0, app: 0 };
  for (const item of live) totals[item.kind] += item.size;
  const max = Math.max(1, ...Object.values(totals));
  $("#overview-storage").innerHTML = ["plugin", "skill", "app"]
    .map(
      (kind) => `
      <div class="storage-item" data-kind="${kind}">
        <div class="storage-item-head">
          <span>${KIND_LABEL[kind]}</span>
          <strong>${formatSize(totals[kind])}</strong>
        </div>
        <div class="storage-track"><i style="width: ${Math.max(2, Math.round((totals[kind] / max) * 100))}%"></i></div>
      </div>`,
    )
    .join("");
  $("#overview-storage-total").textContent = formatSize(publishedBytes);
}

function recentRow(item) {
  const meta =
    item.kind === "app"
      ? `${item.channel || "—"}，${item.platform ? platformLabel(item.platform) : "附属文件"}`
      : item.kind === "skill"
        ? `/${item.artifactId}`
        : item.artifactId;
  const subtitle = item.version ? `v${item.version}（${meta}）` : meta;
  return `
    <div class="mini-card" data-open="${esc(item.id)}" role="button" tabindex="0" style="--accent-rgb: ${iconMeta(item).accent}">
      ${iconMarkup(item, "mini-icon")}
      <div class="mini-main">
        <strong title="${esc(item.name)}">${esc(item.name)}</strong>
        <span title="${esc(meta)}">${esc(subtitle)}</span>
      </div>
      <span class="mini-time">${item.createdAt ? esc(item.createdAt.slice(5, 10)) : "—"}</span>
    </div>
  `;
}

function matrixMarkup() {
  const head = `
    <thead>
      <tr>
        <th>通道</th>
        ${PLATFORMS.map((platform) => `<th>${platform.label}</th>`).join("")}
      </tr>
    </thead>
  `;
  const rows = CHANNELS.map((channel) => {
    const cells = PLATFORMS.map((platform) => {
      const release = latestFor(channel.id, platform.id);
      if (!release) {
        return `
          <td>
            <div class="matrix-release" data-missing="true">
              <strong>—</strong>
              <span>暂无发布</span>
            </div>
          </td>
        `;
      }
      return `
        <td>
          <div class="matrix-release" data-open="${esc(release.id)}" role="button" tabindex="0" style="cursor: pointer">
            <strong>${esc(release.version)}</strong>
            <span title="${esc(release.fileName)}">${esc(release.fileName)}</span>
          </div>
        </td>
      `;
    }).join("");
    const channelInfo = CHANNELS.find((c) => c.id === channel.id);
    return `
      <tr>
        <td>
          <div class="channel-cell">
            <span class="channel-name"><span class="dot ${channel.id === "latest" ? "live" : channel.id === "beta" ? "amber" : ""}"></span>${channel.id}</span>
            <small>${esc(channelInfo.label)}</small>
          </div>
        </td>
        ${cells}
      </tr>
    `;
  }).join("");
  return `<table class="matrix">${head}<tbody>${rows}</tbody></table>`;
}

/* ============ 制品列表 ============ */

function artifactCard(item, body) {
  return `
    <article class="card${item.published ? "" : " is-draft"}" data-open="${esc(item.id)}" role="button" tabindex="0" style="--accent-rgb: ${iconMeta(item).accent}">
      <div class="card-top">
        ${iconMarkup(item)}
        <div class="card-top-meta">${statusPill(item.published)}</div>
      </div>
      <div class="card-body">${body}</div>
      <div class="card-foot">
        <span class="card-meta"><span>${formatSize(item.size)}</span><span>${esc(item.createdAt || "—")}</span></span>
        <div class="card-actions">${cardActions(item)}</div>
      </div>
    </article>
  `;
}

function renderPlugins() {
  const filter = state.filters.plugins;
  const items = state.artifacts
    .filter((item) => item.kind === "plugin")
    .filter((item) => {
      const q = filter.q.trim().toLowerCase();
      const matchQuery =
        !q ||
        item.name.toLowerCase().includes(q) ||
        item.artifactId.toLowerCase().includes(q) ||
        item.version.toLowerCase().includes(q);
      const matchStatus =
        filter.status === "all" ||
        (filter.status === "published" ? item.published : !item.published);
      return matchQuery && matchStatus;
    })
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

  $("#plugin-count").textContent = `${items.length} / ${state.artifacts.filter((i) => i.kind === "plugin").length} 条版本`;
  $("#plugin-cards").innerHTML =
    items.length === 0
      ? loadingNotice() || errorNotice() || `<div class="card-empty">还没有插件；上传一个 .vkx 包开始分发。</div>`
      : items
          .map((item) =>
            artifactCard(
              item,
              `
                <div class="card-title">
                  <h3 title="${esc(item.name)}">${esc(item.name)}</h3>
                  <span class="card-ver">v${esc(item.version)}</span>
                </div>
                <code class="card-id">${esc(item.artifactId)}</code>
                <p class="card-desc">${esc(item.description || "—")}</p>
              `,
            ),
          )
          .join("");
}

function renderSkills() {
  const filter = state.filters.skills;
  const items = state.artifacts
    .filter((item) => item.kind === "skill")
    .filter((item) => {
      const q = filter.q.trim().toLowerCase();
      const matchQuery =
        !q ||
        item.name.toLowerCase().includes(q) ||
        item.artifactId.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q);
      const matchStatus =
        filter.status === "all" ||
        (filter.status === "published" ? item.published : !item.published);
      return matchQuery && matchStatus;
    })
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

  $("#skill-count").textContent = `${items.length} / ${state.artifacts.filter((i) => i.kind === "skill").length} 条版本`;
  $("#skill-cards").innerHTML =
    items.length === 0
      ? loadingNotice() || errorNotice() || `<div class="card-empty">还没有技能；上传一个 SKILL.md 开始分发。</div>`
      : items
          .map((item) =>
            artifactCard(
              item,
              `
                <div class="card-title">
                  <h3 title="${esc(item.name)}">${esc(item.name)}</h3>
                  <span class="card-ver">v${esc(item.version)}</span>
                </div>
                <code class="card-id">/${esc(item.artifactId)}</code>
                <p class="card-desc">${esc(item.description || "—")}</p>
                <div class="card-tags">
                  <span class="tag">${esc(item.category || "未分类")}</span>
                </div>
              `,
            ),
          )
          .join("");
}

function renderApps() {
  const filter = state.filters.apps;
  const all = state.artifacts.filter((item) => item.kind === "app");

  const channelCounts = { all: all.length };
  for (const channel of CHANNELS) {
    channelCounts[channel.id] = all.filter((item) => item.channel === channel.id).length;
  }
  $("#app-channel-seg").innerHTML = [
    ["all", "全部"],
    ...CHANNELS.map((c) => [c.id, c.id]),
  ]
    .map(
      ([value, label]) => `
      <button type="button" data-app-channel="${value}" aria-pressed="${filter.channel === value}">
        ${label}<small>${channelCounts[value] ?? 0}</small>
      </button>`,
    )
    .join("");

  const items = all
    .filter((item) => filter.channel === "all" || item.channel === filter.channel)
    .filter((item) => {
      const q = filter.q.trim().toLowerCase();
      const matchQuery =
        !q ||
        item.fileName.toLowerCase().includes(q) ||
        (item.version || "").toLowerCase().includes(q) ||
        platformLabel(item.platform).toLowerCase().includes(q);
      const matchStatus =
        filter.status === "all" ||
        (filter.status === "published" ? item.published : !item.published);
      return matchQuery && matchStatus;
    })
    .sort((a, b) => {
      if (a.channel !== b.channel) return CHANNELS.findIndex((c) => c.id === a.channel) - CHANNELS.findIndex((c) => c.id === b.channel);
      return (b.createdAt || "").localeCompare(a.createdAt || "");
    });

  $("#app-count").textContent = `${items.length} / ${all.length} 个文件`;
  $("#app-cards").innerHTML =
    items.length === 0
      ? loadingNotice() || errorNotice() || `<div class="card-empty">这个筛选条件下没有安装包文件。</div>`
      : items
          .map((item) =>
            artifactCard(
              item,
              `
                <p class="card-file" title="${esc(item.fileName)}">${esc(item.fileName)}</p>
                <div class="card-tags">
                  ${channelTag(item.channel)}
                  <span class="tag">${item.platform ? esc(platformLabel(item.platform)) : "附属文件"}</span>
                  ${item.version ? `<span class="card-ver">v${esc(item.version)}</span>` : ""}
                </div>
              `,
            ),
          )
          .join("");
}

function tableMarkup(columns, items, rowMarkup, emptyText) {
  if (items.length === 0) {
    return `<div class="empty">${esc(emptyText)}</div>`;
  }
  return `
    <table class="table">
      <thead>
        <tr>${columns.map((column) => `<th>${column}</th>`).join("")}</tr>
      </thead>
      <tbody>
        ${items
          .map(
            (item) => `
          <tr data-open="${esc(item.id)}" tabindex="0">
            ${rowMarkup(item)}
          </tr>`,
          )
          .join("")}
      </tbody>
    </table>
  `;
}

function cardActions(item) {
  const key = downloadKey(item);
  const download = downloadUrlFor(item)
    ? `<button type="button" class="row-link" data-action="download" data-id="${esc(item.id)}" data-download-id="${esc(key)}">${downloadActionLabel(state.downloads[key])}</button>`
    : "";
  if (!state.authorized) {
    return `${download}<button type="button" class="row-link" data-action="open-detail" data-id="${esc(item.id)}">详情</button>`;
  }
  return `
    ${download}
    <button type="button" class="row-link" data-action="toggle" data-id="${esc(item.id)}">${item.published ? "下架" : "发布"}</button>
    <button type="button" class="row-link danger" data-action="delete" data-id="${esc(item.id)}">删除</button>
  `;
}

/* ============ 分发通道 ============ */

function renderChannels() {
  $("#channel-cards").innerHTML = CHANNELS.map((channel) => {
    const items = state.artifacts.filter((item) => item.kind === "app" && item.channel === channel.id && item.published);
    const platforms = PLATFORMS.filter((p) => latestFor(channel.id, p.id)).length;
    return `
      <div class="channel-card">
        <div class="channel-card-head">
          ${channelTag(channel.id)}
          <strong>${esc(channel.id)}</strong>
          <span>${items.length} 个文件，${platforms} 个平台</span>
        </div>
        <p>${esc(channel.note)}</p>
        <div class="channel-url">
          <label>更新源</label>
          <div class="channel-url-row">
            <code>/api/v1/updates/${channel.id}/</code>
            <button type="button" class="icon-btn" data-copy="/api/v1/updates/${channel.id}/" aria-label="复制 ${channel.id} 更新源">
              <svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
            </button>
          </div>
        </div>
        <div class="channel-url">
          <label>下载清单与历史</label>
          <div class="channel-url-row">
            <code>/api/v1/apps/${channel.id}</code>
            <button type="button" class="icon-btn" data-copy="/api/v1/apps/${channel.id}" aria-label="复制 ${channel.id} 下载清单">
              <svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
            </button>
          </div>
        </div>
      </div>
    `;
  }).join("");

  $("#channel-matrix").innerHTML = matrixMarkup();

  const items = state.artifacts
    .filter((item) => item.kind === "app")
    .sort((a, b) => {
      const ca = CHANNELS.findIndex((c) => c.id === a.channel);
      const cb = CHANNELS.findIndex((c) => c.id === b.channel);
      if (ca !== cb) return ca - cb;
      return (b.createdAt || "").localeCompare(a.createdAt || "");
    });

  if (items.length === 0 && (state.loading || state.error)) {
    $("#channel-history").innerHTML = loadingNotice() || errorNotice();
  } else {
    $("#channel-history").innerHTML = tableMarkup(
      ["文件", "通道", "平台", "版本", "大小", "上传时间", "状态"],
      items,
      (item) => `
        <td>
          <div class="file-cell" data-aux="${isAuxAppFile(item)}">
            ${iconMarkup(item, "mini-icon")}
            <strong title="${esc(item.fileName)}">${esc(item.fileName)}</strong>
          </div>
        </td>
        <td>${channelTag(item.channel)}</td>
        <td>${item.platform ? esc(platformLabel(item.platform)) : `<span style="color: var(--faint)">附属文件</span>`}</td>
        <td class="cell-version">${item.version ? `v${esc(item.version)}` : "—"}</td>
        <td class="cell-num">${formatSize(item.size)}</td>
        <td class="cell-num">${esc(item.createdAt || "—")}</td>
        <td>${statusPill(item.published)}</td>
      `,
      "还没有安装包。",
    );
  }
}

/* ============ 接入端点 ============ */

const PUBLIC_ENDPOINTS = [
  ["GET", "/api/v1/catalog", "插件与技能目录，带 ETag，可用 If-None-Match 换 304"],
  ["GET", "/api/v1/channels", "当前有已发布安装包的通道"],
  ["GET", "/api/v1/plugins/{id}/{version}/bundle", "下载指定版本的 .vkx，支持 Range 与 If-Range"],
  ["GET", "/api/v1/plugins/{id}/latest/bundle", "下载最新发布版本的 .vkx"],
  ["GET", "/api/v1/plugins/{id}/readme", "从已发布包内现读 README.md"],
  ["GET", "/api/v1/apps/{channel}", "每个平台一条最新发布包"],
  ["GET", "/api/v1/apps/{channel}/history", "各平台的历史版本"],
  ["GET", "/api/v1/updates/{channel}/{fileName}", "electron-updater generic feed"],
  ["GET", "/api/v1/health", "存活检查，返回状态、版本与时间"],
];

const ADMIN_ENDPOINTS = [
  ["GET", "/api/admin/artifacts?kind=", "列出全部记录，含已下架"],
  ["POST", "/api/admin/artifacts", "multipart 上传插件、技能或安装包"],
  ["PATCH", "/api/admin/artifacts/{id}", "发布或下架"],
  ["DELETE", "/api/admin/artifacts/{id}", "删除记录与文件"],
  ["GET", "/api/admin/artifacts/{id}/download", "下载任意制品（含草稿），支持 Range"],
  ["POST", "/api/admin/uploads", "建立分块上传会话"],
  ["GET", "/api/admin/uploads", "列出未完成的上传会话与进度"],
  ["GET", "/api/admin/uploads/{id}", "会话状态与已到达的分片下标"],
  ["PUT", "/api/admin/uploads/{id}/chunks/{index}", "上传单个分片，可乱序、可重发"],
  ["POST", "/api/admin/uploads/{id}/complete", "组装、校验并发布"],
  ["DELETE", "/api/admin/uploads/{id}", "放弃会话并清理已上传分片"],
  ["GET", "/api/admin/transfers", "活跃下载连接与未完成上传会话"],
  ["GET", "/api/admin/stats", "各制品的下载次数与发送字节"],
  ["GET", "/api/admin/system", "运行参数、存储占用与凭据状态"],
];

function renderEndpoints() {
  const markup = ([method, path, desc]) => `
    <div class="endpoint">
      <span class="method" data-method="${method}">${method}</span>
      <div style="min-width: 0">
        <div class="endpoint-path" title="${esc(path)}">${esc(path)}</div>
        <div class="endpoint-desc">${esc(desc)}</div>
      </div>
      <button type="button" class="icon-btn" data-copy="${esc(path)}" aria-label="复制 ${esc(path)}">
        <svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
      </button>
    </div>
  `;
  $("#endpoint-public").innerHTML = PUBLIC_ENDPOINTS.map(markup).join("");
  $("#endpoint-admin").innerHTML = ADMIN_ENDPOINTS.map(markup).join("");
}

/* ============ 详情抽屉 ============ */

function openDrawer(id) {
  const item = findArtifact(id);
  if (!item) return;
  state.drawerId = id;
  renderDrawer();
  $("#drawer").classList.add("is-open");
  $("#drawer").setAttribute("aria-hidden", "false");
  $("#drawer-scrim").classList.add("is-open");
  document.body.classList.add("is-locked");
  if (item.kind === "plugin" && !item.readme) {
    void ensureReadme(item).then(() => {
      if (state.drawerId === id) renderDrawer();
    });
  }
}

function closeDrawer() {
  state.drawerId = null;
  $("#drawer").classList.remove("is-open");
  $("#drawer").setAttribute("aria-hidden", "true");
  $("#drawer-scrim").classList.remove("is-open");
  if ([...$$(".modal-layer")].some((layer) => !layer.hidden)) return;
  document.body.classList.remove("is-locked");
}

function readmeMarkup(text) {
  const inline = (line) =>
    esc(line)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  const lines = String(text).replaceAll("\r\n", "\n").split("\n");
  const html = [];
  let paragraph = [];
  let list = [];
  let code = null;

  const flushParagraph = () => {
    if (paragraph.length > 0) html.push(`<p>${inline(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (list.length > 0) html.push(`<ul>${list.map((line) => `<li>${inline(line)}</li>`).join("")}</ul>`);
    list = [];
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.trim().startsWith("```")) {
      if (code !== null) {
        html.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
        code = null;
      } else {
        flushParagraph();
        flushList();
        code = [];
      }
      continue;
    }
    if (code !== null) {
      code.push(line);
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    if (line.startsWith("### ")) {
      flushParagraph();
      flushList();
      html.push(`<h4>${inline(line.slice(4))}</h4>`);
      continue;
    }
    if (line.startsWith("## ")) {
      flushParagraph();
      flushList();
      html.push(`<h4>${inline(line.slice(3))}</h4>`);
      continue;
    }
    if (line.startsWith("# ")) {
      flushParagraph();
      flushList();
      html.push(`<h4>${inline(line.slice(2))}</h4>`);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      flushParagraph();
      list.push(line.replace(/^\s*[-*]\s+/, ""));
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      flushParagraph();
      list.push(line.replace(/^\s*\d+\.\s+/, ""));
      continue;
    }
    flushList();
    paragraph.push(line.trim());
  }
  if (code !== null) html.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
  flushParagraph();
  flushList();
  return html.join("");
}

function renderDrawer() {
  const item = findArtifact(state.drawerId);
  if (!item) return;

  $("#drawer").style.setProperty("--drawer-accent", iconMeta(item).accent);
  $("#drawer-kind").dataset.kind = item.kind;
  $("#drawer-kind").textContent = KIND_LABEL[item.kind];

  const drawerStatus = $("#drawer-status");
  drawerStatus.dataset.state = item.published ? "published" : "draft";
  drawerStatus.innerHTML = `<span class="dot"></span>${item.published ? "已发布" : "已下架"}`;

  const kindSpecific =
    item.kind === "plugin"
      ? `
        <span>标识</span><div><code>${esc(item.artifactId)}</code></div>
        <span>版本</span><div><code>${esc(item.version)}</code></div>
        <span>下载地址</span>
        <div>
          ${urlRow(`/api/v1/plugins/${item.artifactId}/${item.version}/bundle`)}
          ${urlRow(`/api/v1/plugins/${item.artifactId}/latest/bundle`)}
          ${urlRow(`/api/v1/plugins/${item.artifactId}/readme?version=${item.version}`)}
        </div>`
      : item.kind === "skill"
        ? `
          <span>标识</span><div><code>${esc(item.artifactId)}</code></div>
          <span>版本</span><div><code>${esc(item.version)}</code></div>
          <span>分类</span><div><span class="tag">${esc(item.category || "—")}</span></div>`
        : `
          <span>通道</span><div>${channelTag(item.channel)}</div>
          <span>平台</span><div>${item.platform ? esc(platformLabel(item.platform)) : "附属文件"}</div>
          <span>版本</span><div><code>${item.version || "—"}</code></div>
          <span>更新路径</span><div>${urlRow(`/api/v1/updates/${item.channel}/${item.fileName}`)}</div>`;

  const readmeKey = `${item.artifactId}@${item.version}`;
  const readmeSource = item.kind === "plugin" ? item.readme : item.kind === "skill" ? item.content : "";
  const preview =
    item.kind === "plugin" || item.kind === "skill"
      ? readmeSource
        ? `
          <div class="drawer-section">
            <h3>${item.kind === "plugin" ? "README 预览" : "正文节选"}</h3>
            <div class="readme">${readmeMarkup(readmeSource)}</div>
          </div>`
        : item.kind === "plugin" && !(readmeKey in state.readmes)
          ? `
            <div class="drawer-section">
              <h3>README 预览</h3>
              <div class="readme"><p>正在读取 README…</p></div>
            </div>`
          : ""
      : "";

  $("#drawer-body").innerHTML = `
    <div class="drawer-title-row">
      ${iconMarkup(item, "drawer-icon")}
      <div class="drawer-title">
        <h2 id="drawer-title">${esc(item.name)}</h2>
        <code>${esc(item.kind === "app" ? `${item.channel}/${item.fileName}` : `${item.artifactId}${item.version ? `@${item.version}` : ""}`)}</code>
      </div>
    </div>
    ${item.description ? `<p class="drawer-desc">${esc(item.description)}</p>` : ""}

    <div class="drawer-section">
      <h3>制品信息</h3>
      <div class="meta-grid">
        ${kindSpecific}
        <span>文件名</span><div><code>${esc(item.fileName)}</code></div>
        <span>大小</span><div>${formatSize(item.size)}</div>
        <span>创建时间</span><div>${esc(item.createdAt || "—")}</div>
        <span>SHA-256</span>
        <div style="display: flex; align-items: flex-start; gap: 4px">
          <span class="hash" style="flex: 1">${esc(item.sha256 || "—")}</span>
          ${item.sha256 ? `<button type="button" class="icon-btn" data-copy="${esc(item.sha256)}" aria-label="复制 SHA-256">
            <svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
          </button>` : ""}
        </div>
        <span>存储路径</span><div class="hash">${esc(item.storagePath || "—")}</div>
      </div>
    </div>
    ${preview}
    <div class="drawer-section" id="drawer-download" hidden></div>
  `;

  const key = downloadKey(item);
  const task = state.downloads[key];
  const downloadButton = downloadUrlFor(item)
    ? `<button type="button" class="btn" data-action="download" data-id="${esc(item.id)}" data-download-id="${esc(key)}">${downloadActionLabel(task)}</button>`
    : "";
  if (state.authorized) {
    $("#drawer-foot").innerHTML = `
      <button type="button" class="btn danger" data-action="delete" data-id="${esc(item.id)}">删除</button>
      <span class="spacer"></span>
      ${downloadButton}
      <button type="button" class="btn" data-action="toggle" data-id="${esc(item.id)}">${item.published ? "下架" : "重新发布"}</button>
    `;
  } else {
    $("#drawer-foot").innerHTML = `
      ${downloadButton}
      <span class="spacer"></span>
      <span class="hint" style="color: var(--faint); font-size: 11.5px">${downloadButton ? "只读模式下仅安装包可直接下载" : "只读模式不提供写操作与原始文件下载"}</span>
    `;
  }
  renderDrawerDownload(item);
}

function urlRow(path) {
  return `
    <div class="url-row">
      <code title="${esc(path)}">${esc(path)}</code>
      <button type="button" class="icon-btn" data-copy="${esc(path)}" aria-label="复制 ${esc(path)}">
        <svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
      </button>
    </div>
  `;
}

function renderSearch() {
  const q = $("#search-input").value.trim().toLowerCase();
  const matches = q
    ? state.artifacts
        .filter((item) => {
          const haystack = [item.name, item.artifactId, item.version, item.fileName, item.category, item.platform]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          return haystack.includes(q);
        })
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, 12)
    : state.artifacts
        .slice()
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, 6);

  state.searchMatches = matches;
  state.searchIndex = Math.min(state.searchIndex, Math.max(0, matches.length - 1));

  if (matches.length === 0) {
    $("#search-results").innerHTML = `<div class="search-empty">没有匹配“${esc(q)}”的制品。</div>`;
    return;
  }

  $("#search-results").innerHTML = matches
    .map(
      (item, index) => `
      <button type="button" class="search-result" data-search-index="${index}" data-id="${esc(item.id)}">
        ${iconMarkup(item, "mini-icon")}
        <span class="search-result-main">
          <strong>${esc(item.name)}</strong>
          <small>${esc(item.kind === "app" ? item.fileName : item.kind === "skill" ? `/${item.artifactId}` : item.artifactId)}</small>
        </span>
        <span class="search-result-ver">${item.version ? `v${esc(item.version)}` : KIND_LABEL[item.kind]}</span>
      </button>`,
    )
    .join("");
}

let pendingDrawerId = null;

function openSearchResult(id) {
  const item = findArtifact(id);
  if (!item) return;
  closeModal("search-modal");
  pendingDrawerId = id;
  hooks.navigate(KIND_PAGE[item.kind]);
}

function takePendingDrawer() {
  const id = pendingDrawerId;
  pendingDrawerId = null;
  return id;
}

function renderActivePage() {
  if (state.page === "overview") renderOverview();
  else if (state.page === "plugins") renderPlugins();
  else if (state.page === "skills") renderSkills();
  else if (state.page === "apps") renderApps();
  else if (state.page === "channels") renderChannels();
  else if (state.page === "endpoints") renderEndpoints();
  else if (state.page === "status") {
    renderHealth();
    renderStatus();
  }
}

export {
  renderChrome,
  renderOverview,
  renderPlugins,
  renderSkills,
  renderApps,
  renderChannels,
  renderEndpoints,
  renderActivePage,
  openDrawer,
  closeDrawer,
  renderDrawer,
  renderSearch,
  openSearchResult,
  takePendingDrawer,
};
