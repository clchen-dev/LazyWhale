//! What the app itself says: its menu, its messages and the line while it starts. English is the key; a text without a
//! Chinese one fails the test below. The language is LazyWhale's own (Settings → Language), which the engine writes beside
//! app.json (app/server/src/core/leaving.ts tellAppLanguage); before the first start it is the one macOS is set to.
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

static CHINESE: AtomicBool = AtomicBool::new(false);

const ZH: &[(&str, &str)] = &[
    // the menu
    ("Check for Updates…", "检查更新…"),
    ("Get Test Versions", "接收测试版"),
    ("Hide LazyWhale", "隐藏懒鲸"),
    ("Hide Others", "隐藏其他"),
    ("Quit LazyWhale", "退出懒鲸"),
    ("Edit", "编辑"),
    ("Undo", "撤销"),
    ("Redo", "重做"),
    ("Cut", "剪切"),
    ("Copy", "拷贝"),
    ("Paste", "粘贴"),
    ("Select All", "全选"),
    ("Version", "版本"),
    ("Released Version", "正式发布的版本"),
    ("My Own Folder…", "我自己的文件夹…"),
    ("Restart", "重新启动"),
    // quitting
    ("Quit LazyWhale?", "退出懒鲸？"),
    ("Tasks and automations stop too. Tasks go on from where they were when you open LazyWhale again.\n\nTo leave them running, close the window instead.", "任务和自动化也会停止。下次打开懒鲸时，任务会从停下的地方继续。\n\n如果想让它们继续运行，请只关闭窗口。"),
    ("Quit", "退出"),
    ("Cancel", "取消"),
    ("OK", "好"),
    // starting
    ("Starting LazyWhale…", "正在启动懒鲸…"),
    ("LazyWhale did not start: {}. Its log is {}.", "懒鲸没有启动成功：{}。日志在 {}。"),
    ("it keeps ending by itself", "它反复自己退出"),
    ("another program uses port {}", "端口 {} 被别的程序占用"),
    ("{} is not a LazyWhale folder that is ready to run: in its app folder, run npm install and npm run build first", "{} 还不是可以运行的懒鲸文件夹：请先在其中的 app 文件夹里运行 npm install 和 npm run build"),
    ("it ended at once ({})", "它一启动就退出了（{}）"),
    ("it did not answer within a minute", "它一分钟内没有响应"),
    ("the app is not in one piece", "App 不完整，请重新安装"),
    ("a path that is not text", "文件路径无法识别"),
    ("it is not signed by the maker of this app, or was changed after it was signed", "它不是由本 App 的开发者签名的，或者签名后被改动过"),
    // another version
    ("That version did not start ({}), and the one before did not either ({}). LazyWhale is not running now. What went wrong is in {}.", "这个版本没有启动成功（{}），之前的版本也没有（{}）。懒鲸现在没有运行。出错的原因在 {}。"),
    ("That version did not start ({}). The one before is running again.", "这个版本没有启动成功（{}）。已经换回之前的版本。"),
    ("This LazyWhale was installed without the app, and the app only shows it. Update it in Settings → Updates.", "这个懒鲸不是随 App 安装的，App 只负责显示它。请到“设置 → 更新”里更新。"),
    // updates
    ("Could not update: {}.", "没有更新成功：{}。"),
    ("Updated to {}.", "已更新到 {}。"),
    ("Updated to {}. This release also has a newer app around it: download it from github.com/clchen-dev/LazyWhale/releases and drag it onto Applications.", "已更新到 {}。这一版的 App 外壳也有更新：请从 github.com/clchen-dev/LazyWhale/releases 下载，再拖到“应用程序”里。"),
    ("{} is the newest version.", "{} 已经是最新版本。"),
    ("{} is a test version, newer than the stable version {}. The next stable version that is newer will be offered here.", "{} 是测试版，比正式版 {} 新。有更新的正式版时，这里会提供。"),
    ("there is no stable version yet", "还没有正式版"),
    ("there is no version to download yet", "还没有可以下载的版本"),
    ("the list of releases could not be read", "读不到版本列表，请检查网络后重试"),
    ("the list of releases is written in a way this app does not know", "这个 App 看不懂版本列表的格式"),
    ("the release is described in a way this app does not know", "这个 App 看不懂这一版的说明格式"),
    ("the release is not signed by the maker of LazyWhale", "这一版没有懒鲸开发者的签名"),
    ("the release is not the one its signature is for", "这一版与它的签名对不上"),
    ("the newest release has no build for this Mac", "最新版没有适合这台 Mac 的安装包"),
    ("the newest release has no signed build for this Mac", "最新版里适合这台 Mac 的安装包没有签名"),
    ("the download is damaged or was changed", "下载的文件已损坏或被改动过"),
    ("the download holds another version", "下载的文件里是另一个版本"),
    // macOS
    ("macOS did not answer", "macOS 没有响应"),
    ("macOS refused", "macOS 拒绝了"),
    ("macOS refused ({})", "macOS 拒绝了（{}）"),
];

