use gpui::{BoxShadow, Pixels, Rgba, WindowAppearance, px, rgb, rgba};

/// Vulkara 配色，取自 packages/ui/src/styles/tokens/theme.css 的语义 token。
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
    /// --v2-replica-hover：列表行悬停
    pub hover_bg: Rgba,
    /// --v2-background-bg-layer-03：工具栏按钮底与按下态
    pub active_bg: Rgba,
    /// --v2-background-bg-layer-04：发送按钮
    pub send_bg: Rgba,
    /// --v2-text-text-base：正文主色
    pub text_base: Rgba,
    /// --v2-replica-text-main：正文与列表主文字（浅色 #242424，深色 #fafafa）
    pub text_main: Rgba,
    /// 正文与列表行的次级色；浅色取 --v2-replica-text-primary (#3a3e3f)，
    /// 深色该 token 回落到 --v2-text-text-base (#fafafa)
    pub text_row: Rgba,
    /// --v2-text-text-muted
    pub text_secondary: Rgba,
    /// --v2-text-text-faint
    pub text_muted: Rgba,
    /// --v2-replica-border
    pub hairline: Rgba,
    /// --v2-state-fg-info：流式光标与输出中的状态点
    pub accent: Rgba,
    /// --v2-state-fg-success：输出完成后的状态点
    pub success: Rgba,
    /// --v2-avatar-bg-blue
    pub avatar_bg: Rgba,
    /// --v2-material-surface-strong：弹出菜单底色（没有合成器模糊，取不透明近似）
    pub menu_bg: Rgba,
    /// --v2-border-border-base：菜单外描边
    pub menu_border: Rgba,
    /// --v2-border-border-muted：菜单分隔线
    pub menu_separator: Rgba,
    /// --v2-overlay-simple-overlay-hover：菜单行悬停
    pub menu_item_hover: Rgba,
    /// --v2-replica-text-secondary：标题栏菜单文字
    pub menu_bar_text: Rgba,
    /// --text-weak：菜单快捷键
    pub text_weak: Rgba,
    /// --color-icon-secondary：标题栏图标
    pub icon_secondary: Rgba,
    /// --color-icon-primary：标题栏图标悬停
    pub icon_primary: Rgba,
    /// --v2-grey-100：纸面按钮底色（浅色与深色都保持 #fafafa）
    pub paper_bg: Rgba,
    /// 纸面按钮悬停色：88% grey-100 混 12% grey-1000 的合成结果
    pub paper_hover_bg: Rgba,
    /// 主按钮底色：浅色 --v2-background-bg-contrast，深色按钮覆盖 --v2-grey-100
    pub contrast_bg: Rgba,
    /// 主按钮悬停底色（--v2-overlay-simple-overlay-contrast-hover 叠加后的合成色）
    pub contrast_hover_bg: Rgba,
    /// 主按钮文字：浅色 --v2-text-text-contrast (#ffffff)，深色 --v2-grey-1100 (#161616)
    pub contrast_fg: Rgba,
    /// --v2-background-bg-accent（--v2-blue-600）
    pub accent_bg: Rgba,
    /// --v2-state-fg-danger
    pub danger: Rgba,
    /// 中性按钮底色：浅色 --v2-grey-100，深色覆盖 --v2-grey-800
    pub neutral_bg: Rgba,
    /// 中性按钮悬停底色：浅色合成 #e0e0e0，深色 --v2-grey-700
    pub neutral_hover_bg: Rgba,
    /// 中性按钮文字：浅色 --v2-grey-1000，深色 --v2-text-text-base
    pub neutral_fg: Rgba,
    /// --v2-overlay-simple-overlay-hover
    pub overlay_hover: Rgba,
    /// --v2-overlay-simple-overlay-pressed
    pub overlay_pressed: Rgba,
    /// --v2-border-border-muted
    pub border_muted: Rgba,
    /// --v2-border-border-base
    pub border_base: Rgba,
    /// --v2-border-border-strong
    pub border_strong: Rgba,
    /// --v2-border-border-focus（--v2-blue-500）
    pub border_focus: Rgba,
    /// --v2-system-accent：复选框选中底色
    pub system_accent: Rgba,
    /// --v2-system-accent-hover
    pub system_accent_hover: Rgba,
    /// --v2-grey-50：强调色上的前景与勾选标记
    pub on_accent: Rgba,
    /// 开关关闭态滑块底色：--v2-grey-200
    pub switch_thumb: Rgba,
    /// 开关开启态滑块底色：--v2-grey-300
    pub switch_thumb_on: Rgba,
    /// 分段控件轨道：浅色 --v2-alpha-light-30，深色 grey-1100 36% 透明
    pub segmented_track: Rgba,
    /// 分段控件选中滑块：浅色 --v2-alpha-light-70，深色 --v2-alpha-light-16
    pub segmented_pill: Rgba,
    /// 分段控件未选中项悬停：浅色 --v2-alpha-light-30，深色 --v2-alpha-light-8
    pub segmented_hover: Rgba,
}

