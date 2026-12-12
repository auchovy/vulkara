const TOKEN_KEY = "vulkara.store.token";

const state = {
  kind: "plugin",
  token: localStorage.getItem(TOKEN_KEY) || "",
  items: [],
  mirrors: [],
  mirrorChannel: "latest",
  mirrorEditing: null,
  loading: false,
  error: "",
  // 没有令牌时这个页面只是分发展示：已发布的内容照样列出来，但没有任何写操作。
  readonly: true,
};

const $ = (selector) => document.querySelector(selector);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);

  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value);
  }

  for (const child of children.flat()) {
    if (child === undefined || child === null) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }

  return node;
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) headers.set("Authorization", `Bearer ${state.token}`);

  const response = await fetch(path, { ...options, headers });
  const text = await response.text();
  const body = text ? safeJson(text) : null;

  if (!response.ok) {
    if (response.status === 401) throw new Error("管理令牌无效或未设置");
    throw new Error((body && body.error) || `请求失败（${response.status}）`);
  }

  return body;
}

/**
 * Uploads one multipart body and reports how much of it the browser has sent. `fetch` cannot report upload
 * progress, so this is the one place that speaks XHR; the reply is parsed exactly like `api()` does.
 */
function upload(path, body, handlers = {}) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", path);
    if (state.token) request.setRequestHeader("Authorization", `Bearer ${state.token}`);

    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) handlers.onProgress?.(event.loaded / event.total);
    });
    // The body is out; the server still writes it to disk, hashes it and unpacks a .vix before it answers.
    request.upload.addEventListener("load", () => handlers.onSent?.());

    request.addEventListener("load", () => {
      const response = request.responseText ? safeJson(request.responseText) : null;

      if (request.status >= 200 && request.status < 300) {
        resolve(response);
        return;
      }

      reject(
        new Error(
          request.status === 401
            ? "管理令牌无效或未设置"
            : (response && response.error) || `请求失败（${request.status}）`,
        ),
      );
    });
    request.addEventListener("error", () => reject(new Error("网络中断，上传未完成")));
    request.addEventListener("abort", () => reject(new Error("上传已取消")));

    request.send(body);
  });
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

let toastTimer;
function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 3000);
}

function field(label, input) {
  return el("label", { class: "field" }, el("span", { text: label }), input);
}

function fileInput(name, accept, multiple = false) {
  const input = el("input", { type: "file", name });
  if (accept) input.accept = accept;
  if (multiple) input.multiple = true;
  return input;
}

function textInput(name, placeholder) {
  const input = el("input", { type: "text", name });
  input.placeholder = placeholder;
  input.autocomplete = "off";
  input.spellcheck = false;
  return input;
}

function selectInput(name, values) {
  const select = el("select", { name });
  for (const value of values) {
    const [option, label] = Array.isArray(value) ? value : [value, value];
    select.append(el("option", { value: option }, label));
  }
  return select;
}

function submitButton(label) {
  return el("div", { class: "actions" }, el("button", { type: "submit", class: "button primary" }, label));
}

/** One row per upload: the name it is sending, how far the body got, and the phase after it. */
function progressRow(form) {
  const name = el("span", { class: "upload-progress-name" });
  const percent = el("span", { class: "upload-progress-percent" });
  const fill = el("div", { class: "upload-progress-fill" });
  const row = el(
    "div",
    { class: "upload-progress", "data-state": "uploading" },
    el("div", { class: "upload-progress-head" }, name, percent),
    el("div", { class: "upload-progress-track" }, fill),
  );

  form.append(row);

  return {
    begin(label, index, total) {
      row.dataset.state = "uploading";
      fill.classList.remove("is-indeterminate");
      name.textContent = total > 1 ? `${index}/${total} ${label}` : label;
      percent.textContent = "0%";
      fill.style.width = "0%";
    },
    ratio(value) {
      const at = Math.round(Math.min(1, Math.max(0, value)) * 100);
      percent.textContent = `${at}%`;
      fill.style.width = `${at}%`;
    },
    /** The body is sent, not the request: hashing and unpacking still run on the server. */
    processing() {
      row.dataset.state = "processing";
      percent.textContent = "处理中…";
      fill.classList.add("is-indeterminate");
      fill.style.width = "30%";
    },
    failed() {
      row.dataset.state = "failed";
      fill.classList.remove("is-indeterminate");
      percent.textContent = "失败";
    },
    remove() {
      row.remove();
    },
  };
}

