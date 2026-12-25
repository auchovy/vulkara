/* ============ 常量 ============ */

const TOKEN_KEY = "vulkara.store.token";
const PAGES = {
  overview: "概览",
  plugins: "插件",
  skills: "技能",
  apps: "安装包",
  channels: "分发通道",
  endpoints: "接入端点",
  status: "服务状态",
};
const KIND_PAGE = { plugin: "plugins", skill: "skills", app: "apps" };
const KIND_LABEL = { plugin: "插件", skill: "技能", app: "安装包" };
const CHANNELS = [
  { id: "latest", label: "稳定通道", note: "面向全部用户的默认下载与自动更新" },
  { id: "beta", label: "测试通道", note: "新版本验收与小范围试用" },
  { id: "dev", label: "开发通道", note: "每日构建与联调验证" },
];
const PLATFORMS = [
  { id: "win-x64", label: "Windows x64" },
  { id: "darwin-arm64", label: "macOS Apple 芯片" },
  { id: "darwin-x64", label: "macOS Intel" },
];

// 图标取自仓库 METAINF / SKILL.md；按制品标识取图，未知标识回退到类型默认图标。
const ARTIFACT_ICONS = {
  dbro: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><rect width=\"24\" height=\"24\" rx=\"7\" fill=\"#0f6b60\"/><path d=\"M6.6 6.75H17.4V17.25A5.4 2.1 0 0 1 6.6 17.25Z\" fill=\"#f2fbf7\" stroke=\"#064a42\" stroke-width=\"1.2\" stroke-linejoin=\"round\"/><ellipse cx=\"12\" cy=\"6.75\" rx=\"5.4\" ry=\"2.1\" fill=\"#8ad9c8\" stroke=\"#064a42\" stroke-width=\"1.2\"/><rect x=\"7.4\" y=\"10.6\" width=\"9.2\" height=\"1.4\" rx=\"0.7\" fill=\"#0f8f7d\"/><rect x=\"7.4\" y=\"14.1\" width=\"9.2\" height=\"1.4\" rx=\"0.7\" fill=\"#0f8f7d\"/></svg>",
  hytim: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" fill=\"none\" aria-hidden=\"true\"> <defs> <linearGradient id=\"hytim-cartoon-body\" x1=\"0\" y1=\"0\" x2=\"24\" y2=\"24\" gradientUnits=\"userSpaceOnUse\"> <stop stop-color=\"#FF6159\"/> <stop offset=\"1\" stop-color=\"#CE2230\"/> </linearGradient> </defs> <rect width=\"24\" height=\"24\" rx=\"7\" fill=\"url(#hytim-cartoon-body)\"/> <path d=\"M10.1 18.7c-.93 1.6-2.4 2.93-4 3.47.8-1.6 1.33-2.67 1.47-3.47Z\" fill=\"#fff\"/> <rect x=\"3.8\" y=\"4.4\" width=\"16.4\" height=\"14.4\" rx=\"4.6\" fill=\"#fff\"/> <circle cx=\"6.8\" cy=\"13.2\" r=\".85\" fill=\"#FFB0AB\"/> <circle cx=\"17.2\" cy=\"13.2\" r=\".85\" fill=\"#FFB0AB\"/> <circle cx=\"9\" cy=\"10.7\" r=\"1.25\" fill=\"#CE2230\"/> <circle cx=\"15\" cy=\"10.7\" r=\"1.25\" fill=\"#CE2230\"/> <circle cx=\"8.55\" cy=\"10.3\" r=\".36\" fill=\"#fff\"/> <circle cx=\"14.55\" cy=\"10.3\" r=\".36\" fill=\"#fff\"/> <path d=\"M9.6 13.5c.83 1.47 3.97 1.47 4.8 0\" stroke=\"#CE2230\" stroke-width=\"1.2\" stroke-linecap=\"round\"/> </svg>",
  itsm: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" fill=\"none\" aria-hidden=\"true\"><defs><linearGradient id=\"changhong-itsm-body\" x1=\"4\" y1=\"3\" x2=\"20\" y2=\"21\" gradientUnits=\"userSpaceOnUse\"><stop stop-color=\"#3B82F6\"/><stop offset=\"1\" stop-color=\"#06B6D4\"/></linearGradient></defs><rect width=\"24\" height=\"24\" rx=\"7\" fill=\"url(#changhong-itsm-body)\"/><path d=\"M7.5 7.5h6M7.5 11h4\" stroke=\"#fff\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-opacity=\".92\"/><path d=\"M12.4 15.5l1.8 1.8 3.1-3.5\" stroke=\"#fff\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>",
  ptyctl: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" fill=\"none\" aria-hidden=\"true\"><rect width=\"24\" height=\"24\" rx=\"7\" fill=\"#1e40af\"/><rect x=\"4.5\" y=\"5.5\" width=\"15\" height=\"13\" rx=\"3\" fill=\"#fff\"/><path d=\"M8.2 9.4 11 12l-2.8 2.6\" stroke=\"#1e40af\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><path d=\"M12.8 14.6h3.4\" stroke=\"#1e40af\" stroke-width=\"1.6\" stroke-linecap=\"round\"/></svg>",
  speaker: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" fill=\"none\" aria-hidden=\"true\"><rect width=\"24\" height=\"24\" rx=\"7\" fill=\"#6366F1\"/><rect x=\"9.5\" y=\"4.4\" width=\"5\" height=\"8.4\" rx=\"2.5\" fill=\"#fff\"/><path d=\"M6.4 10.6a5.6 5.6 0 0 0 11.2 0M12 16.2v2.6\" stroke=\"#fff\" stroke-width=\"1.6\" stroke-linecap=\"round\"/></svg>",
  "tank-arena": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" fill=\"none\" aria-hidden=\"true\"><defs><linearGradient id=\"tank-arena-body\" x1=\"3\" y1=\"3\" x2=\"21\" y2=\"21\" gradientUnits=\"userSpaceOnUse\"><stop stop-color=\"#FB923C\"/><stop offset=\"1\" stop-color=\"#DC2626\"/></linearGradient></defs><rect width=\"24\" height=\"24\" rx=\"7\" fill=\"url(#tank-arena-body)\"/><rect x=\"8\" y=\"8\" width=\"6.6\" height=\"4.2\" rx=\"1.6\" fill=\"#fff\"/><path d=\"M14.2 10.1h5.4\" stroke=\"#fff\" stroke-width=\"1.8\" stroke-linecap=\"round\"/><rect x=\"3.5\" y=\"11.8\" width=\"15\" height=\"4.6\" rx=\"2.3\" fill=\"#fff\"/></svg>",
  creator: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><rect width=\"24\" height=\"24\" rx=\"7\" fill=\"#6d4fd6\"/><rect x=\"7.8\" y=\"5.8\" width=\"3.6\" height=\"3.4\" rx=\"1.5\" fill=\"#e6dcff\" stroke=\"#3d2790\" stroke-width=\"1.2\" stroke-linejoin=\"round\"/><rect x=\"12.6\" y=\"5.8\" width=\"3.6\" height=\"3.4\" rx=\"1.5\" fill=\"#e6dcff\" stroke=\"#3d2790\" stroke-width=\"1.2\" stroke-linejoin=\"round\"/><rect x=\"5.6\" y=\"9.2\" width=\"12.8\" height=\"9\" rx=\"2.2\" fill=\"#f4efff\" stroke=\"#3d2790\" stroke-width=\"1.3\" stroke-linejoin=\"round\"/><path d=\"M8.2 11.8c1-.6 2.3-.8 3.4-.5\" stroke=\"#c9b8ff\" stroke-width=\"1.1\" stroke-linecap=\"round\" fill=\"none\"/></svg>",
  "frontend-design": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><rect width=\"24\" height=\"24\" rx=\"7\" fill=\"#6a45e0\"/><g transform=\"translate(-0.64 0.64)\"><g transform=\"rotate(45 12 12)\"><rect x=\"10.2\" y=\"2.6\" width=\"3.6\" height=\"13.6\" rx=\"1.8\" fill=\"#fdf4e6\" stroke=\"#3a1f8f\" stroke-width=\"1.1\"/><polygon points=\"12,21.4 9.5,16 14.5,16\" fill=\"#e94b5c\" stroke=\"#3a1f8f\" stroke-width=\"1.1\" stroke-linejoin=\"round\" stroke-linecap=\"round\"/></g></g></svg>",
  "icon-design": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><rect width=\"24\" height=\"24\" rx=\"7\" fill=\"#d99a22\"/><rect x=\"5.6\" y=\"5.6\" width=\"12.8\" height=\"12.8\" rx=\"3.6\" fill=\"#fffaf0\"/><circle cx=\"12\" cy=\"12\" r=\"3.2\" fill=\"#b87316\"/><circle cx=\"16.4\" cy=\"7.6\" r=\"1.6\" fill=\"#8a5210\"/></svg>",
  webright: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><rect width=\"24\" height=\"24\" rx=\"7\" fill=\"#0f8a72\"/><path d=\"M6.5 3.8v14l3.6-3.6 2.4 6 2.8-1.2-2.4-5.8h4.6z\" fill=\"#f2fbf6\" stroke=\"#064f42\" stroke-width=\"1.3\" stroke-linejoin=\"round\"/></svg>",
  "catalog-helper": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#8b8175"/><path d="m12 6.1 5.4 2.9-5.4 2.9-5.4-2.9Z" fill="#f7f3ec"/><path d="m6.6 12 5.4 2.9 5.4-2.9M6.6 15.3l5.4 2.9 5.4-2.9" fill="none" stroke="#f7f3ec" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`
};

