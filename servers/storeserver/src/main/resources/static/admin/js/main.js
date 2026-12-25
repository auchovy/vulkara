import {
  state,
  $,
  $$,
  PAGES,
  findArtifact,
  toast,
  copyText,
  openModal,
  closeModal,
  closeAllModals,
  openRail,
  closeRail,
  hooks,
  isTyping,
  readStoredToken,
  writeStoredToken,
} from "./core.js";
import { requestJson, loadArtifacts } from "./api.js";
import {
  renderChrome,
  renderActivePage,
  openDrawer,
  closeDrawer,
  renderDrawer,
  renderSearch,
  openSearchResult,
  takePendingDrawer,
} from "./render.js";
import { toggleDownload, pauseDownload, resumeDownload, cancelDownload } from "./download.js";
import { checkHealth, refreshStatus, startStatusPolling, renderTransfers } from "./status.js";
import {
  bindUploadModals,
  openUpload,
  closeUploadMenu,
  renderPicked,
  resumeUpload,
  discardUploadSession,
} from "./upload.js";

/* ============ 写操作 ============ */

async function togglePublished(id) {
  const item = findArtifact(id);
  if (!item) return;
  const next = !item.published;
  try {
    await requestJson(`/api/admin/artifacts/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ published: next }),
    });
    item.published = next;
    toast(next ? `已发布 ${item.name}` : `已下架 ${item.name}`, "ok");
    renderChrome();
    renderActivePage();
    if (state.drawerId === id) renderDrawer();
    void refreshStatus();
  } catch (error) {
    toast(`操作失败：${error.message || error}`, "bad");
  }
}

let pendingDeleteId = null;

function askDelete(id) {
  const item = findArtifact(id);
  if (!item) return;
  pendingDeleteId = id;
  const version = item.version ? ` ${item.version}` : "";
  $("#confirm-text").textContent = `删除 ${item.name}${version}？记录和磁盘上的文件会一并移除，该操作不可撤销。`;
  openModal("confirm-modal");
}

async function confirmDelete() {
  const item = findArtifact(pendingDeleteId);
  if (!item) {
    closeModal("confirm-modal");
    return;
  }
  const button = $("#confirm-ok");
  button.disabled = true;
  try {
    await requestJson(`/api/admin/artifacts/${encodeURIComponent(item.id)}`, { method: "DELETE" });
    pendingDeleteId = null;
    closeModal("confirm-modal");
    state.artifacts = state.artifacts.filter((entry) => entry.id !== item.id);
    if (state.drawerId === item.id) closeDrawer();
    toast(`已删除 ${item.name}`, "ok");
    renderChrome();
    renderActivePage();
    void refreshStatus();
  } catch (error) {
    toast(`删除失败：${error.message || error}`, "bad");
  } finally {
    button.disabled = false;
  }
}

/* ============ 令牌 ============ */

function openTokenModal() {
  $("#token-input").value = readStoredToken() || "";
  const error = $("[data-token-error]");
  if (error) {
    error.hidden = true;
    error.textContent = "";
  }
  openModal("token-modal");
  setTimeout(() => $("#token-input").focus(), 30);
}

async function saveToken(value, fromStatus = false) {
  const token = value.trim();
  const errorNode = fromStatus ? $("[data-status-token-error]") : $("[data-token-error]");
  if (errorNode) {
    errorNode.hidden = true;
    errorNode.textContent = "";
  }

  if (token) {
    try {
      const response = await fetch("/api/admin/artifacts", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.status === 401 || response.status === 403) throw new Error("管理令牌无效");
      if (!response.ok) throw new Error(`令牌校验失败：HTTP ${response.status}`);
    } catch (error) {
      const message = error?.message || "令牌校验失败";
      if (errorNode) {
        errorNode.textContent = message;
        errorNode.hidden = false;
      }
      toast(message, "bad");
      return;
    }
  }

  writeStoredToken(token);
  state.authorized = token.length > 0;
  state.system = null;
  if (!state.authorized) {
    state.transfers = { downloads: [], uploads: [] };
    state.uploads = [];
    state.stats = { items: [], requests: 0, bytes: 0 };
    state.transferSpeeds = {};
  }
  if (!fromStatus) closeModal("token-modal");
  toast(token ? "令牌已保存，写操作已开启" : "已切换到只读模式", "ok");
  renderChrome();
  if (state.drawerId) renderDrawer();
  await loadArtifacts();
  if (state.page === "status") void refreshStatus({ full: true });
}

/* ============ 搜索 ============ */

function openSearch() {
  closeRail();
  $("#search-input").value = "";
  state.searchMatches = [];
  state.searchIndex = 0;
  openModal("search-modal");
  renderSearch();
  setTimeout(() => $("#search-input").focus(), 30);
}

/* ============ 路由 ============ */

function currentPageFromHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  return Object.prototype.hasOwnProperty.call(PAGES, raw) ? raw : "overview";
}

function navigate(page) {
  if (location.hash === `#/${page}`) {
    renderRoute();
  } else {
    location.hash = `#/${page}`;
  }
}

function renderRoute() {
  const page = currentPageFromHash();
  state.page = page;
  closeDrawer();
  closeAllModals();
  closeRail();

  for (const view of $$(".view")) {
    view.hidden = view.dataset.view !== page;
  }
  for (const link of $$(".nav-item")) {
    if (link.dataset.page === page) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  $("#crumb").innerHTML = `<span>分发服务</span><i>/</i><b>${PAGES[page]}</b>`;
  document.title = `${PAGES[page]} · Vulkara Store`;

  renderChrome();
  renderActivePage();

  const pending = takePendingDrawer();
  if (pending) openDrawer(pending);
  if (page === "status") void refreshStatus({ full: true });
}

/* ============ 事件绑定 ============ */

hooks.afterData = () => {
  renderChrome();
  renderActivePage();
  if (state.drawerId) renderDrawer();
};
hooks.navigate = navigate;
hooks.closeUploadMenu = closeUploadMenu;
hooks.paintTransfers = () => {
  if (state.page === "status") renderTransfers();
};

document.addEventListener("click", (event) => {
  const target = event.target;

  if (
    !$("#upload-menu").hidden &&
    !target.closest("#upload-menu") &&
    !target.closest('[data-action="open-upload"]')
  ) {
    closeUploadMenu();
  }

  if (target.closest(".nav-item") || target.closest(".brand")) {
    closeRail();
  }

  const copyButton = target.closest("[data-copy]");
  if (copyButton) {
    event.preventDefault();
    event.stopPropagation();
    void copyText(copyButton.dataset.copy);
    return;
  }

  const unpick = target.closest("[data-unpick]");
  if (unpick) {
    event.preventDefault();
    event.stopPropagation();
    state.uploadFiles.splice(Number(unpick.dataset.unpick), 1);
    renderPicked(unpick.closest("[data-upload-modal]"));
    return;
  }

  const pick = target.closest("[data-upload-pick]");
  if (pick) {
    event.preventDefault();
    openUpload(pick.dataset.uploadPick, pick);
    return;
  }

  const actionButton = target.closest("[data-action]");
  if (actionButton) {
    event.preventDefault();
    event.stopPropagation();
    const action = actionButton.dataset.action;
    if (action === "open-token") {
      openTokenModal();
    } else if (action === "open-upload") {
      openUpload(actionButton.dataset.kind, actionButton);
    } else if (action === "open-detail") {
      openDrawer(actionButton.dataset.id);
    } else if (action === "toggle") {
      void togglePublished(actionButton.dataset.id);
    } else if (action === "delete") {
      askDelete(actionButton.dataset.id);
    } else if (action === "download") {
      toggleDownload(findArtifact(actionButton.dataset.id));
    } else if (action === "refresh-status" || action === "refresh-transfers") {
      void refreshStatus({ full: true });
    } else if (action === "pause-download") {
      pauseDownload(state.downloads[actionButton.dataset.key]);
    } else if (action === "resume-download") {
      resumeDownload(state.downloads[actionButton.dataset.key]);
    } else if (action === "cancel-download") {
      cancelDownload(state.downloads[actionButton.dataset.key]);
    } else if (action === "resume-upload") {
      const summary = state.uploads.find((entry) => entry.id === actionButton.dataset.session);
      void resumeUpload(summary);
    } else if (action === "discard-upload") {
      void discardUploadSession(actionButton.dataset.session);
    }
    return;
  }

  const openable = target.closest("[data-open]");
  if (openable) {
    openDrawer(openable.dataset.open);
    return;
  }

  const appChannel = target.closest("[data-app-channel]");
  if (appChannel) {
    state.filters.apps.channel = appChannel.dataset.appChannel;
    renderActivePage();
    return;
  }

  const searchResult = target.closest("[data-search-index]");
  if (searchResult) {
    openSearchResult(searchResult.dataset.id);
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (!$("#upload-menu").hidden) {
      closeUploadMenu();
      return;
    }
    if (!$("#search-modal").hidden) {
      closeModal("search-modal");
      return;
    }
    if (!$("#confirm-modal").hidden) {
      closeModal("confirm-modal");
      return;
    }
    if (!$("#token-modal").hidden) {
      closeModal("token-modal");
      return;
    }
    const uploadLayer = $("[data-upload-modal]:not([hidden])");
    if (uploadLayer && !state.uploading) {
      closeModal(uploadLayer.id);
      return;
    }
    if (state.drawerId) closeDrawer();
    closeRail();
    return;
  }

  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    openSearch();
    return;
  }

  if (event.key === "/" && !isTyping(event.target)) {
    event.preventDefault();
    openSearch();
    return;
  }

  const openable = event.target.closest?.("[data-open]");
  if (openable && !event.target.closest("[data-action]") && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    openDrawer(openable.dataset.open);
  }

  if (!$("#search-modal").hidden) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (state.searchMatches.length === 0) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      state.searchIndex = (state.searchIndex + delta + state.searchMatches.length) % state.searchMatches.length;
      const active = $(`[data-search-index="${state.searchIndex}"]`);
      active?.scrollIntoView({ block: "nearest" });
      active?.focus();
    } else if (event.key === "Enter") {
      const active = state.searchMatches[state.searchIndex];
      if (active) {
        event.preventDefault();
        openSearchResult(active.id);
      }
    }
  }
});

