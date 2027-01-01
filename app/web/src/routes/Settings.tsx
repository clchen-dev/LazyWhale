import { taskWords } from '../lib/taskWords';
// Settings: one page for every setting, in sections (/settings/<section>). A section is a list of rows
// (components/SettingsRow.tsx); a plugin's section is in routes/PluginSettings.tsx. Page settings save at once (app/server/src/settings.ts); settings
// that live in lazywhale.config.json are shown read-only, with that file's path.
import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PluginInfo, ReleaseNote, Settings } from '@ws/shared';
import type { VoiceStatus } from '@ws/shared';
import { api, errorText, recordingUrl } from '../api';
import { usePluginState, useSnapshot } from '../queries';
import { toast, useUi } from '../store';
import { copyText } from '../lib/clipboard';
import { fmtTime, home } from '../lib/format';
import { tr } from '../lib/i18n';
import { SideAlerts, SideHead } from '../components/Side';
import { ChatBoxSwitch, LangSwitch, ThemeSwitch } from '../components/Shell';
import { AutoPermit, AutoReply, AutoReview, DailyStatus, HINT, HeavyLimit, KeepUnfinished, MemoryAuto, ReviewLimit } from '../components/SettingsControls';
import { TERM_THEME_HINT, TermThemeCards } from '../components/TermThemePicker';
import { ProjectsFolder } from '../components/ProjectsFolder';
import { UiThemePicker } from '../components/UiThemePicker';
import { PetPicker, tomorrowMorning, usePets } from '../components/Pet';
import { useUiThemes } from '../lib/uiTheme';
import { InConfig, Row, useAbout, Value } from '../components/SettingsRow';
import { PluginPage, Plugins, PluginSwitch, canFlip, elsewhere, isAgent, sectionOf, usePlugins } from './PluginSettings';
import { SettingsIcon } from '../components/SettingsIcon';
import { DictReview } from '../components/DictReview';
import { AutoRules } from './AutoRules';
import { AutopilotPage, AutopilotSwitch, useAutopilot } from '../components/Autopilot';
import { askNotePermission, notePermission, type NotePermission } from '../lib/notify';
import { ShortcutsPage, TalkKey } from '../components/Shortcuts';
import { Accounts } from '../components/Accounts';
import { Models, modelsWords } from './Models';
import { History, PastTalkView } from './History';

function General() {
  const themesDir = home(useUiThemes().data?.dir ?? '~/.local/state/lazywhale/themes');
  return (
    <>
      <Row label={tr('语言', 'Language')} hint={tr('页面的语言，也是 LazyWhale 和各个会话与你交流时使用的语言。发给他人的内容（PR 评审、Jira、Slack）仍使用对应场合的语言。', 'The language of the page, and the one LazyWhale and the sessions use with you. What goes out to other people (PR reviews, Jira, Slack) stays in that channel\'s language.')}>
        <LangSwitch />
      </Row>
      <ProjectsFolder />
      <Row stacked label={tr('界面风格', 'UI style')} hint={<>{tr('整个页面和终端的外观，浅色和深色各一套。想添加自己的风格，请放到 ', 'How the whole page and the terminal look, in light and dark. Your own styles go in ')}<code>{themesDir}</code>{tr('，方法见 docs/THEMES.md。', '; see docs/THEMES.md.')}</>}>
        <UiThemePicker />
      </Row>
      <Row label={tr('浅色 / 深色', 'Light or dark')} hint={tr('页面的浅色或深色。选择「跟随系统」时，随电脑的外观设置变化。仅保存在当前浏览器；左上角的太阳 / 月亮按钮是同一个开关。', "The page's light or dark look. System follows the computer's appearance. Kept in this browser only; the sun / moon button at the top left is the same switch.")}>
        <ThemeSwitch />
      </Row>
      <Row label={tr('对话输入框', 'Chat box')} hint={tr('主会话中输入框的位置。在底部：消息从旧到新，最新的在输入框上方。在顶部：最新一轮排在最前。仅保存在当前浏览器。', "Where the box sits in the main chat. Bottom: history runs oldest to newest, the latest just above the box. Top: the newest turn comes first. Kept in this browser only.")}>
        <ChatBoxSwitch />
      </Row>
      <Row label={tr('对外操作', 'Outgoing actions')} hint={tr('发送 Slack 消息、写入 Jira、提交 PR 评审、git push 等操作会先生成卡片，等你批准。', 'Slack messages, Jira writes, PR reviews and git push stop as cards and wait for your approval.')}>
        <span className="dim small">{tr('始终开启', 'Always on')}</span>
      </Row>
    </>
  );
}

/** What LazyWhale does by itself, a row each on the Autopilot page. */
function Tasks() {
  const { data } = useSnapshot();
  // Two rows are about plugins that may be off (usePluginState): then there is nothing to set.
  const heavyOn = usePluginState('heavy') === 'running', dailyOn = usePluginState('daily-status') === 'running';
  const heavy = useQuery({ queryKey: ['heavy'], queryFn: api.heavy, refetchInterval: 5000, enabled: heavyOn }).data;
  if (!data) return null;
  const s = data.settings;
  const waiting = data.tasks.filter((t) => t.state === 'proposed' && t.template === 'pr-review').length;
  // A review that waits for you has handed its slot on: only the ones at work count against the limit.
  const running = data.tasks.filter((t) => t.state === 'running' && (t.tags ?? []).includes('review')).length;
  return (
    <>
      <Row label={tr('自动评审', 'Auto review')} hint={HINT.autoReview()}><AutoReview on={s?.autoReview ?? false} waiting={waiting} compact /></Row>
      <Row label={tr('评审最多同时运行', 'Reviews at once')} hint={HINT.reviewLimit()}><ReviewLimit value={s?.reviewLimit ?? 4} running={running} compact /></Row>
      {heavyOn && <Row label={tr('本地编译和测试最多同时运行', 'Heavy runs at once')} hint={HINT.heavyLimit()}><HeavyLimit value={s?.heavyLimit ?? 1} running={heavy?.running.length ?? 0} waiting={heavy?.waiting.length ?? 0} /></Row>}
      <Row label={tr('自动审核权限', 'Auto-review permissions')} hint={HINT.autoPermit()}><AutoPermit on={s?.autoPermit ?? false} compact /></Row>
      <Row label={tr('未完成的任务先保留', 'Keep unfinished tasks')} hint={HINT.keepUnfinished()}><KeepUnfinished on={s?.keepUnfinished ?? true} compact /></Row>
      {dailyOn && <Row label={tr('每日状态', 'Daily status')} hint={tr('每天早上的这个时间（以这台 Mac 为准），LazyWhale 根据自己的记录撰写前一天的状态：完成了什么、正在做什么、在等你什么，保存在「后台 → 工作数据」中，每天一个文件。首次开启时会立即撰写昨天的；今天的状态在工作时间内最多每小时更新一次，打开「工作数据」标签页时也会更新。关闭后不再撰写，也不显示「工作数据」标签页。', "Every morning at this time (this Mac's time), LazyWhale writes the day before from its own records: what got done, what is moving, what waits on you. It is on the LazyWhale page's Work stats tab, one file per day. The first one (yesterday) is written at once; today's is updated at most once an hour in work hours, and when you open the Work stats tab. Off: nothing is written and the Work stats tab is hidden.")}>
        <DailyStatus on={s?.dailyStatus ?? true} hour={s?.dailyStatusAt ?? 8} />
      </Row>}
      <Row label={tr('自动记录记忆', 'Automatic memory')} hint={HINT.memoryAuto()}><MemoryAuto on={s?.memoryAuto ?? true} compact /></Row>
      <Row label={tr('自动开始回复任务', 'Start replies at once')} hint={HINT.autoReply()}><AutoReply on={s?.autoReply ?? true} compact /></Row>
    </>
  );
}

