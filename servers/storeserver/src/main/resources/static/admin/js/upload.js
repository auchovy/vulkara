import {
  state,
  $,
  $$,
  esc,
  formatSize,
  toast,
  openModal,
  closeModal,
  hooks,
  storedToken,
} from "./core.js";
import { RequestError, requestJson, loadArtifacts, ensureSystem } from "./api.js";

const DEFAULT_POLICY = {
  multipartThresholdBytes: 16 * 1024 * 1024,
  chunkBytes: 8 * 1024 * 1024,
  concurrency: 4,
  maxFileBytes: 1024 * 1024 * 1024,
};

const uploadPolicy = () => ({ ...DEFAULT_POLICY, ...(state.system?.upload || {}) });

const defaultProgressNote = () => {
  const policy = uploadPolicy();
  return `超过 ${formatSize(policy.multipartThresholdBytes)} 自动分片，${policy.concurrency} 路并发上传；中断后重新选择同一文件可续传未到达的分片。`;
};

/* ============ 弹窗 ============ */

function uploadModal(kind) {
  return $(`[data-upload-modal="${kind}"]`);
}

function openUpload(kind, anchor) {
  if (!state.authorized) {
    toast("当前为只读模式，先输入管理令牌", "bad");
    return;
  }
  if (!kind) {
    openUploadMenu(anchor);
    return;
  }
  closeUploadMenu();
  const modal = uploadModal(kind);
  state.uploadKind = kind;
  state.uploadFiles = [];
  state.uploading = false;
  resetUploadDialog(modal);
  openModal(modal.id);
  void ensureSystem().then(() => {
    if (state.system) modal.querySelector("[data-upload-progress-note]").textContent = defaultProgressNote();
  });
}

function openUploadMenu(anchor) {
  const menu = $("#upload-menu");
  if (!menu.hidden) {
    menu.hidden = true;
    return;
  }
  menu.hidden = false;
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  menu.style.left = `${Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12))}px`;
  menu.style.top = `${rect.bottom + 8}px`;
}

function closeUploadMenu() {
  const menu = $("#upload-menu");
  if (menu) menu.hidden = true;
}

function resetUploadDialog(modal = uploadModal(state.uploadKind)) {
  if (!modal) return;
  modal.querySelector("form").reset();
  const submit = modal.querySelector("[data-upload-submit]");
  submit.disabled = false;
  submit.textContent = "上传并发布";
  modal.querySelector("[data-upload-cancel]").disabled = false;
  for (const close of modal.querySelectorAll("[data-upload-close]")) close.disabled = false;
  const progress = modal.querySelector("[data-upload-progress]");
  progress.hidden = true;
  progress.dataset.state = "uploading";
  modal.querySelector("[data-upload-progress-note]").textContent = defaultProgressNote();
  modal.querySelector("[data-upload-progress-percent]").textContent = "0%";
  modal.querySelector("[data-upload-lanes]").innerHTML = "";
  modal.querySelector("[data-picked]").innerHTML = "";
  const fields = modal.querySelector("[data-upload-fields]");
  fields.style.opacity = "";
  fields.style.pointerEvents = "";
  const errorNode = modal.querySelector("[data-upload-error]");
  errorNode.hidden = true;
  errorNode.textContent = "";
  state.uploadFiles = [];
}

function setUploadBusy(modal, busy) {
  const submit = modal.querySelector("[data-upload-submit]");
  submit.disabled = busy;
  submit.textContent = busy ? "上传中…" : "上传并发布";
  modal.querySelector("[data-upload-cancel]").disabled = busy;
  for (const close of modal.querySelectorAll("[data-upload-close]")) close.disabled = busy;
  const fields = modal.querySelector("[data-upload-fields]");
  fields.style.opacity = busy ? "0.45" : "";
  fields.style.pointerEvents = busy ? "none" : "";
}