function renderUpload() {
  const panel = $("#upload-panel");
  const hint = $("#upload-hint");
  panel.replaceChildren();

  const form = el("form", { class: "upload-form" });

  if (state.kind === "plugin") {
    hint.textContent = "只接受 .vix。id 和版本从包内 METAINF 读取，上传时会校验包内每个文件的哈希。";
    form.append(field("插件包（.vix）", fileInput("file", ".vix")));
    form.append(submitButton("上传插件"));
  } else if (state.kind === "skill") {
    hint.textContent = "技能是一个 SKILL.md；图标写在文件头部的 frontmatter 里（icon 字段）。";
    form.append(field("技能 id", textInput("id", "例如 creator")));
    form.append(field("版本", textInput("version", "例如 1.0.0")));
    form.append(field("SKILL.md", fileInput("file", ".md,text/markdown")));
    form.append(submitButton("上传技能"));
  } else {
    hint.textContent = "每个文件单独一条记录。更新 feed 读取同 channel 下最新上传的同名文件。";
    form.append(field("通道", selectInput("channel", ["latest", "beta", "dev"])));
    // 平台是服务端校验过的固定枚举，这里只能选，不能自由输入。
    form.append(
      field(
        "平台",
        selectInput("platform", [
          ["", "不指定（yml / blockmap）"],
          ["win-x64", "Windows x64"],
          ["darwin-arm64", "macOS Apple 芯片"],
          ["darwin-x64", "macOS Intel"],
        ]),
      ),
    );
    form.append(field("版本（可选）", textInput("version", "例如 2.2.5")));
    form.append(field("构建文件", fileInput("file", "", true)));
    form.append(submitButton("上传文件"));
  }

  const error = el("p", { class: "form-error" });
  error.hidden = true;
  form.append(error);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitUpload(form, error);
  });

  panel.append(form);
}

async function submitUpload(form, error) {
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  error.hidden = true;

  const progress = progressRow(form);

  try {
    if (state.kind === "app") {
      await uploadApp(form, progress);
    } else {
      const data = new FormData(form);
      data.append("kind", state.kind);

      const file = form.querySelector('input[type="file"]').files[0];
      progress.begin(file ? file.name : "", 1, 1);
      await upload("/api/admin/artifacts", data, {
        onProgress: (value) => progress.ratio(value),
        onSent: () => progress.processing(),
      });
    }

    progress.remove();
    form.reset();
    toast("已上传");
    await load();
  } catch (failure) {
    progress.failed();
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function uploadApp(form, progress) {
  const files = Array.from(form.querySelector('input[type="file"]').files);
  if (files.length === 0) throw new Error("请选择构建文件");

  const channel = form.querySelector('[name="channel"]').value;
  const platform = form.querySelector('[name="platform"]').value;
  const version = form.querySelector('[name="version"]').value;

  for (const [index, file] of files.entries()) {
    progress.begin(file.name, index + 1, files.length);

    const data = new FormData();
    data.append("kind", "app");
    data.append("channel", channel);
    data.append("platform", platform);
    data.append("version", version);
    data.append("file", file);

    await upload("/api/admin/artifacts", data, {
      onProgress: (value) => progress.ratio(value),
      onSent: () => progress.processing(),
    });
  }
}

const MIRROR_CHANNELS = ["latest", "beta", "dev"];

const MIRROR_PLATFORMS = [
  ["win-x64", "Windows x64"],
  ["darwin-arm64", "macOS Apple 芯片"],
  ["darwin-x64", "macOS Intel"],
];

async function loadMirrors() {
  const panel = $("#mirror-panel");
  if (!panel) return;

  try {
    state.mirrors = await api(`/api/admin/mirrors?channel=${encodeURIComponent(state.mirrorChannel)}`);
  } catch (failure) {
    state.mirrors = [];
    toast(failure.message);
  }

  renderMirrors();
}

function renderMirrors() {
  const panel = $("#mirror-panel");
  if (!panel) return;

  panel.replaceChildren();

  const table = el(
    "table",
    { class: "table", "data-kind": "mirror" },
    el(
      "thead",
      {},
      el(
        "tr",
        {},
        ...["通道", "平台", "版本", "名称", "地址", "状态", ""].map((label) => el("th", { text: label })),
      ),
    ),
    el(
      "tbody",
      {},
      ...state.mirrors.map((mirror) =>
        mirrorRow(mirror),
      ),
    ),
  );

  const filter = selectInput("mirror-filter", MIRROR_CHANNELS);
  filter.value = state.mirrorChannel;
  filter.addEventListener("change", () => {
    state.mirrorChannel = filter.value;
    state.mirrorEditing = null;
    void loadMirrors();
  });

  panel.append(
    el("div", { class: "panel-head" }, el("span", { class: "muted", text: "按通道筛选" }), filter),
    table,
    mirrorForm(),
  );
}

function mirrorRow(mirror) {
  return el(
    "tr",
    {},
    cell(mirror.channel, undefined, "channel"),
    cell(mirror.platform, undefined, "platform"),
    cell(mirror.version, undefined, "version"),
    cell(mirror.name),
    cell(mirror.url, "mono"),
    el(
      "td",
      {},
      el(
        "span",
        { class: "pill", "data-state": mirror.published ? "published" : "draft" },
        mirror.published ? "已发布" : "已下架",
      ),
    ),
    el(
      "td",
      {},
      el(
        "div",
        { class: "row-actions" },
        el("button", { type: "button", class: "link", onClick: () => editMirror(mirror) }, "编辑"),
        el(
          "button",
          { type: "button", class: "link", onClick: () => void toggleMirror(mirror) },
          mirror.published ? "下架" : "发布",
        ),
        el("button", { type: "button", class: "link danger", onClick: () => void removeMirror(mirror) }, "删除"),
      ),
    ),
  );
}

function editMirror(mirror) {
  state.mirrorEditing = mirror;
  renderMirrors();
}

function mirrorForm() {
  const editing = state.mirrorEditing;
  const form = el("form", { class: "upload-form mirror-form" });
  form.dataset.mode = editing ? "edit" : "create";

  const channel = selectInput("channel", MIRROR_CHANNELS);
  channel.value = editing ? editing.channel : state.mirrorChannel;

  const platform = selectInput("platform", MIRROR_PLATFORMS);
  platform.value = editing ? editing.platform : "darwin-arm64";

  const version = textInput("version", "例如 3.6.0");
  version.value = editing ? editing.version : "";
  version.required = true;

  const name = textInput("name", "例如 阿里云");
  name.value = editing ? editing.name : "";
  name.required = true;
  name.maxLength = 60;

  const url = textInput("url", "https://…");
  url.value = editing ? editing.url : "";
  url.required = true;

  form.append(
    field("通道", channel),
    field("平台", platform),
    field("版本", version),
    field("名称", name),
    field("地址", url),
  );

  const actions = el(
    "div",
    { class: "actions" },
    el("button", { type: "submit", class: "button primary" }, editing ? "保存修改" : "新增节点"),
  );

  if (editing) {
    actions.append(
      el(
        "button",
        {
          type: "button",
          class: "button",
          onClick: () => {
            state.mirrorEditing = null;
            renderMirrors();
          },
        },
        "取消",
      ),
    );
  }

  form.append(actions);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveMirror({ channel, platform, version, name, url, editing });
  });

  return form;
}

