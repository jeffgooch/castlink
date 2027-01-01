//! CastLink for Windows, Mac and Linux: a window around the TV screen in tv/, as the Fire TV app is.
//! It shows the page with the browser engine the computer already has, so the program stays small.
#![cfg_attr(windows, windows_subsystem = "windows")]

use std::{borrow::Cow, fs, path::PathBuf};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::{Fullscreen, Icon, ResizeDirection, Theme, WindowBuilder},
};
use wry::{
    http::{header::CONTENT_TYPE, Request, Response},
    NewWindowResponse, WebContext, WebViewBuilder,
};

// The website this copy talks to. build_desktop.py fills it in from site.txt.
const SITE: &str = env!("CASTLINK_SITE");
// Windows cannot use a made-up kind of address, so there the same page has an http one.
const HOME: &str = if cfg!(windows) { "http://castlink.localhost/" } else { "castlink://localhost/" };
const NAME: &str = if cfg!(windows) { "Windows PC" } else if cfg!(target_os = "macos") { "Mac" } else { "Linux PC" };

// The player Linux has cannot open the files a page is given, so there the app asks which ones itself.
const PICK: &str = if cfg!(target_os = "linux") { "true" } else { "false" };

// Which build this is. The website has the same file, so a later one there means there is an update.
const RELEASE: &str = include_str!("../../downloads/desktop.json");

// The page asks for full screen itself. The window has to follow, or it would only fill the window.
const START: &str = "
if (location.href.indexOf('HOME') === 0) {
  window.CastLinkDesktop = { name: 'NAME', files: true, pick: PICK, build: (RELEASE).build };
  document.addEventListener('fullscreenchange', function () { window.ipc.postMessage(document.fullscreenElement ? 'full' : 'window'); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'F11') return;
    e.preventDefault();
    if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen();
  }, true);
}";

#[cfg(unix)]
mod local;

#[allow(dead_code)]         // each system uses some of them
enum Ask {
    Full(bool),
    Min,
    Max,
    Drag,
    Top,
    Corner,
    Ready,
    Open(Vec<PathBuf>),
    Hover(bool),
    Pick,
    Quit,
}

fn file(path: &str) -> Option<(&'static str, Cow<'static, [u8]>)> {
    macro_rules! page {
        ($kind:expr, $from:expr) => {
            Some(($kind, Cow::Borrowed(&include_bytes!(concat!("../../", $from))[..])))
        };
    }
    match path {
        "/" | "/index.html" => page!("text/html; charset=utf-8", "tv/index.html"),
        "/style.css" => page!("text/css", "tv/style.css"),
        "/logo.png" => page!("image/png", "tv/logo.png"),
        "/mark.png" => page!("image/png", "tv/mark.png"),
        "/stream.js" => page!("text/javascript", "tv/stream.js"),
        "/player.js" => page!("text/javascript", "tv/player.js"),
        "/grid.js" => page!("text/javascript", "tv/grid.js"),
        "/app.js" => page!("text/javascript", "tv/app.js"),
        "/hls.min.js" => page!("text/javascript", "vendor/hls.min.js"),
        "/qrcode.js" => page!("text/javascript", "vendor/qrcode.js"),
        "/config.js" => Some((
            "text/javascript",
            Cow::Owned(format!("var CASTLINK_CONFIG = {{ server: '', site: '{SITE}', version: '{}' }};", env!("CARGO_PKG_VERSION")).into_bytes()),
        )),
        _ => None,
    }
}

fn answer(request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let (code, kind, body) = match file(request.uri().path()) {
        Some((kind, body)) => (200, kind, body),
        None => (404, "text/plain", Cow::Borrowed(&b"Not found"[..])),
    };
    Response::builder().status(code).header(CONTENT_TYPE, kind).header("Cache-Control", "no-store").body(body).unwrap()
}

