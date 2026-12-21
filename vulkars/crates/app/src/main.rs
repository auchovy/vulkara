use gpui::App;
use gpui_platform::application;

use app::menu;
use app::root::open_window;

fn main() {
    application().run(|cx: &mut App| {
        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();

        menu::install(cx);
        open_window(cx);
        cx.activate(true);
    });
}