function renderPicked(modal = uploadModal(state.uploadKind)) {
  const picked = modal.querySelector("[data-picked]");
  if (state.uploadFiles.length === 0) {
    picked.innerHTML = "";
    return;
  }
  picked.innerHTML = state.uploadFiles
    .map(
      (file, index) => `
      <div class="picked-item">
        <strong>${esc(file.name)}</strong>
        <span>${formatSize(file.size)}</span>
        <button type="button" class="icon-btn" data-unpick="${index}" aria-label="移除 ${esc(file.name)}">
          <svg viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </div>`,
    )
    .join("");
}

function bindUploadModals() {
  for (const modal of $$("[data-upload-modal]")) {
    const form = modal.querySelector("form");
    const input = modal.querySelector('input[type="file"]');
    const zone = modal.querySelector(".dropzone");

    const acceptFiles = (files) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      state.uploadKind = modal.dataset.uploadModal;
      state.uploadFiles = state.uploadKind === "app" ? [...state.uploadFiles, ...list] : [list[0]];
      renderPicked(modal);
    };

    input.addEventListener("change", () => acceptFiles(input.files));
    for (const event of ["dragenter", "dragover"]) {
      zone.addEventListener(event, (event) => {
        event.preventDefault();
        zone.classList.add("is-drag");
      });
    }
    for (const event of ["dragleave", "drop"]) {
      zone.addEventListener(event, (event) => {
        event.preventDefault();
        zone.classList.remove("is-drag");
      });
    }
    zone.addEventListener("drop", (event) => acceptFiles(event.dataTransfer.files));
    form.addEventListener("submit", submitUpload);

    modal.addEventListener("click", (event) => {
      if (event.target === modal && !state.uploading) closeModal(modal.id);
      const close = event.target.closest("[data-upload-close], [data-upload-cancel]");
      if (close && !state.uploading) closeModal(modal.id);
    });
  }
}

/* ============ 上传请求 ============ */

function xhrJson({ method, url, body, headers = {}, onProgress }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    const token = storedToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(event.loaded, event.total);
      };
    }
    xhr.onload = () => {
      let parsed = null;
      try {
        parsed = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        parsed = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(parsed);
      } else {
        reject(new RequestError(parsed?.error || parsed?.message || `HTTP ${xhr.status}`, xhr.status));
      }
    };
    xhr.onerror = () => reject(new RequestError("网络错误，上传中断", 0));
    xhr.onabort = () => reject(new RequestError("上传已取消", 0));
    xhr.send(body);
  });
}

async function uploadMultipart(kind, file, meta, onProgress) {
  const form = new FormData();
  form.append("kind", kind);
  form.append("file", file, file.name);
  if (kind === "skill") {
    form.append("id", meta.id);
    form.append("version", meta.version);
  }
  if (kind === "app") {
    form.append("channel", meta.channel);
    if (meta.platform) form.append("platform", meta.platform);
    if (meta.version) form.append("version", meta.version);
  }
  onProgress(0, file.size);
  const result = await xhrJson({
    method: "POST",
    url: "/api/admin/artifacts",
    body: form,
    onProgress: (loaded, total) => {
      if (total > 0) onProgress(Math.min(file.size, Math.round((loaded / total) * file.size)), file.size);
    },
  });
  onProgress(file.size, file.size);
  return result;
}

async function prepareSession(kind, file, meta, policy) {
  const target = {
    id: meta.id,
    version: meta.version,
    channel: meta.channel,
    platform: meta.platform,
  };

  try {
    const sessions = await requestJson("/api/admin/uploads");
    const match = (sessions || []).find(
      (entry) =>
        entry.kind === kind &&
        entry.fileName === file.name &&
        entry.size === file.size &&
        (kind !== "skill" || (entry.artifactId === meta.id && entry.version === meta.version)) &&
        (kind !== "app" ||
          (entry.channel === meta.channel &&
            (entry.platform || "") === (meta.platform || "") &&
            (entry.version || "") === (meta.version || ""))),
    );
    if (match) {
      const status = await requestJson(`/api/admin/uploads/${encodeURIComponent(match.id)}`);
      return {
        id: status.id,
        chunkSize: status.chunkSize,
        chunks: status.chunks,
        size: status.size,
        received: status.received || [],
        resumed: true,
      };
    }
  } catch (error) {
    if (error.status === 401 || error.status === 403) throw error;
    // 会话列表读不到时不阻止新建会话，最多丢掉一次续传机会。
  }

  const started = await requestJson("/api/admin/uploads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind,
      fileName: file.name,
      size: file.size,
      chunkSize: policy.chunkBytes,
      id: target.id,
      version: target.version,
      channel: target.channel,
      platform: target.platform,
    }),
  });
  return {
    id: started.id,
    chunkSize: started.chunkSize,
    chunks: started.chunks,
    size: started.size,
    received: [],
    resumed: false,
  };
}