/// Where the pairing is kept.
fn folder() -> PathBuf {
    let var = |name| std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from);
    let base = if cfg!(windows) {
        var("LOCALAPPDATA")
    } else if cfg!(target_os = "macos") {
        var("HOME").map(|h| h.join("Library/Application Support"))
    } else {
        var("XDG_DATA_HOME").or_else(|| var("HOME").map(|h| h.join(".local/share")))
    };
    var("CASTLINK_DATA").unwrap_or_else(|| base.unwrap_or_else(std::env::temp_dir).join("CastLink"))
}

/// Opens a web page in the computer's normal browser.
fn browse(url: &str) {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return;
    }
    let (program, first) = if cfg!(windows) {
        ("rundll32", Some("url.dll,FileProtocolHandler"))
    } else if cfg!(target_os = "macos") {
        ("open", None)
    } else {
        ("xdg-open", None)
    };
    let _ = std::process::Command::new(program).args(first).arg(url).spawn();
}

/// Windows draws its line around the window in the page's own blue, and catches the size as it is dragged.
#[cfg(windows)]
mod frame {
    use super::Ask;
    use std::{ffi::c_void, os::windows::ffi::{OsStrExt, OsStringExt}, path::{Path, PathBuf}};
    use tao::{event_loop::EventLoopProxy, platform::windows::WindowExtWindows};

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct Rect {
        pub left: i32,
        pub top: i32,
        pub right: i32,
        pub bottom: i32,
    }
    type Handler = unsafe extern "system" fn(isize, u32, usize, isize, usize, usize) -> isize;

    #[link(name = "dwmapi", kind = "raw-dylib")]
    extern "system" {
        fn DwmSetWindowAttribute(window: isize, what: u32, value: *const c_void, size: u32) -> i32;
    }
    #[link(name = "comctl32", kind = "raw-dylib")]
    extern "system" {
        fn SetWindowSubclass(window: isize, handler: Handler, id: usize, data: usize) -> i32;
        fn DefSubclassProc(window: isize, message: u32, w: usize, l: isize) -> isize;
    }
    #[link(name = "user32", kind = "raw-dylib")]
    extern "system" {
        fn GetWindowRect(window: isize, rect: *mut Rect) -> i32;
        fn GetClientRect(window: isize, rect: *mut Rect) -> i32;
        fn GetAsyncKeyState(key: i32) -> i16;
        fn GetDpiForWindow(window: isize) -> u32;
        fn SetPropW(window: isize, name: *const u16, value: isize) -> i32;
        fn GetPropW(window: isize, name: *const u16) -> isize;
        fn FindWindowExW(parent: isize, after: isize, class: *const u16, title: *const u16) -> isize;
        fn SendMessageTimeoutW(window: isize, message: u32, w: usize, l: isize, how: u32, wait: u32, answer: *mut usize) -> isize;
        fn IsIconic(window: isize) -> i32;
        fn ShowWindow(window: isize, how: i32) -> i32;
        fn SetForegroundWindow(window: isize) -> i32;
    }

    #[repr(C)]
    struct CopyData {
        kind: usize,
        size: u32,
        data: *const u16,
    }
    const WM_COPYDATA: u32 = 0x004A;
    const FILES: usize = 0x43_4C_31;        // what this app calls a list of files

    pub fn wide(text: &std::ffi::OsStr) -> Vec<u16> {
        text.encode_wide().chain([0]).collect()
    }

    /// The window is marked with the folder it keeps its pairing in, so another copy can find the right one.
    fn mark(folder: &Path) -> (Vec<u16>, isize) {
        let sum = wide(folder.as_os_str()).iter().fold(5381_u32, |sum, c| sum.wrapping_mul(33) ^ u32::from(*c));
        (wide("CastLinkFolder".as_ref()), (sum >> 1) as isize + 1)
    }

