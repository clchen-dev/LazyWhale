// LazyWhale's Mac app: a window around the LazyWhale server (the "engine", packed inside the app with its own Node and
// tmux). Where a LazyWhale already runs on this Mac (installed with scripts/setup.sh), the app only shows that one.
// Everything it keeps is in ~/.local/share/lazywhale-mac: app.json (settings), app.log, server.log, engines/.
// LAZYWHALE_MAC_CHECK=1 (the build's own check): no window, no messages; loads the page, prints its title, ends.
use std::io::{Read, Write};
use std::net::TcpStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
struct Settings {
    /// "release" (the engine that came with the app, or a newer one it fetched) or "folder" (your own copy).
    source: String,
    folder: Option<String>,
    /// The fetched engine in use; None = the one inside the app.
    version: Option<String>,
    port: u16,
}
impl Default for Settings {
    fn default() -> Self {
        Settings { source: "release".into(), folder: None, version: None, port: 8860 }
    }
}

#[derive(Default)]
struct Engine(Mutex<Option<Child>>);
/// A LazyWhale that is not ours answers on the port: it is shown, never stopped, switched or updated.
#[derive(Default)]
struct Guest(AtomicBool);

/// The newest release (never a test build), as GitHub describes it: its tag, its files and their checksums.
const FEED: &str = "https://api.github.com/repos/clchen-dev/LazyWhale/releases/latest";
const FILES: &str = "https://github.com/clchen-dev/LazyWhale/releases/download/";
/// As in the name of a release's file: LazyWhale-<version>-<platform>.dmg.
const PLATFORM: &str = if cfg!(target_arch = "aarch64") { "macos-arm64" } else { "macos-x64" };

fn checking() -> bool { std::env::var_os("LAZYWHALE_MAC_CHECK").is_some() }

/// Only one start, switch or update at a time.
#[derive(Default)]
struct Busy(Mutex<()>);

