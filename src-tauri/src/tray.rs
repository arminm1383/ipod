//! iPod lives in the menu bar. Clicking its icon drops the widget's card down under it, and clicking
//! the icon again puts it away: nothing else hides it (src/overlay.rs). Right-click the icon for Upload Tracks or Quit,
//! since the app has no Dock icon or menu bar of its own.

use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{LogicalPosition, Manager, Monitor, PhysicalPosition, WebviewWindow};

const QUIT: &str = "quit";
const UPLOAD: &str = "upload_tracks";
/// The transparent margin beside the card, which leaves room for its shadows (style.css `.widget`).
const MARGIN: f64 = 12.0;
/// Space between the menu bar and the card's top edge, and the least between the card and a screen edge.
const GAP: f64 = 6.0;
/// The window's margin above the card. It equals `GAP`, so the window starts exactly at the bottom of
/// the menu bar: macOS moves windows out from under the menu bar, so it can't reach up into it.
const TOP_MARGIN: f64 = 6.0;

pub fn install(app: &mut tauri::App) -> tauri::Result<()> {
    let quit = MenuItem::with_id(app, QUIT, "Quit iPod", true, Some("CmdOrCtrl+Q"))?;
    let upload = MenuItem::with_id(app, UPLOAD, "Upload Tracks", false, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&upload, &separator, &quit])?;
    app.manage(Arc::new(crate::upload::UploadMenu::new(upload)));

    // The app menu never shows, but its key equivalents still work while the widget is focused. Keep
    // only Quit there, so Close Window (Cmd+W) and Hide (Cmd+H) can't make the widget disappear.
    let app_quit = MenuItem::with_id(app, QUIT, "Quit iPod", true, Some("CmdOrCtrl+Q"))?;
    app.set_menu(Menu::with_items(
        app,
        &[&Submenu::with_items(app, "iPod", true, &[&app_quit])?],
    )?)?;
    app.on_menu_event(|app, event| {
        if event.id().as_ref() == QUIT {
            app.exit(0);
        } else if event.id().as_ref() == UPLOAD {
            let menu = app
                .state::<Arc<crate::upload::UploadMenu>>()
                .inner()
                .clone();
            if !menu.begin() {
                return;
            }
            if let Some(window) = app.get_webview_window("main") {
                if let Some(rect) = app
                    .tray_by_id("ipod")
                    .and_then(|tray| tray.rect().ok().flatten())
                {
                    let _ = show(&window, rect);
                } else {
                    let _ = window.show();
                }
                let store = app
                    .state::<Arc<crate::database::LibraryStore>>()
                    .inner()
                    .clone();
                crate::upload::pick(app, window, store, menu);
            } else {
                menu.finish();
            }
        }
    });

    TrayIconBuilder::with_id("ipod")
        .icon_templated(tauri::include_image!("icons/menu-bar-template.png"))
        .tooltip("iPod")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            // Toggle on press, as menu-bar items respond.
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Down,
                rect,
                ..
            } = event
            {
                if let Some(window) = tray.app_handle().get_webview_window("main") {
                    let _ = toggle(&window, rect);
                }
            }
        })
        .build(app)?;
    Ok(())
}

fn toggle(window: &WebviewWindow, icon: tauri::Rect) -> tauri::Result<()> {
    if window.is_visible()? {
        return window.hide();
    }
    show(window, icon)
}

