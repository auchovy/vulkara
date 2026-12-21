//! 收件箱屏幕：左侧按状态分组的列表，右侧显示选中事项的事实与可执行操作。
//! 对应 Electron `packages/app/src/inbox/{route,detail}.tsx`。

use gpui::{
    App, ClickEvent, Context, Div, Entity, FontWeight, Render, Stateful, Subscription, Window, div,
    prelude::*, px,
};

use ui::theme::Theme;

use crate::navigation::{Navigation, Route};

use super::model::{
    INBOX_FILTERS, InboxAction, InboxDecision, InboxFilter, InboxItem, InboxKind, InboxState,
    InboxStatus, SourceKind, done_items, filter_items, pending_items,
};

/// 收件箱屏幕实体。主 agent 在路由分发处用 [`Screen::new`] 创建并按需渲染。
pub struct Screen {
    navigation: Entity<Navigation>,
    _navigation_sub: Subscription,
    pub state: InboxState,
    /// 当前展开或选中的事项键。
    pub selected: Option<String>,
    pub filter: InboxFilter,
    pub query: String,
    pub done_collapsed: bool,
    pub loading: bool,
}

impl Screen {
    pub fn new(cx: &mut Context<Self>, navigation: Entity<Navigation>) -> Self {
        let subscription = cx.observe(&navigation, |_, _, cx| cx.notify());
        Self {
            navigation,
            _navigation_sub: subscription,
            state: InboxState::new(),
            selected: None,
            filter: InboxFilter::All,
            query: String::new(),
            done_collapsed: false,
            loading: false,
        }
    }

    /// 服务端轮询结果到达后替换实时条目。
    pub fn set_items(&mut self, items: Vec<InboxItem>, cx: &mut Context<Self>) {
        self.state.set_live(items);
        cx.notify();
    }

    pub fn set_loading(&mut self, loading: bool, cx: &mut Context<Self>) {
        self.loading = loading;
        cx.notify();
    }

    /// 选中一项并标记已读。
    fn toggle(&mut self, item: &InboxItem) {
        if self.selected.as_deref() == Some(item.key.as_str()) {
            self.selected = None;
            return;
        }
        self.selected = Some(item.key.clone());
        self.state.mark_seen(item);
    }

    fn resolve(&mut self, item: &InboxItem, decision: InboxDecision) {
        self.state.resolve(item, decision, vec![], now_millis());
    }

    /// 跟随来源打开对应页面；插件消息由插件自己的内容页处理。
    fn follow(&mut self, item: &InboxItem, cx: &mut Context<Self>) {
        let route = match &item.source.kind {
            SourceKind::Session => match &item.action {
                InboxAction::Permission { session_id, .. }
                | InboxAction::Form { session_id, .. }
                | InboxAction::OpenSession { session_id } => {
                    let server = item
                        .key
                        .split('\0')
                        .next()
                        .unwrap_or_default()
                        .to_string();
                    Some(Route::Session {
                        server,
                        session_id: session_id.clone(),
                    })
                }
                _ => None,
            },
            SourceKind::Schedule => Some(Route::Scheduled),
            SourceKind::Knowledge => Some(Route::Knowledge),
            SourceKind::Plugin => None,
        };
        if let Some(route) = route {
            self.navigation
                .update(cx, |navigation, cx| navigation.navigate(route, cx));
        }
        cx.notify();
    }