fn support(app: &AppHandle) -> PathBuf {
    // No space in the path (unlike "Application Support"): the engine's folder ends up in the commands of task sessions.
    let d = app.path().home_dir().unwrap().join(".local/share/lazywhale-mac");
    std::fs::create_dir_all(&d).ok();
    d
}
fn log(app: &AppHandle, s: impl AsRef<str>) {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(support(app).join("app.log")) {
        writeln!(f, "{t} {}", s.as_ref()).ok();
    }
}
fn load(app: &AppHandle) -> Settings {
    let mut s: Settings = std::fs::read_to_string(support(app).join("app.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    if let Some(p) = std::env::var("LAZYWHALE_PORT").ok().and_then(|p| p.parse().ok()) { s.port = p }
    s
}
fn save(app: &AppHandle, s: &Settings) {
    std::fs::write(support(app).join("app.json"), serde_json::to_string_pretty(s).unwrap()).ok();
}

#[derive(PartialEq)]
enum Port { Free, LazyWhale, Other }
/// Who answers on the port.
fn port(port: u16) -> Port {
    let Ok(mut c) = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(300)) else { return Port::Free };
    c.set_read_timeout(Some(Duration::from_secs(2))).ok();
    if write!(c, "GET / HTTP/1.0\r\nHost: localhost:{port}\r\n\r\n").is_err() { return Port::Other }
    let (mut b, mut page) = ([0u8; 4096], Vec::new());
    while let Ok(n) = c.read(&mut b) {
        if n == 0 || page.len() > 16_384 { break }
        page.extend_from_slice(&b[..n]);
        if String::from_utf8_lossy(&page).contains("<title>LazyWhale") { return Port::LazyWhale }
    }
    Port::Other
}

fn pid_file(app: &AppHandle) -> PathBuf { support(app).join("engine.pid") }
/// The engine of an app that was killed is still running: it is ours, so it is ended before a new start.
fn reap(app: &AppHandle) {
    let Some(pid) = std::fs::read_to_string(pid_file(app)).ok().and_then(|t| t.trim().parse::<i32>().ok()).filter(|p| *p > 1) else { return };
    let ours = || run("/bin/ps", &["-o", "command=", "-p", &pid.to_string()]).is_ok_and(|c| Path::new(&c).starts_with(support(app).join("engines")));
    if ours() {
        log(app, format!("ending the engine {pid} of an earlier run"));
        unsafe { libc::kill(-pid, libc::SIGTERM) };
        let t = Instant::now();
        while ours() && t.elapsed() < Duration::from_secs(6) { std::thread::sleep(Duration::from_millis(100)) }
        if ours() { unsafe { libc::kill(-pid, libc::SIGKILL) }; }
    }
    std::fs::remove_file(pid_file(app)).ok();
}

fn stop(app: &AppHandle) {
    let Some(mut c) = app.state::<Engine>().0.lock().unwrap().take() else { return };
    std::fs::remove_file(pid_file(app)).ok();
    // The group: the server and what it runs beside it. Task sessions live in tmux, in their own groups, and go on.
    unsafe { libc::kill(-(c.id() as i32), libc::SIGTERM) };
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(6) {
        if matches!(c.try_wait(), Ok(Some(_))) { return }
        std::thread::sleep(Duration::from_millis(50));
    }
    unsafe { libc::kill(-(c.id() as i32), libc::SIGKILL) };
    c.wait().ok();
}

/// tar marks every file from a downloaded pack as downloaded too, and macOS then kills the engine although you have
/// already allowed the app. So the mark is taken off this one folder. Only for a pack that is ours: covered by the
/// app's own signature, or checked against the release's sum.
fn unpack(pack: &Path, to: &Path) -> Result<(), String> {
    run("/usr/bin/tar", &["-xJf", pack.to_str().unwrap(), "-C", to.to_str().unwrap()])?;
    run("/usr/bin/xattr", &["-dr", "com.apple.quarantine", to.to_str().unwrap()]).map(|_| ())
}

/// The engine that came with the app is packed inside it: unpacked at the first start of this app version.
fn unpack_own(app: &AppHandle, engines: &Path) -> Result<PathBuf, String> {
    let to = engines.join(format!("app-{}", own_version(app)));
    if to.exists() { return Ok(to) }
    let t = Instant::now();
    let tmp = engines.join("own");
    std::fs::remove_dir_all(&tmp).ok();
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let exe = std::env::current_exe().and_then(|p| p.canonicalize()).map_err(|e| e.to_string())?;
    let pack = exe.parent().and_then(Path::parent).ok_or("the app is not in one piece")?.join("Resources/engine.txz");
    unpack(&pack, &tmp)?;
    std::fs::rename(&tmp, &to).map_err(|e| e.to_string())?;
    log(app, format!("unpacked in {} ms", t.elapsed().as_millis()));
    Ok(to)
}

/// "20270101.1": the day, then which release of that day. The app's own has a third number, always 0, because Tauri wants three.
fn own_version(app: &AppHandle) -> String { plain(&app.package_info().version.to_string()) }
fn plain(v: &str) -> String { v.strip_suffix(".0").unwrap_or(v).to_string() }

/// A version as numbers, to tell the newer of two.
fn nums(v: &str) -> Vec<u64> { v.split('.').map(|p| p.parse().unwrap_or(0)).collect() }

/// Starts the chosen engine and waits until it answers.
fn start(app: &AppHandle, s: &Settings) -> Result<(), String> {
    reap(app);
    app.state::<Guest>().0.store(false, Ordering::Relaxed);
    match port(s.port) {
        Port::LazyWhale if !checking() => {
            app.state::<Guest>().0.store(true, Ordering::Relaxed);
            log(app, "showing the LazyWhale that already runs here");
            return Ok(());
        }
        Port::Free => {}
        _ => return Err(format!("another program uses port {}", s.port)),
    }
    let engines = support(app).join("engines");
    // A newer app brings a newer engine than the one fetched before.
    let own = own_version(app);
    let fetched = s.version.as_ref().filter(|v| nums(v) > nums(&own)).map(|v| engines.join(v)).filter(|p| p.exists());
    let release = match fetched { Some(p) => p, None => unpack_own(app, &engines)? };
    // Your own folder runs with the app's Node and tmux, so nothing else has to be installed.
    let code = match (s.source.as_str(), &s.folder) { ("folder", Some(f)) => PathBuf::from(f), _ => release.join("lazywhale") };
    if !code.join("app/node_modules/tsx").exists() || !code.join("app/web/dist").exists() {
        return Err(format!("{} is not a LazyWhale folder that is ready to run: in its app folder, run npm install and npm run build first", code.display()));
    }
    let home = app.path().home_dir().unwrap();
    let out = std::fs::OpenOptions::new().create(true).append(true).open(support(app).join("server.log")).map_err(|e| e.to_string())?;
    let t = Instant::now();
    let child = Command::new(release.join("bin/node"))
        .arg(code.join("app/node_modules/tsx/dist/cli.mjs")).arg(code.join("app/server/src/index.ts"))
        .current_dir(&code)
        .env("PATH", format!("{}:{h}/.local/bin:/opt/homebrew/bin:/usr/local/bin:{h}/.local/share/lazywhale-tools/bin:/usr/bin:/bin:/usr/sbin:/sbin", release.join("bin").display(), h = home.display()))
        .env("LANG", "en_US.UTF-8").env("NODE_ENV", "production").env("LAZYWHALE_PORT", s.port.to_string())
        .stdin(Stdio::null()).stdout(out.try_clone().unwrap()).stderr(out)
        .process_group(0).spawn().map_err(|e| format!("{}: {e}", code.display()))?;
    std::fs::write(pid_file(app), child.id().to_string()).ok();
    *app.state::<Engine>().0.lock().unwrap() = Some(child);
    while t.elapsed() < Duration::from_secs(60) {
        if port(s.port) == Port::LazyWhale {
            log(app, format!("engine up in {} ms from {}", t.elapsed().as_millis(), code.display()));
            return Ok(());
        }
        if let Some(c) = app.state::<Engine>().0.lock().unwrap().as_mut() {
            if let Ok(Some(x)) = c.try_wait() { return Err(format!("it ended at once ({x})")) }
        }
        std::thread::sleep(Duration::from_millis(60));
    }
    Err("it did not answer within a minute".into())
}

fn show(app: &AppHandle, port: u16) {
    if let Some(w) = app.get_webview_window("main") {
        w.navigate(format!("http://localhost:{port}/").parse().unwrap()).ok();
        if !checking() { w.show().ok(); }
    }
}
fn tell(app: &AppHandle, text: &str) {
    log(app, format!("told: {text}"));
    if checking() { return }
    app.dialog().message(text).title("LazyWhale").show(|_| {});
}

/// The start failed: the window says so instead of "Starting…".
fn failed(app: &AppHandle, e: &str) {
    stop(app);
    let text = format!("LazyWhale did not start: {e}. Its log is {}.", support(app).join("server.log").display());
    log(app, &text);
    if checking() { println!("{text}"); std::process::exit(1) }
    if let Some(w) = app.get_webview_window("main") {
        w.eval(format!("const s = document.getElementById('s'); if (s) s.textContent = {}", serde_json::to_string(&text).unwrap())).ok();
        w.show().ok();
    }
    tell(app, &text);
}

/// Looks after the engine: one that ends by itself is started again, but not over and over.
fn watch(app: &AppHandle) {
    let mut ends: Vec<Instant> = Vec::new();
    loop {
        std::thread::sleep(Duration::from_secs(2));
        let busy = app.state::<Busy>();
        let Ok(_one) = busy.0.try_lock() else { continue };
        let ended = matches!(app.state::<Engine>().0.lock().unwrap().as_mut().map(|c| c.try_wait()), Some(Ok(Some(_))));
        if !ended { continue }
        log(app, "the engine ended by itself");
        stop(app);
        ends.retain(|t| t.elapsed() < Duration::from_secs(120));
        ends.push(Instant::now());
        let s = load(app);
        let r = if ends.len() > 3 { Err("it keeps ending by itself".to_string()) } else { start(app, &s) };
        if let Err(e) = r { failed(app, &e) }
    }
}

/// Runs `next` in place of what runs now; if it does not come up, the old one is started again.
fn switch(app: &AppHandle, next: Settings) -> bool {
    let old = load(app);
    stop(app);
    match start(app, &next) {
        Ok(()) => { save(app, &next); show(app, next.port); true }
        Err(e) => {
            log(app, format!("switch failed: {e}"));
            stop(app);
            let back = start(app, &old);
            log(app, format!("went back: {back:?}"));
            if let Err(b) = back {
                stop(app);
                tell(app, &format!("That version did not start ({e}), and the one before did not either ({b}). LazyWhale is not running now. What went wrong is in {}.", support(app).join("server.log").display()));
                return false;
            }
            show(app, old.port);
            tell(app, &format!("That version did not start ({e}). The one before is running again."));
            false
        }
    }
}

fn run(cmd: &str, args: &[&str]) -> Result<String, String> {
    let o = Command::new(cmd).args(args).output().map_err(|e| e.to_string())?;
    if o.status.success() { Ok(String::from_utf8_lossy(&o.stdout).trim().to_string()) } else { Err(format!("{cmd}: {}", String::from_utf8_lossy(&o.stderr).trim())) }
}

struct Release { version: String, url: String, sha256: String }

/// What GitHub says about a release, down to the one file for this kind of computer.
fn release_for(feed: &str, platform: &str) -> Result<Release, String> {
    #[derive(Deserialize)]
    struct Asset { name: String, browser_download_url: String, digest: Option<String> }
    #[derive(Deserialize)]
    struct Feed { tag_name: String, assets: Vec<Asset> }
    let unknown = || "the release is described in a way this app does not know".to_string();
    let feed: Feed = serde_json::from_str(feed).map_err(|_| unknown())?;
    let version = feed.tag_name.strip_prefix('v').unwrap_or_default().to_string();
    if !version.starts_with(|c: char| c.is_ascii_digit()) || !version.chars().all(|c| c.is_ascii_digit() || c == '.') { return Err(unknown()) }
    let name = format!("LazyWhale-{version}-{platform}.dmg");
    let f = feed.assets.into_iter().find(|a| a.name == name).ok_or("the newest release has no build for this Mac")?;
    let sha256 = f.digest.as_deref().and_then(|d| d.strip_prefix("sha256:")).filter(|d| d.len() == 64).ok_or_else(unknown)?.to_string();
    if !f.browser_download_url.starts_with(FILES) { return Err(unknown()) }
    Ok(Release { version, url: f.browser_download_url, sha256 })
}

/// Unpacks the engine out of a downloaded disk image, without the image showing up in Finder.
fn unpack_dmg(dmg: &Path, to: &Path) -> Result<(), String> {
    let at = dmg.with_extension("mount");
    std::fs::create_dir_all(&at).map_err(|e| e.to_string())?;
    run("/usr/bin/hdiutil", &["attach", "-quiet", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", at.to_str().unwrap(), dmg.to_str().unwrap()])?;
    let done = unpack(&at.join("LazyWhale.app/Contents/Resources/engine.txz"), to);
    run("/usr/bin/hdiutil", &["detach", "-quiet", "-force", at.to_str().unwrap()]).ok();
    std::fs::remove_dir(&at).ok();
    done
}

/// Fetches the newest release beside the one in use, checks it, and switches to it.
fn update(app: &AppHandle) -> Result<String, String> {
    let mut s = load(app);
    let feed = run("/usr/bin/curl", &["-fsSL", "--proto", "=https", FEED]).map_err(|_| "the list of releases could not be read".to_string())?;
    let Release { version, url, sha256 } = release_for(&feed, PLATFORM)?;
    let own = own_version(app);
    let now = s.version.clone().filter(|v| nums(v) > nums(&own)).unwrap_or(own);
    if nums(&version) <= nums(&now) { return Ok(format!("{now} is the newest version.")) }
    let dir = support(app).join("engines");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let (pack, tmp, done) = (dir.join("new.dmg"), dir.join("new"), dir.join(&version));
    std::fs::remove_dir_all(&tmp).ok();
    std::fs::remove_dir_all(&done).ok();
    run("/usr/bin/curl", &["-fsSL", "--proto", "=https", "-o", pack.to_str().unwrap(), &url])?;
    let sum = run("/usr/bin/shasum", &["-a", "256", pack.to_str().unwrap()])?;
    if !sum.starts_with(&sha256) { std::fs::remove_file(&pack).ok(); return Err("the download is damaged or was changed".into()) }
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let unpacked = unpack_dmg(&pack, &tmp);
    std::fs::remove_file(&pack).ok();
    unpacked?;
    std::fs::rename(&tmp, &done).map_err(|e| e.to_string())?;
    s.version = Some(version.clone());
    s.source = "release".into();
    if switch(app, s) { Ok(format!("Updated to {version}.")) } else { Ok(String::new()) } // switch has told already
}

mod note {
    use super::*;
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_user_notifications::*;
    fn words(e: *mut NSError) -> String { unsafe { e.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_else(|| "none".into()) }
    /// macOS asks the person once, at the first notification.
    pub fn send(app: &AppHandle, title: String, body: String) {
        let a = app.clone();
        let b = RcBlock::new(move |ok: Bool, e: *mut NSError| if ok.as_bool() { show(&a, &title, &body) } else { log(&a, format!("notifications are not allowed: {}", words(e))) });
        UNUserNotificationCenter::currentNotificationCenter()
            .requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge, &b);
    }
    fn show(app: &AppHandle, title: &str, body: &str) {
        let c = UNMutableNotificationContent::new();
        c.setTitle(&NSString::from_str(title));
        c.setBody(&NSString::from_str(body));
        let id = format!("{:?}", Instant::now());
        let r = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&id), &c, None);
        let (a, t) = (app.clone(), title.to_string());
        let b = RcBlock::new(move |e: *mut NSError| if !e.is_null() { log(&a, format!("notification \"{t}\" error: {}", words(e))) });
        UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&r, Some(&b));
    }
}

