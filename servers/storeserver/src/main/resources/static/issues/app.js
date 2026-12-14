import { createEditor } from "./editor.js?v=18";

const IDENTITY_KEY = "vulkara.issues.identity";

const LIST_SIZE = 20;
const COMMENTS_SIZE = 20;
/** 服务端会把越界页码夹到最后一页，用它代表「最新一页」，省得前端再算一遍页数。 */
const LAST_PAGE = 1_000_000;

/** 新建时由类型决定骨架；类型和状态的中文标签也只在这里维护一份。 */
const TEMPLATES = {
  bug: "## 复现步骤\n\n## 预期结果\n\n## 实际结果\n\n## 环境\n",
  suggestion: "## 背景\n\n## 建议\n\n## 预期收益\n",
  other: "",
};
const TYPE_LABELS = { bug: "Bug", suggestion: "建议", other: "其他" };
const STATUS_LABELS = { open: "开启", closed: "已关闭" };
/** 和 /admin/ 共用同一个 token：管理员在这里就能关 issue，不用再登一次。 */
const STORE_TOKEN_KEY = "vulkara.store.token";

const state = {
  identity: readIdentity(),
  type: "bug",
  issues: [],
  page: { page: 1, size: LIST_SIZE, total: 0, pages: 1 },
  query: "",
  detail: null,
  comments: [],
  commentPage: { page: 1, size: COMMENTS_SIZE, total: 0, pages: 1 },
  replyTo: null,
  replyPage: 1,
  loading: false,
  error: "",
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
  const response = await fetch(path, options);
  const text = await response.text();
  const body = text ? safeJson(text) : null;

  if (!response.ok) {
    throw new Error((body && body.error) || `请求失败（${response.status}）`);
  }

  return body;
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

/* ---------------------------------------------------------------- 署名 */

function readIdentity() {
  try {
    const value = JSON.parse(localStorage.getItem(IDENTITY_KEY) || "null");
    if (
      value &&
      typeof value.employeeId === "string" &&
      typeof value.name === "string" &&
      value.employeeId.trim() &&
      value.name.trim()
    ) {
      return { employeeId: value.employeeId, name: value.name };
    }
  } catch {
    // 坏掉的缓存当成没设置，重新署名一次即可。
  }
  return null;
}

function renderIdentity() {
  const button = $("#identity-button");
  button.textContent = state.identity
    ? `${state.identity.employeeId} · ${state.identity.name}`
    : "署名";
  button.title = state.identity ? "点击修改工号与姓名" : "设置工号与姓名";
}

let identityRequest = null;

/** 打开署名对话框；取消返回 null。已经有缓存时由 ensureIdentity 直接短路。 */
function promptIdentity() {
  if (identityRequest) return identityRequest.promise;

  const dialog = $("#identity-dialog");
  const form = $("#identity-form");
  const error = form.querySelector(".form-error");
  form.elements.employeeId.value = state.identity ? state.identity.employeeId : "";
  form.elements.name.value = state.identity ? state.identity.name : "";
  error.hidden = true;

  const request = {};
  identityRequest = request;
  request.promise = new Promise((resolve) => {
    request.resolve = resolve;
  });

  const finish = (identity) => {
    if (dialog.open) dialog.close();
    identityRequest = null;
    request.resolve(identity);
  };

  form.onsubmit = (event) => {
    event.preventDefault();
    const employeeId = form.elements.employeeId.value.trim();
    const name = form.elements.name.value.trim();

    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(employeeId)) {
      error.textContent = "工号只能用字母、数字、点、下划线和连字符。";
      error.hidden = false;
      return;
    }
    if (!name) {
      error.textContent = "请填写姓名。";
      error.hidden = false;
      return;
    }

    state.identity = { employeeId, name };
    localStorage.setItem(IDENTITY_KEY, JSON.stringify(state.identity));
    renderIdentity();
    finish(state.identity);
  };

  $("#identity-cancel").onclick = () => finish(null);
  dialog.oncancel = (event) => {
    event.preventDefault();
    finish(null);
  };

  dialog.showModal();
  form.elements.employeeId.focus();
  return request.promise;
}

function ensureIdentity() {
  return state.identity ? Promise.resolve(state.identity) : promptIdentity();
}

/* ---------------------------------------------------------------- 路由 */