    fn render_list(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let items = self.state.items();
        let visible = match self.filter {
            InboxFilter::All => {
                let pending = pending_items(&items, &self.query);
                let done = done_items(&items, &self.query);
                let mut rows = Vec::new();
                if !pending.is_empty() {
                    rows.push(self.group_header(theme, "待处理", pending.len(), None));
                    rows.extend(pending.iter().map(|item| self.item_row(theme, item, cx)));
                }
                if !done.is_empty() {
                    let on_toggle = cx.listener(|this, _: &ClickEvent, _window, cx| {
                        this.done_collapsed = !this.done_collapsed;
                        cx.notify();
                    });
                    rows.push(self.group_header(
                        theme,
                        "已完成",
                        done.len(),
                        Some(Box::new(on_toggle)),
                    ));
                    if !self.done_collapsed {
                        rows.extend(done.iter().map(|item| self.item_row(theme, item, cx)));
                    }
                }
                rows
            }
            filter => filter_items(&items, filter, &self.query)
                .iter()
                .map(|item| self.item_row(theme, item, cx))
                .collect::<Vec<_>>(),
        };

        let mut list = div()
            .w(px(380.))
            .flex_shrink_0()
            .h_full()
            .min_h(px(0.))
            .flex()
            .flex_col()
            .border_r_1()
            .border_color(theme.colors.hairline);

        list = list.child(
            div()
                .flex_shrink_0()
                .flex()
                .flex_col()
                .gap_2()
                .p_4()
                .border_b_1()
                .border_color(theme.colors.hairline)
                .child(self.filter_row(theme, cx))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .h(px(30.))
                        .px_3()
                        .rounded_md()
                        .bg(theme.colors.raised_bg)
                        .border_1()
                        .border_color(theme.colors.hairline)
                        .text_size(px(12.))
                        .text_color(theme.colors.text_muted)
                        .child(if self.query.is_empty() {
                            "搜索收件箱".to_string()
                        } else {
                            format!("搜索：{}", self.query)
                        }),
                ),
        );

        if visible.is_empty() {
            let (title, hint) = if items.is_empty() {
                if self.loading {
                    ("正在加载收件箱…", "连接服务端后显示待处理事项。")
                } else {
                    (
                        "暂时没有需要处理的事项",
                        "定时任务的产出、失败和权限请求会出现在这里。",
                    )
                }
            } else {
                ("没有匹配的事项", "换个筛选或搜索词，查看其他事项。")
            };
            list = list.child(div().p_6().child(empty_state(theme, title, hint)));
            if items.is_empty() && !self.loading {
                let on_open = cx.listener(|this, _: &ClickEvent, _window, cx| {
                    this.navigation
                        .update(cx, |navigation, cx| navigation.navigate(Route::Scheduled, cx));
                    cx.notify();
                });
                list = list.child(
                    div()
                        .px_6()
                        .child(button(theme, "inbox-empty-scheduled", "打开定时任务", true, on_open)),
                );
            }
            return list;
        }

