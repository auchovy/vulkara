import {
  state,
  storedToken,
  writeStoredToken,
  normalizeArtifact,
  mergeChannels,
  toast,
  hooks,
} from "./core.js";
/* ============ 请求层 ============ */

class RequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const requestHeaders = (headers = {}) => {
  const token = storedToken();
  return token ? { Authorization: `Bearer ${token}`, ...headers } : { ...headers };
};

async function readError(response) {
  try {
    const body = await response.json();
    return body.error || body.message || `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, { ...options, headers: requestHeaders(options.headers) });
  if (!response.ok) throw new RequestError(await readError(response), response.status);
  if (response.status === 204) return null;
  return response.json();
}

async function loadPublicArtifacts() {
  const channels = await requestJson("/api/v1/channels");
  mergeChannels(channels);
  const [catalog, appLists] = await Promise.all([
    requestJson("/api/v1/catalog"),
    Promise.all(
      channels.map(async (channel) => {
        const [latest, history] = await Promise.all([
          requestJson(`/api/v1/apps/${encodeURIComponent(channel)}`),
          requestJson(`/api/v1/apps/${encodeURIComponent(channel)}/history`),
        ]);
        return [...latest, ...history];
      }),
    ),
  ]);

  const plugins = (catalog.plugins || []).flatMap((plugin) =>
    (plugin.versions || []).map((version) =>
      normalizeArtifact({
        id: `plugin:${plugin.id}@${version.version}`,
        kind: "plugin",
        artifactId: plugin.id,
        version: version.version,
        name: plugin.name || plugin.id,
        fileName: version.file,
        sha256: version.sha256,
        size: version.size,
        metadata: { display: plugin.display, runtime: plugin.runtime },
        published: true,
      }),
    ),
  );

  const skills = (catalog.skills || []).map((skill) =>
    normalizeArtifact({
      id: `skill:${skill.id}@${skill.version}`,
      kind: "skill",
      artifactId: skill.id,
      version: skill.version,
      name: skill.name || skill.id,
      fileName: "SKILL.md",
      size: new TextEncoder().encode(skill.content || "").length,
      metadata: {
        description: skill.description,
        category: skill.category,
        icon: skill.icon,
        content: skill.content,
      },
      published: true,
      createdAt: skill.updatedAt,
    }),
  );

  const apps = appLists.flat().map((entry) =>
    normalizeArtifact({
      id: `app:${entry.channel}:${entry.platform}:${entry.file}`,
      kind: "app",
      artifactId: entry.channel,
      channel: entry.channel,
      platform: entry.platform,
      version: entry.version,
      name: entry.file,
      fileName: entry.file,
      sha256: entry.sha256,
      size: entry.size,
      metadata: { platform: entry.platform, version: entry.version },
      published: true,
      createdAt: entry.publishedAt,
      downloadUrl: `/api/v1/updates/${encodeURIComponent(entry.channel)}/${encodeURIComponent(entry.file)}`,
    }),
  );

  return [...plugins, ...skills, ...apps];
}

async function loadArtifacts({ quiet = false } = {}) {
  state.loading = true;
  if (!quiet) hooks.afterData?.();
  try {
    let items;
    if (state.authorized) {
      try {
        items = (await requestJson("/api/admin/artifacts")).map(normalizeArtifact);
      } catch (error) {
        if (error.status !== 401 && error.status !== 403) throw error;
        writeStoredToken("");
        state.authorized = false;
        toast("管理令牌无效，已切换为只读浏览", "bad");
        items = await loadPublicArtifacts();
      }
    } else {
      items = await loadPublicArtifacts();
    }
    mergeChannels(items.filter((item) => item.kind === "app").map((item) => item.channel));
    state.artifacts = items;
    state.error = "";
  } catch (error) {
    state.error = error?.message || "无法连接服务";
  } finally {
    state.loading = false;
    hooks.afterData?.();
  }
}

async function ensureReadme(item) {
  if (item.kind !== "plugin" || item.readme) return;
  const key = `${item.artifactId}@${item.version}`;
  if (!(key in state.readmes)) {
    try {
      const response = await fetch(
        `/api/v1/plugins/${encodeURIComponent(item.artifactId)}/readme?version=${encodeURIComponent(item.version)}`,
      );
      state.readmes[key] = response.ok ? await response.text() : "";
    } catch {
      state.readmes[key] = "";
    }
  }
  item.readme = state.readmes[key];
}

async function ensureSystem() {
  if (state.system || !state.authorized) return state.system;
  try {
    state.system = await requestJson("/api/admin/system");
  } catch {
    // 管理令牌失效时由目录加载统一降级，这里保留默认上传参数。
  }
  return state.system;
}

export {
  RequestError,
  requestHeaders,
  readError,
  requestJson,
  loadPublicArtifacts,
  loadArtifacts,
  ensureReadme,
  ensureSystem,
};
