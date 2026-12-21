use gpui::{Pixels, Rgba, px, rgb, rgba};

/// Vulkara 深色主题配色，取自 packages/ui/src/styles/tokens/theme.css。
#[derive(Clone, Copy)]
pub struct Colors {
    /// --v2-background-bg-base：回答页正文
    pub main_bg: Rgba,
    /// --v2-background-bg-layer-01：回答页顶部标题栏
    pub titlebar_bg: Rgba,
    /// --v2-background-bg-deep：导航侧边栏
    pub sidebar_bg: Rgba,
    /// --v2-background-bg-layer-02：选中项与输入卡片
    pub raised_bg: Rgba,
    /// 列表行悬停
    pub hover_bg: Rgba,
    /// --v2-background-bg-layer-03
    pub active_bg: Rgba,
    /// --v2-background-bg-layer-04：发送按钮
    pub send_bg: Rgba,
    /// --v2-grey-100
    pub text_base: Rgba,
    /// 正文与列表行的次级亮色
    pub text_row: Rgba,
    /// --v2-grey-500
    pub text_secondary: Rgba,
    /// --v2-grey-600
    pub text_muted: Rgba,
    /// --v2-replica-border：白色 10%
    pub hairline: Rgba,
    /// 流式光标与输出中的状态点
    pub accent: Rgba,
    /// 输出完成后的状态点
    pub success: Rgba,
    pub avatar_bg: Rgba,
}

/// 布局尺寸与关键高度，对应 Vulkara 的 v6 workbench 尺寸 token。
#[derive(Clone, Copy)]
pub struct Layout {
    pub sidebar_width: Pixels,
    pub side_panel_width: Pixels,
    pub titlebar_height: Pixels,
    pub conversation_max_width: Pixels,
    pub sidebar_row_height: Pixels,
    pub sidebar_new_chat_height: Pixels,
    pub sidebar_search_height: Pixels,
    pub section_height: Pixels,
    pub composer_height: Pixels,
}

#[derive(Clone, Copy)]
pub struct Theme {
    pub colors: Colors,
    pub layout: Layout,
}

impl Theme {
    pub fn dark() -> Self {
        Self {
            colors: Colors {
                main_bg: rgb(0x191919),
                titlebar_bg: rgb(0x202020),
                sidebar_bg: rgb(0x232323),
                raised_bg: rgb(0x2d2d2d),
                hover_bg: rgb(0x2e2e2e),
                active_bg: rgb(0x383838),
                send_bg: rgb(0x4a4a4a),
                text_base: rgb(0xfafafa),
                text_row: rgb(0xdcdcdc),
                text_secondary: rgb(0xaeaeae),
                text_muted: rgb(0x808080),
                hairline: rgba(0xffffff1a),
                accent: rgb(0x60a5fa),
                success: rgb(0x4ade80),
                avatar_bg: rgb(0x3b82f6),
            },
            layout: Layout {
                sidebar_width: px(280.),
                side_panel_width: px(320.),
                titlebar_height: px(48.),
                conversation_max_width: px(650.),
                sidebar_row_height: px(29.),
                sidebar_new_chat_height: px(31.),
                sidebar_search_height: px(29.),
                section_height: px(25.),
                composer_height: px(88.),
            },
        }
    }
}