const ARTIFACT_ACCENTS = {
  dbro: "15, 107, 96",
  hytim: "206, 34, 48",
  itsm: "47, 116, 232",
  ptyctl: "30, 64, 175",
  speaker: "99, 102, 241",
  "tank-arena": "226, 88, 42",
  creator: "138, 116, 255",
  "frontend-design": "106, 69, 224",
  "icon-design": "242, 181, 92",
  webright: "15, 138, 114",
  "catalog-helper": "154, 168, 200",
};

const PLATFORM_ICONS = {
  win: {
    accent: "53, 103, 214",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#2f62cf"/><rect x="5.4" y="6" width="6" height="5.2" rx="1.1" fill="#fff"/><rect x="12.6" y="6" width="6" height="5.2" rx="1.1" fill="#fff"/><rect x="5.4" y="12.8" width="6" height="5.2" rx="1.1" fill="#fff"/><rect x="12.6" y="12.8" width="6" height="5.2" rx="1.1" fill="#fff"/></svg>`,
  },
  mac: {
    accent: "148, 174, 255",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#3d4c74"/><path d="M9 9H7.5A1.5 1.5 0 1 1 9 7.5V9Zm6 0h1.5A1.5 1.5 0 1 0 15 7.5V9ZM9 15H7.5A1.5 1.5 0 1 0 9 16.5V15Zm6 0h1.5a1.5 1.5 0 1 1-1.5 1.5V15ZM9 9h6v6H9V9Z" fill="none" stroke="#f7f3ec" stroke-width="1.5" stroke-linejoin="round"/></svg>`,
  },
  aux: {
    accent: "154, 168, 200",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#8b8175"/><path d="M8 5.8h5.4l3 3v9.4H8Z" fill="#fff" fill-opacity=".92"/><path d="M13.4 5.8v3h3" fill="none" stroke="#8b8175" stroke-width="1.2" stroke-linejoin="round"/><path d="M10.2 12.1h4M10.2 14.7h3" stroke="#8b8175" stroke-width="1.1" stroke-linecap="round"/></svg>`,
  },
};

