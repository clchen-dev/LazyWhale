// LazyWhale's Mac app: a window around the LazyWhale server (the "engine", packed inside the app with its own Node and
// tmux). Where a LazyWhale already runs on this Mac (installed with scripts/setup.sh), the app only shows that one.
// Everything it keeps is in ~/.local/share/lazywhale-mac: app.json (settings), app.log, server.log, engines/.
// LAZYWHALE_MAC_CHECK=1 (the build's own check): no window, no messages; loads the page, prints its title, ends.
mod words;
use words::say;

use std::io::{Read, Write};
use std::net::TcpStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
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
    /// Updates go to the newest test version, not only to stable ones.
    test: bool,
    /// While the app is open, the Mac does not go to sleep by itself.
    awake: bool,
    port: u16,
}
impl Default for Settings {
    fn default() -> Self {
        Settings { source: "release".into(), folder: None, version: None, test: false, awake: false, port: 8860 }
    }
}

#[derive(Default)]
struct Engine(Mutex<Option<Child>>);
/// A LazyWhale that is not ours answers on the port: it is shown, never stopped, switched or updated.
#[derive(Default)]
struct Guest(AtomicBool);
/// "Quit LazyWhale?" is open: a second ⌘Q brings that one forward instead of putting another on top.
#[derive(Default)]
struct Asking(AtomicBool);

/// The newest stable release, as GitHub describes it: its tag, its files and their checksums. Every merge is a test version
/// (a pre-release on GitHub, which "latest" leaves out) until somebody makes it the stable one (.github/workflows/release-promote.yml).
const FEED: &str = "https://api.github.com/repos/clchen-dev/LazyWhale/releases/latest";
/// The newest releases of both kinds.
const ALL: &str = "https://api.github.com/repos/clchen-dev/LazyWhale/releases?per_page=30";
const FILES: &str = "https://github.com/clchen-dev/LazyWhale/releases/download/";
/// The public half of the key a release is signed with (scripts/sign-release.mjs). GitHub alone is not believed: whoever
/// could replace a file there could replace its checksum too.
const UPDATE_KEY: &str = include_str!("../update-key.txt");
/// Counted up when this app itself changes in a way an engine needs. An update brings only a new engine, so a release
/// with a higher number tells the person to download the app again.
const SHELL: &str = include_str!("../shell.txt");
/// As in the name of a release's file: LazyWhale-<version>-<platform>.dmg.
const PLATFORM: &str = if cfg!(target_arch = "aarch64") { "macos-arm64" } else { "macos-x64" };

fn checking() -> bool { std::env::var_os("LAZYWHALE_MAC_CHECK").is_some() }

/// "Get Test Versions" in the menu.
struct TestItem(Mutex<Option<CheckMenuItem<tauri::Wry>>>);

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

