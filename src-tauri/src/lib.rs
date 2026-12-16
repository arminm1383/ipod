mod library;

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    Manager,
};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
async fn load_library(app: tauri::AppHandle) -> Result<library::Library, String> {
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        library::read_library(&data.join("Music"), &data.join("Artwork"))
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![load_library])
        .setup(|app| {
            let data = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(data.join("Music"))?;
            let open = MenuItem::with_id(
                app,
                "open_music_folder",
                "Open Music Folder",
                true,
                Some("CmdOrCtrl+Shift+O"),
            )?;
            let quit = PredefinedMenuItem::quit(app, None)?;
            #[cfg(target_os = "macos")]
            let application = Submenu::with_items(app, "iPod", true, &[&quit])?;
            let file = Submenu::with_items(
                app,
                "File",
                true,
                &[
                    &open,
                    #[cfg(not(target_os = "macos"))]
                    &quit,
                ],
            )?;
            app.set_menu(Menu::with_items(
                app,
                &[
                    #[cfg(target_os = "macos")]
                    &application,
                    &file,
                ],
            )?)?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            if event.id.as_ref() == "open_music_folder" {
                if let Ok(data) = app.path().app_local_data_dir() {
                    if let Err(error) = app
                        .opener()
                        .open_path(data.join("Music").to_string_lossy(), None::<&str>)
                    {
                        eprintln!("Could not open the music folder: {error}");
                    }
                }
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                window.app_handle().exit(0);
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to launch the iPod desktop widget");
}