/// What the page calls through its `Notification` (below).
#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) { note::send(&app, title, body); }

/// The system browser engine has no `Notification` in an app's window: this one hands them to macOS.
const PAGE: &str = r#"
if (location.hostname === 'localhost') {
  class N extends EventTarget {
    static permission = 'granted';
    static requestPermission = async () => 'granted';
    constructor(title, o = {}) { super(); this.title = title; window.__TAURI__.core.invoke('notify', { title, body: o.body || '' }).then(() => { this.onshow && this.onshow(); }, (e) => { this.onerror && this.onerror(e); }); }
    close() {}
  }
  Object.defineProperty(window, 'Notification', { value: N, configurable: true });
}"#;

/// A link to somewhere else opens in the browser, not in this window.
fn outside(u: &tauri::Url) {
    if matches!(u.scheme(), "http" | "https" | "mailto") { Command::new("/usr/bin/open").arg(u.as_str()).spawn().ok(); }
}
fn ours(u: &tauri::Url) -> bool { !matches!(u.scheme(), "http" | "https" | "mailto") || u.host_str() == Some("localhost") }

fn work(app: &AppHandle, what: String) {
    let app = app.clone();
    std::thread::spawn(move || {
        let busy = app.state::<Busy>();
        let Ok(_one) = busy.0.try_lock() else { return };
        log(&app, format!("do: {what}"));
        if app.state::<Guest>().0.load(Ordering::Relaxed) {
            return tell(&app, "This LazyWhale was installed without the app, and the app only shows it. Update it in Settings → Updates.");
        }
        let mut s = load(&app);
        match what.as_str() {
            "release" => { s.source = "release".into(); switch(&app, s); }
            "folder" => if let Some(f) = app.dialog().file().blocking_pick_folder().and_then(|p| p.into_path().ok()) {
                s.source = "folder".into();
                s.folder = Some(f.display().to_string());
                switch(&app, s);
            },
            "restart" => { switch(&app, s); }
            "update" => { let r = update(&app).unwrap_or_else(|e| format!("Could not update: {e}.")); if !r.is_empty() { tell(&app, &r); } }
            _ => {}
        }
    });
}