        list.child(
            div()
                .id("inbox-list-scroll")
                .flex_1()
                .min_h(px(0.))
                .overflow_y_scroll()
                .flex()
                .flex_col()
                .gap_1()
                .p_3()
                .children(visible),
        )
    }

    fn filter_row(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let current = self.filter;
        let chips = INBOX_FILTERS.into_iter().map(|filter| {
            let selected = filter == current;
            let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                this.filter = filter;
                cx.notify();
            });
            div()
                .id(format!("inbox-filter-{}", filter.label()))
                .h(px(24.))
                .px_2()
                .flex()
                .items_center()
                .rounded_md()
                .text_size(px(12.))
                .cursor_pointer()
                .when(selected, |el| {
                    el.bg(theme.colors.active_bg)
                        .text_color(theme.colors.text_base)
                })
                .when(!selected, |el| {
                    el.text_color(theme.colors.text_secondary)
                        .hover(|style| style.bg(theme.colors.hover_bg))
                })
                .on_click(on_click)
                .child(filter.label())
        });
        div().flex().items_center().gap_1().children(chips)
    }

    fn group_header(
        &self,
        theme: &Theme,
        title: &str,
        count: usize,
        on_toggle: Option<Box<dyn Fn(&ClickEvent, &mut Window, &mut App) + 'static>>,
    ) -> Stateful<Div> {
        let header = div()
            .id(format!("inbox-group-{title}"))
            .flex()
            .items_center()
            .gap_2()
            .px_2()
            .pt_2()
            .pb_1()
            .child(
                div()
                    .text_size(px(12.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(theme.colors.text_secondary)
                    .child(title.to_string()),
            )
            .child(
                div()
                    .text_size(px(11.))
                    .text_color(theme.colors.text_muted)
                    .child(format!("{count}")),
            );
        if let Some(on_toggle) = on_toggle {
            header.cursor_pointer().on_click(on_toggle)
        } else {
            header
        }
    }

    fn item_row(&self, theme: &Theme, item: &InboxItem, cx: &mut Context<Self>) -> Stateful<Div> {
        let selected = self.selected.as_deref() == Some(item.key.as_str());
        let key = item.key.clone();
        let on_click = cx.listener(move |this, _: &ClickEvent, _window, cx| {
            let target = this
                .state
                .items()
                .into_iter()
                .find(|candidate| candidate.key == key);
            if let Some(item) = target {
                this.toggle(&item);
            }
            cx.notify();
        });
        let tone = match item.status {
            InboxStatus::Done => theme.colors.success,
            InboxStatus::Failed => theme.colors.accent,
            InboxStatus::Pending => theme.colors.text_secondary,
        };
        let unread = self.state.unread(item);
        let now = now_millis();

        div()
            .id(format!("inbox-item-{}", item.key))
            .flex()
            .flex_col()
            .gap_1()
            .p_3()
            .rounded_lg()
            .border_1()
            .border_color(if selected {
                theme.colors.accent
            } else {
                theme.colors.hairline
            })
            .when(selected, |el| el.bg(theme.colors.active_bg))
            .when(!selected, |el| el.bg(theme.colors.raised_bg))
            .cursor_pointer()
            .hover(|style| style.bg(theme.colors.hover_bg))
            .on_click(on_click)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        div()
                            .flex_shrink_0()
                            .text_size(px(11.))
                            .text_color(tone)
                            .child(item.kind.label()),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w(px(0.))
                            .truncate()
                            .text_size(px(13.))
                            .font_weight(FontWeight::MEDIUM)
                            .child(item.title.clone()),
                    )
                    .when(unread, |el| {
                        el.child(
                            div()
                                .size(px(6.))
                                .rounded_full()
                                .bg(theme.colors.accent),
                        )
                    }),
            )
            .child(
                div()
                    .text_size(px(12.))
                    .text_color(theme.colors.text_secondary)
                    .child(item.summary.clone()),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        div()
                            .flex_1()
                            .min_w(px(0.))
                            .truncate()
                            .text_size(px(11.))
                            .text_color(theme.colors.text_muted)
                            .child(
                                item.source
                                    .name
                                    .clone()
                                    .unwrap_or_else(|| item.source.id.clone()),
                            ),
                    )
                    .child(
                        div()
                            .flex_shrink_0()
                            .text_size(px(11.))
                            .text_color(theme.colors.text_muted)
                            .child(relative_time(item.created_at, now)),
                    )
                    .child(
                        div()
                            .flex_shrink_0()
                            .text_size(px(11.))
                            .text_color(tone)
                            .child(item.status.label()),
                    ),
            )
    }

    fn render_detail(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let pane = div()
            .flex_1()
            .min_w(px(0.))
            .min_h(px(0.))
            .h_full()
            .flex()
            .flex_col();

        let Some(item) = self
            .selected
            .as_deref()
            .and_then(|key| self.state.items().into_iter().find(|item| item.key == key))
        else {
            return pane.child(
                div()
                    .flex_1()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(empty_state(
                        theme,
                        "选择一项",
                        "从左侧列表选择一项，这里显示它的事实与可执行的操作。",
                    )),
            );
        };

        let now = now_millis();
        let decided = item.status != InboxStatus::Pending;
        let mut body = div()
            .id("inbox-detail-scroll")
            .flex_1()
            .min_h(px(0.))
            .overflow_y_scroll()
            .p_6()
            .flex()
            .flex_col()
            .gap_4()
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .child(
                                div()
                                    .text_size(px(11.))
                                    .text_color(theme.colors.text_muted)
                                    .child(item_kind_label(&item)),
                            )
                            .child(
                                div()
                                    .text_size(px(11.))
                                    .text_color(theme.colors.text_muted)
                                    .child(item.status.label()),
                            ),
                    )
                    .child(
                        div()
                            .text_size(px(18.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(item.title.clone()),
                    )
                    .child(
                        div()
                            .text_size(px(13.))
                            .line_height(px(22.))
                            .text_color(theme.colors.text_secondary)
                            .child(item.summary.clone()),
                    ),
            );

        body = body.child(
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(fact_row(
                    theme,
                    "来源",
                    item.source
                        .name
                        .clone()
                        .unwrap_or_else(|| item.source.id.clone()),
                ))
                .child(fact_row(theme, "收到时间", format_time(item.created_at))),
        );

        if let Some(resolution) = &item.resolution {
            let mut card = div()
                .flex()
                .flex_col()
                .gap_2()
                .p_3()
                .rounded_md()
                .bg(theme.colors.raised_bg)
                .border_1()
                .border_color(theme.colors.hairline)
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            div()
                                .text_size(px(12.))
                                .text_color(theme.colors.text_base)
                                .child(resolution.decision.label()),
                        )
                        .child(div().flex_1())
                        .child(
                            div()
                                .text_size(px(11.))
                                .text_color(theme.colors.text_muted)
                                .child(relative_time(resolution.at, now)),
                        ),
                );
            for answer in &resolution.answers {
                card = card.child(fact_row(theme, &answer.label, answer.value.clone()));
            }
            body = body.child(card);
        } else if item.status == InboxStatus::Done {
            body = body.child(
                div()
                    .text_size(px(12.))
                    .text_color(theme.colors.text_muted)
                    .child("已处理"),
            );
        }

        if !decided {
            body = body.child(self.action_row(theme, &item, cx));
        }

        if self.state.history(&item) {
            let target = item.clone();
            let on_delete = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                this.state.remove(&target);
                if this.selected.as_deref() == Some(target.key.as_str()) {
                    this.selected = None;
                }
                cx.notify();
            });
            body = body.child(
                div()
                    .flex()
                    .items_center()
                    .child(button(theme, "inbox-delete", "从历史中删除", false, on_delete)),
            );
        }

        pane.child(body)
    }

    fn action_row(&self, theme: &Theme, item: &InboxItem, cx: &mut Context<Self>) -> Div {
        let open_item = item.clone();
        let on_open = cx.listener(move |this, _: &ClickEvent, _window, cx| {
            this.follow(&open_item, cx);
        });
        let seen_item = item.clone();
        let on_seen = cx.listener(move |this, _: &ClickEvent, _window, cx| {
            this.state.mark_seen(&seen_item);
            cx.notify();
        });
        let mut row = div().flex().flex_wrap().items_center().gap_2();

        match item.kind {
            InboxKind::Approval => {
                let reject_item = item.clone();
                let on_reject = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    this.resolve(&reject_item, InboxDecision::Reject);
                    cx.notify();
                });
                let always_item = item.clone();
                let on_always = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    this.resolve(&always_item, InboxDecision::Always);
                    cx.notify();
                });
                let once_item = item.clone();
                let on_once = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    this.resolve(&once_item, InboxDecision::Once);
                    cx.notify();
                });
                row = row
                    .child(button(theme, "inbox-open", "打开", false, on_open))
                    .child(button(theme, "inbox-reject", "拒绝", false, on_reject))
                    .child(button(theme, "inbox-always", "始终允许", false, on_always))
                    .child(button(theme, "inbox-approve", "批准本次", true, on_once));
            }
            InboxKind::Question => {
                row = row
                    .child(button(theme, "inbox-later", "稍后处理", false, on_seen))
                    .child(button(theme, "inbox-open", "打开", false, on_open));
            }
            InboxKind::Failure | InboxKind::Output => {
                let dismiss_item = item.clone();
                let on_dismiss = cx.listener(move |this, _: &ClickEvent, _window, cx| {
                    this.resolve(&dismiss_item, InboxDecision::Dismissed);
                    cx.notify();
                });
                row = row
                    .child(button(theme, "inbox-dismiss", "忽略", false, on_dismiss))
                    .child(button(theme, "inbox-open", "打开", true, on_open));
            }
            InboxKind::Result => {
                row = row
                    .child(button(theme, "inbox-mark-read", "标记已读", false, on_seen))
                    .child(button(theme, "inbox-open", "打开", true, on_open));
            }
        }
        row
    }
}