const FALLBACK_ICONS = {
  plugin: {
    accent: "255, 93, 63",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#d2442b"/><path d="M12 5.2 18 8.4v7.2L12 18.8 6 15.6V8.4Z" fill="#fff" fill-opacity=".94"/><path d="M6 8.4 12 11.6l6-3.2M12 11.6v7.2" fill="none" stroke="#d2442b" stroke-width="1.3" stroke-linejoin="round"/></svg>`,
  },
  skill: {
    accent: "138, 116, 255",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#6d4fd6"/><path d="M12 5.4 13.6 9.4 17.6 11 13.6 12.6 12 16.6 10.4 12.6 6.4 11 10.4 9.4Z" fill="#fff" fill-opacity=".94"/><circle cx="17.2" cy="16.6" r="1.4" fill="#e6dcff"/></svg>`,
  },
};

const iconMeta = (item) => {
  if (item.kind === "app") {
    if (item.platform === "win-x64") return PLATFORM_ICONS.win;
    if (item.platform === "darwin-arm64" || item.platform === "darwin-x64") return PLATFORM_ICONS.mac;
    return PLATFORM_ICONS.aux;
  }
  const key = item.kind === "plugin" ? item.artifactId.split(".").pop() : item.artifactId;
  const svg = ARTIFACT_ICONS[key];
  if (!svg) return FALLBACK_ICONS[item.kind] || FALLBACK_ICONS.plugin;
  return { accent: ARTIFACT_ACCENTS[key] || "255, 93, 63", svg };
};