async function uploadChunks(session, file, missing, progress, concurrency) {
  const queue = [...missing];
  let failure = null;
  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, missing.length)) },
    async (_, workerIndex) => {
      while (!failure) {
        const index = queue.shift();
        if (index === undefined) return;
        const start = index * session.chunkSize;
        const end = Math.min(file.size, start + session.chunkSize);
        const blob = file.slice(start, end);
        progress.laneStart(workerIndex, blob.size);
        try {
          await xhrJson({
            method: "PUT",
            url: `/api/admin/uploads/${encodeURIComponent(session.id)}/chunks/${index}`,
            body: blob,
            headers: { "Content-Type": "application/octet-stream" },
            onProgress: (loaded, total) => {
              const value = total > 0 ? Math.round((loaded / total) * blob.size) : loaded;
              progress.lane(workerIndex, Math.min(blob.size, value), blob.size);
            },
          });
          progress.laneDone(workerIndex, blob.size);
        } catch (error) {
          failure = error;
          return;
        }
      }
    },
  );
  await Promise.all(workers);
  if (failure) throw failure;
}

async function uploadChunked(kind, file, meta, policy, progress) {
  const session = await prepareSession(kind, file, meta, policy);
  const received = new Set(session.received || []);
  const missing = [];
  for (let index = 0; index < session.chunks; index += 1) {
    if (!received.has(index)) missing.push(index);
  }

  const receivedBytes = Array.from(received).reduce(
    (sum, index) =>
      sum + Math.min(session.chunkSize, file.size - index * session.chunkSize),
    0,
  );
  if (receivedBytes > 0 && missing.length > 0) {
    progress.skipBytes(receivedBytes);
    progress.note(
      `发现未完成的上传会话，已有 ${received.size}/${session.chunks} 片，继续补齐剩余 ${missing.length} 片。`,
    );
  }

  await uploadChunks(session, file, missing, progress, policy.concurrency);
  progress.processing();
  return xhrJson({
    method: "POST",
    url: `/api/admin/uploads/${encodeURIComponent(session.id)}/complete`,
  });
}

async function uploadFile(kind, file, meta, policy, progress) {
  if (file.size <= policy.multipartThresholdBytes) {
    progress.laneStart(0, file.size);
    const result = await uploadMultipart(kind, file, meta, (loaded, total) =>
      progress.lane(0, loaded, total),
    );
    progress.laneDone(0, file.size);
    return result;
  }
  return uploadChunked(kind, file, meta, policy, progress);
}

/* ============ 上传进度 ============ */