window.addEventListener("hashchange", renderRoute);
$("#menu-toggle").addEventListener("click", openRail);
$("#rail-scrim").addEventListener("click", closeRail);
$("#drawer-scrim").addEventListener("click", closeDrawer);
$("#drawer-close").addEventListener("click", closeDrawer);

bindUploadModals();
window.addEventListener("resize", closeUploadMenu);
window.addEventListener("scroll", closeUploadMenu, true);

$("#token-modal").addEventListener("click", (event) => {
  if (event.target === $("#token-modal")) closeModal("token-modal");
});
$("#confirm-modal").addEventListener("click", (event) => {
  if (event.target === $("#confirm-modal")) closeModal("confirm-modal");
});
$("#search-modal").addEventListener("click", (event) => {
  if (event.target === $("#search-modal")) closeModal("search-modal");
});

$("#token-close").addEventListener("click", () => closeModal("token-modal"));
$("#token-cancel").addEventListener("click", () => closeModal("token-modal"));
$("#token-save").addEventListener("click", () => void saveToken($("#token-input").value));
$("#token-input").addEventListener("keydown", (event) => {
  if (event.key === "Enter") void saveToken($("#token-input").value);
});

$("#confirm-cancel").addEventListener("click", () => closeModal("confirm-modal"));
$("#confirm-ok").addEventListener("click", () => void confirmDelete());