function currentIssueId() {
  const raw = location.hash.replace(/^#/, "");
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

function showView(view) {
  $("#list-view").hidden = view !== "list";
  $("#composer-view").hidden = view !== "composer";
  $("#detail-view").hidden = view !== "detail";
}

function route() {
  const id = currentIssueId();
  if (!id) {
    showList();
    return;
  }
  void showDetail(id);
}

function goList() {
  history.pushState(null, "", location.pathname);
  route();
}

/* ---------------------------------------------------------------- 列表 */

/** 搜索和翻页共用一个请求序号：打字快的时候，旧响应不能盖掉新结果。 */
let listRequest = 0;

async function loadList(page = 1) {
  const token = ++listRequest;
  state.loading = true;
  state.error = "";
  renderList();

  try {
    const params = new URLSearchParams({ page: String(page), size: String(LIST_SIZE) });
    if (state.query) params.set("q", state.query);
    const result = await api(`/api/v1/issues?${params}`);
    if (token !== listRequest) return;
    state.issues = result.items;
    state.page = result;
  } catch (failure) {
    if (token !== listRequest) return;
    state.issues = [];
    state.error = failure.message;
  } finally {
    if (token === listRequest) {
      state.loading = false;
      renderSummary();
      renderList();
    }
  }
}

function renderSummary() {
  const summary = $("#list-summary");
  if (state.error) {
    summary.textContent = "公开的问题、建议与讨论。";
    return;
  }
  if (state.query) {
    summary.textContent = state.page.total
      ? `搜索「${state.query}」· ${state.page.total} 条帖子`
      : `没有匹配「${state.query}」的帖子`;
    return;
  }
  summary.textContent = state.page.total
    ? `公开讨论 · ${state.page.total} 条帖子`
    : "公开的问题、建议与讨论。";
}

function showList() {
  showView("list");
  document.title = "Issues · Vulkara 社区";
  renderSummary();
  renderList();
}

function renderList() {
  const panel = $("#list-panel");

  // 翻页时先留着旧列表，等新数据回来再换，不要每翻一页都闪一下空白。
  if (state.loading && state.issues.length === 0) {
    panel.replaceChildren(el("div", { class: "loader" }));
    return;
  }

  panel.replaceChildren();

  if (state.error) {
    panel.append(el("p", { class: "form-error", text: state.error }));
    return;
  }

  if (state.issues.length === 0) {
    panel.append(
      el("p", {
        class: "empty",
        text: state.query ? `没有匹配「${state.query}」的帖子，换个关键词。` : "还没有帖子",
      }),
    );
    return;
  }

  panel.append(el("div", { class: "feed" }, ...state.issues.map(postNode)));

  const pager = pagerNode(state.page, "条帖子", (target) => {
    void loadList(target).then(() => $("#list-view").scrollIntoView({ block: "start" }));
  });
  if (pager) panel.append(pager);
}

function initialOf(value) {
  const text = String(value || "").trim();
  return text ? text.slice(0, 1).toUpperCase() : "?";
}

function avatarNode(name) {
  return el("span", { class: "avatar", "aria-hidden": "true", text: initialOf(name) });
}

function commentIcon() {
  const icon = el("span", { class: "post-comment-icon", "aria-hidden": "true" });
  icon.innerHTML =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2.5 8.4C2.5 7.3 3.4 6.4 4.5 6.4H11.5C12.6 6.4 13.5 7.3 13.5 8.4V11.4C13.5 12.5 12.6 13.4 11.5 13.4H8.4L5.4 15.2C5.1 15.45 4.6 15.25 4.6 14.85V13.4H4.5C3.4 13.4 2.5 12.5 2.5 11.4V8.4Z" stroke-linejoin="round"/></svg>';
  return icon;
}

function postNode(issue) {
  return el(
    "article",
    { class: "post", "data-status": issue.status },
    avatarNode(issue.authorName || issue.authorId),
    el(
      "div",
      { class: "post-main" },
      el("a", { class: "post-title", href: `#${encodeURIComponent(issue.id)}` }, issue.title),
      el(
        "div",
        { class: "post-meta" },
        badge("type", issue.type, TYPE_LABELS[issue.type] ?? "其他"),
        badge("status", issue.status, STATUS_LABELS[issue.status] ?? "开启"),
        el("span", { class: "post-author", text: `${issue.authorId} · ${issue.authorName}` }),
        el("span", { class: "post-time", text: formatDate(issue.createdAt) }),
      ),
    ),
    el(
      "div",
      { class: "post-side" },
      el(
        "span",
        {
          class: "post-comments",
          title: `${issue.commentCount} 条回复`,
          ...(issue.commentCount > 0 ? { "data-active": "" } : {}),
        },
        commentIcon(),
        String(issue.commentCount),
      ),
      el("span", { class: "post-id", text: `#${String(issue.id).slice(0, 8)}` }),
    ),
  );
}

function badge(kind, value, label) {
  return el("span", { class: `badge ${kind}-${value}`, text: label });
}

function pagerNode(info, unit, go) {
  if (info.pages <= 1) return null;

  return el(
    "nav",
    { class: "pager", "aria-label": "分页" },
    el("button", {
      type: "button",
      class: "button",
      text: "上一页",
      disabled: info.page <= 1 ? "" : null,
      onclick: () => go(info.page - 1),
    }),
    el("span", {
      class: "pager-status",
      text: `第 ${info.page} / ${info.pages} 页 · 共 ${info.total} ${unit}`,
    }),
    el("button", {
      type: "button",
      class: "button",
      text: "下一页",
      disabled: info.page >= info.pages ? "" : null,
      onclick: () => go(info.page + 1),
    }),
  );
}

/* ---------------------------------------------------------------- 详情 */

async function showDetail(id) {
  showView("detail");
  commentEditor.reset();
  cancelReply();
  $("#detail").replaceChildren(el("div", { class: "loader" }));
  $("#comments").replaceChildren();
  $("#comment-form").hidden = false;
  state.detail = null;
  state.comments = [];
  state.commentPage = { page: 1, size: COMMENTS_SIZE, total: 0, pages: 1 };

  try {
    const issue = await api(`/api/v1/issues/${encodeURIComponent(id)}`);
    if (currentIssueId() !== id) return;

    state.detail = issue;
    document.title = `${issue.title} · Issues`;
    renderDetail(issue);
    await loadComments(id, 1);
  } catch (failure) {
    if (currentIssueId() !== id) return;
    state.detail = null;
    $("#comment-form").hidden = true;
    $("#detail").replaceChildren(el("p", { class: "form-error", text: failure.message }));
  }
}

function renderDetail(issue) {
  $("#detail").replaceChildren(
    el(
      "article",
      { class: "issue-card" },
      el(
        "div",
        { class: "issue-author" },
        avatarNode(issue.authorName || issue.authorId),
        el(
          "div",
          { class: "issue-author-text" },
          el("span", { class: "issue-author-name", text: issue.authorName }),
          el("span", {
            class: "issue-author-meta",
            text: `#${String(issue.id).slice(0, 8)} · ${issue.authorId} · ${formatDate(issue.createdAt)}`,
          }),
        ),
      ),
      el("h2", { class: "issue-title", text: issue.title }),
      el(
        "div",
        { class: "issue-badges" },
        badge("type", issue.type, TYPE_LABELS[issue.type] ?? "其他"),
        badge("status", issue.status, STATUS_LABELS[issue.status] ?? "开启"),
        storeToken()
          ? el("button", {
              type: "button",
              class: "button",
              text: issue.status === "open" ? "关闭 issue" : "重新打开",
              onclick: () => void toggleStatus(),
            })
          : null,
      ),
      el("div", { class: "issue-content" }, markdownNode(issue.description)),
    ),
  );
}

function storeToken() {
  return localStorage.getItem(STORE_TOKEN_KEY) || "";
}

/** 关闭和重开是同一个 admin 写入口；token 无效时由服务端回 401。 */
async function toggleStatus() {
  const token = storeToken();
  if (!token || !state.detail) return;
  const target = state.detail.status === "open" ? "closed" : "open";

  try {
    const updated = await api(`/api/admin/issues/${encodeURIComponent(state.detail.id)}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status: target }),
    });
    state.detail = updated;
    const row = state.issues.find((item) => item.id === updated.id);
    if (row) row.status = updated.status;
    renderDetail(updated);
    toast(target === "closed" ? "已关闭" : "已重新打开");
  } catch (failure) {
    toast(
      failure.message === "unauthorized"
        ? "管理 token 无效，请在 /admin/ 里检查"
        : failure.message,
    );
  }
}

/** 讨论按「楼」分页：一页取若干顶层评论，连同楼里的全部回复，楼不会被劈到两页去。 */
let commentsRequest = 0;

async function loadComments(id, page = 1) {
  const token = ++commentsRequest;

  try {
    const params = new URLSearchParams({ page: String(page), size: String(COMMENTS_SIZE) });
    const result = await api(`/api/v1/issues/${encodeURIComponent(id)}/comments?${params}`);
    if (token !== commentsRequest || currentIssueId() !== id) return;
    state.comments = result.items;
    state.commentPage = result;
    renderComments();
  } catch (failure) {
    if (token !== commentsRequest) return;
    $("#comments").replaceChildren(el("p", { class: "form-error", text: failure.message }));
  }
}

function renderComments() {
  const comments = $("#comments");
  comments.replaceChildren();

  if (state.comments.length === 0) {
    comments.append(el("p", { class: "empty", text: "还没有回复" }));
    return;
  }

  // 父级不在本页时挂回顶层，楼里的评论不会凭空消失。
  const ids = new Set(state.comments.map((comment) => comment.id));
  const children = new Map();
  for (const comment of state.comments) {
    const parent = comment.parentId && ids.has(comment.parentId) ? comment.parentId : "";
    if (children.has(parent)) children.get(parent).push(comment);
    else children.set(parent, [comment]);
  }

  const root = el("div", { class: "thread" });
  for (const comment of children.get("") || []) root.append(commentNode(comment, children));
  comments.append(root);

  const pager = pagerNode(state.commentPage, "条讨论", (target) => {
    if (!state.detail) return;
    void loadComments(state.detail.id, target).then(() =>
      $("#comments").scrollIntoView({ block: "start" }),
    );
  });
  if (pager) comments.append(pager);
}

/** 新回复可能落在楼中楼深处：滚到视野中央再闪一下，发完才找得回自己写的那条。 */
function revealComment(id) {
  const node = document.querySelector(`#comments .comment[data-id="${CSS.escape(id)}"]`);
  if (!node) return;
  node.scrollIntoView({ block: "center" });
  node.dataset.fresh = "true";
  setTimeout(() => delete node.dataset.fresh, 2600);
}

function commentNode(comment, children) {
  const node = el(
    "div",
    { class: "comment", "data-id": comment.id },
    el(
      "div",
      { class: "comment-main" },
      avatarNode(comment.authorName || comment.authorId),
      el(
        "div",
        { class: "comment-body" },
        el(
          "div",
          { class: "comment-head" },
          el("span", { class: "who", text: `${comment.authorId} · ${comment.authorName}` }),
          el(
            "span",
            { class: "comment-actions" },
            el("span", { text: formatDate(comment.createdAt) }),
            el("button", { type: "button", class: "link", text: "回复", onclick: () => startReply(comment) }),
          ),
        ),
        markdownNode(comment.body),
      ),
    ),
  );

  const replies = children.get(comment.id);
  if (replies) {
    const thread = el("div", { class: "thread" });
    for (const reply of replies) thread.append(commentNode(reply, children));
    node.append(thread);
  }

  return node;
}

/** 回复用的是页底那个编辑框，这里只记住回复谁、他在第几页。 */
function startReply(comment) {
  state.replyTo = comment;
  state.replyPage = state.commentPage.page;
  $("#reply-target").textContent = `回复 ${comment.authorId} · ${comment.authorName}`;
  $("#reply-bar").hidden = false;
  $("#comment-form").scrollIntoView({ block: "center", behavior: "smooth" });
  commentEditor.focus();
}

function cancelReply() {
  state.replyTo = null;
  state.replyPage = 1;
  $("#reply-bar").hidden = true;
}

/** renderMarkdown 只输出转义过的文本和白名单 URL，所以这里可以放心用 innerHTML。 */
function markdownNode(source) {
  const node = el("div", { class: "markdown" });
  node.innerHTML = renderMarkdown(source);
  return node;
}

/* ---------------------------------------------------------------- 类型与模板 */

/** 上一次铺进编辑区的模板序列化结果，用来判断正文还有没有被动过。 */
let appliedTemplate = "";

function renderTypePicker() {
  for (const option of document.querySelectorAll("#issue-type [data-type]")) {
    option.setAttribute("aria-pressed", String(option.dataset.type === state.type));
  }
}

async function chooseType(type) {
  if (state.type === type) return;
  state.type = type;
  renderTypePicker();

  // 只替换仍停在模板上的正文：已经写下的内容不覆盖。
  const current = issueEditor.value();
  if (current && current !== appliedTemplate) return;
  await applyTemplate(type);
}

async function applyTemplate(type) {
  await issueEditor.set(TEMPLATES[type]);
  appliedTemplate = issueEditor.value();
}

/* ---------------------------------------------------------------- 提交 */

async function submitIssue(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const error = form.querySelector(".form-error");
  const button = form.querySelector('button[type="submit"]');
  error.hidden = true;

  const title = String(form.elements.title.value || "").trim();
  const description = issueEditor.value();
  if (!title || !description) {
    error.textContent = "标题和描述都要填。";
    error.hidden = false;
    return;
  }

  const identity = await ensureIdentity();
  if (!identity) return;

  button.disabled = true;
  try {
    const issue = await api("/api/v1/issues", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        description,
        type: state.type,
        authorId: identity.employeeId,
        authorName: identity.name,
      }),
    });

    issueEditor.reset();
    appliedTemplate = "";
    toast("已发布");
    // 带着搜索词回列表的话，新问题可能根本不命中关键词，看起来像凭空消失。
    resetQuery();
    await loadList(1);
    location.hash = encodeURIComponent(issue.id);
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function submitComment(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const error = form.querySelector(".form-error");
  const button = form.querySelector('button[type="submit"]');
  error.hidden = true;

  const issue = state.detail;
  if (!issue) {
    error.textContent = "页面已过期，刷新后再试。";
    error.hidden = false;
    return;
  }

  const body = commentEditor.value();
  if (!body) {
    error.textContent = "回复不能为空。";
    error.hidden = false;
    return;
  }

  const identity = await ensureIdentity();
  if (!identity) return;

  button.disabled = true;
  try {
    const created = await api(`/api/v1/issues/${encodeURIComponent(issue.id)}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        body,
        parentId: state.replyTo ? state.replyTo.id : null,
        authorId: identity.employeeId,
        authorName: identity.name,
      }),
    });

    // 楼中楼的父楼在自己那一页（中途翻过页也算），顶层新回复一定落在最后一页。
    const page = state.replyTo ? state.replyPage : LAST_PAGE;
    commentEditor.reset();
    cancelReply();
    toast("已回复");

    // 只换讨论区。重渲染整个详情会让页面高度塌下去、滚动被拉回顶部，看着就是「刷新了一页」。
    const row = state.issues.find((item) => item.id === issue.id);
    if (row) row.commentCount += 1;
    await loadComments(issue.id, page);
    revealComment(created.id);
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
}

/* ---------------------------------------------------------------- 编辑器 */

async function uploadImage(file) {
  const data = new FormData();
  data.append("file", file, file.name || "image.png");
  return api("/api/v1/issues/attachments", {
    method: "POST",
    headers: { "X-Vulkara-Issue": "1" },
    body: data,
  });
}

/* ---------------------------------------------------------------- Markdown */

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ESCAPES[character]);
}

/** 只放行 http(s)、协议相对、站内绝对路径和锚点；其他（javascript:、data:）一律变空链接。 */
function safeUrl(value, image) {
  const url = String(value).trim();
  if (/^https?:\/\//i.test(url) || url.startsWith("//") || url.startsWith("/") || url.startsWith("#")) {
    return url;
  }
  if (!image && /^mailto:/i.test(url)) return url;
  return "#";
}

function isBlockStart(line) {
  return (
    /^\s*#{1,6}\s+/.test(line) ||
    /^\s*>/.test(line) ||
    /^\s*(?:[-*+]|\d+\.)\s+/.test(line) ||
    /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line) ||
    /^\u0000F\d+\u0000$/.test(line)
  );
}

function renderInline(source) {
  const tokens = [];
  const keep = (html) => `\u0000T${tokens.push(html) - 1}\u0000`;

  let text = source;

  text = text.replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${escapeHtml(code)}</code>`));

  text = text.replace(
    /!\[([^\]]*)\]\(([^)\s]+)\)/g,
    (_, alt, url) =>
      keep(
        `<img src="${escapeHtml(safeUrl(url, true))}" alt="${escapeHtml(alt)}" loading="lazy">`,
      ),
  );

  text = text.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_, label, url) =>
      keep(
        `<a href="${escapeHtml(safeUrl(url, false))}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`,
      ),
  );

  text = escapeHtml(text);
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  text = text.replace(/\n/g, "<br>");
  text = text.replace(/\u0000T(\d+)\u0000/g, (_, index) => tokens[Number(index)]);

  return text;
}