function mountProgress(modal, files) {
  const policy = uploadPolicy();
  const box = modal.querySelector("[data-upload-progress]");
  box.hidden = false;
  box.dataset.state = "uploading";
  modal.querySelector("[data-upload-progress-note]").textContent = defaultProgressNote();
  const names = files.map((file) => file.name).join("、");
  modal.querySelector("[data-upload-progress-name]").textContent =
    files.length > 1 ? `${files.length} 个文件 · ${names}` : names;
  const laneCount = Math.max(1, policy.concurrency);
  modal.querySelector("[data-upload-lanes]").innerHTML = Array.from(
    { length: laneCount },
    (_, index) => `
      <div class="lane">
        <span>分片连接 ${index + 1}</span>
        <div class="lane-track"><i></i></div>
      </div>`,
  ).join("");

  const progress = {
    totalBytes: Math.max(1, files.reduce((sum, file) => sum + file.size, 0)),
    doneBefore: 0,
    fileDone: 0,
    lanes: Array.from({ length: laneCount }, () => ({
      loaded: 0,
      total: 0,
      active: false,
      done: false,
    })),
  };

  const paint = () => {
    const activeBytes = progress.lanes.reduce((sum, lane) => sum + (lane.active ? lane.loaded : 0), 0);
    const percent = Math.max(
      0,
      Math.min(100, Math.floor(((progress.doneBefore + progress.fileDone + activeBytes) / progress.totalBytes) * 100)),
    );
    modal.querySelector("[data-upload-progress-percent]").textContent = `${percent}%`;
    const bars = modal.querySelectorAll(".lane-track i");
    progress.lanes.forEach((lane, index) => {
      const width = lane.active && lane.total > 0 ? (lane.loaded / lane.total) * 100 : lane.done ? 100 : 0;
      if (bars[index]) bars[index].style.width = `${Math.min(100, Math.max(0, width))}%`;
    });
  };

  progress.startFile = () => {
    progress.fileDone = 0;
    for (const lane of progress.lanes) {
      lane.loaded = 0;
      lane.total = 0;
      lane.active = false;
      lane.done = false;
    }
    paint();
  };
  progress.finishFile = (size) => {
    progress.doneBefore += size;
    progress.fileDone = 0;
    for (const lane of progress.lanes) lane.active = false;
    paint();
  };
  progress.skipBytes = (bytes) => {
    progress.fileDone += bytes;
    paint();
  };
  progress.laneStart = (index, total) => {
    const lane = progress.lanes[index % progress.lanes.length];
    if (!lane) return;
    lane.loaded = 0;
    lane.total = total;
    lane.active = true;
    lane.done = false;
    paint();
  };
  progress.lane = (index, loaded, total) => {
    const lane = progress.lanes[index % progress.lanes.length];
    if (!lane) return;
    lane.loaded = Math.min(total || loaded, loaded);
    lane.total = total || loaded;
    paint();
  };
  progress.laneDone = (index, bytes) => {
    const lane = progress.lanes[index % progress.lanes.length];
    progress.fileDone += bytes;
    if (lane) {
      lane.loaded = bytes;
      lane.total = bytes;
      lane.active = false;
      lane.done = true;
    }
    paint();
  };
  progress.note = (message) => {
    modal.querySelector("[data-upload-progress-note]").textContent = message;
  };
  progress.processing = () => {
    box.dataset.state = "processing";
    modal.querySelector("[data-upload-progress-percent]").textContent = "校验中…";
    modal.querySelector("[data-upload-progress-note]").textContent =
      "数据已全部到达，服务端正在组装、校验并写入磁盘。";
  };
  progress.error = (message) => {
    box.dataset.state = "error";
    modal.querySelector("[data-upload-progress-percent]").textContent = "失败";
    modal.querySelector("[data-upload-progress-note]").textContent = message;
  };

  return progress;
}

/* ============ 提交 ============ */

function submitUpload(event) {
  event.preventDefault();
  if (state.uploading) return;
  const kind = state.uploadKind;
  const modal = uploadModal(kind);
  const errorNode = modal.querySelector("[data-upload-error]");
  errorNode.hidden = true;

  const fail = (message) => {
    errorNode.textContent = message;
    errorNode.hidden = false;
  };

  if (state.uploadFiles.length === 0) {
    fail("请选择要上传的文件");
    return;
  }

  let meta = {};
  if (kind === "skill") {
    const id = modal.querySelector('[name="skill-id"]').value.trim();
    const version = modal.querySelector('[name="skill-version"]').value.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(id)) {
      fail("技能 id 只能包含字母、数字、点、下划线、加号和连字符");
      return;
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(version)) {
      fail("版本号格式不正确，例如 1.0.0");
      return;
    }
    if (state.artifacts.some((i) => i.kind === "skill" && i.artifactId === id && i.version === version)) {
      fail(`${id}@${version} 已经发布过，同一个版本不能覆盖`);
      return;
    }
    meta = { id, version };
    state.uploadFiles = [state.uploadFiles[0]];
  }

  if (kind === "app") {
    const channel = modal.querySelector('[name="app-channel"]').value;
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(channel)) {
      fail("通道只能包含字母、数字、点、下划线、加号和连字符");
      return;
    }
    meta = {
      channel,
      platform: modal.querySelector('[name="app-platform"]').value,
      version: modal.querySelector('[name="app-version"]').value.trim(),
    };
  }

  void runUpload(kind, modal, meta, errorNode);
}