impl Colors {
    pub fn light() -> Self {
        Self {
            main_bg: rgb(0xf9f6f0),
            titlebar_bg: rgb(0xf2ede3),
            sidebar_bg: rgb(0xf4f2ec),
            raised_bg: rgb(0xfffbf5),
            hover_bg: rgba(0x2c22180d),
            active_bg: rgb(0xf3efe6),
            send_bg: rgb(0xe5decf),
            text_base: rgb(0x161616),
            text_main: rgb(0x242424),
            text_row: rgb(0x3a3e3f),
            text_secondary: rgb(0x5c5c5c),
            text_muted: rgb(0x808080),
            hairline: rgba(0x7a5a322e),
            accent: rgb(0x3250df),
            success: rgb(0x198b43),
            avatar_bg: rgb(0x3250df),
            menu_bg: rgb(0xfcf9f3),
            menu_border: rgba(0x0000001a),
            menu_separator: rgba(0x00000014),
            menu_item_hover: rgba(0x0000000a),
            menu_bar_text: rgb(0x858585),
            text_weak: rgb(0x8f8f8f),
            icon_secondary: rgb(0x858b89),
            icon_primary: rgb(0x383c3d),
            paper_bg: rgb(0xfafafa),
            paper_hover_bg: rgb(0xe0e0e0),
            contrast_bg: rgb(0x242424),
            contrast_hover_bg: rgb(0x3f3f3f),
            contrast_fg: rgb(0xffffff),
            accent_bg: rgb(0x3b5cf6),
            danger: rgb(0xb82d35),
            neutral_bg: rgb(0xfafafa),
            neutral_hover_bg: rgb(0xe0e0e0),
            neutral_fg: rgb(0x242424),
            overlay_hover: rgba(0x0000000a),
            overlay_pressed: rgba(0x00000014),
            border_muted: rgba(0x00000014),
            border_base: rgba(0x0000001a),
            border_strong: rgba(0x00000033),
            border_focus: rgb(0x7698fd),
            system_accent: rgb(0x007aff),
            system_accent_hover: rgb(0x0063d1),
            on_accent: rgb(0xffffff),
            switch_thumb: rgb(0xf2f2f2),
            switch_thumb_on: rgb(0xeeeeee),
            segmented_track: rgba(0xffffff4d),
            segmented_pill: rgba(0xffffffb2),
            segmented_hover: rgba(0xffffff4d),
        }
    }