/// Quit: asks the engine to end the tasks and then itself (app/server/src/core/leaving.ts onAppQuit), and waits for that.
/// What was at work goes on when LazyWhale is opened again. An engine from before this says nothing and is only stopped.
fn quit_tasks(app: &AppHandle) -> bool {
    let Some(mut c) = app.state::<Engine>().0.lock().unwrap().take() else { return true };
    let heard = support(app).join("quit-heard");
    std::fs::remove_file(&heard).ok();
    let t = Instant::now();
    if c.stdin.as_mut().is_some_and(|i| i.write_all(b"quit\n").and_then(|_| i.flush()).is_ok()) {
        while t.elapsed() < Duration::from_secs(40) && (heard.exists() || t.elapsed() < Duration::from_secs(3)) {
            if matches!(c.try_wait(), Ok(Some(_))) { break }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    let ended = matches!(c.try_wait(), Ok(Some(_)));
    log(app, format!("quit: the engine {} after {} ms", if ended { "ended" } else if heard.exists() { "did not end" } else { "did not answer" }, t.elapsed().as_millis()));
    std::fs::remove_file(&heard).ok();
    // What is left of its group, and the whole of it when it did not end.
    *app.state::<Engine>().0.lock().unwrap() = Some(c);
    stop(app);
    ended
}

fn unpack(pack: &Path, to: &Path) -> Result<(), String> {
    run("/usr/bin/tar", &["-xJf", pack.to_str().unwrap(), "-C", to.to_str().unwrap()]).map(|_| ())
}

/// Who signed a program, as Apple names them: the team of a Developer ID. None for a build without an Apple account.
fn team(of: &Path) -> Option<String> {
    let o = Command::new("/usr/bin/codesign").args(["-dv", of.to_str()?]).output().ok()?;
    team_in(&String::from_utf8_lossy(&o.stderr))
}
fn team_in(said: &str) -> Option<String> {
    said.lines().find_map(|l| l.strip_prefix("TeamIdentifier=")).map(str::trim).filter(|t| t.len() == 10 && t.chars().all(|c| c.is_ascii_alphanumeric())).map(String::from)
}
/// The app in one piece, as it was signed and under this app's name; with a team, by that team's Developer ID.
fn sealed(bundle: &Path, id: &str, by: Option<&str>) -> Result<(), String> {
    let path = bundle.to_str().ok_or_else(|| say("a path that is not text", &[]))?;
    let mut must = format!("-R=identifier \"{id}\"");
    // The two fields are Apple's marks for a Developer ID and its issuer.
    if let Some(t) = by { must += &format!(" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = \"{t}\"") }
    let mut args = vec!["--verify", &must];
    // Not for the app itself: --strict also refuses what Finder adds to an app, such as a colour tag.
    if by.is_some() { args.push("--strict") }
    args.push(path);
    run("/usr/bin/codesign", &args).map(|_| ()).map_err(|_| say("it is not signed by the maker of this app, or was changed after it was signed", &[]))
}
/// This app's own folder: …/LazyWhale.app.
fn own_bundle() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().and_then(|p| p.canonicalize()).map_err(|e| e.to_string())?;
    exe.ancestors().nth(3).map(Path::to_path_buf).ok_or_else(|| say("the app is not in one piece", &[]))
}

/// The engine that came with the app is packed inside it: unpacked at the first start of this app version.
fn unpack_own(app: &AppHandle, engines: &Path) -> Result<PathBuf, String> {
    let to = engines.join(format!("app-{}", own_version(app)));
    if to.exists() { return Ok(to) }
    let t = Instant::now();
    let tmp = engines.join("own");
    std::fs::remove_dir_all(&tmp).ok();
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let bundle = own_bundle()?;
    sealed(&bundle, &app.config().identifier, None)?;
    unpack(&bundle.join("Contents/Resources/engine.txz"), &tmp)?;
    // A browser marks the app as downloaded, tar hands that mark to each file it unpacks, and macOS then kills the engine
    // although you have already allowed the app. So it is taken off this one folder, whose content the seal just covered.
    // A fetched update never gets the mark.
    run("/usr/bin/xattr", &["-dr", "com.apple.quarantine", tmp.to_str().unwrap()])?;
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
        _ => return Err(say("another program uses port {}", &[&s.port.to_string()])),
    }
    let engines = support(app).join("engines");
    // A newer app brings a newer engine than the one fetched before.
    let own = own_version(app);
    let fetched = s.version.as_ref().filter(|v| nums(v) > nums(&own)).map(|v| engines.join(v)).filter(|p| p.exists());
    let release = match fetched { Some(p) => p, None => unpack_own(app, &engines)? };
    // Your own folder runs with the app's Node and tmux, so nothing else has to be installed.
    let code = match (s.source.as_str(), &s.folder) { ("folder", Some(f)) => PathBuf::from(f), _ => release.join("lazywhale") };
    if !code.join("app/node_modules/tsx").exists() || !code.join("app/web/dist").exists() {
        return Err(say("{} is not a LazyWhale folder that is ready to run: in its app folder, run npm install and npm run build first", &[&code.display().to_string()]));
    }
    let home = app.path().home_dir().unwrap();
    let out = std::fs::OpenOptions::new().create(true).append(true).open(support(app).join("server.log")).map_err(|e| e.to_string())?;
    let t = Instant::now();
    let child = Command::new(release.join("bin/node"))
        .arg(code.join("app/node_modules/tsx/dist/cli.mjs")).arg(code.join("app/server/src/index.ts"))
        .current_dir(&code)
        .env("PATH", format!("{}:{h}/.local/bin:/opt/homebrew/bin:/usr/local/bin:{h}/.local/share/lazywhale-tools/bin:/usr/bin:/bin:/usr/sbin:/sbin", release.join("bin").display(), h = home.display()))
        .env("LANG", "en_US.UTF-8").env("NODE_ENV", "production").env("LAZYWHALE_PORT", s.port.to_string())
        .env("LAZYWHALE_APP", support(app).join("quit-heard"))
        .stdin(Stdio::piped()).stdout(out.try_clone().unwrap()).stderr(out)
        .process_group(0).spawn().map_err(|e| format!("{}: {e}", code.display()))?;
    std::fs::write(pid_file(app), child.id().to_string()).ok();
    *app.state::<Engine>().0.lock().unwrap() = Some(child);
    while t.elapsed() < Duration::from_secs(60) {
        if port(s.port) == Port::LazyWhale {
            log(app, format!("engine up in {} ms from {}", t.elapsed().as_millis(), code.display()));
            return Ok(());
        }
        if let Some(c) = app.state::<Engine>().0.lock().unwrap().as_mut() {
            if let Ok(Some(x)) = c.try_wait() { return Err(say("it ended at once ({})", &[&x.to_string()])) }
        }
        std::thread::sleep(Duration::from_millis(60));
    }
    Err(say("it did not answer within a minute", &[]))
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
    app.dialog().message(text).title("LazyWhale").buttons(MessageDialogButtons::OkCustom(say("OK", &[]))).show(|_| {});
}

/// The start failed: the window says so instead of "Starting…".
fn failed(app: &AppHandle, e: &str) {
    stop(app);
    let text = say("LazyWhale did not start: {}. Its log is {}.", &[e, &support(app).join("server.log").display().to_string()]);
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
        let r = if ends.len() > 3 { Err(say("it keeps ending by itself", &[])) } else { start(app, &s) };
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
                tell(app, &say("That version did not start ({}), and the one before did not either ({}). LazyWhale is not running now. What went wrong is in {}.", &[&e, &b, &support(app).join("server.log").display().to_string()]));
                return false;
            }
            show(app, old.port);
            tell(app, &say("That version did not start ({}). The one before is running again.", &[&e]));
            false
        }
    }
}

fn run(cmd: &str, args: &[&str]) -> Result<String, String> {
    let o = Command::new(cmd).args(args).output().map_err(|e| e.to_string())?;
    if o.status.success() { Ok(String::from_utf8_lossy(&o.stdout).trim().to_string()) } else { Err(format!("{cmd}: {}", String::from_utf8_lossy(&o.stderr).trim())) }
}

#[derive(Debug)]
struct Release { version: String, url: String, sha256: String, shell: u32 }

/// What the maker signed about a release. It is a comment in the release's notes: <!-- lazywhale-update:v1 text.signature -->
#[derive(Deserialize)]
struct Signed { version: String, shell: u32, files: std::collections::HashMap<String, String> }
fn signed(notes: &str, key: &str) -> Result<Signed, String> {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine as _};
    use ed25519_dalek::{Signature, VerifyingKey};
    let no = || say("the release is not signed by the maker of LazyWhale", &[]);
    let key: [u8; 32] = B64.decode(key.trim()).ok().and_then(|k| k.try_into().ok()).ok_or_else(no)?;
    let key = VerifyingKey::from_bytes(&key).map_err(|_| no())?;
    let (text, signature) = notes.split_once("<!-- lazywhale-update:v1 ").and_then(|(_, r)| r.split_once(" -->")).and_then(|(l, _)| l.split_once('.')).ok_or_else(no)?;
    let (text, signature) = (B64.decode(text).map_err(|_| no())?, Signature::from_slice(&B64.decode(signature).map_err(|_| no())?).map_err(|_| no())?);
    key.verify_strict(&[b"lazywhale-update:v1:", &text[..]].concat(), &signature).map_err(|_| no())?;
    serde_json::from_slice(&text).map_err(|_| no())
}

