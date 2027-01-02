export { AppBaseProviders, AppInterface, preloadRoute } from "./app"

// PMT [261231]: 小窗独立界面挂主客户端的 Markdown 消息渲染组件。
export { Markdown } from "@vulkara/session-ui/markdown"

// PMT [270102]: 小窗时间线复用主界面的工具步骤摘要、图标与输出读取，保持与主客户端一致。
export { toolError, toolMark, toolOutput, toolSummary } from "@vulkara/session-ui/answer/tool"

export { useCommand } from "./shell/commands/command"

export { currentRoute, type LayoutRoute, useCurrentRoute } from "./shell/state/layout"

// PMT [261231]: 小窗独立界面需要自己挂语言 provider 与 UI 文案桥。
export {
  LanguageProvider,
  loadLocaleDict,
  normalizeLocale,
  UiI18nBridge,
  type Locale,
  useLanguage,
} from "./runtime/i18n/language"

export { type FatalRendererErrorLog, type Platform, PlatformProvider } from "./runtime/platform/platform"

export { ServerConnection, useServers } from "./runtime/server/registry"

export { useGlobal } from "./runtime/server/runtime"

export { useFirstScreenReady } from "./startup/first-screen"

export { useTabs } from "./shell/tabs/tabs"

export { createDraftStore } from "./runtime/persistence/drafts"

export { createNamespaceStorage, type NamespaceStorage } from "./runtime/persistence/namespace"

export { flushPersisted } from "./runtime/persistence/persist"

export { usePluginServers } from "./runtime/plugin/servers"

// PMT [270102]: 小窗发送消息前需要复用 btw 系统提示注入规则。
export { applyReminder, BTW_SURFACE_STORAGE_KEY, resolveBtwReminder } from "./btw-reminder"

// PMT [270102]: 小窗需要创建隔离会话、关闭思考并构造附件 URI。
export { btwFileUri, btwSessionMetadata, quietVariant } from "./btw-session"

// PMT [270102]: 小窗附件读取复用主 composer 的 MIME 与内联大小规则。
export {
  ATTACHMENT_IMAGE_MIMES,
  attachmentMime,
  MAX_INLINE_ATTACHMENT_BYTES,
  readAttachmentDataUrl,
} from "./attachments"

// PMT [270102]: 小窗附件 id 复用跨环境安全 uuid，避免 renderer 直接调用 crypto.randomUUID。
export { uuid } from "@vulkara/util/uuid"