function renderMarkdown(source) {
  if (!source) return "";

  const fences = [];
  let text = String(source)
    .replace(/\r\n?/g, "\n")
    .replace(/\u0000/g, "");

  text = text.replace(/```([^\n`]*)\n([\s\S]*?)```/g, (_, language, code) => {
    fences.push({ language: language.trim(), code });
    return `\u0000F${fences.length - 1}\u0000`;
  });

  const lines = text.split("\n");
  const html = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = line.match(/^\u0000F(\d+)\u0000$/);
    if (fence) {
      const block = fences[Number(fence[1])];
      const language = block.language ? ` class="language-${escapeHtml(block.language)}"` : "";
      html.push(`<pre><code${language}>${escapeHtml(block.code.replace(/\n$/, ""))}</code></pre>`);
      index += 1;
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      html.push("<hr>");
      index += 1;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quoted = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quoted.push(lines[index].replace(/^\s*>\s?/, ""));
        index += 1;
      }
      html.push(`<blockquote>${renderInline(quoted.join("\n"))}</blockquote>`);
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*+]\s+/, ""));
        index += 1;
      }
      html.push(`<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+\.\s+/, ""));
        index += 1;
      }
      html.push(`<ol>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ol>`);
      continue;
    }

    const paragraph = [];
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index])) {
      paragraph.push(lines[index]);
      index += 1;
    }
    if (paragraph.length === 0) {
      paragraph.push(lines[index]);
      index += 1;
    }
    html.push(`<p>${renderInline(paragraph.join("\n"))}</p>`);
  }

  return html.join("\n");
}