function Terminal() {
  return (
    <>
      <Row stacked label={tr('配色', 'Colors')} hint={TERM_THEME_HINT()}><TermThemeCards /></Row>
      <Row label={tr('换行', 'New line')} hint={tr('在终端里 Shift+Enter 换行，Enter 发送。', 'In the terminal, Shift+Enter starts a new line and Enter sends.')}>
        <span className="small"><kbd className="key">Shift</kbd>+<kbd className="key">Enter</kbd></span>
      </Row>
      <Row label={tr('语音输入', 'Voice input')} hint={tr('任务页切换到终端时，点右上角的「语音」按钮，或按住说话键。文字插入后停在输入行，不会自动发送。', 'The Voice button at the top right while a task shows its terminal, or hold the talk key. It lands on the input line and is not sent.')}>
        <Link to="/settings/$section" params={{ section: 'voice' }} className="linky small">{tr('语音设置 →', 'Voice settings →')}</Link>
      </Row>
    </>
  );
}

function Notifications() {
  const status = useQuery({ queryKey: ['notify'], queryFn: api.notifyStatus, staleTime: 5_000 });
  const [perm, setPerm] = useState<NotePermission>(notePermission);
  const [busy, setBusy] = useState(false);
  const on = status.data?.on ?? true;
  const ask = async () => { setPerm(await askNotePermission()); window.setTimeout(() => void status.refetch(), 300); };
  const test = async () => {
    setBusy(true);
    try {
      const r = await api.notifyTest();
      // What the browser said decides the message: it showed it (macOS may still hide it), it failed (macOS shows it), or no answer.
      const hidden = tr('没有看到？请打开 系统设置 → 通知 → 你的浏览器（允许通知，样式选横幅），并检查是否开启了专注模式。', "Nothing on screen? System Settings → Notifications → your browser: allow notifications with Banners style, and check that Focus is off.");
      if (r.via === 'off') toast(tr('通知已关闭', 'Notifications are off'));
      else if (r.via === 'macos' && r.shown === false) toast(tr(`macOS 未能显示通知（${r.error ?? '未说明原因'}）。请在 系统设置 → 通知 → 脚本编辑器 中允许通知。`, `macOS could not show it (${r.error ?? 'no reason given'}). System Settings → Notifications → Script Editor: allow notifications.`), true);
      else if (r.via === 'macos') toast(tr('已发送：由 macOS 显示，点击它无法打开 LazyWhale', 'Sent: macOS shows it, and a click does not open LazyWhale'));
      else if (r.shown === true) toast(tr(`浏览器已将通知交给 macOS，点击它会回到这里。${hidden}`, `The browser handed it to macOS; a click brings you back here. ${hidden}`));
      else if (r.shown === false) toast(tr(`浏览器未能显示通知（${r.error ?? '未说明原因'}），已改由 macOS 显示。`, `The browser could not show it (${r.error ?? 'no reason given'}); macOS shows it instead.`), true);
      else toast(tr(`已发送给浏览器，但 4 秒内没有回应。${hidden}`, `Sent to the browser, but it did not confirm within 4 seconds. ${hidden}`), true);
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); void status.refetch(); }
  };
  const browser = perm === 'granted'
    ? <span className="chip ok">{tr('由浏览器显示', 'Shown by the browser')}</span>
    : perm === 'denied' ? <span className="chip bad">{tr('已被浏览器阻止', 'Blocked by the browser')}</span>
    : perm === 'unsupported' ? <span className="chip off">{tr('当前地址不支持', 'Not on this address')}</span>
    : <button type="button" className="btn sm" onClick={() => void ask()}>{tr('改由浏览器显示', 'Let the browser show them')}</button>;
  const browserHint = perm === 'granted'
    ? tr('点击通知会回到 LazyWhale 的页面，并打开对应的任务或列表。如果打开了多个 LazyWhale 页面，由最近使用的那个显示。', 'A click brings you back to this LazyWhale tab, on the task or list it is about. With several LazyWhale tabs open, the one you used last shows it.')
    : perm === 'denied' ? tr('请在浏览器的网站设置中允许此地址发送通知（地址栏左侧的图标），然后刷新页面。', "Allow notifications for this address in the browser's site settings (the icon left of the address), then reload the page.")
    : perm === 'unsupported' ? tr('浏览器只允许安全地址（127.0.0.1、localhost 或 https）发送通知，所以这里由 macOS 显示。', 'Browsers let only a secure address (127.0.0.1, localhost or https) show notifications, so macOS shows them here.')
    : tr('这个浏览器尚未允许通知：目前由 macOS 显示，点击后会打开脚本编辑器而不是 LazyWhale。允许后，点击通知即可回到对应的任务。', 'Not allowed in this browser yet: macOS shows them, and a click opens Script Editor instead of LazyWhale. Once allowed, a click takes you to the task.');
  return (
    <>
      <Row label={tr('桌面通知', 'Desktop notifications')} hint={<>{tr('评审请求、@ 你、私信、指派给你的工作、紧急任务、常驻任务停止。', 'Review requests, @mentions, DMs, assignments, urgent tasks, a kept-awake task that stopped.')} <InConfig keyName="signals.notify" /></>}>
        <span className={`chip ${on ? 'ok' : 'off'}`}>{on ? tr('开', 'On') : tr('关', 'Off')}</span>
      </Row>
      <Row label={tr('通知方式', 'Shown by')} hint={browserHint}>{browser}</Row>
      <Row label={tr('测试通知', 'Try it')} hint={<>{tr('没有打开 LazyWhale 页面时由 macOS 显示。如果没有弹出：先看菜单栏是否有月亮图标，专注模式（勿扰）开启时通知只进入通知中心；再检查 系统设置 → 通知 → 你的浏览器 是否允许通知。', 'When no LazyWhale page is open, macOS shows them. If nothing appears: look for a Focus icon (a moon) in the menu bar, since Do Not Disturb sends them straight to Notification Center; then System Settings → Notifications → your browser must be allowed.')}{status.data && on ? <> {status.data.page ? tr('当前：浏览器。', 'Now: the browser.') : tr('当前：macOS。', 'Now: macOS.')}</> : null}</>}>
        <button type="button" className="btn sm" disabled={busy || !on} onClick={() => void test()}>{busy ? tr('正在发送…', 'Sending…') : tr('发送测试通知', 'Send a test notification')}</button>
      </Row>
    </>
  );
}

const VOICE_LANG: Record<string, () => string> = { auto: () => tr('自动识别', 'Detected per recording'), zh: () => tr('中文', 'Chinese'), en: () => tr('英文', 'English') };

/**
 * The pet's size slider: it moves freely while you drag and saves once when you let go (or per arrow key), and is
 * not disabled by its own save, so a drag is never cut short. Until the saved value comes back, it shows yours.
 */