const iconMarkup = (item, className = "card-icon") => {
  const meta = iconMeta(item);
  return `<span class="${className}" aria-hidden="true">${meta.svg}</span>`;
};

const readStoredToken = () => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
};
const writeStoredToken = (token) => {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // 隐私模式禁用存储时只影响刷新后的状态，当前会话仍然可用。
  }
};

const storedToken = () => readStoredToken() || "";

const state = {
  page: "overview",
  // 没有令牌就是只读浏览：公开目录照常展示，写操作与运行参数隐藏。
  authorized: storedToken().length > 0,
  loading: true,
  error: "",
  artifacts: [],
  filters: {
    plugins: { q: "", status: "all" },
    skills: { q: "", status: "all" },
    apps: { q: "", status: "all", channel: "all" },
  },
  drawerId: null,
  uploadKind: "plugin",
  uploadFiles: [],
  uploading: false,
  searchIndex: 0,
  searchMatches: [],
  health: { online: null, version: "", latency: 0, checkedAt: null },
  system: null,
  stats: { items: [], requests: 0, bytes: 0 },
  transfers: { downloads: [], uploads: [] },
  uploads: [],
  transferSpeeds: {},
  statusBusy: false,
  statusTick: 0,
  readmes: {},
  downloads: {},
  pollTick: 0,
  pollTimer: null,
};

/* ============ 小工具 ============ */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const pad2 = (value) => String(value).padStart(2, "0");

const formatStamp = (value) => {
  if (!value) return "";
  const stamp = new Date(value);
  if (Number.isNaN(stamp.getTime())) return String(value).slice(0, 16).replace("T", " ");
  return `${stamp.getFullYear()}-${pad2(stamp.getMonth() + 1)}-${pad2(stamp.getDate())} ${pad2(stamp.getHours())}:${pad2(stamp.getMinutes())}`;
};