    pub fn dark() -> Self {
        Self {
            main_bg: rgb(0x191919),
            titlebar_bg: rgb(0x202020),
            sidebar_bg: rgb(0x232323),
            raised_bg: rgb(0x2d2d2d),
            hover_bg: rgba(0xfff4eb14),
            active_bg: rgb(0x383838),
            send_bg: rgb(0x4a4a4a),
            text_base: rgb(0xfafafa),
            text_main: rgb(0xfafafa),
            text_row: rgb(0xfafafa),
            text_secondary: rgb(0xaeaeae),
            text_muted: rgb(0x808080),
            hairline: rgba(0xfff4eb1a),
            accent: rgb(0x7698fd),
            success: rgb(0x6bd586),
            avatar_bg: rgb(0x263fa9),
            menu_bg: rgb(0x272727),
            menu_border: rgba(0xffffff1a),
            menu_separator: rgba(0xffffff14),
            menu_item_hover: rgba(0xffffff0f),
            menu_bar_text: rgb(0xaeaeae),
            text_weak: rgb(0x707070),
            icon_secondary: rgb(0x808080),
            icon_primary: rgb(0xdbdbdb),
            paper_bg: rgb(0xfafafa),
            paper_hover_bg: rgb(0xe0e0e0),
            contrast_bg: rgb(0xfafafa),
            contrast_hover_bg: rgb(0xbebebe),
            contrast_fg: rgb(0x161616),
            accent_bg: rgb(0x3b5cf6),
            danger: rgb(0xf17471),
            neutral_bg: rgb(0x3a3a3a),
            neutral_hover_bg: rgb(0x5c5c5c),
            neutral_fg: rgb(0xfafafa),
            overlay_hover: rgba(0xffffff0f),
            overlay_pressed: rgba(0xffffff1a),
            border_muted: rgba(0xffffff14),
            border_base: rgba(0xffffff1a),
            border_strong: rgba(0xffffff33),
            border_focus: rgb(0x7698fd),
            system_accent: rgb(0x0a84ff),
            system_accent_hover: rgb(0x409cff),
            on_accent: rgb(0xffffff),
            switch_thumb: rgb(0xf2f2f2),
            switch_thumb_on: rgb(0xeeeeee),
            segmented_track: rgba(0x1616165c),
            segmented_pill: rgba(0xffffff29),
            segmented_hover: rgba(0xffffff14),
        }
    }
}

/// 布局尺寸与关键高度，对应 Vulkara 的 v6 workbench 尺寸 token。
#[derive(Clone, Copy)]
pub struct Layout {
    /// replica.css：导航侧边栏宽度
    pub sidebar_width: Pixels,
    /// replica.css：右侧面板宽度
    pub side_panel_width: Pixels,
    /// replica.css：顶部标题栏高度
    pub titlebar_height: Pixels,
    /// replica.css：对话正文最大宽度
    pub conversation_max_width: Pixels,
    /// replica.css：侧边栏列表行高度
    pub sidebar_row_height: Pixels,
    /// replica.css：侧边栏新建对话行高度
    pub sidebar_new_chat_height: Pixels,
    /// replica.css：侧边栏搜索框高度
    pub sidebar_search_height: Pixels,
    /// replica.css：分组标题高度
    pub section_height: Pixels,
    /// replica.css：输入区高度
    pub composer_height: Pixels,
    /// index.css .desktop-app-menu-bar：菜单最小宽度
    pub menu_min_width: Pixels,
    /// index.css .desktop-app-menu-bar：菜单最大宽度（CSS 另含 calc(100vw - 24px) 约束）
    pub menu_max_width: Pixels,
    /// index.css .desktop-app-menu-bar：菜单内边距
    pub menu_padding: Pixels,
    /// menu.css：菜单项高度
    pub menu_item_height: Pixels,
    /// menu.css：菜单项圆角（--radius-md: 8px）
    pub menu_item_radius: Pixels,
    /// menu.css：菜单项左右内边距
    pub menu_item_padding: Pixels,
    /// menu.css：菜单面板圆角（--radius-popover: 12px）
    pub menu_radius: Pixels,
    /// docs/client-architecture.md §3.6：菜单触发按钮高度
    pub menu_trigger_height: Pixels,
}

impl Default for Layout {
    fn default() -> Self {
        Self {
            sidebar_width: px(280.),
            side_panel_width: px(320.),
            titlebar_height: px(48.),
            conversation_max_width: px(650.),
            sidebar_row_height: px(29.),
            sidebar_new_chat_height: px(31.),
            sidebar_search_height: px(29.),
            section_height: px(25.),
            composer_height: px(88.),
            menu_min_width: px(180.),
            menu_max_width: px(360.),
            menu_padding: px(4.),
            menu_item_height: px(30.),
            menu_item_radius: px(8.),
            menu_item_padding: px(8.),
            menu_radius: px(12.),
            menu_trigger_height: px(28.),
        }
    }
}