/// The newest of the releases GitHub lists, test versions too. It lists them by when they were made, which is not always the order of their versions.
fn newest(list: &str) -> Result<String, String> {
    let all: Vec<serde_json::Value> = serde_json::from_str(list).map_err(|_| say("the list of releases is written in a way this app does not know", &[]))?;
    let version = |r: &serde_json::Value| r["tag_name"].as_str().and_then(|t| t.strip_prefix('v')).filter(|v| v.split('.').all(|p| p.parse::<u64>().is_ok())).map(nums);
    all.into_iter().filter(|r| r["draft"] != true && version(r).is_some()).max_by_key(version).map(|r| r.to_string()).ok_or_else(|| say("there is no version to download yet", &[]))
}

/// What to say when there is nothing to fetch. Somebody who leaves the test versions stays on the one they have until a stable one is newer.
fn nothing_newer(now: &str, newest: &str, test: bool) -> String {
    if !test && nums(now) > nums(newest) { return say("{} is a test version, newer than the stable version {}. The next stable version that is newer will be offered here.", &[now, newest]) }
    say("{} is the newest version.", &[now])
}

/// The file of a release for this kind of computer: GitHub says where it is, the signed text says what it must be.
fn release_for(feed: &str, platform: &str, key: &str) -> Result<Release, String> {
    #[derive(Deserialize)]
    struct Asset { name: String, browser_download_url: String }
    #[derive(Deserialize)]
    struct Feed { tag_name: String, #[serde(default)] body: Option<String>, assets: Vec<Asset> }
    let unknown = || say("the release is described in a way this app does not know", &[]);
    let feed: Feed = serde_json::from_str(feed).map_err(|_| unknown())?;
    let version = feed.tag_name.strip_prefix('v').unwrap_or_default().to_string();
    if !version.starts_with(|c: char| c.is_ascii_digit()) || !version.chars().all(|c| c.is_ascii_digit() || c == '.') { return Err(unknown()) }
    let signed = signed(feed.body.as_deref().unwrap_or_default(), key)?;
    // An older release, signed in its time, under a newer name.
    if signed.version != version { return Err(say("the release is not the one its signature is for", &[])) }
    let name = format!("LazyWhale-{version}-{platform}.dmg");
    let f = feed.assets.into_iter().find(|a| a.name == name).ok_or_else(|| say("the newest release has no build for this Mac", &[]))?;
    let sha256 = signed.files.get(platform).filter(|d| d.len() == 64 && d.chars().all(|c| c.is_ascii_hexdigit())).ok_or_else(|| say("the newest release has no signed build for this Mac", &[]))?.to_lowercase();
    if !f.browser_download_url.starts_with(FILES) { return Err(unknown()) }
    Ok(Release { version, url: f.browser_download_url, sha256, shell: signed.shell })
}

/// Unpacks the engine out of a downloaded disk image, without the image showing up in Finder. An app signed with a
/// Developer ID takes it only from an app of the same team.
fn unpack_dmg(dmg: &Path, to: &Path, id: &str, by: Option<&str>) -> Result<(), String> {
    let at = dmg.with_extension("mount");
    std::fs::create_dir_all(&at).map_err(|e| e.to_string())?;
    run("/usr/bin/hdiutil", &["attach", "-quiet", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", at.to_str().unwrap(), dmg.to_str().unwrap()])?;
    let bundle = at.join("LazyWhale.app");
    let done = sealed(&bundle, id, by).and_then(|_| unpack(&bundle.join("Contents/Resources/engine.txz"), to));
    run("/usr/bin/hdiutil", &["detach", "-quiet", "-force", at.to_str().unwrap()]).ok();
    std::fs::remove_dir(&at).ok();
    done
}

/// Fetches the newest release beside the one in use, checks it, and switches to it.
fn update(app: &AppHandle) -> Result<String, String> {
    let mut s = load(app);
    let feed = run("/usr/bin/curl", &["-fsSL", "--proto", "=https", if s.test { ALL } else { FEED }])
        .map_err(|e| if !s.test && e.contains("404") { say("there is no stable version yet", &[]) } else { say("the list of releases could not be read", &[]) })?;
    let feed = if s.test { newest(&feed)? } else { feed };
    let new = release_for(&feed, PLATFORM, UPDATE_KEY)?;
    let own = own_version(app);
    let now = s.version.clone().filter(|v| nums(v) > nums(&own)).unwrap_or(own);
    if nums(&new.version) <= nums(&now) { return Ok(nothing_newer(&now, &new.version, s.test)) }
    bring(&new, &support(app).join("engines"), &app.config().identifier, team(&own_bundle()?).as_deref(), |url, to| {
        run("/usr/bin/curl", &["-fsSL", "--proto", "=https", "-o", to.to_str().unwrap(), url]).map(|_| ())
    })?;
    s.version = Some(new.version.clone());
    s.source = "release".into();
    if !switch(app, s) { return Ok(String::new()) } // switch has told already
    let version = new.version;
    if new.shell > SHELL.trim().parse().unwrap_or(0) { return Ok(say("Updated to {}. This release also has a newer app around it: download it from github.com/clchen-dev/LazyWhale/releases and drag it onto Applications.", &[&version])) }
    Ok(say("Updated to {}.", &[&version]))
}

/// Puts a release's engine beside the others, as `dir/<version>`. Until every check has passed nothing has that name, and
/// the engine in use is not touched.
fn bring(new: &Release, dir: &Path, id: &str, by: Option<&str>, get: impl Fn(&str, &Path) -> Result<(), String>) -> Result<(), String> {
    let Release { version, url, sha256, .. } = new;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let (pack, tmp, done) = (dir.join("new.dmg"), dir.join("new"), dir.join(version));
    std::fs::remove_dir_all(&tmp).ok();
    std::fs::remove_dir_all(&done).ok();
    get(url, &pack)?;
    let sum = run("/usr/bin/shasum", &["-a", "256", pack.to_str().unwrap()])?;
    if sum.split_whitespace().next() != Some(sha256.as_str()) { std::fs::remove_file(&pack).ok(); return Err(say("the download is damaged or was changed", &[])) }
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let unpacked = unpack_dmg(&pack, &tmp, id, by);
    std::fs::remove_file(&pack).ok();
    unpacked?;
    if std::fs::read_to_string(tmp.join("lazywhale/app/VERSION")).ok().as_deref().map(str::trim) != Some(version.as_str()) { return Err(say("the download holds another version", &[])) }
    std::fs::rename(&tmp, &done).map_err(|e| e.to_string())
}

/// Notifications, shown by macOS as LazyWhale's own. macOS asks the person once; after a "no" only System Settings changes it.
mod note {
    use super::*;
    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
    use objc2_foundation::{ns_string, NSDictionary, NSError, NSString};
    use objc2_user_notifications::*;
    use std::sync::mpsc::{channel, Receiver};

    fn words(e: *mut NSError) -> Option<String> { unsafe { e.as_ref() }.map(|e| e.localizedDescription().to_string()) }
    fn center() -> Retained<UNUserNotificationCenter> { UNUserNotificationCenter::currentNotificationCenter() }
    fn wait<T>(r: Receiver<T>, secs: u64) -> Result<T, String> { r.recv_timeout(Duration::from_secs(secs)).map_err(|_| say("macOS did not answer", &[])) }

    define_class!(
        // SAFETY: NSObject has no subclassing rules, and the class has no Drop.
        #[unsafe(super(NSObject))]
        #[ivars = AppHandle]
        struct Delegate;
        unsafe impl NSObjectProtocol for Delegate {}
        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            /// Without this, macOS shows nothing while LazyWhale's own window is in front.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(&self, _: &UNUserNotificationCenter, _: &UNNotification, done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
                done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List | UNNotificationPresentationOptions::Sound,));
            }
            /// A click: the window comes forward, and its page goes to what the notification is about.
            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn clicked(&self, _: &UNUserNotificationCenter, r: &UNNotificationResponse, done: &DynBlock<dyn Fn()>) {
                let request = r.notification().request();
                let link = request.content().userInfo().objectForKey(ns_string!("link").as_ref()).and_then(|v| v.downcast::<NSString>().ok()).map(|v| v.to_string()).unwrap_or_default();
                let detail = serde_json::json!({ "tag": request.identifier().to_string(), "link": link }).to_string();
                if let Some(w) = self.ivars().get_webview_window("main") {
                    w.show().ok(); w.unminimize().ok(); w.set_focus().ok();
                    w.eval(format!("window.dispatchEvent(new CustomEvent('lazywhale-note', {{ detail: {detail} }}))")).ok();
                }
                done.call(());
            }
        }
    );

    /// Before the window: a click that started the app is told to the delegate right away.
    pub fn listen(app: &AppHandle) {
        let d = Delegate::alloc().set_ivars(app.clone());
        let d: Retained<Delegate> = unsafe { msg_send![super(d), init] };
        center().setDelegate(Some(ProtocolObject::from_ref(&*d)));
        std::mem::forget(d); // the center keeps only a weak reference; this one lives as long as the app
    }

    /// "default" (macOS has not asked yet), "denied" or "granted": the page's own words for it.
    pub fn state() -> Result<String, String> {
        let (tx, rx) = channel();
        center().getNotificationSettingsWithCompletionHandler(&RcBlock::new(move |s: std::ptr::NonNull<UNNotificationSettings>| {
            let s = unsafe { s.as_ref() }.authorizationStatus();
            tx.send(if s == UNAuthorizationStatus::NotDetermined { "default" } else if s == UNAuthorizationStatus::Denied { "denied" } else { "granted" }).ok();
        }));
        wait(rx, 5).map(String::from)
    }
    /// macOS' question. It stays until the person answers, so this waits long.
    pub fn ask(app: &AppHandle) -> Result<String, String> {
        let (tx, rx) = channel();
        let a = app.clone();
        center().requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge, &RcBlock::new(move |_: Bool, e: *mut NSError| {
            if let Some(e) = words(e) { log(&a, format!("notifications: {e}")) }
            tx.send(()).ok();
        }));
        wait(rx, 300)?;
        state()
    }
    /// The same `tag` replaces an earlier one. Answers only once macOS took it, or said why not.
    pub fn show(app: &AppHandle, title: &str, body: &str, tag: &str, link: &str) -> Result<(), String> {
        let c = UNMutableNotificationContent::new();
        c.setTitle(&NSString::from_str(title));
        c.setBody(&NSString::from_str(body));
        c.setSound(Some(&UNNotificationSound::defaultSound()));
        let link = NSString::from_str(link);
        let info: Retained<NSDictionary<NSString, NSString>> = NSDictionary::from_slices(&[ns_string!("link")], &[&*link]);
        let info: &NSDictionary<AnyObject, AnyObject> = unsafe { &*(Retained::as_ptr(&info).cast()) };
        unsafe { c.setUserInfo(info) };
        let (tx, rx) = channel();
        let r = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(tag), &c, None);
        center().addNotificationRequest_withCompletionHandler(&r, Some(&RcBlock::new(move |e: *mut NSError| { tx.send(words(e)).ok(); })));
        match wait(rx, 5)? { None => Ok(()), Some(e) => { log(app, format!("notification not shown: {e}")); Err(e) } }
    }
}