const parseMetadata = (raw) => {
  if (raw && typeof raw === "object") return raw;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

// 服务端返回的 Artifact 与公开目录的条目统一成页面使用的形状。
const normalizeArtifact = (raw) => {
  const metadata = parseMetadata(raw.metadata);
  const item = {
    id: raw.id,
    kind: raw.kind,
    artifactId: raw.artifactId || "",
    version: raw.version || "",
    channel: raw.channel || "",
    platform: raw.platform || "",
    name: raw.name || raw.fileName || raw.artifactId || "未命名",
    fileName: raw.fileName || "",
    storagePath: raw.storagePath || "",
    sha256: raw.sha256 || "",
    size: Number(raw.size) || 0,
    metadata,
    published: Boolean(raw.published),
    createdAt: formatStamp(raw.createdAt),
    description: "",
    category: "",
    content: "",
    icon: "",
    readme: "",
    downloadUrl: raw.downloadUrl || "",
  };
  if (raw.kind === "plugin") {
    item.description = metadata.display?.description || "";
    item.name = metadata.display?.name || raw.name || raw.artifactId;
  } else if (raw.kind === "skill") {
    item.description = metadata.description || "";
    item.category = metadata.category || "";
    item.content = metadata.content || "";
    item.icon = metadata.icon || "";
  } else {
    item.platform = raw.platform || metadata.platform || "";
    item.version = raw.version || metadata.version || "";
    item.name = raw.fileName || raw.name;
  }
  return item;
};

const mergeChannels = (ids) => {
  for (const id of ids) {
    if (!id || CHANNELS.some((channel) => channel.id === id)) continue;
    CHANNELS.push({ id, label: "扩展通道", note: "服务端现有发布记录使用的通道" });
  }
};

const esc = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const formatSize = (bytes) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(index === 0 ? 0 : value >= 100 ? 0 : 1)} ${units[index]}`;
};

const platformLabel = (id) => PLATFORMS.find((p) => p.id === id)?.label || id || "—";
const channelLabel = (id) => CHANNELS.find((c) => c.id === id)?.label || id || "—";

const findArtifact = (id) => state.artifacts.find((item) => item.id === id);

const loadingNotice = () => (state.loading ? `<div class="card-empty">正在加载目录…</div>` : "");
const errorNotice = () =>
  state.error ? `<div class="card-empty">目录加载失败：${esc(state.error)}</div>` : "";

let toastTimer = null;

function toast(message, tone = "") {
  const node = $("#toast");
  node.textContent = message;
  node.dataset.tone = tone;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 2800);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  toast("已复制");
}

const compareSemver = (a, b) => {
  const parse = (v) =>
    String(v || "")
      .replace(/^v/, "")
      .split("-")
      .map((part, index) => (index === 0 ? part.split(".").map(Number) : [part]));
  const pa = parse(a);
  const pb = parse(b);
  const mainA = pa[0] || [];
  const mainB = pb[0] || [];
  for (let i = 0; i < 3; i += 1) {
    const diff = (mainA[i] || 0) - (mainB[i] || 0);
    if (diff !== 0) return diff;
  }
  const preA = pa[1]?.[0] || "";
  const preB = pb[1]?.[0] || "";
  if (preA === preB) return 0;
  if (!preA) return 1;
  if (!preB) return -1;
  return preA.localeCompare(preB, undefined, { numeric: true });
};

const latestFor = (channel, platform) =>
  state.artifacts
    .filter(
      (item) =>
        item.kind === "app" &&
        item.published &&
        item.channel === channel &&
        item.platform === platform &&
        item.version,
    )
    .sort((a, b) => compareSemver(b.version, a.version))[0] || null;

const isAuxAppFile = (item) =>
  item.kind === "app" && (!item.platform || !item.version);

/* ============ 弹窗基础 ============ */

function openModal(id) {
  closeRail();
  $(`#${id}`).hidden = false;
  document.body.classList.add("is-locked");
}

function closeModal(id) {
  $(`#${id}`).hidden = true;
  if (![...$$(".modal-layer")].some((layer) => !layer.hidden) && !state.drawerId) {
    document.body.classList.remove("is-locked");
  }
}

function closeAllModals() {
  for (const layer of $$(".modal-layer")) {
    if (!layer.hidden) closeModal(layer.id);
  }
  hooks.closeUploadMenu?.();
}

/* ============ 侧栏（窄屏） ============ */

function openRail() {
  $("#rail").classList.add("is-open");
  $("#rail-scrim").classList.add("is-open");
}

function closeRail() {
  $("#rail").classList.remove("is-open");
  $("#rail-scrim").classList.remove("is-open");
}

function isTyping(target) {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export const hooks = {};

export {
  PAGES,
  KIND_PAGE,
  KIND_LABEL,
  CHANNELS,
  PLATFORMS,
  iconMeta,
  iconMarkup,
  readStoredToken,
  writeStoredToken,
  storedToken,
  state,
  $,
  $$,
  pad2,
  formatStamp,
  parseMetadata,
  normalizeArtifact,
  mergeChannels,
  esc,
  formatSize,
  platformLabel,
  findArtifact,
  loadingNotice,
  errorNotice,
  toast,
  copyText,
  compareSemver,
  latestFor,
  isAuxAppFile,
  openModal,
  closeModal,
  closeAllModals,
  openRail,
  closeRail,
  isTyping,
};
