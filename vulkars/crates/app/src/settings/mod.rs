//! 设置页与设置模型（对应 `packages/app/src/settings`）。

pub mod model;
pub mod pages;
pub mod screen;
pub mod search;

pub use model::{
    AppearanceSettings, CollapseTiming, ExperimentalSettings, FollowUpBehavior, GeneralSettings,
    KEYBIND_RENAMES, MEMORY_INJECTION_BUDGET_TIERS, MEMORY_LISTING_LIMIT_TIERS, MemoryInjectionMode,
    MemorySettings, MobileTitlebarPosition, NotificationsSettings, PermissionsSettings,
    ReduceMotion, SETTINGS_KEY, Settings, SoundsSettings, TimelineWidth, TranscriptView,
    WorkspaceDefaultDestination, WorkspacesSettings, auto_approves, auto_approves_on_server,
    migrate, normalize_font_family, project_settings_key,
};
pub use screen::Screen;

use crate::navigation::SettingsPage;

/// 设置分页的中文标签；左侧导航与搜索结果共用。
pub fn page_label(page: SettingsPage) -> &'static str {
    match page {
        SettingsPage::General => "通用",
        SettingsPage::Appearance => "外观",
        SettingsPage::Keybinds => "快捷键",
        SettingsPage::Permissions => "权限",
        SettingsPage::Workspaces => "工作区",
        SettingsPage::Experimental => "实验",
        SettingsPage::Notifications => "通知",
        SettingsPage::Memory => "记忆",
        SettingsPage::Models => "模型",
        SettingsPage::Providers => "提供商",
        SettingsPage::Servers => "服务器",
        SettingsPage::Trash => "回收站",
        SettingsPage::About => "关于",
    }
}