impl Render for Screen {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let items = self.state.items();
        let pending_count = items
            .iter()
            .filter(|item| item.status != InboxStatus::Done)
            .count();
        let unread = self.state.unread_count(&items);

        let mark_all = cx.listener(|this, _: &ClickEvent, _window, cx| {
            let items = this.state.items();
            this.state.mark_all_seen(&items);
            cx.notify();
        });

        let mut header = div()
            .flex_shrink_0()
            .h(theme.layout.titlebar_height)
            .px_5()
            .flex()
            .items_center()
            .gap_3()
            .border_b_1()
            .border_color(theme.colors.hairline)
            .bg(theme.colors.titlebar_bg)
            .child(
                div()
                    .text_size(px(15.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("收件箱"),
            );
        if pending_count > 0 {
            header = header.child(
                div()
                    .text_size(px(12.))
                    .text_color(theme.colors.text_muted)
                    .child(format!("{pending_count} 项待处理")),
            );
        }
        header = header
            .child(div().flex_1())
            .child(button(
                &theme,
                "inbox-mark-all",
                "全部标记已读",
                false,
                mark_all,
            ))
            .child(
                div()
                    .text_size(px(12.))
                    .text_color(theme.colors.text_muted)
                    .child(format!("{unread} 项未读")),
            );

        let list = self.render_list(&theme, cx);
        let detail = self.render_detail(&theme, cx);

        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(theme.colors.main_bg)
            .text_color(theme.colors.text_base)
            .child(header)
            .child(
                div()
                    .flex_1()
                    .min_h(px(0.))
                    .flex()
                    .flex_row()
                    .child(list)
                    .child(detail),
            )
    }
}

fn button(
    theme: &Theme,
    id: &'static str,
    label: &'static str,
    primary: bool,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> Stateful<Div> {
    div()
        .id(id)
        .h(px(28.))
        .px_3()
        .flex()
        .items_center()
        .justify_center()
        .rounded_md()
        .border_1()
        .border_color(theme.colors.hairline)
        .text_size(px(12.))
        .cursor_pointer()
        .when(primary, |el| {
            el.bg(theme.colors.send_bg)
                .text_color(theme.colors.text_base)
                .hover(|style| style.bg(theme.colors.active_bg))
        })
        .when(!primary, |el| {
            el.bg(theme.colors.raised_bg)
                .text_color(theme.colors.text_base)
                .hover(|style| style.bg(theme.colors.hover_bg))
        })
        .on_click(on_click)
        .child(label)
}

fn empty_state(theme: &Theme, title: &str, hint: &str) -> Div {
    div()
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .gap_2()
        .py_10()
        .flex_grow_1()
        .child(
            div()
                .size(px(40.))
                .rounded_lg()
                .flex()
                .items_center()
                .justify_center()
                .bg(theme.colors.raised_bg)
                .text_size(px(16.))
                .text_color(theme.colors.text_muted)
                .child("✉"),
        )
        .child(
            div()
                .text_size(px(13.))
                .font_weight(FontWeight::MEDIUM)
                .child(title.to_string()),
        )
        .child(
            div()
                .max_w(px(320.))
                .text_size(px(12.))
                .text_color(theme.colors.text_muted)
                .child(hint.to_string()),
        )
}

fn fact_row(theme: &Theme, label: &str, value: String) -> Div {
    div()
        .flex()
        .gap_2()
        .child(
            div()
                .w(px(96.))
                .flex_shrink_0()
                .text_size(px(13.))
                .text_color(theme.colors.text_muted)
                .child(label.to_string()),
        )
        .child(
            div()
                .min_w(px(0.))
                .truncate()
                .text_size(px(13.))
                .text_color(theme.colors.text_base)
                .child(value),
        )
}

fn item_kind_label(item: &InboxItem) -> &'static str {
    if item.source.kind == SourceKind::Plugin {
        "插件"
    } else {
        item.kind.label()
    }
}

/// 相对时间：一周内保持口语描述，更早显示日期时间。
fn relative_time(at: i64, now: i64) -> String {
    let delta = (now - at).max(0);
    if at <= 0 {
        return "从未".to_string();
    }
    if delta < 60_000 {
        return "刚刚".to_string();
    }
    if delta < 3_600_000 {
        return format!("{} 分钟前", delta / 60_000);
    }
    if delta < 86_400_000 {
        return format!("{} 小时前", delta / 3_600_000);
    }
    if delta < 7 * 86_400_000 {
        return format!("{} 天前", delta / 86_400_000);
    }
    format_time(at)
}

/// 本地日期时间（`M月D日 HH:mm`）。
fn format_time(at: i64) -> String {
    if at <= 0 {
        return "—".to_string();
    }
    let days = at.div_euclid(86_400_000);
    let millis_in_day = at.rem_euclid(86_400_000);
    let (_, month, day) = civil_from_days(days);
    let minutes = millis_in_day / 60_000;
    let hour = minutes / 60;
    let minute = minutes % 60;
    format!("{month}月{day}日 {hour:02}:{minute:02}")
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn now_millis() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}