function PetSize({ value, disabled, save }: { value: number; disabled: boolean; save: (n: number) => Promise<void> }) {
  const [v, setV] = useState<number | null>(null);
  useEffect(() => { if (v != null && v === value) setV(null); }, [value, v]);
  const commit = () => {
    if (v == null) return;
    if (v === value) { setV(null); return; }
    // The new value arrives over /ws; when it does not (a refused save), go back to the saved one.
    void save(v).finally(() => window.setTimeout(() => setV(null), 3000));
  };
  const shown = v ?? value;
  return (
    <>
      <input type="range" min={60} max={160} step={10} value={shown} disabled={disabled} aria-label={tr('大小', 'Size')}
        onChange={(e) => setV(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
      <span className="dim small">{shown}%</span>
    </>
  );
}

/** Pets (beta): LazyWhale as a small character. Its look, where it shows, how it behaves (components/Pet.tsx, docs/PETS.md). */
function Pets() {
  const { data } = useSnapshot();
  const s = data?.settings;
  const view = usePets().data;
  const desk = view?.desktop;
  const petsDir = home(view?.dir ?? '~/.local/state/lazywhale/pets');
  const [busy, setBusy] = useState(false);
  const save = async (patch: Partial<Settings>) => { setBusy(true); try { await api.setSettings(patch); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  if (!s) return <p className="dim small">{tr('读取中…', 'Loading…')}</p>;
  const off = busy;
  const hiddenUntil = s.petHiddenUntil && Date.parse(s.petHiddenUntil) > Date.now() ? s.petHiddenUntil : null;
  const deskText = !desk ? '' : desk.state === 'running' ? tr('桌面窗口正在运行。', 'The desktop window is running.')
    : desk.state === 'installing' ? tr('首次使用，正在安装桌面窗口（约 200 MB）。安装后会自动打开，在此之前先显示在页面中。', 'First use: installing the desktop window (about 200 MB). It opens by itself when done; until then LazyWhale shows in the page.')
    : desk.state === 'missing' ? tr(`桌面窗口安装失败：${desk.error ?? ''}。暂时显示在页面中。`, `The desktop window could not be installed: ${desk.error ?? ''}. LazyWhale shows in the page meanwhile.`)
    : desk.state === 'failed' ? tr(`桌面窗口反复退出：${desk.error ?? ''}。暂时显示在页面中。`, `The desktop window keeps stopping: ${desk.error ?? ''}. LazyWhale shows in the page meanwhile.`)
    : desk.state === 'starting' ? tr('桌面窗口正在启动…', 'The desktop window is starting…') : '';
  return (
    <>
      <Row stacked label={tr('LazyWhale 的形象', "LazyWhale's look")} hint={tr('让 LazyWhale 变成一个小角色：点一下就能和它说话（打字或语音）。它会显示 LazyWhale 正在听、思考或回复；有事需要你处理时，会冒出「!」并显示件数。', 'LazyWhale as a small character: click it to talk (typing or voice). It shows LazyWhale listening, thinking and answering, and a "!" with a count when something waits on you.')}>
        <PetPicker />
      </Row>
      <Row label={tr('显示位置', 'Where it shows')} hint={<>{tr('桌面：一个透明的小窗口，浮在所有应用之上，关闭浏览器后仍会显示。页面内：只出现在 LazyWhale 页面的角落。', 'Desktop: a small see-through window above every app, there even when the browser is closed. Page: only in a corner of the LazyWhale page.')} {deskText}</>}>
        <span className="seg" role="group" aria-label={tr('显示位置', 'Where it shows')}>
          <button type="button" aria-pressed={s.petWhere === 'desktop'} disabled={off} onClick={() => void save({ petWhere: 'desktop' })}>{tr('桌面', 'Desktop')}</button>
          <button type="button" aria-pressed={s.petWhere === 'page'} disabled={off} onClick={() => void save({ petWhere: 'page' })}>{tr('页面内', 'In the page')}</button>
        </span>
        {s.petWhere === 'desktop' && desk?.state === 'installing' && <span className="chip work" role="status">{tr('正在安装…', 'Installing…')}</span>}
        {s.petWhere === 'desktop' && (desk?.state === 'failed' || desk?.state === 'missing') && <button type="button" className="btn sm" onClick={() => void api.retryDesktopPet().catch((e) => toast(errorText(e), true))}>{tr('重试', 'Try again')}</button>}
      </Row>
      {s.petWhere === 'desktop' && (
        <Row label={tr('系统权限', 'macOS permissions')} hint={<>
          {tr('桌面窗口只需要一个权限：麦克风，用于语音输入。首次和它说话时 macOS 会询问（显示的名称是「Electron」）。如果选了不允许，请打开 系统设置 → 隐私与安全性 → 麦克风，开启 Electron。',
            'The desktop window needs one permission only: the microphone, for voice input. macOS asks the first time you talk to it (it is called "Electron" there). If you said no: System Settings → Privacy & Security → Microphone → turn on Electron.')}{' '}
          {tr('不需要屏幕录制、辅助功能，也不需要为终端（Terminal、iTerm2）开启任何权限。', 'It needs no Screen Recording or Accessibility access, and nothing for your terminal (Terminal, iTerm2).')}
        </>}>
          <a className="btn sm" href="x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone">{tr('打开麦克风设置', 'Open Microphone settings')}</a>
        </Row>
      )}
      <Row label={tr('大小', 'Size')} hint={tr('也可以把鼠标放在它身上滚动滚轮来调整。', 'You can also scroll on it.')}>
        <span className="pet-size">
          <PetSize value={s.petScale} disabled={false} save={(petScale) => save({ petScale })} />
        </span>
      </Row>
      <Row label={tr('说话', 'Talking')} hint={tr('它主动说话的频率：打招呼、闲聊、提醒你有事。除非选择「安静」，LazyWhale 回复你时始终会显示气泡。', 'How much it talks on its own: greetings, small talk, nudges when something waits on you. LazyWhale’s answers always show in its bubble unless you pick Off.')}>
        <span className="seg" role="group" aria-label={tr('说话', 'Talking')}>
          {([['chatty', tr('活泼', 'Chatty')], ['normal', tr('偶尔', 'Now and then')], ['quiet', tr('有事才说', 'Only when needed')], ['off', tr('安静', 'Off')]] as const).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={s.petSpeech === k} disabled={off} onClick={() => void save({ petSpeech: k })}>{l}</button>
          ))}
        </span>
      </Row>
      <Row label={tr('操作', 'Motion')} hint={tr('偶尔做个小动作：出现时、鼠标移上去时、状态变化时，平时几分钟一次。关闭后始终静止；系统开启「减少动态效果」时也会静止。', 'A small move now and then: when it appears, when the pointer goes over it, when its state changes, and otherwise every few minutes. Off keeps it still; with the system’s Reduce motion on, it stays still anyway.')}>
        <label className="switch small">
          <input type="checkbox" role="switch" checked={s.petMotion} disabled={off} onChange={() => void save({ petMotion: !s.petMotion })} />
          <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
          <span className="sr-only">{tr('操作', 'Motion')}</span>
        </label>
      </Row>
      <Row label={tr('隐藏', 'Hidden')} hint={hiddenUntil ? tr(`隐藏到 ${fmtTime(hiddenUntil)}。`, `Hidden until ${fmtTime(hiddenUntil)}.`) : tr('在它身上点右键也可以隐藏：一小时，或今天。', 'Right-click it to hide it too: for an hour, or for today.')}>
        {hiddenUntil
          ? <button type="button" className="btn sm" disabled={busy} onClick={() => void save({ petHiddenUntil: null })}>{tr('现在叫回来', 'Show it now')}</button>
          : <span className="row-btns">
              <button type="button" className="btn sm" disabled={off} onClick={() => void save({ petHiddenUntil: new Date(Date.now() + 3600_000).toISOString() })}>{tr('隐藏一小时', 'Hide for an hour')}</button>
              <button type="button" className="btn sm" disabled={off} onClick={() => void save({ petHiddenUntil: tomorrowMorning() })}>{tr('今天先隐藏', 'Hide for today')}</button>
            </span>}
      </Row>
      <Row label={tr('自定义形象', 'Your own looks')} hint={<>{tr('一个形象就是一个文件夹：几张图片（SVG、PNG、WebP、GIF）加一个 pet.json。放进', 'A look is a folder: a few images (SVG, PNG, WebP, GIF) and a pet.json. Put it in ')}<code>{petsDir}</code>{tr(' ，刷新页面后就会出现在上面。格式见 docs/PETS.md。', ' and reload: it shows up above. The format is in docs/PETS.md.')}</>}>
        <Value text={petsDir} copy />
      </Row>
    </>
  );
}

const ENGINE = { whisper: 'Whisper', qwen: 'Qwen3-ASR' } as const;

/** Which recognizer listens: Qwen3-ASR (the default) with Whisper as its fallback, or Whisper alone; and how the download of the first one goes. */
function VoiceEngineRow({ v }: { v: VoiceStatus }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const { supported, missing, canInstall, install } = v.qwen;
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try { await f(); await qc.invalidateQueries({ queryKey: ['plugin', 'lazywhale.voice', 'status'] }); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const running = install.state === 'running';
  const state = !supported ? tr('这台 Mac 无法运行 Qwen3-ASR（需要 Apple 芯片），目前使用 Whisper。', 'This Mac cannot run Qwen3-ASR (it needs Apple silicon), so Whisper is used.')
    : !missing.length ? null
    : running ? tr(`正在下载 Qwen3-ASR（${install.percent}%）。${v.ready ? '完成之前由 Whisper 识别。' : ''}`, `Downloading Qwen3-ASR (${install.percent}%).${v.ready ? ' Whisper does the recordings until it is ready.' : ''}`)
    : install.state === 'failed' ? tr(`Qwen3-ASR 下载失败：${install.error}`, `The Qwen3-ASR download failed: ${install.error}`)
    : canInstall && v.engine === 'whisper' ? tr('Qwen3-ASR 尚未下载（约 2.7 GB）：选择它后，LazyWhale 会自动下载。', 'Qwen3-ASR is not downloaded yet (about 2.7 GB): LazyWhale gets it when you pick it.')
    : canInstall ? tr('Qwen3-ASR 尚未下载（约 2.7 GB）：下次录音时，LazyWhale 会自动下载。', 'Qwen3-ASR is not downloaded yet (about 2.7 GB): LazyWhale gets it by itself the next time you record.')
    : tr(`Qwen3-ASR 安装不完整，缺少${missing.join('、')}`, `Qwen3-ASR is not installed: missing ${missing.join(' and ')}`);
  return (
    <Row label={tr('识别引擎', 'Recognizer')} hint={<>{tr('Qwen3-ASR 速度更快，长录音不容易漏句，环境名识别更准；Whisper 识别工单号更准，不用时不占内存。Qwen3-ASR 识别失败时会自动改用 Whisper。Qwen3-ASR 使用时占用 2 到 4 GB 内存，闲置 10 分钟后释放。两者都只在这台 Mac 上运行。', 'Qwen3-ASR is faster, loses fewer sentences in long recordings and hears environment names better; Whisper hears ticket keys better and holds no memory between recordings. When Qwen3-ASR cannot do a recording, Whisper does. Qwen3-ASR holds 2 to 4 GB of memory while in use and frees it after 10 idle minutes. Both run only on this Mac.')}
      {state && <> <b>{state}</b></>}
      {supported && canInstall && missing.length > 0 && !running && <> <button type="button" className="btn sm" disabled={busy} onClick={() => void act(api.voiceInstallQwen)}>{install.state === 'failed' ? tr('重试', 'Try again') : tr('立即下载', 'Download now')}</button></>}</>}>
      <span className="seg" role="group" aria-label={tr('识别引擎', 'Recognizer')}>
        {(['qwen', 'whisper'] as const).map((k) => (
          <button key={k} type="button" aria-pressed={v.engine === k} disabled={busy || (k === 'qwen' && !supported)} onClick={() => void act(() => api.setSettings({ voiceEngine: k }))}>{ENGINE[k]}</button>
        ))}
      </span>
    </Row>
  );
}

function Voice() {
  const v = useQuery({ queryKey: ['plugin', 'lazywhale.voice', 'status'], queryFn: api.voiceStatus, staleTime: 60_000, refetchInterval: (q) => (q.state.data?.qwen.install.state === 'running' ? 2000 : false) }).data;
  if (!v) return <p className="dim small">{tr('读取中…', 'Loading…')}</p>;
  return (
    <>
      <Row label={tr('状态', 'Status')} hint={!v.enabled ? <InConfig keyName="voice.enabled" /> : v.ready ? tr('录音在这台 Mac 上转成文字，音频不会离开本机。', 'Recordings become text on this Mac; the audio never leaves it.') : <>{tr('还缺少：', 'Missing: ')}{v.missing.join(tr('；', '; '))}{tr('。安装方法见 docs/AFTER-INSTALL.md。', '. See docs/AFTER-INSTALL.md.')}</>}>
        <span className={`chip ${!v.enabled ? 'off' : v.ready ? 'ok' : 'bad'}`}>{!v.enabled ? tr('已关闭', 'Off') : v.ready ? tr('可以使用', 'Ready') : tr('缺少组件', 'Not ready')}</span>
      </Row>
      <VoiceEngineRow v={v} />
      <Row label={tr('按住说话', 'Hold to talk')} hint={tr('按住说话，松开结束；结果出来后再次按住，会插入文字并继续录音。Esc 取消，Enter 插入。', 'Hold it to talk and let go to stop; on a result, holding it again inserts it and records more. Esc cancels, Enter inserts.')}>
        <TalkKey /><Link to="/settings/$section" params={{ section: 'shortcuts' }} className="linky small">{tr('更改 →', 'Change →')}</Link>
      </Row>
      <Row label={tr('识别语言', 'Speech language')} hint={<InConfig keyName="voice.lang" />}><Value text={VOICE_LANG[v.lang]?.() ?? v.lang} /></Row>
      <Row label={tr('Whisper 模型', 'Whisper model')} hint={<>{v.better
        ? tr(`更准确的默认模型尚未下载：放到 ${home(v.better)} 后，团队用词的识别会明显改善（docs/AFTER-INSTALL.md）。`, `The default model, which hears the team's words much better, is not downloaded yet: put it at ${home(v.better)} (docs/AFTER-INSTALL.md).`)
        : v.vad ? tr('静音检测（VAD）已开启：长录音不会出现重复内容。', 'Silence detection (VAD) is on, so long recordings do not repeat.') : null} <InConfig keyName="voice.model / voice.vadModel" /></>}><Value text={home(v.model)} copy /></Row>
      <VoiceDictionary />
      <RecentRecordings />
    </>
  );
}

/**
 * The last recordings, kept on this Mac (voice.keep, 20): what came of each, its audio to play, Copy, and recognizing
 * it again, so a recording whose text never reached its box (the server restarted, the paste was lost) is not lost.
 */
function RecentRecordings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['plugin', 'lazywhale.voice', 'recordings'], queryFn: api.voiceRecordings, staleTime: 10_000 });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const list = q.data ?? [];
  const again = async (id: string) => {
    setBusy(id);
    try { const r = await api.voiceRetry(id, null); toast(r.text ? tr('识别完成', 'Recognized') : tr('仍然没有听清', 'Still no words')); void qc.invalidateQueries({ queryKey: ['plugin', 'lazywhale.voice', 'recordings'] }); }
    catch (e) { toast(errorText(e), true); void qc.invalidateQueries({ queryKey: ['plugin', 'lazywhale.voice', 'recordings'] }); } finally { setBusy(null); }
  };
  return (
    <>
      <Row label={tr('最近的录音', 'Recent recordings')} hint={tr('最近 20 段录音保存在这台 Mac 上（voice.keep），不会发送到任何地方。识别失败的可以重新识别，没有插入的结果可以在这里复制。', 'The last 20 recordings stay on this Mac (voice.keep) and are sent nowhere. A failed one can be recognized again; a result that never reached its box can be copied from here.')}>
        <button type="button" className="btn sm quiet" disabled={!list.length} onClick={() => setOpen(!open)}>{open ? tr('收起', 'Hide') : tr(`查看 ${list.length} 段`, `Show ${list.length}`)}</button>
      </Row>
      {open && (
        <ul className="rec-list">
          {list.map((r) => {
            const text = r.text ?? r.raw;
            return (
              <li key={r.id} className={r.error && !text ? 'failed' : ''}>
                <div className="rec-h">
                  <span className="dim small">{fmtTime(r.at)}{r.task ? ` · ${taskWords(r.task)}` : ''}{r.tries > 1 ? tr(` · 识别过 ${r.tries} 次`, ` · ${r.tries} tries`) : ''}{r.engine ? ` · ${ENGINE[r.engine]}` : ''}{r.fallback ? tr(`（${r.fallback}）`, ` (${r.fallback})`) : ''}{r.engine && r.ms != null ? ` · ${(r.ms / 1000).toFixed(1)} s` : ''}</span>
                  <span className="grow" />
                  {text && <button type="button" className="btn sm quiet" onClick={() => void copyText(text).then(() => toast(tr('已复制', 'Copied')))}>{tr('复制', 'Copy')}</button>}
                  <button type="button" className="btn sm" disabled={busy === r.id} onClick={() => void again(r.id)}>{busy === r.id ? tr('识别中…', 'Recognizing…') : tr('重新识别', 'Recognize again')}</button>
                </div>
                {text ? <p className="rec-text">{text}</p> : <p className="rec-err small">{r.error ?? tr('尚未识别', 'Not recognized yet')}</p>}
                <audio controls preload="none" src={recordingUrl(r.id)} />
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

const DAY = 864e5;
/**
 * The team dictionary: how many terms voice input uses, building a new list (Jira, Confluence, Slack, the workspace
 * docs; a few minutes, in the background), and reviewing it before it is used.
 */
function VoiceDictionary() {
  const qc = useQueryClient();
  const st = useQuery({ queryKey: ['plugin', 'lazywhale.voice', 'dictionary'], queryFn: api.dictStatus, refetchInterval: (q) => (q.state.data?.build.state === 'running' ? 3000 : false) }).data;
  const [review, setReview] = useState<'draft' | 'active' | null>(null);
  const [busy, setBusy] = useState(false);
  if (!st) return null;
  const b = st.build;
  const running = b.state === 'running';
  const start = async () => {
    setBusy(true);
    try { await api.dictBuild(); toast(tr('已开始建立：正在读取 Jira、Confluence、Slack 和工作区文档，需要几分钟', 'Building: reading Jira, Confluence, Slack and the workspace docs; a few minutes')); void qc.invalidateQueries({ queryKey: ['plugin', 'lazywhale.voice', 'dictionary'] }); }
    catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const age = st.active?.builtAt ? Math.floor((Date.now() - Date.parse(st.active.builtAt)) / DAY) : null;
  const stale = age != null && age >= 30;
  return (
    <>
      <Row label={tr('团队词典', 'Team dictionary')} hint={<>
        {tr('团队自己的用词（服务、工具、租户、同事的名字，以及中文里夹用的英文概念），帮助语音输入写对：识别引擎优先使用带星标的词，其次是当前任务提到的和最常用的；Claude 优化时会按发音匹配对应的词。你点「修改」纠正并插入后，词典会记住这个词是怎么被误听的。', "The team's own words (services, tools, tenants, colleagues' names, English concepts said inside Chinese) so voice input spells them right: the recognizer gets the starred words first, then the open task's terms and the most common ones; the Claude cleanup matches words by sound. When you fix a word with Edit and insert it, the dictionary learns how it was misheard.")}
        {' '}{tr('仅保存在这台 Mac 上：', 'Kept on this Mac only: ')}<code>{home(st.dir)}</code>
        {stale && <span className="you-ink">{tr(` 已经 ${age} 天没有更新，重建可以收录新词。`, ` Built ${age} days ago: rebuild to pick up new words.`)}</span>}
      </>}>
        <span className={`chip ${st.active ? 'ok' : 'off'}`}>{st.active ? tr(`${st.active.count} 个词`, `${st.active.count} terms`) : tr('暂无', 'None yet')}</span>
        {st.active && <button type="button" className="btn sm quiet" onClick={() => setReview(review === 'active' ? null : 'active')}>{tr('查看和修改', 'View and edit')}</button>}
        <button type="button" className="btn sm" disabled={busy || running} onClick={() => void start()}>
          {running ? tr('正在建立…', 'Building…') : st.active || st.draft ? tr('重建', 'Rebuild') : tr('从 Jira、Confluence、Slack 和文档建立', 'Build from Jira, Confluence, Slack and the docs')}
        </button>
      </Row>
      {(running || b.state === 'failed') && (
        <p className={b.state === 'failed' ? 'rel-err' : 'dim small'}>
          {running ? <><span className="spin" aria-hidden>◐</span> {b.step}</> : tr(`建立失败：${b.error}`, `The build failed: ${b.error}`)}
        </p>
      )}
      {st.draft && (
        <Row label={tr('新词表等你确认', 'A new list to review')} hint={<>
          {tr(`${fmtTime(st.draft.builtAt)} 建立`, `Built ${fmtTime(st.draft.builtAt)}`)}{Object.keys(st.draft.collected).length ? ` (${Object.entries(st.draft.collected).map(([k, n]) => `${k} ${n}`).join(', ')})` : ''}.
          {' '}{tr('划掉不对的，补上缺少的，保存后才会启用。', 'Strike what is wrong and add what is missing; nothing is used until you save it.')}
          {b.state === 'done' && b.step && b.step !== 'Done' ? <span className="dim"> {b.step}</span> : null}
        </>}>
          <button type="button" className="btn sm you" onClick={() => setReview(review === 'draft' ? null : 'draft')}>{tr(`查看 ${st.draft.count} 个词`, `Review ${st.draft.count} terms`)}</button>
        </Row>
      )}
      {review && <DictReview which={review} onClose={() => setReview(null)} />}
    </>
  );
}

const NOTE_PARTS = [['new', () => tr('新增', 'New')], ['changed', () => tr('变化', 'Changed')], ['fixed', () => tr('修复', 'Fixed')], ['internal', () => tr('内部', 'Internal')]] as const;

/** One commit as a release note: what it is about, then what is new, changed and fixed. */
function NoteCard({ n }: { n: ReleaseNote }) {
  const empty = !n.new.length && !n.changed.length && !n.fixed.length && !n.internal.length && !n.after.length && !n.plain.length;
  return (
    <article className={`rel ${n.fresh ? 'rel-fresh' : ''}`}>
      <header className="rel-h">
        <h3>{n.subject}</h3>
        {n.fresh && <span className="chip ok">{tr('上次更新的内容', 'From your last update')}</span>}
        <span className="grow" />
        <span className="dim small"><span className="mono">{n.sha}</span> · {n.author} · {fmtTime(n.at)}</span>
      </header>
      {n.after.length > 0 && (
        <div className="rel-after"><b>{tr('更新后需要你处理：', 'After updating, you need to:')}</b><ul>{n.after.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
      )}
      {NOTE_PARTS.map(([k, label]) => n[k].length > 0 && (
        <div key={k} className={`rel-part rel-${k}`}><span className="rel-k">{label()}</span><ul>{n[k].map((x, i) => <li key={i}>{x}</li>)}</ul></div>
      ))}
      {n.plain.length > 0 && <ul className="rel-plain">{n.plain.map((x, i) => <li key={i}>{x}</li>)}</ul>}
      {empty && <p className="dim small rel-none">{tr('这个提交没有写更新说明。', 'This commit has no release notes.')}</p>}
    </article>
  );
}

/** Settings → Updates: what origin has that is not installed, the button that installs it, and what is installed. */
function Updates() {
  const { data } = useSnapshot();
  const u = data?.status.update;
  const [busy, setBusy] = useState(false);
  const notes = useQuery({ queryKey: ['update-notes', u?.version, u?.behind, u?.mainBehind, u?.checkedAt], queryFn: api.updateNotes, enabled: !!u, placeholderData: (old) => old }).data;
  const check = async () => { setBusy(true); try { await api.checkUpdate(); toast(tr('检查完成', 'Checked')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  const apply = async (from: 'branch' | 'main' = 'branch') => { setBusy(true); try { await api.applyUpdate(from); toast(tr('正在重启 LazyWhale，页面会自动刷新', 'Restarting LazyWhale; the page will reload by itself')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  if (!u) return <p className="dim small">{tr('加载中…', 'Loading…')}</p>;
  if (u.inApp) return <Row label={tr('当前版本', 'Installed version')} hint={tr('这是 Mac 应用。更新：在屏幕顶部的「LazyWhale」菜单中选择「Check for Updates…」。', 'This is the Mac app. To update it, choose Check for Updates… in the LazyWhale menu at the top of the screen.')}><Value text={u.version} /></Row>;
  const pending = notes?.pending ?? [];
  const todo = pending.flatMap((n) => n.after);
  const updating = u.state === 'updating';
  // Commits on both sides: a fast-forward update cannot work, so the page says so instead of offering the button.
  const split = u.tracked && u.behind > 0 && u.ahead > 0;
  const follows = !u.branch ? tr('当前不在任何分支上（detached HEAD），不检查更新。', 'On no branch (detached HEAD), so no updates are checked. ')
    : !u.tracked ? tr(`${u.branch} 只存在于这台 Mac，origin 上没有，不检查更新。`, `${u.branch} is only on this Mac, not on origin, so no updates are checked. `)
    : tr(`跟随 origin/${u.branch}${u.ahead ? `；本地有 ${u.ahead} 个提交尚未推送` : ''}。`, `Follows origin/${u.branch}${u.ahead ? `; ${u.ahead} commit${u.ahead === 1 ? '' : 's'} here not pushed yet` : ''}. `);
  return (
    <>
      <Row label={tr('当前版本', 'Installed version')} hint={<>{follows}{u.checkedAt ? tr(`上次检查 ${fmtTime(u.checkedAt)}。`, `Last checked ${fmtTime(u.checkedAt)}.`) : tr('尚未检查过。', 'Not checked yet.')}{notes?.lastUpdate ? tr(` 上次更新 ${fmtTime(notes.lastUpdate.at)}（${notes.lastUpdate.from} → ${notes.lastUpdate.to}）。`, ` Last updated ${fmtTime(notes.lastUpdate.at)} (${notes.lastUpdate.from} → ${notes.lastUpdate.to}).`) : ''}</>}>
        {/* "latest" only when there was a branch on origin to compare with. */}
        {u.checkedAt && !u.error && u.branch && u.tracked
          ? u.behind > 0
            ? split
              ? <span className="ver-tag bad"><code>{u.version}</code>{tr('与 origin 已分叉', 'split from origin')}</span>
              : <span className="ver-tag you"><code>{u.version}</code>{tr(`落后 ${u.behind} 个提交`, `${u.behind} behind`)}</span>
            : <span className="ver-tag ok" title={tr(`${fmtTime(u.checkedAt)} 检查：origin/${u.branch} 没有新的提交`, `Checked ${fmtTime(u.checkedAt)}: origin/${u.branch} has nothing newer`)}><code>{u.version}</code>latest</span>
          : <Value text={u.version || '…'} />}
        <button type="button" className="btn sm" disabled={busy || updating} onClick={() => void check()}>{tr('检查更新', 'Check for updates')}</button>
      </Row>
      {u.error && <p className="rel-err">{u.error}</p>}
      {u.last && <p className={u.last.startsWith('已更新') || u.last.startsWith('Updated') ? 'rel-ok' : 'rel-err'}>{u.last}</p>}
      {u.behind > 0 ? (
        <section className="rel-box">
          <div className="rel-top">
            <div>
              <h3 className="rel-title">{tr(`有 ${u.behind} 个更新`, `${u.behind} update${u.behind === 1 ? '' : 's'} available`)}</h3>
              <p className="dim small">{tr('更新会拉取代码、重新构建页面并重启 LazyWhale，大约一分钟。任务会话在 tmux 中运行，不受影响。如果新版本无法启动，会自动退回当前版本。', 'Updating pulls the code, rebuilds the page and restarts LazyWhale: about a minute. Task sessions live in tmux and keep running. If the new version does not come up, LazyWhale goes back to this one by itself.')}</p>
            </div>
            {split
              ? <p className="rel-err">{tr(`本地的 ${u.branch} 有 ${u.ahead} 个提交不在 origin 上，无法直接更新。请先合并两边（rebase 后推送，或重置到 origin），再检查更新。`, `${u.branch} here has ${u.ahead} commit${u.ahead === 1 ? '' : 's'} that origin lacks, so it cannot update by itself. Bring the two together first (rebase and push, or reset to origin), then check again.`)}</p>
              : <button type="button" className="btn you" disabled={busy || updating} onClick={() => void apply()}>{updating ? tr('正在更新…', 'Updating…') : tr('立即更新', 'Update now')}</button>}
          </div>
          {todo.length > 0 && <div className="rel-after"><b>{tr('这次更新后需要你处理：', 'After this update, you need to:')}</b><ul>{todo.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
          {pending.map((n) => <NoteCard key={n.sha} n={n} />)}
          {u.behind > pending.length && notes && <p className="dim small">{tr(`还有 ${u.behind - pending.length} 个更早的提交未列出。`, `${u.behind - pending.length} older commit${u.behind - pending.length === 1 ? ' is' : 's are'} not listed.`)}</p>}
        </section>
      ) : null}
      {u.mainBehind > 0 && u.branch !== u.main ? (
        <section className="rel-box">
          <div className="rel-top">
            <div>
              <h3 className="rel-title">{tr(`${u.main} 有 ${u.mainBehind} 个更新尚未合并到 ${u.branch}`, `${u.main} has ${u.mainBehind} update${u.mainBehind === 1 ? '' : 's'} not merged into ${u.branch}`)}</h3>
              <p className="dim small">{tr(`你在 ${u.branch} 分支上。点右侧按钮会将 origin/${u.main} 合并到 ${u.branch}（只改动本地，不推送），然后重新构建页面并重启 LazyWhale。如果有冲突，合并会撤销，并告诉你哪些文件需要手动处理。`, `You are on branch ${u.branch}. The button merges origin/${u.main} into ${u.branch} (local only, nothing is pushed), then rebuilds the page and restarts LazyWhale. If it conflicts, the merge is undone and you are told which files to resolve by hand.`)}</p>
            </div>
            <button type="button" className="btn you" disabled={busy || updating} onClick={() => void apply('main')}>{updating ? tr('正在更新…', 'Updating…') : tr(`将 ${u.main} 合并到当前分支并更新`, `Merge ${u.main} into this branch and update`)}</button>
          </div>
          {(notes?.pendingMain ?? []).flatMap((n) => n.after).length > 0 && <div className="rel-after"><b>{tr('这次更新后需要你处理：', 'After this update, you need to:')}</b><ul>{(notes?.pendingMain ?? []).flatMap((n) => n.after).map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
          {(notes?.pendingMain ?? []).map((n) => <NoteCard key={n.sha} n={n} />)}
        </section>
      ) : null}
      <h3 className="rel-title rel-installed">{tr('当前版本包含的内容', 'What is in the installed version')}</h3>
      <p className="dim small">{tr('最近 30 个提交，最新的在最前。更新说明取自提交信息，只有英文。', 'The last 30 commits, newest first. Release notes are the commit messages, in English.')}</p>
      {(notes?.installed ?? []).map((n) => <NoteCard key={n.sha} n={n} />)}
    </>
  );
}

function About() {
  const { data } = useSnapshot();
  const about = useAbout();
  const u = data?.status.update;
  return (
    <>
      <Row label={tr('版本', 'Version')} hint={<Link to="/settings/$section" params={{ section: 'updates' }} className="linky">{tr('更新与更新说明', 'Updates and release notes')}</Link>}>
        <Value text={u ? (u.branch ? `${u.branch} · ${u.version}` : u.version) : '…'} />
      </Row>
      <Row label={tr('配置目录', 'Config home')} hint={tr('你自己的设置，不在任何仓库中：lazywhale.json 是通用设置，plugins/ 下每个插件一个文件，secrets/ 存放 token（每个一个文件，权限 600）。见 docs/CONFIG.md。', 'Your own setup, outside every repo: lazywhale.json holds the general settings, plugins/ has one file per plugin, secrets/ holds tokens (one file each, mode 600). See docs/CONFIG.md.')}>
        {about && <Value text={home(about.configHome)} copy />}
      </Row>
      <Row label={tr('通用设置文件', 'General settings')} hint={about?.legacyConfig ? tr('仍在使用仓库中的旧文件 lazywhale.config.json。运行 node scripts/config-migrate.mjs 可以将它拆分到配置目录。', 'Still the older lazywhale.config.json in the repo. Run node scripts/config-migrate.mjs to split it into the config home.') : tr('个人信息、工作区、模型、上限、审批。', 'Who you are, the workspace, models, limits, the gate.')}>
        {about && <Value text={home(about.configFile)} copy />}
      </Row>
      <Row label={tr('插件设置', 'Plugin settings')} hint={tr('每个插件有自己的文件；没有文件的插件使用通用设置中的同名部分，或默认值。', "Each plugin's own file; a plugin without one uses its section in the general settings, or its defaults.")}>
        {about && <Value text={Object.keys(about.pluginFiles).length ? Object.entries(about.pluginFiles).map(([k, f]) => `${k}: ${home(f)}`).join('\n') : tr('暂无', 'None yet')} />}
      </Row>
      <Row label={tr('密钥目录', 'Secrets folder')} hint={tr('token 只放在这里或钥匙串中。LazyWhale 不允许任何会话将 token 写入仓库、提交、推送、PR 或对外发送的消息。', 'Tokens live only here or in the Keychain. LazyWhale stops every session from putting a token into a repo, commit, push, PR or outgoing message.')}>
        {about && <Value text={home(about.secretsDir)} copy />}
      </Row>
      <Row label={tr('数据目录', 'Data folder')} hint={tr('任务、卡片、对话记录、语音模型。', 'Tasks, cards, transcripts, the speech model.')}>
        {about && <Value text={home(about.dataDir)} copy />}
      </Row>
      <Row label={tr('服务启动于', 'Server started')}>{about && <Value text={fmtTime(about.startedAt)} />}</Row>
      <Row label={tr('诊断', 'Diagnostics')} hint={tr('健康检查、会话名额、资源预算、模型调用、审批。', 'Health, session slots, budgets, model calls, the gate.')}><Link to="/settings/$section" params={{ section: 'diagnostics' }} className="btn sm">{tr('前往', 'Open')}</Link></Row>
    </>
  );
}

/** Settings → Messages: the apps have a page of their own. */
function Messages() {
  return <Row label={tr('读取哪些应用', 'Apps to read')} hint={tr('在左栏的「连接」中查看状态、测试和暂停。', 'See, test and pause them under Connections, on the left.')}><Link to="/connections" className="btn sm">{tr('前往', 'Open')}</Link></Row>;
}

/** Settings → Automations: they themselves are on the LazyWhale page. */
function Cron() {
  return <Row label={tr('你的自动任务', 'Your automations')} hint={tr('在左栏的「后台」中新建、开启和查看。', 'Create, turn on and look at them under Background, on the left.')}><Link to="/background/$tab" params={{ tab: 'cron' }} className="btn sm">{tr('前往', 'Open')}</Link></Row>;
}

/** Settings → This computer, and About → Diagnostics: big, and seldom opened, so they load when they are. */
const Machine = lazy(() => import('./Machine').then((m) => ({ default: m.Machine })));
const Diagnostics = lazy(() => import('./Machine').then((m) => ({ default: m.Diagnostics })));
const later = (Body: typeof Machine) => () => <Suspense fallback={<p className="dim small">{tr('读取中…', 'Loading…')}</p>}><Body /></Suspense>;
const MachineBody = later(Machine), DiagnosticsBody = later(Diagnostics);

interface Section { id: string; label: () => string; intro: () => string; Body: () => ReactNode; /** Draws boxes of its own: no card around it. */ bare?: boolean; /** Not in the list: a page below this one, which stays marked and has the way back. */ under?: string; /** Stands among the plugins: a tool of its own, not how LazyWhale is set up. */ tool?: boolean; /** More to find it by. */ words?: () => string; /** Its own switch, beside its line in the list and its page's name. */ Flip?: () => ReactNode }

/** LazyWhale's own sections, in the order the list on the left shows them. The plugins follow them (routes/PluginSettings.tsx). */
const autopilotWords = () => tr('任务 自动 review 评审 本地重活 编译 测试 审核权限 没做完先留着 未完成 保留 每天的状态 每日状态 记忆 回复 推送 批准', 'tasks auto review heavy runs permissions keep unfinished daily status memory replies push approve');
const SECTIONS: Section[] = [
  { id: 'general', label: () => tr('通用', 'General'), intro: () => tr('语言、主题、对话输入框和对外操作。', 'Language, theme, chat box and outgoing actions.'), Body: General },
  { id: 'models', label: () => tr('模型', 'Models'), intro: () => tr('任务可以使用哪些编程 Agent。新建任务时，点「+」旁边的箭头选择。', 'The coding agents a task can run on. Pick one with the arrow beside + when you start a task.'), Body: Models, words: modelsWords, bare: true },
  { id: 'autopilot', label: () => tr('自动驾驶', 'Autopilot'), intro: () => tr('LazyWhale 无需等你就会做的事，每项单独设置。', 'What LazyWhale does without waiting for you, one setting each.'), Body: () => <AutopilotPage tasks={<Tasks />} />, Flip: AutopilotSwitch, tool: true, bare: true, words: autopilotWords },
  { id: 'auto', label: () => tr('自动规则', 'Auto rules'), intro: () => tr('哪些对外操作无需批准、直接执行。每条规则单独开关，旁边显示它最近会放行什么，以及与你的决定有哪些不同。', 'Which outward writes go out with no card. One switch per rule, with what it would have let through lately and where that differs from what you decided.'), Body: AutoRules, under: 'autopilot', bare: true },
  { id: 'accounts', label: () => tr('Claude 账号', 'Claude accounts'), intro: () => tr('用多个 Claude 账号运行任务。消息、连接器和 claude.ai 报告都使用主账号；如果没有另外选择，就是这台 Mac 登录的账号。', 'Run tasks on several Claude accounts. Messages, connectors and claude.ai reports use the primary, which is this Mac\'s own login unless you choose another.'), Body: Accounts, under: 'models', bare: true },
  { id: 'notifications', label: () => tr('通知', 'Notifications'), intro: () => tr('桌面通知由谁显示，点击后去哪里。', 'Who shows desktop notifications, and where a click takes you.'), Body: Notifications },
  { id: 'shortcuts', label: () => tr('快捷键', 'Shortcuts'), intro: () => tr('LazyWhale 中所有的快捷键。点击按键即可录入新的组合。', 'Every key that does something in LazyWhale. Click the keys to record new ones.'), Body: ShortcutsPage, bare: true, words: () => tr('键盘 按键 热键 录入 语音 搜索 Option Command Control', 'keyboard keys hotkey record voice search option command control') },
  { id: 'terminal', label: () => tr('终端', 'Terminal'), intro: () => tr('任务页的终端：直接连接任务的 Claude 会话。', "The task page's terminal: the task's Claude session itself."), Body: Terminal, tool: true },
  { id: 'updates', label: () => tr('更新', 'Updates'), intro: () => tr('查看新版本的内容，并更新 LazyWhale。', 'What is new, and updating LazyWhale.'), Body: Updates, bare: true },
  { id: 'about', label: () => tr('关于', 'About'), intro: () => tr('版本，以及配置文件和数据的位置。', 'Version, and where the config and data live.'), Body: About },
  { id: 'machine', label: () => tr('这台电脑', 'This computer'), intro: () => tr('这台电脑是否吃得消、正在运行什么、有什么可以清理。', 'How busy this computer is, what is running, and what can be cleaned up.'), Body: MachineBody, bare: true, tool: true },
  { id: 'diagnostics', label: () => tr('诊断', 'Diagnostics'), intro: () => tr('LazyWhale 自身的运行情况。觉得不对劲时再来看，平时无需关注。', 'How LazyWhale itself is doing. For when something seems off; you can leave it alone otherwise.'), Body: DiagnosticsBody, under: 'about', bare: true, words: () => tr('健康检查 名额 预算 模型调用 闸门 审批 动作目录 操作目录', 'health slots budgets model calls gate action catalog') },
];
/** The plugins' order, on the left and on their own page: those always on first, then the ones with a switch. What is not named here follows its group. */
const TOOL_ORDER = ['messages', 'terminal', 'machine', 'autopilot', 'cron', 'history', 'voice', 'pets'];
const placeOf = (id: string) => { const i = TOOL_ORDER.indexOf(id); return i < 0 ? TOOL_ORDER.length : i; };
const PLUGINS: Section = { id: 'plugins', label: () => tr('全部插件', 'All plugins'), intro: () => tr('每个插件都可以单独开启或关闭，立即生效。关闭的插件不会加载。', 'Turn each plugin on or off by itself; it takes effect at once. One that is off is not loaded.'), Body: () => <Plugins place={placeOf} tools={SECTIONS.filter((s) => s.tool).map((s) => ({ id: s.id, name: s.label(), intro: s.intro(), Flip: s.Flip }))} />, bare: true };
/** Plugins with more on their page than the settings their manifest lists. */
const BODY: Record<string, () => ReactNode> = { messages: Messages, pets: Pets, voice: Voice, cron: Cron, history: History };
/** Those that draw their own cards. */
const BARE = ['history'];
/** More words the search finds a plugin by. */
const WORDS: Record<string, () => string> = { cron: () => tr('定时任务 定时 后台', 'cron jobs schedule scheduled background'), history: () => tr('聊天记录 历史 找回 导出', 'history chat past export') };

/** The settings take the whole page: their list stands where the tasks are (Shell.tsx), and turns into one menu on top when it is narrow. */
export function SettingsPage() {
  const { section: asked, item } = useParams({ strict: false }) as { section?: string; item?: string };
  // 任务 / Tasks was a page of its own once.
  const section = asked === 'tasks' ? 'autopilot' : asked;
  const nav = useNavigate();
  const back = useUi((s) => s.beforeSettings);
  const plugins = usePlugins();
  // The first press of a new section starts at its top.
  const main = useRef<HTMLElement>(null);
  useEffect(() => { main.current?.scrollTo(0, 0); }, [section, item]);
  const plugin = plugins?.find((p) => sectionOf(p) === section);
  const own = [...SECTIONS, PLUGINS].find((s) => s.id === section) ?? (plugin || (section && !plugins) ? null : SECTIONS[0]!);
  // A page below another one: the list marks that one, and the page has the way back to it.
  const parent = SECTIONS.find((s) => s.id === (plugin ? (isAgent(plugin) ? 'models' : undefined) : own?.under));
  const at = parent?.id ?? (plugin ? sectionOf(plugin) : own?.id ?? section);
  const [find, setFind] = useState('');
  // Every switch in the plugins' group, the autopilot's too.
  const switches = [useAutopilot().on, ...(plugins ?? []).filter((p) => canFlip(p) && !elsewhere(p)).map((p) => p.on)], on = switches.filter(Boolean).length;
  const itemsOf = (tool: boolean): Item[] => SECTIONS.filter((s) => !s.under && !!s.tool === tool).map((s) => ({ id: s.id, name: s.label(), words: [s, ...SECTIONS.filter((x) => x.under === s.id)].map((x) => `${x.label()} ${x.intro()} ${x.words?.() ?? ''}`).join(' '), Flip: s.Flip }));
  type Item = { id: string; name: string; words: string; plugin?: PluginInfo; Flip?: () => ReactNode };
  const flips = (i: Item) => !!i.Flip || (!!i.plugin && canFlip(i.plugin));
  const all: [string, Item[]][] = [
    ['LazyWhale', itemsOf(false)],
    // The tools that are part of LazyWhale, then every plugin with something to set or a switch, which is right here.
    [tr('插件', 'Plugins'), [
      { id: 'plugins', name: PLUGINS.label(), words: '' },
      ...[...itemsOf(true), ...(plugins ?? []).filter((p) => (p === plugin && !isAgent(p)) || !elsewhere(p)).filter((p) => !p.core || BODY[sectionOf(p)] || p === plugin).map((p) => ({
        id: sectionOf(p), name: tr(p.name.zh, p.name.en), plugin: p,
        words: [p.description, ...(p.settings ?? []).map((d) => d.title)].map((t) => tr(t.zh, t.en)).join(' ') + ` ${WORDS[sectionOf(p)]?.() ?? ''}`,
      }))].sort((a: Item, b: Item) => Number(flips(a)) - Number(flips(b)) || placeOf(a.id) - placeOf(b.id)),
    ]],
  ];
  const q = find.trim().toLowerCase();
  const found = all.map(([g, items]) => [g, items.filter((i) => `${i.name} ${i.words}`.toLowerCase().includes(q))] as const).filter(([, items]) => items.length > 0);
  const open = (id: string) => void nav({ to: '/settings/$section', params: { section: id } });
  const Body = own?.Body, More = plugin && BODY[sectionOf(plugin)];
  return (
    <>
      <nav className="set-side" aria-label={tr('设置分类', 'Settings sections')}>
        <SideHead />
        <SideAlerts />
        <button type="button" className="set-back" onClick={() => void nav({ to: back ?? '/' })}><span aria-hidden>←</span> {tr('返回', 'Back')}</button>
        <select className="set-pick" value={at} aria-label={tr('设置分类', 'Settings sections')} onChange={(e) => open(e.target.value)}>
          {all.map(([g, items]) => <optgroup key={g} label={g}>{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</optgroup>)}
        </select>
        <input type="search" className="set-find" value={find} placeholder={tr('搜索设置和插件', 'Search settings and plugins')} aria-label={tr('搜索设置和插件', 'Search settings and plugins')}
          onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => { const first = found[0]?.[1][0]; if (e.key === 'Enter' && !e.nativeEvent.isComposing && q && first) open(first.id); else if (e.key === 'Escape' && find) { e.stopPropagation(); setFind(''); } }} />
        <div className="set-nav">
          {found.map(([g, items]) => (
            <div key={g} className="set-nav-g">
              {g !== 'LazyWhale' && <h2 className="set-nav-h">{g}<span>{tr(`已启用 ${on} / ${switches.length}`, `${on} of ${switches.length} on`)}</span></h2>}
              {items.map((i) => (
                <div key={i.id} className={`set-nav-item ${i.id === at ? 'on' : ''}`}>
                  <Link to="/settings/$section" params={{ section: i.id }} aria-current={i.id === at ? 'page' : undefined}><SettingsIcon id={i.id} /><span>{i.name}</span></Link>
                  {i.plugin && canFlip(i.plugin) && <PluginSwitch p={i.plugin} />}
                  {i.Flip && <i.Flip />}
                </div>
              ))}
            </div>
          ))}
          {!found.length && <p className="dim small set-none">{tr('没有找到', 'Nothing found')}</p>}
        </div>
      </nav>
      {section === 'history' && item && (!plugins || plugin?.state === 'running') ? <PastTalkView key={item} id={item} /> : <main className="main wide settings" ref={main} aria-label={tr('设置', 'Settings')}>
        <section className="set-body" aria-labelledby="set-h">
          {parent && <Link to="/settings/$section" params={{ section: parent.id }} className="set-back set-up"><span aria-hidden>←</span> {parent.label()}</Link>}
          {plugin ? <PluginPage key={plugin.id} p={plugin} body={More && <More />} bare={BARE.includes(sectionOf(plugin))} />
            : own && Body ? <>
              <header className="set-head"><SettingsIcon id={own.id} big /><div><h1 id="set-h" className="set-h">{own.label()}</h1><p className="set-intro">{own.intro()}</p></div></header>
              <div className={own.bare ? 'set-bare' : 'set-card'}><Body /></div>
            </>
            : <p className="dim small">{tr('读取中…', 'Loading…')}</p>}
        </section>
      </main>}
    </>
  );
}