/* ---------------------------------------------------------------- 搜索 */

let searchTimer;

function runSearch() {
  const query = $("#issue-search").value.trim();
  if (query === state.query) return;
  state.query = query;
  void loadList(1);
}

function resetQuery() {
  clearTimeout(searchTimer);
  state.query = "";
  $("#issue-search").value = "";
}

/** 输入法组字期间不搜，否则每敲一个拼音都会发一次请求。 */
$("#issue-search").addEventListener("input", (event) => {
  if (event.isComposing) return;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 220);
});
$("#issue-search").addEventListener("compositionend", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 220);
});
$("#issue-search").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    clearTimeout(searchTimer);
    runSearch();
    return;
  }
  if (event.key !== "Escape" || !event.currentTarget.value) return;
  clearTimeout(searchTimer);
  event.currentTarget.value = "";
  state.query = "";
  void loadList(1);
});

/* ---------------------------------------------------------------- 启动 */

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", { hour12: false });
}

renderIdentity();
const issueEditor = createEditor($("#issue-editor"), { upload: uploadImage, onError: toast });
const commentEditor = createEditor($("#comment-editor"), { upload: uploadImage, onError: toast });

$("#identity-button").addEventListener("click", () => void promptIdentity());
$("#new-issue").addEventListener("click", () => {
  history.replaceState(null, "", location.pathname);
  showView("composer");
  state.type = "bug";
  renderTypePicker();
  appliedTemplate = "";
  // 只有空白编辑区才铺模板：用户改到一半又点开新建，写的内容不能被吞掉。
  if (!issueEditor.value()) void applyTemplate("bug");
  $("#issue-form").querySelector('[name="title"]').focus();
});
$("#issue-type").addEventListener("click", (event) => {
  const option = event.target.closest("[data-type]");
  if (option) void chooseType(option.dataset.type);
});
$("#cancel-issue").addEventListener("click", () => goList());
$("#back").addEventListener("click", () => goList());
$("#issue-form").addEventListener("submit", submitIssue);
$("#comment-form").addEventListener("submit", submitComment);
$("#reply-cancel").addEventListener("click", () => cancelReply());
window.addEventListener("hashchange", route);
window.addEventListener("popstate", route);

void loadList();
route();