fn chinese(of: &str) -> Option<&'static str> { ZH.iter().find(|(en, _)| *en == of).map(|(_, zh)| *zh) }
fn in_language(en: &str, zh: bool, with: &[&str]) -> String {
    let mut parts = (if zh { chinese(en).unwrap_or(en) } else { en }).split("{}");
    let mut s = parts.next().unwrap_or_default().to_string();
    for (i, p) in parts.enumerate() { s += with.get(i).unwrap_or(&""); s += p }
    s
}
/// A text in the language in use; each `{}` takes the next of `with`.
pub fn say(en: &str, with: &[&str]) -> String { in_language(en, CHINESE.load(Ordering::Relaxed), with) }

/// Reads the language anew. True when it is another than before.
pub fn read(dir: &Path) -> bool {
    let told = std::fs::read_to_string(dir.join("language")).ok().filter(|l| !l.trim().is_empty());
    let zh = told.or_else(|| std::env::var("LAZYWHALE_SYSTEM_LANG").ok()).or_else(macos).is_some_and(|l| is_chinese(&l));
    CHINESE.swap(zh, Ordering::Relaxed) != zh
}
/// The first language of "zh-Hans-CA,en-CA", of macOS' own list, or "zh" alone.
fn is_chinese(list: &str) -> bool { list.trim_start_matches(|c: char| !c.is_ascii_alphabetic()).starts_with("zh") }
fn macos() -> Option<String> {
    let o = std::process::Command::new("/usr/bin/defaults").args(["read", "-g", "AppleLanguages"]).output().ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every text main.rs says is here, and both languages take the same number of values.
    #[test]
    fn every_text_has_both_languages() {
        let code = include_str!("main.rs").split("#[cfg(test)]").next().unwrap();
        let mut n = 0;
        for part in code.split("say(\"").skip(1) {
            let text = part.split("\", &[").next().unwrap().replace("\\n", "\n");
            assert!(chinese(&text).is_some(), "no Chinese for: {text}");
            n += 1;
        }
        assert!(n >= ZH.len(), "a text here that main.rs no longer says");
        for (en, zh) in ZH {
            assert!(code.contains(&format!("say(\"{}\"", en.replace('\n', "\\n"))), "not said any more: {en}");
            assert_eq!(en.matches("{}").count(), zh.matches("{}").count(), "{en}");
        }
    }
    #[test]
    fn says_it_in_the_language_in_use() {
        assert_eq!(in_language("Updated to {}.", false, &["2"]), "Updated to 2.");
        assert_eq!(in_language("Updated to {}.", true, &["2"]), "已更新到 2。");
        for l in ["zh", "zh-Hans-CA,en-CA", "(\n    \"zh-Hans-CN\",\n    \"en-CN\"\n)\n"] { assert!(is_chinese(l), "{l}") }
        for l in ["en", "en-CA,zh-Hans-CA", "(\n    \"en-CN\",\n    \"zh-Hans-CN\"\n)\n", "", "ja"] { assert!(!is_chinese(l), "{l}") }
    }
}
