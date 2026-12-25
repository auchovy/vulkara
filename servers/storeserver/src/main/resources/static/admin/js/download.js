import { state, $, $$, findArtifact, formatSize, esc, toast, hooks } from "./core.js";
import { RequestError, readError, requestHeaders } from "./api.js";
/* ============ 下载 ============ */

const downloadKey = (item) => item.id;

const downloadUrlFor = (item) => {
  if (state.authorized) return `/api/admin/artifacts/${encodeURIComponent(item.id)}/download`;
  if (item.kind === "app" && item.downloadUrl) return item.downloadUrl;
  if (item.kind === "app" && item.channel && item.fileName) {
    return `/api/v1/updates/${encodeURIComponent(item.channel)}/${encodeURIComponent(item.fileName)}`;
  }
  return "";
};

const downloadActionLabel = (task) => {
  if (!task) return "下载";
  if (task.state === "downloading") return "暂停";
  if (task.state === "paused") return "继续";
  if (task.state === "done") return "重新下载";
  if (task.state === "error") return "重试";
  return "下载";
};

function createDownloadTask(item, url) {
  const total = item.size || 0;
  const concurrency = Math.max(1, state.system?.upload?.concurrency || 4);
  const preferred = state.system?.upload?.chunkBytes || 8 * 1024 * 1024;
  const chunk =
    total <= concurrency * 512 * 1024
      ? Math.max(1, Math.ceil(total / concurrency))
      : Math.min(preferred, Math.max(512 * 1024, Math.ceil(total / concurrency)));
  const parts = [];
  for (let start = 0; start < total; start += chunk) {
    parts.push({
      start,
      end: Math.min(total - 1, start + chunk - 1),
      received: 0,
      pieces: [],
      state: "idle",
      run: 0,
    });
  }
  return {
    key: downloadKey(item),
    id: item.id,
    name: item.name,
    fileName: item.fileName || item.name,
    kind: item.kind,
    artifactId: item.artifactId,
    channel: item.channel,
    total,
    received: 0,
    state: "idle",
    error: "",
    speed: 0,
    lastAt: 0,
    lastBytes: 0,
    lastPaint: 0,
    connections: Math.min(concurrency, Math.max(1, parts.length)),
    url,
    parts,
    controller: null,
    objectUrl: null,
    run: 0,
  };
}

function downloadDetailMarkup(task) {
  const percent = task.total > 0 ? Math.min(100, Math.round((task.received / task.total) * 100)) : 0;
  const stateText = { downloading: "下载中", paused: "已暂停", done: "已完成", error: "下载失败" }[task.state] || "准备中";
  const speedText = task.state === "downloading" && task.speed > 0 ? ` · ${formatSize(task.speed)}/s` : "";
  return `
    <h3>下载进度</h3>
    <div class="upload-progress download-progress" data-state="${task.state}">
      <div class="upload-progress-head">
        <span>${esc(task.fileName)}</span>
        <span>${task.state === "done" ? "100%" : `${percent}%`}</span>
      </div>
      <div class="transfer-track"><i style="width: ${task.state === "done" ? 100 : percent}%"></i></div>
      <p>${stateText} · ${formatSize(task.received)} / ${formatSize(task.total)}${speedText} · ${task.connections} 路并发${task.error ? ` · ${esc(task.error)}` : ""}</p>
    </div>`;
}

function renderDrawerDownload(item = findArtifact(state.drawerId)) {
  const section = $("#drawer-download");
  if (!section) return;
  const task = item ? state.downloads[downloadKey(item)] : null;
  if (!task) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  section.innerHTML = downloadDetailMarkup(task);
}

function paintDownloadTask(task, force = false) {
  const now = performance.now();
  if (!force && task.state === "downloading" && now - (task.lastPaint || 0) < 120 && task.received < task.total) {
    return;
  }
  task.lastPaint = now;
  const label = downloadActionLabel(task);
  for (const button of $$("[data-download-id]")) {
    if (button.dataset.downloadId !== task.key) continue;
    button.textContent = label;
    button.dataset.state = task.state;
  }
  const active = findArtifact(state.drawerId);
  if (active && downloadKey(active) === task.key) renderDrawerDownload(active);
}

function tickDownloadSpeed(task) {
  const now = performance.now();
  const elapsed = (now - task.lastAt) / 1000;
  if (elapsed >= 0.4) {
    task.speed = Math.max(0, (task.received - task.lastBytes) / elapsed);
    task.lastAt = now;
    task.lastBytes = task.received;
  }
}