// What the page calls (PAGE, below). Async: each waits for macOS, and the window must not.
#[tauri::command(async)]
fn note_show(app: AppHandle, title: String, body: String, tag: String, link: String) -> Result<(), String> { note::show(&app, &title, &body, &tag, &link) }
#[tauri::command(async)]
fn note_state() -> Result<String, String> { note::state() }
#[tauri::command(async)]
fn note_ask(app: AppHandle) -> Result<String, String> { note::ask(&app) }
/// LazyWhale's own page in System Settings → Notifications.
#[tauri::command(async)]
fn note_settings(app: AppHandle) {
    let id = &app.config().identifier;
    Command::new("/usr/bin/open").arg(format!("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={id}")).spawn().ok();
}
// WebKit can refuse capture before macOS has ever asked. Ask the OS directly on a recording gesture.
#[link(name = "AVFoundation", kind = "framework")]
extern "C" {
    static AVMediaTypeAudio: *const objc2_foundation::NSString;
}

fn microphone_status() -> isize {
    use objc2::{class, msg_send};
    unsafe { msg_send![class!(AVCaptureDevice), authorizationStatusForMediaType: AVMediaTypeAudio] }
}

#[tauri::command(async)]
fn mic_ask() -> Result<&'static str, String> {
    use objc2::{class, msg_send, runtime::Bool};
    if microphone_status() == 0 {
        let (tx, rx) = std::sync::mpsc::channel();
        let answer = block2::RcBlock::new(move |_: Bool| { tx.send(()).ok(); });
        unsafe {
            let _: () = msg_send![class!(AVCaptureDevice), requestAccessForMediaType: AVMediaTypeAudio, completionHandler: &*answer];
        }
        rx.recv_timeout(Duration::from_secs(300)).map_err(|_| say("macOS did not answer", &[]))?;
    }
    mic_result(microphone_status())
}