async function saveMirror(input) {
  const body = {
    channel: input.channel.value,
    platform: input.platform.value,
    version: input.version.value.trim(),
    name: input.name.value.trim(),
    url: input.url.value.trim(),
  };

  try {
    if (input.editing) {
      await api(`/api/admin/mirrors/${encodeURIComponent(input.editing.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } else {
      await api("/api/admin/mirrors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    }

    state.mirrorEditing = null;
    toast("已保存");
    await loadMirrors();
  } catch (failure) {
    toast(failure.message);
  }
}

async function toggleMirror(mirror) {
  try {
    await api(`/api/admin/mirrors/${encodeURIComponent(mirror.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ published: !mirror.published }),
    });
    await loadMirrors();
  } catch (failure) {
    toast(failure.message);
  }
}

async function removeMirror(mirror) {
  if (!confirm(`删除节点 ${mirror.name}（${mirror.url}）？`)) return;

  try {
    await api(`/api/admin/mirrors/${encodeURIComponent(mirror.id)}`, { method: "DELETE" });
    toast("已删除");
    await loadMirrors();
  } catch (failure) {
    toast(failure.message);
  }
}

function renderList() {
  const panel = $("#list-panel");
  panel.replaceChildren();

  if (state.loading) {
    panel.append(el("div", { class: "loader" }));
    return;
  }

  if (state.error) {
    panel.append(el("p", { class: "form-error", text: state.error }));
    return;
  }

  if (state.items.length === 0) {
    panel.append(el("p", { class: "empty", text: "还没有已发布的条目" }));
    return;
  }

  // 每一列有个名字，窄屏按名字裁，而不是按第几列——两张表的列数不一样。
  const columns =
    state.kind === "app"
      ? [
          ["file", "文件"],
          ["channel", "通道"],
          ["platform", "平台"],
          ["version", "版本"],
          ["size", "大小"],
          ["time", "时间"],
          ["status", "状态"],
          ["actions", ""],
        ]
      : [
          ["name", "名称"],
          ["id", "id"],
          ["version", "版本"],
          ["size", "大小"],
          ["time", "时间"],
          ["status", "状态"],
          ["actions", ""],
        ];

  const table = el(
    "table",
    { class: "table", "data-kind": state.kind },
    el(
      "thead",
      {},
      el("tr", {}, ...columns.map(([column, label]) => el("th", { text: label, "data-col": column }))),
    ),
    el("tbody", {}, ...state.items.map((item) => row(item))),
  );

  panel.append(table);
}