async function runUpload(kind, modal, meta, errorNode) {
  const files = [...state.uploadFiles];
  state.uploading = true;
  setUploadBusy(modal, true);

  const policy = await ensureSystem()
    .then(() => uploadPolicy())
    .catch(() => uploadPolicy());
  const progress = mountProgress(modal, files);

  try {
    for (const file of files) {
      if (file.size > policy.maxFileBytes) {
        throw new RequestError(`${file.name} 超过单文件上限 ${formatSize(policy.maxFileBytes)}`, 413);
      }
      progress.startFile();
      await uploadFile(kind, file, meta, policy, progress);
      progress.finishFile(file.size);
    }

    progress.processing();
    state.uploading = false;
    setUploadBusy(modal, false);
    closeModal(modal.id);
    resetUploadDialog(modal);
    toast(kind === "app" && files.length > 1 ? `已上传 ${files.length} 个文件并发布` : "已上传并发布", "ok");
    await loadArtifacts({ quiet: true });
    hooks.navigate?.(kind === "plugin" ? "plugins" : kind === "skill" ? "skills" : "apps");
  } catch (error) {
    state.uploading = false;
    setUploadBusy(modal, false);
    modal.querySelector("[data-upload-submit]").textContent = "重试上传";
    const message = error?.message || "上传失败";
    errorNode.textContent = message;
    errorNode.hidden = false;
    progress.error(message);
    toast(`上传失败：${message}`, "bad");
  }
}

async function resumeUpload(summary) {
  if (!state.authorized) {
    toast("当前为只读模式，先输入管理令牌", "bad");
    return;
  }
  if (!summary) return;
  openUpload(summary.kind);
  const modal = uploadModal(summary.kind);
  if (summary.kind === "skill") {
    const idInput = modal.querySelector('[name="skill-id"]');
    const versionInput = modal.querySelector('[name="skill-version"]');
    if (idInput && summary.artifactId) idInput.value = summary.artifactId;
    if (versionInput && summary.version) versionInput.value = summary.version;
  }
  if (summary.kind === "app") {
    const channel = modal.querySelector('[name="app-channel"]');
    const platform = modal.querySelector('[name="app-platform"]');
    const version = modal.querySelector('[name="app-version"]');
    if (channel && summary.channel) {
      if (![...channel.options].some((option) => option.value === summary.channel)) {
        channel.add(new Option(summary.channel, summary.channel));
      }
      channel.value = summary.channel;
    }
    if (platform) platform.value = summary.platform || "";
    if (version) version.value = summary.version || "";
  }
  toast(`选择原文件 ${summary.fileName} 继续上传，已到达 ${summary.received}/${summary.chunks} 片`);
}

async function discardUploadSession(id) {
  try {
    await requestJson(`/api/admin/uploads/${encodeURIComponent(id)}`, { method: "DELETE" });
    const summary = state.uploads.find((entry) => entry.id === id);
    state.uploads = state.uploads.filter((entry) => entry.id !== id);
    state.transfers.uploads = state.uploads;
    toast(summary ? `已放弃 ${summary.fileName} 的上传会话` : "已放弃上传会话", "ok");
    hooks.paintTransfers?.();
  } catch (error) {
    toast(`放弃会话失败：${error.message || error}`, "bad");
  }
}

export {
  openUpload,
  renderPicked,
  openUploadMenu,
  closeUploadMenu,
  bindUploadModals,
  resumeUpload,
  discardUploadSession,
};