$("#search-trigger").addEventListener("click", openSearch);
$("#search-close").addEventListener("click", () => closeModal("search-modal"));
$("#search-input").addEventListener("input", () => {
  state.searchIndex = 0;
  renderSearch();
});

$("#health-chip").addEventListener("click", () => navigate("status"));
$("#health-check").addEventListener("click", () => void checkHealth());

$("#plugin-search").addEventListener("input", (event) => {
  state.filters.plugins.q = event.target.value;
  renderActivePage();
});
$("#plugin-status").addEventListener("change", (event) => {
  state.filters.plugins.status = event.target.value;
  renderActivePage();
});
$("#skill-search").addEventListener("input", (event) => {
  state.filters.skills.q = event.target.value;
  renderActivePage();
});
$("#skill-status").addEventListener("change", (event) => {
  state.filters.skills.status = event.target.value;
  renderActivePage();
});
$("#app-search").addEventListener("input", (event) => {
  state.filters.apps.q = event.target.value;
  renderActivePage();
});
$("#app-status").addEventListener("change", (event) => {
  state.filters.apps.status = event.target.value;
  renderActivePage();
});


$("#status-token-save").addEventListener("click", () => void saveToken($("#status-token").value, true));
$("#status-token").addEventListener("keydown", (event) => {
  if (event.key === "Enter") void saveToken($("#status-token").value, true);
});

/* ============ 启动 ============ */

if (!location.hash) location.hash = "#/overview";
renderRoute();
void checkHealth({ silent: true });
void loadArtifacts();
startStatusPolling();