fn show(window: &WebviewWindow, icon: tauri::Rect) -> tauri::Result<()> {
    // The icon's rect is in the physical pixels of the screen it is on, as monitor bounds are.
    let origin = icon.position.to_physical::<f64>(1.0);
    let size = icon.size.to_physical::<f64>(1.0);
    let point = (origin.x + size.width / 2.0, origin.y + size.height / 2.0);
    let monitor = window
        .available_monitors()?
        .into_iter()
        .find(|monitor| contains(monitor, point))
        .or(window.primary_monitor()?);
    if let Some(monitor) = monitor {
        let scale = monitor.scale_factor();
        let area = monitor.work_area();
        let window_size = window
            .outer_size()?
            .to_logical::<f64>(window.scale_factor()?);
        let (x, y) = dropdown_origin(
            Bounds {
                x: origin.x / scale,
                y: origin.y / scale,
                width: size.width / scale,
                height: size.height / scale,
            },
            (window_size.width, window_size.height),
            Bounds {
                x: f64::from(area.position.x) / scale,
                y: f64::from(area.position.y) / scale,
                width: f64::from(area.size.width) / scale,
                height: f64::from(area.size.height) / scale,
            },
        );
        window.set_position(LogicalPosition::new(x, y))?;
    }
    window.show()?;
    // Showing the window makes it the key window. Focusing the page as well lets Space and Left Arrow
    // work straight away. Neither activates iPod: activating would take the dropdown out of a
    // full-screen app's Space (src/overlay.rs).
    let page: &tauri::Webview = window.as_ref();
    page.set_focus()
}

fn contains(monitor: &Monitor, (x, y): (f64, f64)) -> bool {
    let PhysicalPosition { x: left, y: top } = *monitor.position();
    let size = monitor.size();
    let (left, top) = (f64::from(left), f64::from(top));
    x >= left && x < left + f64::from(size.width) && y >= top && y < top + f64::from(size.height)
}

/// A rectangle in points, from the top-left of the main screen.
#[derive(Clone, Copy, Debug)]
struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Where the window's top-left corner goes so its card hangs under the menu-bar icon: centred on the
/// icon, `GAP` below the menu bar, and at least `GAP` from the sides of the screen.
fn dropdown_origin(icon: Bounds, (width, _): (f64, f64), area: Bounds) -> (f64, f64) {
    let left = area.x + GAP - MARGIN;
    let right = area.x + area.width - GAP + MARGIN - width;
    let x = (icon.x + icon.width / 2.0 - width / 2.0)
        .min(right)
        .max(left);
    let y = (icon.y + icon.height).max(area.y) + GAP - TOP_MARGIN;
    (x.round(), y.round())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Bounds = Bounds {
        x: 0.0,
        y: 24.0,
        width: 1512.0,
        height: 958.0,
    };
    const WINDOW: (f64, f64) = (288.0, 216.0);
    const fn icon(x: f64) -> Bounds {
        Bounds {
            x,
            y: 0.0,
            width: 30.0,
            height: 24.0,
        }
    }

    #[test]
    fn hangs_the_card_centred_under_the_icon_just_below_the_menu_bar() {
        let (x, y) = dropdown_origin(icon(900.0), WINDOW, SCREEN);
        assert_eq!(x + WINDOW.0 / 2.0, 915.0);
        assert_eq!(y, 24.0);
        assert_eq!(y + TOP_MARGIN, 24.0 + GAP);
    }

    #[test]
    fn keeps_the_card_on_screen_near_either_edge() {
        let (x, _) = dropdown_origin(icon(1470.0), WINDOW, SCREEN);
        assert_eq!(x + WINDOW.0 - MARGIN, 1512.0 - GAP);
        let (x, _) = dropdown_origin(icon(4.0), WINDOW, SCREEN);
        assert_eq!(x + MARGIN, GAP);
    }

    #[test]
    fn places_the_card_on_a_second_screen_by_that_screen_s_own_menu_bar() {
        let screen = Bounds {
            x: 1512.0,
            y: -400.0 + 37.0,
            width: 1920.0,
            height: 1043.0,
        };
        let icon = Bounds {
            x: 3000.0,
            y: -400.0,
            width: 30.0,
            height: 37.0,
        };
        let (x, y) = dropdown_origin(icon, WINDOW, screen);
        assert_eq!(x + WINDOW.0 / 2.0, 3015.0);
        assert_eq!(y + TOP_MARGIN, -363.0 + GAP);
    }
}