#[derive(Clone, Copy)]
pub struct Theme {
    pub colors: Colors,
    pub layout: Layout,
    pub is_dark: bool,
}

impl Theme {
    pub fn light() -> Self {
        Self {
            colors: Colors::light(),
            layout: Layout::default(),
            is_dark: false,
        }
    }

    pub fn dark() -> Self {
        Self {
            colors: Colors::dark(),
            layout: Layout::default(),
            is_dark: true,
        }
    }

    pub fn from_appearance(appearance: WindowAppearance) -> Self {
        match appearance {
            WindowAppearance::Light | WindowAppearance::VibrantLight => Self::light(),
            WindowAppearance::Dark | WindowAppearance::VibrantDark => Self::dark(),
        }
    }

    /// --v2-elevation-floating：与 theme.css 的 4 层阴影逐层一致。
    /// 浅色第 3 层用 0.5px 扩散描边，第 4 层为全透明占位；
    /// 深色第 3 层为白色 0.5px 描边，第 4 层为顶部 -0.5px 高光。
    pub fn menu_shadow(&self) -> Vec<BoxShadow> {
        if self.is_dark {
            vec![
                BoxShadow::new(px(0.), px(8.), rgba(0x0000004d).into())
                    .blur_radius(px(16.)),
                BoxShadow::new(px(0.), px(4.), rgba(0x0000004d).into())
                    .blur_radius(px(8.)),
                BoxShadow::new(px(0.), px(0.), rgba(0xffffff29).into())
                    .spread_radius(px(0.5)),
                BoxShadow::new(px(0.), px(-0.5), rgba(0xffffff0f).into()),
            ]
        } else {
            vec![
                BoxShadow::new(px(0.), px(8.), rgba(0x0000000a).into())
                    .blur_radius(px(16.)),
                BoxShadow::new(px(0.), px(4.), rgba(0x00000014).into())
                    .blur_radius(px(8.)),
                BoxShadow::new(px(0.), px(0.), rgba(0x0000001f).into())
                    .spread_radius(px(0.5)),
                BoxShadow::new(px(0.), px(0.), rgba(0x00000000).into()),
            ]
        }
    }