async function fetchDownloadPart(task, part, signal, run) {
  part.state = "fetching";
  part.run = run;
  const start = part.start + part.received;
  if (start > part.end) {
    part.state = "done";
    return;
  }
  try {
    const response = await fetch(task.url, {
      headers: requestHeaders({ Range: `bytes=${start}-${part.end}` }),
      signal,
      cache: "no-store",
    });
    if (!response.ok) throw new RequestError(await readError(response), response.status);
    if (response.status === 206) {
      const range = response.headers.get("Content-Range") || "";
      if (!range.startsWith(`bytes ${start}-`)) {
        throw new RequestError("服务端返回的范围与请求不一致", response.status);
      }
    } else if (task.parts.length > 1) {
      throw new RequestError("服务端未按 Range 返回分片", response.status);
    }
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      // 暂停后旧连接可能还有一次读返回，此时新的一次续传已经接管这个分片。
      if (signal.aborted || task.run !== run) return;
      if (!value || value.length === 0) continue;
      part.pieces.push(value);
      part.received += value.length;
      task.received += value.length;
      tickDownloadSpeed(task);
      paintDownloadTask(task);
    }
    if (part.received < part.end - part.start + 1) {
      throw new RequestError("分片提前结束", 0);
    }
    part.state = "done";
  } catch (error) {
    if (signal.aborted) {
      if (part.run === run) part.state = "idle";
      return;
    }
    throw error;
  }
}

async function runDownloadTask(task) {
  const run = task.run + 1;
  task.run = run;
  task.state = "downloading";
  task.error = "";
  task.controller = new AbortController();
  for (const part of task.parts) {
    if (part.state !== "done") part.state = "idle";
  }
  task.lastAt = performance.now();
  task.lastBytes = task.received;
  task.lastPaint = 0;
  const signal = task.controller.signal;
  const take = () => task.parts.find((part) => part.state === "idle");
  let failure = null;
  const worker = async () => {
    while (!failure && task.state === "downloading" && task.run === run) {
      const part = take();
      if (!part) return;
      try {
        await fetchDownloadPart(task, part, signal, run);
      } catch (error) {
        if (signal.aborted) return;
        failure = error;
        task.controller?.abort();
        return;
      }
    }
  };
  paintDownloadTask(task, true);
  try {
    await Promise.all(Array.from({ length: task.connections }, worker));
    if (failure) throw failure;
    if (task.run !== run || task.state !== "downloading") return;
    if (task.parts.some((part) => part.state !== "done")) return;
    finishDownloadTask(task);
  } catch (error) {
    if (task.run !== run || task.state === "paused") return;
    task.state = "error";
    task.error = error?.message || "下载失败";
    task.speed = 0;
    task.controller = null;
    paintDownloadTask(task, true);
    if (state.page === "status") hooks.paintTransfers?.();
    toast(`下载失败：${task.error}`, "bad");
  }
}

function finishDownloadTask(task) {
  task.state = "done";
  task.speed = 0;
  task.received = task.total;
  task.controller = null;
  const blob = new Blob(
    task.parts.flatMap((part) => part.pieces),
    { type: "application/octet-stream" },
  );
  if (task.objectUrl) URL.revokeObjectURL(task.objectUrl);
  task.objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = task.objectUrl;
  link.download = task.fileName;
  document.body.append(link);
  link.click();
  link.remove();
  paintDownloadTask(task, true);
  if (state.page === "status") hooks.paintTransfers?.();
  toast(`已下载 ${task.fileName}`, "ok");
}

function toggleDownload(item) {
  if (!item) return;
  const url = downloadUrlFor(item);
  if (!url) {
    toast("只读模式下仅安装包可直接下载，插件与技能需要管理令牌", "bad");
    return;
  }
  if (!item.size) {
    toast("缺少文件大小，无法分片下载", "bad");
    return;
  }
  const key = downloadKey(item);
  const existing = state.downloads[key];
  if (existing?.state === "downloading") {
    pauseDownload(existing);
    return;
  }
  if (existing?.state === "paused") {
    void runDownloadTask(existing);
    return;
  }
  if (existing?.controller) existing.controller.abort();
  if (existing?.objectUrl) URL.revokeObjectURL(existing.objectUrl);
  const task = createDownloadTask(item, url);
  state.downloads[key] = task;
  void runDownloadTask(task);
}

function resumeDownload(task) {
  if (!task || task.state !== "paused") return;
  void runDownloadTask(task);
}

function pauseDownload(task) {
  if (!task || task.state !== "downloading") return;
  task.state = "paused";
  task.controller?.abort();
  task.controller = null;
  task.speed = 0;
  paintDownloadTask(task, true);
  if (state.page === "status") hooks.paintTransfers?.();
}

function cancelDownload(task) {
  if (!task) return;
  task.run += 1;
  task.controller?.abort();
  task.controller = null;
  if (task.objectUrl) URL.revokeObjectURL(task.objectUrl);
  delete state.downloads[task.key];
  const active = findArtifact(state.drawerId);
  if (active && downloadKey(active) === task.key) {
    renderDrawerDownload(active);
    const button = $(`#drawer-foot [data-download-id]`);
    if (button) button.textContent = downloadActionLabel(null);
  }
  if (state.page === "status") hooks.paintTransfers?.();
  hooks.afterData?.();
}

export {
  downloadKey,
  downloadUrlFor,
  downloadActionLabel,
  renderDrawerDownload,
  toggleDownload,
  pauseDownload,
  resumeDownload,
  cancelDownload,
};