function row(item) {
  const cells = [];

  if (state.kind === "app") {
    cells.push(cell(item.fileName, "mono name", "file"));
    cells.push(cell(item.channel, undefined, "channel"));
    cells.push(cell(item.platform || "—", undefined, "platform"));
    cells.push(cell(item.version || "—", undefined, "version"));
  } else {
    cells.push(cell(item.name, "name", "name"));
    cells.push(cell(item.artifactId, "mono", "id"));
    cells.push(cell(item.version, undefined, "version"));
  }

  cells.push(cell(formatSize(item.size), undefined, "size"));
  cells.push(cell(formatDate(item.createdAt), undefined, "time"));
  cells.push(
    el(
      "td",
      { "data-col": "status" },
      el(
        "span",
        { class: "pill", "data-state": item.published ? "published" : "draft" },
        item.published ? "已发布" : "已下架",
      ),
    ),
  );
  if (state.readonly) {
    cells.push(el("td"));
    return el("tr", {}, ...cells);
  }

  cells.push(
    el(
      "td",
      { "data-col": "actions" },
      el(
        "div",
        { class: "row-actions" },
        el(
          "button",
          { type: "button", class: "link", onClick: () => void toggle(item) },
          item.published ? "下架" : "发布",
        ),
        el(
          "button",
          { type: "button", class: "link danger", onClick: () => void remove(item) },
          "删除",
        ),
      ),
    ),
  );

  return el("tr", {}, ...cells);
}

function cell(value, className, column) {
  const node = el("td", {
    text: value === undefined || value === null ? "" : String(value),
    ...(column === undefined ? {} : { "data-col": column }),
  });
  if (className) node.className = className;
  return node;
}

async function toggle(item) {
  try {
    await api(`/api/admin/artifacts/${encodeURIComponent(item.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ published: !item.published }),
    });
    await load();
  } catch (failure) {
    toast(failure.message);
  }
}

async function remove(item) {
  const label = item.name || item.fileName;
  if (!confirm(`删除 ${label} ${item.version || ""}？文件也会一并移除。`)) return;

  try {
    await api(`/api/admin/artifacts/${encodeURIComponent(item.id)}`, { method: "DELETE" });
    toast("已删除");
    await load();
  } catch (failure) {
    toast(failure.message);
  }
}

async function load() {
  state.loading = true;
  state.error = "";
  state.readonly = !state.token;

  const upload = $("#upload-section");
  if (upload) upload.hidden = state.readonly;

  const mirrors = $("#mirror-section");
  if (mirrors) mirrors.hidden = state.readonly || state.kind !== "app";

  renderList();

  try {
    state.items = state.readonly ? await published(state.kind) : await api(`/api/admin/artifacts?kind=${state.kind}`);
  } catch (failure) {
    state.items = [];
    state.error = failure.message;
  } finally {
    state.loading = false;
    renderList();
  }

  if (state.kind === "app" && !state.readonly) await loadMirrors();
}

/** 匿名可看的公开目录，映射成和后台记录一样的行形状。 */
async function published(kind) {
  if (kind === "app") {
    const apps = await fetch("/api/v1/apps/latest").then((response) => response.json());
    return apps.map((app) => ({
      id: `app:${app.file}`,
      kind: "app",
      artifactId: "latest",
      channel: "latest",
      platform: app.platform,
      version: app.version,
      fileName: app.file,
      size: app.size,
      published: true,
      createdAt: app.publishedAt,
    }));
  }

  const catalog = await fetch("/api/v1/catalog").then((response) => response.json());

  if (kind === "skill")
    return (catalog.skills || []).map((skill) => ({
      id: `skill:${skill.id}@${skill.version}`,
      kind: "skill",
      artifactId: skill.id,
      name: skill.name,
      version: skill.version,
      size: 0,
      published: true,
      createdAt: skill.updatedAt,
    }));

  return (catalog.plugins || []).flatMap((plugin) =>
    plugin.versions.map((version) => ({
      id: `plugin:${plugin.id}@${version.version}`,
      kind: "plugin",
      artifactId: plugin.id,
      name: plugin.display?.name || plugin.id,
      version: version.version,
      size: version.size,
      published: true,
      createdAt: "",
    })),
  );
}

function setKind(kind) {
  state.kind = kind;
  for (const tab of document.querySelectorAll(".tab")) {
    tab.setAttribute("aria-selected", String(tab.dataset.kind === kind));
  }
  renderUpload();
  void load();
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return "";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", { hour12: false });
}

$("#token").value = state.token;

$("#save-token").addEventListener("click", () => {
  state.token = $("#token").value.trim();
  localStorage.setItem(TOKEN_KEY, state.token);
  void load();
});

$("#refresh").addEventListener("click", () => void load());

for (const tab of document.querySelectorAll(".tab")) {
  tab.addEventListener("click", () => setKind(tab.dataset.kind));
}

renderUpload();
void load();