/// The build's check: the page is there and has drawn something.
fn check(app: &AppHandle) -> ! {
    let t = Instant::now();
    let (tx, rx) = std::sync::mpsc::channel();
    let mut seen = String::new();
    while t.elapsed() < Duration::from_secs(40) {
        std::thread::sleep(Duration::from_millis(500));
        let tx = tx.clone();
        if let Some(w) = app.get_webview_window("main") { w.eval_with_callback("location.host + ' | ' + document.title + ' | ' + (document.getElementById('root')?.innerText.length ?? 0)", move |v| { tx.send(v).ok(); }).ok(); }
        if let Ok(v) = rx.recv_timeout(Duration::from_secs(2)) { seen = v }
        if seen.contains("localhost") && seen.contains("LazyWhale") && !seen.contains("| 0") { break }
    }
    let ok = seen.contains("localhost") && seen.contains("LazyWhale") && !seen.contains("| 0");
    println!("the app's page: {seen}");
    stop(app);
    std::process::exit(if ok { 0 } else { 1 })
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Engine::default())
        .manage(Guest::default())
        .manage(Busy::default())
        .invoke_handler(tauri::generate_handler![notify])
        .setup(|app| {
            let h = app.handle().clone();
            log(&h, "app start");
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into())).title("LazyWhale").inner_size(1280.0, 820.0).visible(!checking()).initialization_script(PAGE)
                .on_navigation(|u| { let ok = ours(u); if !ok { outside(u) } ok })
                .on_new_window(|u, _| { outside(&u); NewWindowResponse::Deny })
                .on_download(|_, e| { if let DownloadEvent::Requested { url, .. } = e { return ours(&url) } true })
                .build()?;
            let item = |id: &str, t: &str| MenuItemBuilder::with_id(id, t).build(app);
            let mine = SubmenuBuilder::new(app, "LazyWhale").item(&item("update", "Check for Updates…")?).separator().hide().hide_others().separator().item(&MenuItemBuilder::with_id("askquit", "Quit LazyWhale").accelerator("Cmd+Q").build(app)?).build()?;
            let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
            let runs = SubmenuBuilder::new(app, "Version").item(&item("release", "Released Version")?).item(&item("folder", "My Own Folder…")?).separator().item(&item("restart", "Restart")?).build()?;
            app.set_menu(MenuBuilder::new(app).items(&[&mine, &edit, &runs]).build()?)?;
            app.on_menu_event(|app, e| {
                let id = e.id().0.clone();
                if id == "askquit" {
                    let a = app.clone();
                    if app.state::<Guest>().0.load(Ordering::Relaxed) { return a.exit(0) }
                    app.dialog().message("Running tasks go on in the background. LazyWhale stops watching them until you open it again.").title("Quit LazyWhale?")
                        .buttons(MessageDialogButtons::OkCancelCustom("Quit".into(), "Cancel".into())).show(move |yes| if yes { a.exit(0) });
                } else { work(app, id) }
            });
            let a = h.clone();
            std::thread::spawn(move || {
                {
                    let busy = a.state::<Busy>();
                    let _one = busy.0.lock().unwrap();
                    let s = load(&a);
                    match start(&a, &s) { Ok(()) => show(&a, s.port), Err(e) => failed(&a, &e) }
                }
                if checking() { check(&a) }
                watch(&a);
            });
            Ok(())
        })
        // Closing the window keeps LazyWhale running; the Dock icon brings it back.
        .on_window_event(|w, e| if let WindowEvent::CloseRequested { api, .. } = e { api.prevent_close(); w.hide().ok(); log(w.app_handle(), "window hidden"); })
        .build(tauri::generate_context!())
        .expect("LazyWhale")
        .run(|app, e| match e {
            RunEvent::Reopen { .. } => { if let Some(w) = app.get_webview_window("main") { w.show().ok(); w.set_focus().ok(); } }
            RunEvent::Exit => { stop(app); log(app, "app end"); }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(tag: &str, name: &str, url: &str, digest: &str) -> String {
        serde_json::json!({ "tag_name": tag, "assets": [{ "name": name, "browser_download_url": url, "digest": digest }] }).to_string()
    }

    #[test]
    fn versions() {
        assert_eq!(plain("20270101.1.0"), "20270101.1");
        assert_eq!(plain("20270101.10.0"), "20270101.10");
        assert!(nums("20270101.10") > nums("20270101.9"));
        assert!(nums("20270102.1") > nums("20270101.9"));
        assert!(nums("20270101.1") > nums("0.1.1"), "newer than the first test build");
        assert!(nums("20270101.1") <= nums(&plain("20270101.1.0")), "the same one is not an update");
    }

    #[test]
    fn the_file_for_this_computer() {
        let (name, url, sum) = ("LazyWhale-20270101.2-macos-arm64.dmg", format!("{FILES}v20270101.2/x.dmg"), format!("sha256:{}", "a".repeat(64)));
        let r = release_for(&feed("v20270101.2", name, &url, &sum), "macos-arm64").unwrap();
        assert_eq!((r.version.as_str(), r.url.as_str(), r.sha256.len()), ("20270101.2", url.as_str(), 64));
        assert!(release_for(&feed("v20270101.2", name, &url, &sum), "macos-x64").is_err(), "no build for this chip");
        assert!(release_for(&feed("v20270101.2", name, "https://example.com/x.dmg", &sum), "macos-arm64").is_err(), "a file from elsewhere");
        assert!(release_for(&feed("v20270101.2", name, &url, "sha256:abc"), "macos-arm64").is_err(), "no checksum");
        assert!(release_for(&feed("v../../x", name, &url, &sum), "macos-arm64").is_err(), "a version that is a path");
    }

    /// Runs with a real image only: LAZYWHALE_TEST_DMG=… cargo test
    #[test]
    fn the_engine_out_of_an_image() {
        let Some(from) = std::env::var_os("LAZYWHALE_TEST_DMG") else { return };
        let d = std::env::temp_dir().join(format!("lazywhale-dmg-{}", std::process::id()));
        let (dmg, to) = (d.join("new.dmg"), d.join("new"));
        std::fs::create_dir_all(&to).unwrap();
        std::fs::copy(from, &dmg).unwrap();
        unpack_dmg(&dmg, &to).unwrap();
        assert!(to.join("bin/node").exists() && to.join("lazywhale/app/VERSION").exists());
        assert!(!d.join("new.mount").exists(), "nothing stays mounted");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
