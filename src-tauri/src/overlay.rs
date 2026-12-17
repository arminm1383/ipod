//! Keeps the menu-bar dropdown above everything on screen while it is open: every desktop Space, other
//! apps' full-screen Spaces, Mission Control and Show Desktop. Only the menu-bar icon (src/tray.rs)
//! opens and closes it.

/// `alwaysOnTop` and `visibleOnAllWorkspaces` (tauri.conf.json) float the window over ordinary windows
/// on every desktop Space. A full-screen app has a Space of its own, though, and macOS takes another
/// app's window out of it as soon as that app becomes active. So the dropdown works like Spotlight's
/// panel: it never activates iPod, and the app you are in keeps its Space and stays in front.
/// - iPod is an accessory app: no Dock icon or menu bar; the menu-bar icon replaces them.
/// - The window becomes a non-activating panel ([`become_panel`]): it takes clicks and the keyboard
///   without activating iPod.
/// - It joins every Space as a full-screen auxiliary, stays put in Mission Control and Show Desktop,
///   and is left out of window cycling.
/// - It survives the app being hidden (Hide, Hide Others), so nothing but the menu-bar icon hides it.
///
/// The file picker needs nothing extra: AppKit runs it at the modal-panel level, above the dropdown, in
/// the Space you are in.
#[cfg(target_os = "macos")]
pub fn float_over_full_screen_apps(app: &mut tauri::App) -> tauri::Result<()> {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior as Behavior};
    use tauri::Manager;

    app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    // SAFETY: `ns_window` is the live NSWindow behind the main webview window, and setup runs on the
    // main thread, where AppKit requires window calls to be made.
    let ns_window = unsafe { &*window.ns_window()?.cast::<NSWindow>() };
    become_panel(ns_window);
    ns_window.setCollectionBehavior(
        (ns_window.collectionBehavior() - Behavior::MoveToActiveSpace)
            | Behavior::CanJoinAllSpaces
            | Behavior::FullScreenAuxiliary
            | Behavior::Stationary
            | Behavior::IgnoresCycle,
    );
    ns_window.setCanHide(false);
    ns_window.setHidesOnDeactivate(false);
    Ok(())
}

#[cfg(target_os = "macos")]
objc2::define_class!(
    /// The dropdown's window class once it is a panel. Like tao's own window class, it can become the
    /// key and main window though it has no title bar.
    #[unsafe(super(objc2_app_kit::NSPanel, objc2_app_kit::NSWindow, objc2_app_kit::NSResponder, objc2::runtime::NSObject))]
    #[thread_kind = objc2::MainThreadOnly]
    #[name = "IPodDropdownPanel"]
    struct DropdownPanel;

    impl DropdownPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            true
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool {
            true
        }

        /// Panels close on Escape. The dropdown only closes from the menu-bar icon.
        #[unsafe(method(cancel:))]
        fn cancel(&self, _sender: Option<&objc2::runtime::AnyObject>) {}
    }
);

/// Makes tao's window a non-activating panel in place.
///
/// macOS only treats a window as non-activating if it is an `NSPanel`: the style bit does nothing on a
/// plain `NSWindow`, which is what tao creates. So the window's class becomes [`DropdownPanel`], as the
/// tauri-nspanel plugin does. `NSPanel` adds no storage to `NSWindow`, so the object keeps its layout and
/// tao's instance variables, which tao reads at fixed offsets. If a macOS release ever changed that, the
/// window is left as it is. The swap also drops the key-value-observing subclass that WebKit puts on the
/// window, so the window properties WebKit watches (its content layout) stop sending change
/// notifications. They never change here: the window is borderless and never resized.
#[cfg(target_os = "macos")]
fn become_panel(ns_window: &objc2_app_kit::NSWindow) {
    use objc2::runtime::{AnyObject, NSObjectProtocol};
    use objc2::{msg_send, sel, ClassType};
    use objc2_app_kit::{NSPanel, NSWindow, NSWindowStyleMask};

    if NSPanel::class().instance_size() != NSWindow::class().instance_size() {
        return;
    }
    // SAFETY: on the main thread (see the caller). `DropdownPanel` is an `NSWindow` subclass with no
    // instance variables of its own, and the window's storage is unchanged, as checked above.
    unsafe {
        objc2::ffi::object_setClass(
            ns_window as *const NSWindow as *mut AnyObject,
            DropdownPanel::class(),
        );
    }
    // Setting the style bit on a panel makes AppKit treat it as non-activating. The bit is turned off
    // first because AppKit ignores a style mask that hasn't changed.
    let mask = ns_window.styleMask() - NSWindowStyleMask::NonactivatingPanel;
    ns_window.setStyleMask(mask);
    ns_window.setStyleMask(mask | NSWindowStyleMask::NonactivatingPanel);
    // A panel created as one also tells the window server not to activate its app when clicked.
    // `NSPanel` does this when it is created, so a window that becomes a panel later has to ask.
    if ns_window.respondsToSelector(sel!(_setPreventsActivation:)) {
        // SAFETY: a private AppKit method that takes one BOOL; checked to exist just above.
        let _: () = unsafe { msg_send![ns_window, _setPreventsActivation: true] };
    }
}