    /// --v2-elevation-input：输入框的 3 层阴影，逐层对应 theme.css。
    pub fn input_shadow(&self) -> Vec<BoxShadow> {
        if self.is_dark {
            vec![
                BoxShadow::new(px(0.), px(1.), rgba(0x00000000).into())
                    .blur_radius(px(2.)),
                BoxShadow::new(px(0.), px(0.), rgba(0xffffff29).into())
                    .spread_radius(px(0.5)),
                BoxShadow::new(px(0.), px(-0.5), rgba(0xffffff0f).into()),
            ]
        } else {
            vec![
                BoxShadow::new(px(0.), px(1.), rgba(0x0000001a).into())
                    .blur_radius(px(1.5)),
                BoxShadow::new(px(0.), px(0.), rgba(0x00000024).into())
                    .spread_radius(px(0.5)),
                BoxShadow::new(px(0.), px(0.), rgba(0x00000000).into()),
            ]
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_rgba(actual: Rgba, expected: Rgba) {
        let bytes = |c: Rgba| {
            [
                (c.r * 255.).round() as u8,
                (c.g * 255.).round() as u8,
                (c.b * 255.).round() as u8,
                (c.a * 255.).round() as u8,
            ]
        };
        assert_eq!(bytes(actual), bytes(expected));
    }

    fn assert_alpha(shadow: &BoxShadow, byte: u8) {
        let expected = byte as f32 / 255.;
        assert!(
            (shadow.color.a - expected).abs() < 1e-6,
            "alpha {} != {}",
            shadow.color.a,
            expected
        );
    }

    fn assert_offset(shadow: &BoxShadow, x: f32, y: f32) {
        assert_eq!(shadow.offset.x, px(x));
        assert_eq!(shadow.offset.y, px(y));
    }

    #[test]
    fn light_tokens_match_theme_css() {
        let c = Colors::light();
        assert_rgba(c.main_bg, rgb(0xf9f6f0));
        assert_rgba(c.text_main, rgb(0x242424));
        assert_rgba(c.text_row, rgb(0x3a3e3f));
        assert_rgba(c.text_base, rgb(0x161616));
        assert_rgba(c.hover_bg, rgba(0x2c22180d));
        assert_rgba(c.hairline, rgba(0x7a5a322e));
        assert_rgba(c.accent, rgb(0x3250df));
        assert_rgba(c.danger, rgb(0xb82d35));
        assert_rgba(c.contrast_bg, rgb(0x242424));
        assert_rgba(c.contrast_hover_bg, rgb(0x3f3f3f));
        assert_rgba(c.contrast_fg, rgb(0xffffff));
        assert_rgba(c.accent_bg, rgb(0x3b5cf6));
        assert_rgba(c.neutral_bg, rgb(0xfafafa));
        assert_rgba(c.neutral_hover_bg, rgb(0xe0e0e0));
        assert_rgba(c.overlay_hover, rgba(0x0000000a));
        assert_rgba(c.border_muted, rgba(0x00000014));
        assert_rgba(c.border_base, rgba(0x0000001a));
        assert_rgba(c.border_strong, rgba(0x00000033));
        assert_rgba(c.border_focus, rgb(0x7698fd));
        assert_rgba(c.system_accent, rgb(0x007aff));
        assert_rgba(c.system_accent_hover, rgb(0x0063d1));
        assert_rgba(c.segmented_track, rgba(0xffffff4d));
        assert_rgba(c.segmented_pill, rgba(0xffffffb2));
    }

    #[test]
    fn dark_tokens_match_theme_css() {
        let c = Colors::dark();
        assert_rgba(c.main_bg, rgb(0x191919));
        assert_rgba(c.text_main, rgb(0xfafafa));
        // 深色 --v2-replica-text-primary 回落到 --v2-text-text-base
        assert_rgba(c.text_row, rgb(0xfafafa));
        assert_rgba(c.text_base, rgb(0xfafafa));
        assert_rgba(c.hover_bg, rgba(0xfff4eb14));
        assert_rgba(c.hairline, rgba(0xfff4eb1a));
        assert_rgba(c.accent, rgb(0x7698fd));
        assert_rgba(c.danger, rgb(0xf17471));
        assert_rgba(c.contrast_bg, rgb(0xfafafa));
        assert_rgba(c.contrast_hover_bg, rgb(0xbebebe));
        assert_rgba(c.contrast_fg, rgb(0x161616));
        assert_rgba(c.neutral_bg, rgb(0x3a3a3a));
        assert_rgba(c.neutral_hover_bg, rgb(0x5c5c5c));
        assert_rgba(c.neutral_fg, rgb(0xfafafa));
        assert_rgba(c.overlay_hover, rgba(0xffffff0f));
        assert_rgba(c.overlay_pressed, rgba(0xffffff1a));
        assert_rgba(c.border_muted, rgba(0xffffff14));
        assert_rgba(c.border_base, rgba(0xffffff1a));
        assert_rgba(c.border_strong, rgba(0xffffff33));
        assert_rgba(c.system_accent, rgb(0x0a84ff));
        assert_rgba(c.system_accent_hover, rgb(0x409cff));
        assert_rgba(c.segmented_track, rgba(0x1616165c));
        assert_rgba(c.segmented_pill, rgba(0xffffff29));
    }

    #[test]
    fn menu_shadow_light_matches_elevation_floating() {
        let shadows = Theme::light().menu_shadow();
        assert_eq!(shadows.len(), 4);

        assert_offset(&shadows[0], 0., 8.);
        assert_eq!(shadows[0].blur_radius, px(16.));
        assert_eq!(shadows[0].spread_radius, px(0.));
        assert_alpha(&shadows[0], 0x0a);
        assert_eq!(shadows[0].color.l, 0.);

        assert_offset(&shadows[1], 0., 4.);
        assert_eq!(shadows[1].blur_radius, px(8.));
        assert_alpha(&shadows[1], 0x14);

        assert_offset(&shadows[2], 0., 0.);
        assert_eq!(shadows[2].blur_radius, px(0.));
        assert_eq!(shadows[2].spread_radius, px(0.5));
        assert_alpha(&shadows[2], 0x1f);

        assert_offset(&shadows[3], 0., 0.);
        assert_eq!(shadows[3].blur_radius, px(0.));
        assert_eq!(shadows[3].spread_radius, px(0.));
        assert_eq!(shadows[3].color.a, 0.);
        assert!(!shadows.iter().any(|s| s.inset));
    }

    #[test]
    fn menu_shadow_dark_matches_elevation_floating() {
        let shadows = Theme::dark().menu_shadow();
        assert_eq!(shadows.len(), 4);

        assert_offset(&shadows[0], 0., 8.);
        assert_eq!(shadows[0].blur_radius, px(16.));
        assert_alpha(&shadows[0], 0x4d);

        assert_offset(&shadows[1], 0., 4.);
        assert_eq!(shadows[1].blur_radius, px(8.));
        assert_alpha(&shadows[1], 0x4d);

        assert_offset(&shadows[2], 0., 0.);
        assert_eq!(shadows[2].spread_radius, px(0.5));
        assert_alpha(&shadows[2], 0x29);
        assert_eq!(shadows[2].color.l, 1.);

        assert_offset(&shadows[3], 0., -0.5);
        assert_eq!(shadows[3].blur_radius, px(0.));
        assert_eq!(shadows[3].spread_radius, px(0.));
        assert_alpha(&shadows[3], 0x0f);
        assert_eq!(shadows[3].color.l, 1.);
    }

    #[test]
    fn input_shadow_matches_elevation_input() {
        let light = Theme::light().input_shadow();
        assert_eq!(light.len(), 3);
        assert_offset(&light[0], 0., 1.);
        assert_eq!(light[0].blur_radius, px(1.5));
        assert_alpha(&light[0], 0x1a);
        assert_eq!(light[1].spread_radius, px(0.5));
        assert_alpha(&light[1], 0x24);
        assert_eq!(light[2].color.a, 0.);

        let dark = Theme::dark().input_shadow();
        assert_eq!(dark.len(), 3);
        assert_offset(&dark[0], 0., 1.);
        assert_eq!(dark[0].blur_radius, px(2.));
        assert_eq!(dark[0].color.a, 0.);
        assert_eq!(dark[1].spread_radius, px(0.5));
        assert_alpha(&dark[1], 0x29);
        assert_eq!(dark[1].color.l, 1.);
        assert_offset(&dark[2], 0., -0.5);
        assert_alpha(&dark[2], 0x0f);
        assert_eq!(dark[2].color.l, 1.);
    }

    #[test]
    fn layout_matches_workbench_sizes() {
        let layout = Layout::default();
        assert_eq!(layout.sidebar_width, px(280.));
        assert_eq!(layout.side_panel_width, px(320.));
        assert_eq!(layout.titlebar_height, px(48.));
        assert_eq!(layout.conversation_max_width, px(650.));
        assert_eq!(layout.sidebar_row_height, px(29.));
        assert_eq!(layout.sidebar_new_chat_height, px(31.));
        assert_eq!(layout.sidebar_search_height, px(29.));
        assert_eq!(layout.section_height, px(25.));
        assert_eq!(layout.composer_height, px(88.));
        assert_eq!(layout.menu_min_width, px(180.));
        assert_eq!(layout.menu_max_width, px(360.));
        assert_eq!(layout.menu_padding, px(4.));
        assert_eq!(layout.menu_item_height, px(30.));
        assert_eq!(layout.menu_item_radius, px(8.));
        assert_eq!(layout.menu_item_padding, px(8.));
        assert_eq!(layout.menu_radius, px(12.));
        assert_eq!(layout.menu_trigger_height, px(28.));
    }

    #[test]
    fn appearance_selects_palette() {
        let dark = Theme::from_appearance(WindowAppearance::Dark);
        let light = Theme::from_appearance(WindowAppearance::Light);
        assert!(dark.is_dark);
        assert!(!light.is_dark);
        assert_rgba(dark.colors.text_main, rgb(0xfafafa));
        assert_rgba(light.colors.text_main, rgb(0x242424));
    }
}