    /// Gives the files to the CastLink that is already open, and brings its window to the front.
    pub fn hand_over(folder: &Path, files: &[PathBuf]) {
        let (name, value) = mark(folder);
        let title = wide("CastLink".as_ref());
        for _ in 0..50 {
            let mut window = 0;
            loop {
                window = unsafe { FindWindowExW(0, window, std::ptr::null(), title.as_ptr()) };
                if window == 0 {
                    break;
                }
                if unsafe { GetPropW(window, name.as_ptr()) } != value {
                    continue;
                }
                let list: Vec<u16> = files.iter().flat_map(|f| wide(f.as_os_str())).collect();
                let message = CopyData { kind: FILES, size: list.len() as u32 * 2, data: list.as_ptr() };
                let mut answer = 0;
                unsafe {
                    if IsIconic(window) != 0 {
                        ShowWindow(window, 9);
                    }
                    SetForegroundWindow(window);
                    if !files.is_empty() {
                        SendMessageTimeoutW(window, WM_COPYDATA, 0, &message as *const CopyData as isize, 2, 5000, &mut answer);
                    }
                }
                return;
            }
            // It may have been started a moment ago, and have no window yet.
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }

    /// Gives the page the files as if they had been picked there. It can read these and no others.
    pub fn give(view: &wry::WebView, files: &[PathBuf]) -> windows_core::Result<()> {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use windows_core::{w, IUnknown, Interface, PCWSTR};
        use wry::WebViewExtWindows;
        let maker: ICoreWebView2Environment14 = view.environment().cast()?;
        let page: ICoreWebView2_23 = view.webview().cast()?;
        let mut items: Vec<Option<IUnknown>> = Vec::new();
        for file in files {
            let path = wide(file.as_os_str());
            let handle = unsafe { maker.CreateWebFileSystemFileHandle(PCWSTR(path.as_ptr()), COREWEBVIEW2_FILE_SYSTEM_HANDLE_PERMISSION_READ_ONLY)? };
            items.push(Some(handle.cast()?));
        }
        let mut all: Option<ICoreWebView2ObjectCollection> = None;
        unsafe { maker.CreateObjectCollection(items.len() as u32, items.as_mut_ptr(), &mut all)? };
        if let Some(all) = all {
            let all: ICoreWebView2ObjectCollectionView = all.cast()?;
            unsafe { page.PostWebMessageAsJsonWithAdditionalObjects(w!("\"open\""), &all)? };
        }
        Ok(())
    }

    pub fn dress(window: &tao::window::Window, folder: &Path, asks: EventLoopProxy<Ask>) {
        let (name, value) = mark(folder);
        let asks = Box::into_raw(Box::new(asks)) as usize;      // kept for as long as the app runs
        let border = 0x24140a_u32; // blue, green, red
        unsafe {
            DwmSetWindowAttribute(window.hwnd() as isize, 34, &border as *const u32 as *const c_void, 4);
            SetWindowSubclass(window.hwnd() as isize, handler, 1, asks);
            SetPropW(window.hwnd() as isize, name.as_ptr(), value);
        }
    }

    unsafe extern "system" fn handler(window: isize, message: u32, w: usize, l: isize, _: usize, asks: usize) -> isize {
        const WM_SIZING: u32 = 0x0214;
        const ALT: i32 = 0x12;
        if message == WM_SIZING && GetAsyncKeyState(ALT) >= 0 {
            let (mut outer, mut inner) = (Rect::default(), Rect::default());
            if GetWindowRect(window, &mut outer) != 0 && GetClientRect(window, &mut inner) != 0 {
                let around = (outer.right - outer.left - inner.right, outer.bottom - outer.top - inner.bottom);
                let near = 14 * GetDpiForWindow(window).max(96) as i32 / 96;
                catch(&mut *(l as *mut Rect), w, around, near);
            }
        }
        if message == WM_COPYDATA {
            let sent = &*(l as *const CopyData);
            if sent.kind == FILES && !sent.data.is_null() {
                let list = std::slice::from_raw_parts(sent.data, sent.size as usize / 2);
                let files = list.split(|c| *c == 0).filter(|f| !f.is_empty()).map(|f| std::ffi::OsString::from_wide(f).into()).collect();
                let _ = (*(asks as *const EventLoopProxy<Ask>)).send_event(Ask::Open(files));
                return 1;
            }
        }
        DefSubclassProc(window, message, w, l)
    }

    /// Catches the size at the shape of a video, and at the usual video sizes, when it comes within `near` pixels.
    /// `side` is what is being dragged: 1 left, 2 right, 3 top, 6 bottom, and their sums for the corners.
    pub fn catch(rect: &mut Rect, side: usize, around: (i32, i32), near: i32) {
        let (x, y) = (matches!(side, 1 | 2 | 4 | 5 | 7 | 8), side >= 3);
        let (mut w, mut h) = (rect.right - rect.left - around.0, rect.bottom - rect.top - around.1);
        let (from_w, from_h) = (w, h);
        if x {
            for usual in [960, 1280, 1600, 1920, 2560] {
                if (w - usual).abs() <= near {
                    w = usual;
                }
            }
            if !y && (w - (h * 16 + 4) / 9).abs() <= near {
                w = (h * 16 + 4) / 9;
            }
        }
        if y {
            if !x {
                for usual in [540, 720, 900, 1080, 1440] {
                    if (h - usual).abs() <= near {
                        h = usual;
                    }
                }
            }
            // A corner moves both ways at once, so it is caught from a little further away.
            let shape = (w * 9 + 8) / 16;
            if (h - shape).abs() <= if x { near * 3 / 2 } else { near } {
                h = shape;
            }
        }
        if w != from_w {
            if matches!(side, 1 | 4 | 7) { rect.left -= w - from_w } else { rect.right += w - from_w }
        }
        if h != from_h {
            if matches!(side, 3 | 4 | 5) { rect.top -= h - from_h } else { rect.bottom += h - from_h }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        fn size(side: usize, w: i32, h: i32) -> (i32, i32) {
            let mut r = Rect { left: 100, top: 100, right: 100 + w + 16, bottom: 100 + h + 8 };
            let old = r;
            catch(&mut r, side, (16, 8), 14);
            // The side that is not dragged never moves.
            assert!(!matches!(side, 2 | 5 | 8 | 3 | 6) || r.left == old.left);
            assert!(!matches!(side, 1 | 4 | 7 | 3 | 6) || r.right == old.right);
            assert!(!matches!(side, 6 | 7 | 8 | 1 | 2) || r.top == old.top);
            assert!(!matches!(side, 3 | 4 | 5 | 1 | 2) || r.bottom == old.bottom);
            (r.right - r.left - 16, r.bottom - r.top - 8)
        }
        #[test]
        fn catches() {
            for side in [4, 5, 7, 8] {
                assert_eq!(size(side, 1290, 712), (1280, 720));
                assert_eq!(size(side, 1500, 850), (1500, 844));
                assert_eq!(size(side, 1500, 700), (1500, 700));
            }
            for side in [1, 2] {
                assert_eq!(size(side, 1075, 600), (1067, 600));
                assert_eq!(size(side, 1150, 600), (1150, 600));
            }
            for side in [3, 6] {
                assert_eq!(size(side, 1000, 570), (1000, 563));
                assert_eq!(size(side, 1000, 710), (1000, 720));
                assert_eq!(size(side, 1000, 640), (1000, 640));
            }
        }
    }
}

/// The files the computer was asked to open with CastLink.
fn given() -> Vec<PathBuf> {
    std::env::args_os().skip(1).filter_map(|a| std::path::absolute(a).ok()).filter(|f| f.is_file()).collect()
}

/// Linux's own window for choosing files.
#[cfg(target_os = "linux")]
fn pick(window: &tao::window::Window, asks: tao::event_loop::EventLoopProxy<Ask>) {
    use gtk::{prelude::*, FileChooserAction, FileChooserDialog, FileFilter, ResponseType};
    use tao::platform::unix::WindowExtUnix;
    let buttons = [("Cancel", ResponseType::Cancel), ("Open", ResponseType::Accept)];
    let dialog = FileChooserDialog::with_buttons(Some("Open videos"), Some(window.gtk_window()), FileChooserAction::Open, &buttons);
    let videos = FileFilter::new();
    videos.set_name(Some("Videos"));
    videos.add_mime_type("video/*");
    dialog.add_filter(videos);
    dialog.set_select_multiple(true);
    dialog.set_modal(true);
    dialog.connect_response(move |dialog, answer| {
        if answer == ResponseType::Accept {
            let _ = asks.send_event(Ask::Open(dialog.filenames()));
        }
        if answer != ResponseType::DeleteEvent {
            dialog.close();
        }
    });
    dialog.show();
}

fn main() {
    let folder = folder();
    let _ = fs::create_dir_all(&folder);
    // Two copies would share one pairing and fight over the links.
    let lock = fs::File::create(folder.join("open.lock"));
    if let Ok(lock) = &lock {
        if matches!(lock.try_lock(), Err(fs::TryLockError::WouldBlock)) {
            #[cfg(windows)]
            frame::hand_over(&folder, &given());
            #[cfg(unix)]
            local::hand_over(&folder, &given());
            return;
        }
    }

    let events = EventLoopBuilder::<Ask>::with_user_event().build();
    let asks = events.create_proxy();
    let icon = Icon::from_rgba(include_bytes!(concat!(env!("OUT_DIR"), "/icon.rgba")).to_vec(), 130, 130).ok();
    let window = WindowBuilder::new()
        .with_theme(Some(Theme::Dark))
        .with_title("CastLink")
        .with_inner_size(LogicalSize::new(1280.0, 720.0))
        .with_min_inner_size(LogicalSize::new(640.0, 360.0))
        .with_background_color((10, 20, 36, 255))
        .with_window_icon(icon);
    #[cfg(target_os = "macos")]
    let window = {
        use tao::platform::macos::WindowBuilderExtMacOS;
        window.with_titlebar_transparent(true)      // shows the window's own colour behind the buttons
    };
    // Its buttons are in the page instead: bar.js.
    #[cfg(windows)]
    let window = {
        use tao::platform::windows::WindowBuilderExtWindows;
        window.with_decorations(false).with_undecorated_shadow(true)
    };
    let window = window.build(&events).expect("no window");
    #[cfg(windows)]
    frame::dress(&window, &folder, asks.clone());
    #[cfg(unix)]
    local::listen(&folder, asks.clone());
    #[cfg(target_os = "linux")]
    let (dropped, picked) = (asks.clone(), asks.clone());

    #[cfg(target_os = "macos")]
    let asks_again = asks.clone();

    let mut context = WebContext::new(Some(folder));
    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_custom_protocol("castlink".into(), |_, request| answer(request))
        .with_initialization_script_for_main_only(START.replace("HOME", HOME).replace("NAME", NAME).replace("PICK", PICK).replace("RELEASE", RELEASE.trim()), true)
        .with_background_color((10, 20, 36, 255))
        .with_autoplay(true)
        .with_clipboard(true)
        .with_ipc_handler(move |message| {
            #[cfg(feature = "test")]
            if let Some(line) = message.body().strip_prefix("say ") {
                println!("{line}");
            }
            let _ = asks.send_event(match message.body().as_str() {
                "full" => Ask::Full(true),
                "window" => Ask::Full(false),
                "min" => Ask::Min,
                "max" => Ask::Max,
                "drag" => Ask::Drag,
                "top" => Ask::Top,
                "corner" => Ask::Corner,
                "ready" => Ask::Ready,
                "pick" => Ask::Pick,
                "quit" => Ask::Quit,
                _ => return,
            });
        })
        // This window never leaves the app's own page. A web page someone asks for opens in the normal browser.
        .with_navigation_handler(|url| url.starts_with(HOME) || url == "about:blank")
        .with_new_window_req_handler(|url, _| {
            browse(&url);
            NewWindowResponse::Deny
        })
        .with_download_started_handler(|_, _| false)
        .with_url(HOME);

    #[cfg(target_os = "linux")]
    let builder = builder.with_drag_drop_handler(move |event| {
        let _ = dropped.send_event(match event {
            wry::DragDropEvent::Enter { .. } => Ask::Hover(true),
            wry::DragDropEvent::Leave => Ask::Hover(false),
            wry::DragDropEvent::Drop { paths, .. } => Ask::Open(paths),
            _ => return true,
        });
        true
    });
    #[cfg(windows)]
    let builder = builder.with_initialization_script_for_main_only(include_str!("bar.js").replace("HOME", HOME), true);
    #[cfg(feature = "test")]
    let builder = match std::env::var("CASTLINK_SCRIPT").map(fs::read_to_string) {
        Ok(Ok(script)) => builder.with_initialization_script_for_main_only(script, true),
        _ => builder,
    };

    // Only the app's own page is ever loaded, and it plays streams from any site, as on Fire TV.
    // Mac needs nothing here: its own player takes over when a site gives no permission.
    #[cfg(windows)]
    let builder = {
        use wry::WebViewBuilderExtWindows;
        #[allow(unused_mut)]
        let mut args = String::from("--disable-features=msWebOOUI,msPdfOOUI --autoplay-policy=no-user-gesture-required --disable-web-security");
        #[cfg(feature = "test")]
        if let Ok(port) = std::env::var("CASTLINK_DEBUG_PORT") {
            args += &format!(" --remote-debugging-port={port} --remote-allow-origins=*");
        }
        builder.with_browser_accelerator_keys(false).with_default_context_menus(false).with_additional_browser_args(args)
    };

    #[cfg(any(windows, target_os = "macos"))]
    let view = builder.build(&window).expect("no browser engine");
    #[cfg(not(any(windows, target_os = "macos")))]
    let view = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        use wry::WebViewExtUnix;
        let view = builder.build_gtk(window.default_vbox().unwrap()).expect("no browser engine");
        if let Some(settings) = webkit2gtk::WebViewExt::settings(&view.webview()) {
            webkit2gtk::SettingsExt::set_disable_web_security(&settings, true);
        }
        view
    };

    let (mut ready, mut files) = (false, given());
    events.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        let _keep = (&view, &lock);
        match event {
            Event::UserEvent(Ask::Full(on)) => window.set_fullscreen(on.then(|| Fullscreen::Borderless(None))),
            Event::UserEvent(Ask::Min) => window.set_minimized(true),
            Event::UserEvent(Ask::Max) => window.set_maximized(!window.is_maximized()),
            Event::UserEvent(Ask::Drag) => drop(window.drag_window()),
            Event::UserEvent(Ask::Top) => drop(window.drag_resize_window(ResizeDirection::North)),
            Event::UserEvent(Ask::Corner) => drop(window.drag_resize_window(ResizeDirection::SouthEast)),
            #[cfg(windows)]
            Event::WindowEvent { event: WindowEvent::Resized(_), .. } => {
                let _ = view.evaluate_script(&format!("window.castlinkMax&&castlinkMax({})", window.is_maximized()));
            }
            // A Mac sends files this way, whether CastLink was open or not.
            #[cfg(target_os = "macos")]
            Event::Opened { urls } => {
                files.extend(urls.iter().filter_map(|u| u.to_file_path().ok()));
                let _ = asks_again.send_event(Ask::Open(Vec::new()));
            }
            #[cfg(target_os = "linux")]
            Event::UserEvent(Ask::Hover(on)) => {
                let _ = view.evaluate_script(&format!("window.castlinkHover&&castlinkHover({on})"));
            }
            #[cfg(target_os = "linux")]
            Event::UserEvent(Ask::Pick) => pick(&window, picked.clone()),
            // Files wait here until the page is there to play them.
            Event::UserEvent(ask @ (Ask::Ready | Ask::Open(_))) => {
                match ask {
                    Ask::Open(more) => {
                        files.extend(more);
                        #[cfg(unix)]
                        {
                            window.set_minimized(false);
                            window.set_focus();
                        }
                    }
                    _ => ready = true,
                }
                #[cfg(windows)]
                use frame::give;
                #[cfg(unix)]
                use local::give;
                if ready && !files.is_empty() && give(&view, &std::mem::take(&mut files)).is_err() {
                    let _ = view.evaluate_script("window.castlinkCannotOpen&&castlinkCannotOpen()");
                }
            }
            Event::UserEvent(Ask::Quit) | Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => *flow = ControlFlow::Exit,
            _ => {}
        }
    });
}