fn mic_result(status: isize) -> Result<&'static str, String> {
    match status {
        3 => Ok("granted"),
        2 => Ok("denied"),
        1 => Ok("restricted"),
        _ => Err("Unknown microphone authorization".into()),
    }
}

/// System Settings → Privacy & Security → Microphone.
#[tauri::command(async)]
fn mic_settings() {
    Command::new("/usr/bin/open").arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone").spawn().ok();
}

/// What the app does for the Mac around it (Settings → General): no sleep while it is open, and opening at login.
mod system {
    use super::*;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_foundation::{ns_string, NSError, NSString};

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPMAssertionCreateWithName(kind: *const NSString, level: u32, name: *const NSString, id: *mut u32) -> i32;
        fn IOPMAssertionRelease(id: u32) -> i32;
    }
    #[link(name = "ServiceManagement", kind = "framework")]
    extern "C" {}

    /// macOS' number for the request in force. macOS drops it by itself when the app ends, however it ends.
    #[derive(Default)]
    pub struct Awake(Mutex<Option<u32>>);
    impl Awake {
        /// Only sleep for want of use: the screen may turn off, and a closed lid or an empty battery still puts the Mac to sleep.
        pub fn set(&self, on: bool) -> Result<(), String> {
            let mut now = self.0.lock().unwrap();
            if on && now.is_none() {
                let mut id = 0;
                // SAFETY: NSString is toll-free bridged to the CFString asked for; 255 is kIOPMAssertionLevelOn.
                let r = unsafe { IOPMAssertionCreateWithName(ns_string!("PreventUserIdleSystemSleep"), 255, ns_string!("LazyWhale: Keep this Mac awake"), &mut id) };
                if r != 0 { return Err(say("macOS refused ({})", &[&format!("{r:#x}")])) }
                *now = Some(id);
            } else if !on {
                if let Some(id) = now.take() { unsafe { IOPMAssertionRelease(id) }; }
            }
            Ok(())
        }
        pub fn on(&self) -> bool { self.0.lock().unwrap().is_some() }
    }

    fn service() -> *mut AnyObject { unsafe { msg_send![class!(SMAppService), mainAppService] } }
    /// "on", "off", or "blocked": turned off in System Settings → General → Login Items, where only the person turns it on again.
    pub fn login() -> &'static str {
        let s: isize = unsafe { msg_send![service(), status] };
        match s { 1 => "on", 2 => "blocked", _ => "off" }
    }
    pub fn set_login(on: bool) -> Result<(), String> {
        let mut e: *mut NSError = std::ptr::null_mut();
        let ok: Bool = unsafe { if on { msg_send![service(), registerAndReturnError: &mut e] } else { msg_send![service(), unregisterAndReturnError: &mut e] } };
        if ok.as_bool() || login() == "blocked" { return Ok(()) }
        Err(unsafe { e.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_else(|| say("macOS refused", &[])))
    }
}
#[derive(Serialize)]
struct Mac { login: &'static str, awake: bool }
#[tauri::command(async)]
fn mac_state(app: AppHandle) -> Mac { Mac { login: system::login(), awake: app.state::<system::Awake>().on() } }
#[tauri::command(async)]
fn mac_awake(app: AppHandle, on: bool) -> Result<Mac, String> {
    app.state::<system::Awake>().set(on)?;
    let mut s = load(&app); s.awake = on; save(&app, &s);
    log(&app, format!("keep this Mac awake: {on}"));
    Ok(mac_state(app))
}
#[tauri::command(async)]
fn mac_login(app: AppHandle, on: bool) -> Result<Mac, String> {
    system::set_login(on).inspect_err(|e| log(&app, format!("open at login: {e}")))?;
    log(&app, format!("open at login: {}", system::login()));
    Ok(mac_state(app))
}
/// System Settings → General → Login Items.
#[tauri::command(async)]
fn login_settings() {
    Command::new("/usr/bin/open").arg("x-apple.systempreferences:com.apple.LoginItems-Settings.extension").spawn().ok();
}

/// The system browser engine has no `Notification` in an app's window. `lazywhaleApp.notes` is what LazyWhale's page uses;
/// the `Notification` beside it is for a page from before that.
const PAGE: &str = r#"
if (location.hostname === 'localhost') {
  const call = (c, a) => window.__TAURI__.core.invoke(c, a);
  let now = 'default', n = 0;
  const keep = (p) => p.then((s) => (now = s));
  const notes = {
    state: () => keep(call('note_state')),
    ask: () => keep(call('note_ask')),
    settings: () => call('note_settings'),
    show: (o) => call('note_show', { title: o.title, body: o.body || '', tag: o.tag || `note-${Date.now()}-${++n}`, link: o.link || '' }),
  };
  Object.defineProperty(window, 'lazywhaleApp', { value: {
    notes, mic: { ask: () => call('mic_ask'), settings: () => call('mic_settings') },
    mac: { state: () => call('mac_state'), awake: (on) => call('mac_awake', { on }), login: (on) => call('mac_login', { on }), loginSettings: () => call('login_settings') },
  } });
  class N extends EventTarget {
    static get permission() { return now; }
    static requestPermission = () => notes.ask();
    constructor(title, o = {}) {
      super();
      this.title = title;
      const tag = o.tag || `note-${Date.now()}-${++n}`;
      addEventListener('lazywhale-note', (e) => { if (e.detail.tag === tag) this.onclick?.(e); });
      notes.show({ title, body: o.body, tag }).then(() => this.onshow?.(), (e) => this.onerror?.(e));
    }
    close() {}
  }
  Object.defineProperty(window, 'Notification', { value: N, configurable: true });
  const look = () => void notes.state().catch(() => {});
  look(); addEventListener('focus', look);
}"#;

/// A link to somewhere else opens in the browser, not in this window.
fn outside(u: &tauri::Url) {
    if matches!(u.scheme(), "http" | "https" | "mailto") { Command::new("/usr/bin/open").arg(u.as_str()).spawn().ok(); }
}
/// Only LazyWhale's own page stays in the window: what is shown there may use the app's commands, and another program's
/// page on this Mac (a dev server on localhost:3000) may not.
fn ours(u: &tauri::Url, port: u16) -> bool {
    match u.scheme() { "http" => u.host_str() == Some("localhost") && u.port_or_known_default() == Some(port), "tauri" | "about" | "blob" => true, _ => false }
}

fn mark(app: &AppHandle) { if let Some(i) = app.state::<TestItem>().0.lock().unwrap().as_ref() { i.set_checked(load(app).test).ok(); } }

/// The menu in the language in use. Made again when that changes.
fn menu(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, t: String| MenuItemBuilder::with_id(id, t).build(app);
    let test = CheckMenuItemBuilder::with_id("test", say("Get Test Versions", &[])).checked(load(app).test).build(app)?;
    let quit = MenuItemBuilder::with_id("askquit", say("Quit LazyWhale", &[])).accelerator("Cmd+Q").build(app)?;
    let mine = SubmenuBuilder::new(app, "LazyWhale").item(&item("update", say("Check for Updates…", &[]))?).item(&test).separator()
        .hide_with_text(say("Hide LazyWhale", &[])).hide_others_with_text(say("Hide Others", &[])).separator().item(&quit).build()?;
    let edit = SubmenuBuilder::new(app, say("Edit", &[])).undo_with_text(say("Undo", &[])).redo_with_text(say("Redo", &[])).separator()
        .cut_with_text(say("Cut", &[])).copy_with_text(say("Copy", &[])).paste_with_text(say("Paste", &[])).select_all_with_text(say("Select All", &[])).build()?;
    let runs = SubmenuBuilder::new(app, say("Version", &[])).item(&item("release", say("Released Version", &[]))?).item(&item("folder", say("My Own Folder…", &[]))?).separator()
        .item(&item("restart", say("Restart", &[]))?).build()?;
    app.set_menu(MenuBuilder::new(app).items(&[&mine, &edit, &runs]).build()?)?;
    *app.state::<TestItem>().0.lock().unwrap() = Some(test);
    Ok(())
}

fn work(app: &AppHandle, what: String) {
    let app = app.clone();
    std::thread::spawn(move || {
        let busy = app.state::<Busy>();
        // A click turns the mark over by itself: afterwards it shows what is saved, also when nothing was done.
        let Ok(_one) = busy.0.try_lock() else { mark(&app); return };
        log(&app, format!("do: {what}"));
        if what == "test" {
            let mut s = load(&app);
            s.test = !s.test;
            save(&app, &s);
            return mark(&app);
        }
        if app.state::<Guest>().0.load(Ordering::Relaxed) {
            return tell(&app, &say("This LazyWhale was installed without the app, and the app only shows it. Update it in Settings → Updates.", &[]));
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
            "update" => { let r = update(&app).unwrap_or_else(|e| say("Could not update: {}.", &[&e])); if !r.is_empty() { tell(&app, &r); } }
            _ => {}
        }
    });
}

/// The build's check: the page is there and has drawn something, and the engine ends when the app is quit.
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
    let t = Instant::now();
    let quit = quit_tasks(app);
    println!("quit: {} in {} ms", if quit { "the engine ended by itself" } else { "the engine did not hear it" }, t.elapsed().as_millis());
    std::process::exit(if ok && quit { 0 } else { 1 })
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Engine::default())
        .manage(Guest::default())
        .manage(Asking::default())
        .manage(Busy::default())
        .manage(TestItem(Mutex::new(None)))
        .manage(system::Awake::default())
        .invoke_handler(tauri::generate_handler![note_show, note_state, note_ask, note_settings, mic_ask, mic_settings, mac_state, mac_awake, mac_login, login_settings])
        .setup(|app| {
            let h = app.handle().clone();
            log(&h, "app start");
            words::read(&support(&h));
            // The page that waits for the engine (ui/index.html).
            let wait = format!("if (location.protocol === 'tauri:') addEventListener('DOMContentLoaded', () => {{ document.getElementById('s').textContent = {}; }});", serde_json::to_string(&say("Starting LazyWhale…", &[])).unwrap());
            if !checking() { note::listen(&h) }
            if load(&h).awake && !checking() { if let Err(e) = h.state::<system::Awake>().set(true) { log(&h, format!("keep this Mac awake: {e}")) } }
            let at = load(&h).port;
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into())).title("LazyWhale").inner_size(1280.0, 820.0).visible(!checking()).initialization_script(PAGE).initialization_script(wait)
                .on_navigation(move |u| { let ok = ours(u, at); if !ok { outside(u) } ok })
                .on_new_window(|u, _| { outside(&u); NewWindowResponse::Deny })
                .on_download(move |_, e| { if let DownloadEvent::Requested { url, .. } = e { return ours(&url, at) } true })
                .build()?;
            menu(&h)?;
            app.on_menu_event(|app, e| {
                let id = e.id().0.clone();
                if id == "askquit" {
                    let a = app.clone();
                    if app.state::<Guest>().0.load(Ordering::Relaxed) { return a.exit(0) }
                    // On the window, so that it cannot get lost behind another app's.
                    let w = app.get_webview_window("main");
                    if let Some(w) = &w { w.show().ok(); w.unminimize().ok(); w.set_focus().ok(); }
                    if app.state::<Asking>().0.swap(true, Ordering::Relaxed) { return }
                    let mut ask = app.dialog().message(say("Tasks and automations stop too. Tasks go on from where they were when you open LazyWhale again.\n\nTo leave them running, close the window instead.", &[])).title(say("Quit LazyWhale?", &[]))
                        .buttons(MessageDialogButtons::OkCancelCustom(say("Quit", &[]), say("Cancel", &[])));
                    if let Some(w) = &w { ask = ask.parent(w); }
                    ask.show(move |yes| {
                        if !yes { a.state::<Asking>().0.store(false, Ordering::Relaxed); return }
                        // Beside the window, which says that the tasks are being stopped. `Asking` stays on: a second ⌘Q changes nothing.
                        std::thread::spawn(move || { quit_tasks(&a); a.exit(0) });
                    });
                } else { work(app, id) }
            });
            // The language was changed in LazyWhale's settings: the menu follows within two seconds.
            let a = h.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(2));
                if words::read(&support(&a)) {
                    let b = a.clone();
                    a.run_on_main_thread(move || { if let Err(e) = menu(&b) { log(&b, format!("menu: {e}")) } }).ok();
                }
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
            // Quit from the Dock or at logout comes here without the question.
            RunEvent::Exit => { quit_tasks(app); log(app, "app end"); }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine as _};
    use ed25519_dalek::{Signer, SigningKey};

    const ARM: &str = "LazyWhale-20270101.2-macos-arm64.dmg";
    fn maker() -> SigningKey { SigningKey::from_bytes(&[7; 32]) }
    #[test]
    fn microphone_decisions() {
        assert!(mic_result(0).is_err());
        assert_eq!(mic_result(1).unwrap(), "restricted");
        assert_eq!(mic_result(2).unwrap(), "denied");
        assert_eq!(mic_result(3).unwrap(), "granted");
        assert!(include_str!("../Extra.plist").contains("NSMicrophoneUsageDescription"));
        assert!(include_str!("../signing/app.plist").contains("com.apple.security.device.audio-input"));
    }
    #[test]
    fn what_stays_in_the_window() {
        let stays = |u: &str| ours(&u.parse().unwrap(), 8860);
        for u in ["http://localhost:8860/task/M-1", "tauri://localhost/index.html", "about:blank", "blob:http://localhost:8860/0-1"] { assert!(stays(u), "{u}") }
        for u in ["http://localhost:3000/", "http://localhost/", "https://localhost:8860/", "http://127.0.0.1:8860/", "https://example.com/", "http://localhost.example.com:8860/", "file:///etc/hosts", "data:text/html,x", "mailto:a@example.com"] { assert!(!stays(u), "{u}") }
    }
    /// The page may call only what build.rs declares and capabilities/page.json allows. One that is missing in either
    /// fails without a word until somebody presses its button.
    #[test]
    fn the_page_may_call_every_command() {
        let source = include_str!("main.rs");
        let list = source.split_once("generate_handler![").unwrap().1.split_once(']').unwrap().0;
        for c in list.split(',').map(str::trim) {
            assert!(include_str!("../build.rs").contains(&format!("\"{c}\"")), "{c} is not in build.rs");
            assert!(include_str!("../capabilities/page.json").contains(&format!("\"allow-{}\"", c.replace('_', "-"))), "{c} is not in capabilities/page.json");
        }
    }

    fn public(k: &SigningKey) -> String { B64.encode(k.verifying_key().as_bytes()) }
    fn notes(k: &SigningKey, version: &str, sum: &str) -> String {
        let text = serde_json::json!({ "version": version, "shell": 3, "files": { "macos-arm64": sum } }).to_string();
        let sig = k.sign(format!("lazywhale-update:v1:{text}").as_bytes());
        format!("**Install:** …\n<!-- lazywhale-update:v1 {}.{} -->\n", B64.encode(&text), B64.encode(sig.to_bytes()))
    }
    fn feed(tag: &str, name: &str, url: &str, notes: &str) -> String {
        serde_json::json!({ "tag_name": tag, "body": notes, "assets": [{ "name": name, "browser_download_url": url, "digest": format!("sha256:{}", "b".repeat(64)) }] }).to_string()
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
    fn test_and_stable_versions() {
        let r = |tag: &str, draft: bool| serde_json::json!({ "tag_name": tag, "draft": draft, "prerelease": true, "body": "x", "assets": [] });
        let list = serde_json::json!([r("test-0.1.1", false), r("v20270102.9", false), r("v20270102.10", false), r("v20270103.1", true), r("v20270101.1", false), r("v../9", false)]).to_string();
        assert!(newest(&list).unwrap().contains("\"v20270102.10\""), "the highest number that is out, not the first in the list");
        assert!(newest("[]").unwrap_err().contains("no version"));
        assert!(newest("{}").is_err());
        assert!(nothing_newer("20270102.3", "20270101.1", false).contains("test version"));
        assert_eq!(nothing_newer("20270102.3", "20270102.3", false), "20270102.3 is the newest version.");
        assert_eq!(nothing_newer("20270102.3", "20270102.3", true), "20270102.3 is the newest version.");
        let old: Settings = serde_json::from_str(r#"{"source":"release","folder":null,"version":"20270101.1"}"#).unwrap();
        assert!(!old.test, "settings from before: stable versions");
    }

    #[test]
    fn the_file_for_this_computer() {
        let (k, url, sum) = (maker(), format!("{FILES}v20270101.2/x.dmg"), "a".repeat(64));
        let (key, good) = (public(&k), notes(&k, "20270101.2", &sum));
        let r = release_for(&feed("v20270101.2", ARM, &url, &good), "macos-arm64", &key).unwrap();
        assert_eq!((r.version.as_str(), r.url.as_str(), r.sha256.as_str(), r.shell), ("20270101.2", url.as_str(), sum.as_str(), 3), "the sum is the signed one, not the one GitHub lists");
        let err = |f: String, p: &str| release_for(&f, p, &key).unwrap_err();
        assert!(err(feed("v20270101.2", ARM, "https://example.com/x.dmg", &good), "macos-arm64").contains("does not know"), "a file from elsewhere");
        assert!(err(feed("v../../x", ARM, &url, &good), "macos-arm64").contains("does not know"), "a version that is a path");
        assert!(err(feed("v20270101.2", "LazyWhale-20270101.2-macos-x64.dmg", &url, &good), "macos-x64").contains("no signed build"), "a file for a chip the signature does not name");
    }

    #[test]
    fn only_what_the_maker_signed() {
        let (k, url, sum) = (maker(), format!("{FILES}v20270101.2/x.dmg"), "a".repeat(64));
        let (key, good) = (public(&k), notes(&k, "20270101.2", &sum));
        let err = |tag: &str, n: &str| release_for(&feed(tag, &ARM.replace("20270101.2", &tag[1..]), &url, n), "macos-arm64", &key).unwrap_err();
        assert!(err("v20270101.2", "no signature").contains("not signed"));
        assert!(err("v20270101.2", &notes(&SigningKey::from_bytes(&[8; 32]), "20270101.2", &sum)).contains("not signed"), "another key");
        let line = good.split("v1 ").nth(1).unwrap();
        let (text, sig) = line.split_once('.').unwrap();
        let other = B64.encode(String::from_utf8(B64.decode(text).unwrap()).unwrap().replace("aaaa", "bbbb"));
        assert!(err("v20270101.2", &format!("<!-- lazywhale-update:v1 {other}.{sig}")).contains("not signed"), "another sum under the same signature");
        assert!(err("v20270101.3", &good).contains("not the one"), "an older release under a newer name");
    }

    /// The line scripts/sign-release.mjs makes, with a key of its own: LAZYWHALE_TEST_NOTES=<file> LAZYWHALE_TEST_KEY=…
    #[test]
    fn the_line_the_release_writes() {
        let (Some(f), Ok(key)) = (std::env::var_os("LAZYWHALE_TEST_NOTES"), std::env::var("LAZYWHALE_TEST_KEY")) else { return };
        let s = signed(&std::fs::read_to_string(f).unwrap(), &key).unwrap();
        assert_eq!((s.version.as_str(), s.files.len()), ("20270101.2", 2));
    }

    #[test]
    fn the_key_in_the_app() {
        assert_eq!(B64.decode(UPDATE_KEY.trim()).unwrap().len(), 32);
        assert!(SHELL.trim().parse::<u32>().is_ok());
    }

    #[test]
    fn who_signed() {
        assert_eq!(team_in("Identifier=x\nTeamIdentifier=ABCDE12345\n").as_deref(), Some("ABCDE12345"));
        assert_eq!(team_in("TeamIdentifier=not set\n"), None);
        // An app of macOS itself is whole, but no Developer ID team made it.
        let calc = Path::new("/System/Applications/Calculator.app");
        assert!(sealed(calc, "com.apple.calculator", None).is_ok());
        assert!(sealed(calc, "com.apple.calculator", Some("ABCDE12345")).is_err());
    }

    /// Runs with a real image only: LAZYWHALE_TEST_DMG=… cargo test
    /// LAZYWHALE_TEST_DMG: an image of this Mac's kind, as scripts/mac-app.sh makes it.
    #[test]
    fn an_update_comes_in_or_changes_nothing() {
        let Some(from) = std::env::var_os("LAZYWHALE_TEST_DMG").map(PathBuf::from) else { return };
        let id = serde_json::from_str::<serde_json::Value>(include_str!("../tauri.conf.json")).unwrap()["identifier"].as_str().unwrap().to_string();
        let version = from.file_name().unwrap().to_str().unwrap().split('-').nth(1).unwrap().to_string();
        let sum = run("/usr/bin/shasum", &["-a", "256", from.to_str().unwrap()]).unwrap().split_whitespace().next().unwrap().to_string();
        let dir = std::env::temp_dir().join(format!("lazywhale-bring-{}", std::process::id()));
        let old = dir.join("20260101.1");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("mark"), "in use").unwrap();
        let rel = |version: &str, sum: &str| Release { version: version.into(), url: "u".into(), sha256: sum.into(), shell: 1 };
        let copy = |_: &str, to: &Path| std::fs::copy(&from, to).map(|_| ()).map_err(|e| e.to_string());
        let changed = |_: &str, to: &Path| { let mut b = std::fs::read(&from).unwrap(); let at = b.len() / 2; b[at] ^= 1; std::fs::write(to, b).map_err(|e| e.to_string()) };
        let names = || { let mut n: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).filter(|n| n != "new").collect(); n.sort(); n };
        for (what, got) in [
            ("changed", bring(&rel(&version, &sum), &dir, &id, None, changed)),
            ("another version inside", bring(&rel("20990101.1", &sum), &dir, &id, None, copy)),
            ("signed by another team", bring(&rel(&version, &sum), &dir, &id, Some("AAAAAAAAAA"), copy)),
            ("another app", bring(&rel(&version, &sum), &dir, "com.example.other", None, copy)),
            ("no download", bring(&rel(&version, &sum), &dir, &id, None, |_, _| Err("offline".into()))),
        ] {
            println!("{what}: {got:?}");
            assert!(got.is_err(), "{what}");
            assert_eq!(names(), ["20260101.1"], "{what}: only the engine in use is there");
            assert_eq!(std::fs::read_to_string(old.join("mark")).unwrap(), "in use");
        }
        bring(&rel(&version, &sum), &dir, &id, None, copy).unwrap();
        assert_eq!(names(), ["20260101.1".to_string(), version.clone()]);
        assert!(run(dir.join(&version).join("bin/node").to_str().unwrap(), &["--version"]).unwrap().starts_with('v'), "its Node runs");
        std::fs::remove_dir_all(&dir).ok();
    }
    #[test]
    fn the_engine_out_of_an_image() {
        let Some(from) = std::env::var_os("LAZYWHALE_TEST_DMG") else { return };
        let d = std::env::temp_dir().join(format!("lazywhale-dmg-{}", std::process::id()));
        let (dmg, to) = (d.join("new.dmg"), d.join("new"));
        std::fs::create_dir_all(&to).unwrap();
        std::fs::copy(from, &dmg).unwrap();
        assert!(unpack_dmg(&dmg, &to, "local.lazywhale.mac", Some("ABCDE12345")).is_err(), "a build of another maker");
        assert!(std::fs::read_dir(&to).unwrap().next().is_none(), "nothing was unpacked from it");
        unpack_dmg(&dmg, &to, "local.lazywhale.mac", None).unwrap();
        assert!(to.join("bin/node").exists() && to.join("lazywhale/app/VERSION").exists());
        assert!(!d.join("new.mount").exists(), "nothing stays mounted");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
