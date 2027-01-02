// Fetch helpers for the LazyWhale server and the live /ws event client.
import { withBase } from './lib/base';
import { browserKey, checkBrowser, notAllowed, openSocket } from './lib/browser';
import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

import type { BorrowedState, PluginCatalog, AllowedBrowser, GuideState, GuideWork, ApiBalance, ApiDraft, ApiModels, ModelApi, ModelApis, PastTalk, PastTalkPage, AddedServer, LocalTool, ToolDraft, ToolSignIn, ToolSignInState, ToolKey, AppConnection, WatchId, WatchItem, ConnectionTest, AutoRulesView, CronView, CronOverlap, Conversation, Signal, DoctorReport, SlotStatus, LogLine, PluginInfo, PluginUsage, PetsView, PhoneAccessState, PhonePush, TalkExportState, UiThemesView, DailyStatusView, DailyStatusIndexDay, DictEntry, VoiceHeard, VoiceRecording, VoiceStatus, VoiceTarget, DictStatus, NoteStatus, NoteTest, UpdateNotes, MemoryNote, MemoryView, SyncResult, WatchHealth, ActionItem, ServerEvent, FeedbackHow, SessionActivity, SessionMessage, SessionSummary, Snapshot, TaskDetail, TaskSummary, Freshness, SearchHit, TaskLinks } from '@ws/shared';
import type { Leaving } from '@ws/shared';
import { keepHidden, qk, setConnection, setLeaving, setOlder } from './store';
import { isNewer } from './lib/newer';
import { tr } from './lib/i18n';
import { sendOnce } from './lib/sendOnce';
import { reportNotifier, showNote, watchNotifier } from './lib/notify';

export class ApiError extends Error {
  readonly status: number;
  /** The rest of the error body, e.g. the id of the voice recording the server kept although recognition failed. */
  readonly data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/** A Blob body (a voice recording) is sent as it is, with its own type; anything else as JSON. */
async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  const blob = body instanceof Blob ? body : null;
  try {
    res = await fetch(withBase(path), {
      method,
      headers: { ...browserKey(), ...(body === undefined ? {} : { 'content-type': blob ? blob.type || 'application/octet-stream' : 'application/json' }) },
      body: body === undefined ? undefined : blob ?? JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError(0, tr('api.cannotReachTheLazywhale'));
  }
  const text = await res.text();
  if (!res.ok) {
    let message = text || res.statusText;
    let data: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string } & Record<string, unknown>;
      message = parsed.error ?? parsed.message ?? message;
      data = parsed;
    } catch { /* plain-text error */ }
    if (res.status === 401 && data.ask === true) notAllowed();
    throw new ApiError(res.status, message, data);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

export const getJSON = <T>(path: string) => request<T>('GET', path);
export const postJSON = <T = unknown>(path: string, body?: unknown) => request<T>('POST', path, body ?? {});

const enc = encodeURIComponent;
/** Runs a plugin's command (docs/PLUGIN-SPEC.md); the plugin runs in the extension host. */
const plugin = <T>(id: string, command: string, args?: unknown, signal?: AbortSignal) => request<T>('POST', `api/plugins/${enc(id)}/command/${enc(command)}`, args ?? {}, signal);
const voice = <T>(command: string, args?: unknown, signal?: AbortSignal) => plugin<T>('lazywhale.voice', command, args, signal);
/** One kept recording, to play it. */
export const recordingUrl = (id: string) => `api/plugins/lazywhale.voice/file/audio?id=${enc(id)}`;

/** What you fill in for an automation (the Automations tab). */
export interface CronFields { name: string; schedule: string; goal: string; template: string; overlap: CronOverlap; tags: string[] }


export interface HistoryRow { id: string; title: string; template: string; state: string; summary: string | null; createdAt: string; closedAt: string | null }
export interface About { name: string; startedAt: string; configFile: string; dataDir: string; configHome: string; pluginFiles: Record<string, string>; secretsDir: string; legacyConfig: boolean; /** LazyWhale's issues on GitHub. */ issues: string }

export const api = {
  snapshot: () => getJSON<Snapshot>('api/snapshot'),
  reveal: (what: 'configHome' | 'configFile' | 'secretsDir' | 'dataDir') => postJSON('api/about/reveal', { what }),
  notifyStatus: () => getJSON<NoteStatus>('api/notify'),
  browsers: () => getJSON<AllowedBrowser[]>('api/browsers'),
  removeBrowser: (id: string) => postJSON<AllowedBrowser[]>('api/browsers/remove', { id }),
  push: () => getJSON<PhonePush>('api/push'),
  pushJoin: (subscription: PushSubscriptionJSON) => postJSON<PhonePush>('api/push/phones', { subscription }),
  pushLeave: (id: string) => postJSON<PhonePush>('api/push/leave', { id }),
  pushTest: () => postJSON<{ sent: number; error?: string }>('api/push/test'),
  notifyTest: () => postJSON<NoteTest>('api/notify/test'),
  task: (id: string) => getJSON<TaskDetail>(`api/tasks/${enc(id)}`),
  taskChat: (id: string, text: string) => postJSON<{ ok: boolean }>(`api/tasks/${enc(id)}/chat`, { text }),
  links: (id: string, fresh = false) => getJSON<TaskLinks>(`api/tasks/${enc(id)}/links${fresh ? '?fresh=1' : ''}`),
  /** `withdraw`: the cards are taken back at once; the session puts up again what is still needed. */
  recheck: (ids: string[], withdraw = false) => postJSON<{ ok: boolean; tasks: string[] }>('api/actions/recheck', { ids, withdraw }),
  search: (q: string) => getJSON<SearchHit[]>(`api/search?q=${encodeURIComponent(q)}`),
  /** The last `n` things said in it, with the steps between them. */
  messages: (sessionId: string, n: number) => getJSON<SessionMessage[]>(`api/sessions/${enc(sessionId)}/messages?n=${n}`),
  /** This page shows its conversation: new messages are sent on for a minute. */
  followMessages: (sessionId: string) => postJSON(`api/sessions/${enc(sessionId)}/follow`),
  /** The auto rules: each rule's switch, what ran on it and what it would have let through beside what you decided. */
  autoRules: (days: number) => getJSON<AutoRulesView>(`api/auto/rules?days=${days}`),
  setAutoRule: (id: string, on: boolean) => postJSON<{ ok: boolean }>(`api/auto/rules/${enc(id)}`, { on }),
  autoAllOff: () => postJSON<{ ok: boolean }>('api/auto/all-off'),
  autoRestore: () => postJSON<{ ok: boolean }>('api/auto/restore'),
  history: () => getJSON<HistoryRow[]>('api/history'),
  /** Settings → Conversations: all that is kept, and one of them, its end first. */
  pastTalks: () => getJSON<PastTalk[]>('api/conversations'),
  pastTalk: (id: string, before?: string) => getJSON<PastTalkPage>(`api/conversations/${enc(id)}${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  /** Resolves when it is in; a connection that drops meanwhile is not a failure (lib/sendOnce.ts). */
  sendToTask: (id: string, text: string) => sendOnce(text, (body) => postJSON(`api/tasks/${enc(id)}/message`, body), (e) => e instanceof ApiError && e.status === 0),
  guideFirst: () => getJSON<{ first: boolean }>('api/guide/first'),
  guide: () => getJSON<GuideState>('api/guide'),
  guideWork: () => getJSON<Record<string, GuideWork | null>>('api/guide/work'),
  guideAgain: () => postJSON('api/guide/again', {}),
  aiWorks: () => getJSON<{ works: boolean }>('api/guide/works'),
  guideDone: () => postJSON('api/guide/done', {}),
  guideGit: () => postJSON('api/guide/git', {}),
  guideDo: (agent: string, act: 'install' | 'sign-in' | 'cancel' | 'sign-out') => postJSON(`api/guide/${enc(agent)}/${act}`, {}),
  feedback: (text: string, how: FeedbackHow) => postJSON('api/feedback', { text, how }),
  /** `as`: said where there is nothing to decide, a new automation on the Automations tab. */
  dispatch: (text: string, as?: 'automation') => postJSON('api/dispatch', { text, as }),
  startTask: (id: string) => postJSON(`api/tasks/${enc(id)}/start`),
  startNow: (id: string) => postJSON(`api/tasks/${enc(id)}/start-now`),
  /** The board's "+": an empty task that starts at once and waits for your first instruction. */
  newTask: () => postJSON<{ task: TaskSummary }>('api/tasks/blank', {}),
  inUse: () => getJSON<import('@ws/shared').InUse>('api/in-use'),
  setInUse: (x: { id?: string; auto?: boolean }) => postJSON<import('@ws/shared').InUse>('api/in-use', x),
  /** What a new task can run on: Claude first, then what the plugins that are on add. */
  executors: () => getJSON<import('@ws/shared').ExecutorInfo[]>('api/executors'),
  executorUsage: async (id: string) => (await getJSON<{ usage: import('@ws/shared').ExecutorUsage | null }>(`api/executors/${enc(id)}/usage`)).usage,
  dropTask: (id: string, reason?: string) => postJSON(`api/tasks/${enc(id)}/drop`, { reason }),
  setPriority: (id: string, priority: 'now' | 'today' | 'week') => postJSON(`api/tasks/${enc(id)}/priority`, { priority }),
  updateNotes: () => getJSON<UpdateNotes>('api/update/notes'),
  heavy: () => getJSON<import('@ws/shared').HeavyView>('api/heavy'),
  channelSignals: () => getJSON<{ signals: Signal[]; conversations: Record<string, Conversation>; channels: { id: string; name: string | null; category: string }[] }>('api/signals/channels'),
  checkUpdate: () => postJSON('api/update/check'),
  applyUpdate: (from: 'branch' | 'main' = 'branch') => postJSON<{ ok: boolean; error?: string }>('api/update/apply', { from }),
  pinTask: (id: string, on: boolean) => postJSON(`api/tasks/${enc(id)}/pin`, { on }),
  keepAwake: (id: string, on: boolean) => postJSON(`api/tasks/${enc(id)}/resident`, { on }),
  slots: () => getJSON<SlotStatus>('api/slots'),
  doctor: () => getJSON<DoctorReport>('api/doctor'),
  upNext: (id: string, op: 'add' | 'remove' | 'top') => postJSON(`api/tasks/${enc(id)}/up-next`, { op }),
  setTitle: (id: string, title?: string) => postJSON<{ ok: boolean; title?: string }>(`api/tasks/${enc(id)}/title`, { title }),
  setTags: (id: string, tags: string[]) => postJSON(`api/tasks/${enc(id)}/tags`, { tags }),
  sleepTask: (id: string) => postJSON(`api/tasks/${enc(id)}/sleep`, {}),
  openPage: (id: string, path: string) => postJSON(`api/tasks/${enc(id)}/page`, { path }),
  doneTask: (id: string, summary?: string) => postJSON(`api/tasks/${enc(id)}/done`, { summary }),
  closeNow: (id: string) => postJSON(`api/tasks/${enc(id)}/close-now`),
  /** A cleaned-up task goes back to work under the same id: a fresh worktree, the old session when its conversation is still kept. */
  reopenTask: (id: string, text?: string) => postJSON(`api/tasks/${enc(id)}/reopen`, { text }),
  teardown: (id: string, force: boolean) => postJSON(`api/tasks/${enc(id)}/teardown`, { force }),
  /** Approves the cards at once, in this order; the server tells their sessions one after another afterwards. */
  approveAll: (ids: string[]) => postJSON<{ approved: string[]; failed: { id: string; error: string }[] }>('api/actions/approve-all', { ids }),
  decide: (id: string, decision: 'approve' | 'reject', extra: { editedPayload?: string; reason?: string; always?: boolean; site?: boolean; anyway?: boolean } = {}) =>
    postJSON(`api/actions/${enc(id)}/decide`, { decision, ...extra }),
  choose: (id: string, option: number, extra: { editedPayload?: string; anyway?: boolean } = {}) => postJSON(`api/actions/${enc(id)}/choose`, { option, ...extra }),
  resolve: (id: string, body: { optionId?: string; text?: string; always?: boolean }) => postJSON(`api/queue/${enc(id)}/resolve`, body),
  ignore: (id: string) => postJSON(`api/queue/${enc(id)}/ignore`, {}),
  /** 稍后: until an ISO time, or null for no set time. */
  /** A result card's whole text (the snapshot has its first lines). `id`: the card's queue id, "result:12". */
  resultBody: (id: string) => getJSON<{ body: string }>(`api/results/${enc(id.replace(/^result:/, ''))}`),
  /** The LazyWhale chat was read up to `at`: results whose summary is a chat line are read with it. */
  chatSeen: (at: string) => postJSON<{ ok: boolean }>('api/results/chat-seen', { at }),
  defer: (id: string, until: string | null) => postJSON(`api/queue/${enc(id)}/defer`, { until }),
  undefer: (id: string) => postJSON(`api/queue/${enc(id)}/defer`, { off: true }),
  retryAction: (id: string) => postJSON<{ ok: boolean }>(`api/actions/${enc(id)}/retry`),
  dismissStuckAll: (ids: string[]) => postJSON<{ dismissed: string[]; failed: { id: string; error: string }[] }>('api/actions/dismiss-all', { ids }),
  dismissAction: (id: string) => postJSON<{ ok: boolean }>(`api/actions/${enc(id)}/dismiss`),
  languages: () => getJSON<{ code: string; name: string; own: boolean }[]>('api/languages'),
  projects: () => getJSON<import('@ws/shared').Projects>('api/projects'),
  setProjects: (path: string) => postJSON<import('@ws/shared').Projects>('api/projects', { path }),
  setSettings: (patch: Record<string, unknown>) => postJSON<{ ok: boolean; settings: import('@ws/shared').Settings }>('api/settings', patch),
  checkCards: (ids?: string[]) => postJSON<{ ok: boolean; results: Record<string, Freshness> }>('api/cards/check', ids ? { ids } : {}),
  interrupt: (sessionId: string) => postJSON(`api/sessions/${enc(sessionId)}/interrupt`),
  resumeSession: (sessionId: string) => postJSON<SessionSummary>(`api/sessions/${enc(sessionId)}/resume`),
  /** Puts a message LazyWhale judged "nothing needed" back in front of you, as a note. */
  restoreSignal: (id: string) => postJSON<{ ok: boolean }>(`api/signals/${enc(id)}/restore`),
  dismissSignal: (id: string, handed = false) => postJSON(`api/signals/${enc(id)}/dismiss`, { handed }),
  handSignal: (id: string) => postJSON(`api/signals/${enc(id)}/hand`, {}),
  sweep: () => postJSON('api/orphans/sweep'),
  /** Looks now whether the internet and the AI services answer; the result comes with the status. */
  reach: () => postJSON<{ ok: true }>('api/reach'),
  sync: () => postJSON<SyncResult>('api/sync'),
  modelApis: () => getJSON<ModelApis>('api/model-apis'),
  /** Without a model: only looks, and answers which models there are. */
  addModelApi: (draft: ApiDraft) => postJSON<ModelApi | ApiModels>('api/model-apis', { draft }),
  setModelApi: (id: string, change: { key?: string; model?: string; name?: string }) => postJSON<ModelApi>(`api/model-apis/${enc(id)}`, change),
  testModelApi: (id: string) => postJSON<ModelApi>(`api/model-apis/${enc(id)}/test`),
  removeModelApi: (id: string) => postJSON(`api/model-apis/${enc(id)}/remove`),
  modelApiModels: (id: string) => getJSON<ApiModels>(`api/model-apis/${enc(id)}/models`),
  modelApiBalance: (id: string) => getJSON<{ balance: ApiBalance[] | null }>(`api/model-apis/${enc(id)}/balance`),
  localTools: () => getJSON<LocalTool[]>('api/tools/local'),
  localTool: (id: string, what: 'setup' | 'open' | 'key' | 'test' | 'on' | 'forget' | 'remove', v: Record<string, unknown> = {}) => postJSON<LocalTool[]>(`api/tools/local/${enc(id)}/${what}`, v),
  addedTools: () => getJSON<AddedServer[]>('api/tools'),
  readTool: (text: string) => postJSON<ToolDraft[]>('api/tools/read', { text }),
  addTool: (draft: ToolDraft) => postJSON<AddedServer | ToolSignIn>('api/tools', { draft }),
  signInTool: (id: string) => postJSON<AddedServer | ToolSignIn>(`api/tools/${enc(id)}/login`),
  toolSignIn: (key: string) => getJSON<ToolSignInState>(`api/tools/login/${enc(key)}`),
  testTool: (id: string) => postJSON<AddedServer>(`api/tools/${enc(id)}/test`),
  setTool: (id: string, change: { on?: boolean; scope?: 'all' | string[]; name?: string; release?: { tool: string; on: boolean }; key?: ToolKey & { value: string } }) => postJSON<AddedServer>(`api/tools/${enc(id)}`, change),
  removeTool: (id: string) => postJSON(`api/tools/${enc(id)}/remove`),
  borrowed: () => getJSON<BorrowedState>('api/borrowed'),
  checkBorrowed: () => postJSON<BorrowedState>('api/borrowed/check'),
  connections: () => getJSON<AppConnection[]>('api/signals/connections'),
  watches: () => getJSON<WatchItem[]>('api/signals/watches'),
  testConnection: (id: string) => postJSON<ConnectionTest>(`api/signals/connections/${enc(id)}/test`),
  connectMail: (id: string, address: string, code: string) => postJSON<{ ok: boolean; account: string }>(`api/signals/connections/${enc(id)}/connect`, { address, code }),
  setUpConnection: (id: string, values: Record<string, string>) => postJSON<{ ok: boolean }>(`api/signals/connections/${enc(id)}/setup`, values),
  disconnectMail: (id: string) => postJSON(`api/signals/connections/${enc(id)}/disconnect`),
  checkWatch: (source?: WatchId) => postJSON<{ ok: boolean; watch: WatchHealth[] }>('api/signals/check', source ? { source } : {}),
  restoreAction: (id: string) => postJSON<{ ok: boolean }>(`api/actions/${enc(id)}/restore`),
  follow: (id: string, body: { now?: boolean; on?: boolean; inHours?: number; keep?: boolean }) => postJSON<{ ok: boolean; did?: string; at?: string }>(`api/tasks/${enc(id)}/follow`, body),
  memory: (q?: string) => getJSON<MemoryView>(`api/memory${q ? `?q=${enc(q)}` : ''}`),
  memoryNote: (id: number) => getJSON<MemoryNote & { uses: { place: string; ref: string | null; at: string; flag: boolean; outcome: string | null }[] }>(`api/memory/${id}`),
  memoryOlder: (on: boolean) => postJSON<{ ok: boolean }>('api/memory/older', { on }),
  consolidate: () => postJSON<{ ok: boolean }>('api/memory/consolidate'),
  memorySay: (text: string, note?: number) => postJSON<{ ok: boolean; made: number; reply: string; written?: boolean }>('api/memory/say', { text, note }),
  memoryUndo: (change: number) => postJSON<{ ok: boolean }>(`api/memory/changes/${change}/undo`),
  memoryDo: (id: number, verb: 'accept' | 'refuse' | 'confirm' | 'keep' | 'edit' | 'delete' | 'direct', body: Record<string, unknown> = {}) => postJSON<{ ok: boolean; file?: string }>(`api/memory/${id}/${verb}`, body),
  removeOrphan: (id: string) => postJSON<{ ok: boolean; error?: string }>('api/orphans/remove', { id }),
  /** An image pasted into a text box: saved on this Mac; `path` goes into the message. */
  uploadImage: (image: Blob) => request<{ path: string; url: string }>('POST', 'api/uploads', image),
  /** Any file, as it is: its name in a header, so a .json file is not read as JSON. */
  uploadFile: async (f: File) => {
    const res = await fetch(withBase('api/uploads'), { method: 'POST', headers: { ...browserKey(), 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name || 'file') }, body: f });
    const j = await res.json().catch(() => ({})) as { path?: string; url?: string; kind?: 'image' | 'file'; error?: string };
    if (!res.ok || !j.path) throw new Error(j.error ?? `upload failed (${res.status})`);
    return j as { path: string; url: string; kind: 'image' | 'file' };
  },
  voiceStatus: () => voice<VoiceStatus>('status'),
  uiThemes: () => getJSON<UiThemesView>('api/ui/themes'),
  talkExport: () => plugin<TalkExportState>('lazywhale.history', 'state'),
  checkTalks: (ids: string[], key: string) => plugin<TalkExportState>('lazywhale.history', 'check', { ids, key }),
  startTalkExport: (o: { ids: string[]; mask: boolean; original: boolean }) => plugin<TalkExportState>('lazywhale.history', 'start', o),
  cancelTalkExport: () => plugin<TalkExportState>('lazywhale.history', 'cancel'),
  revealTalkExport: () => plugin('lazywhale.history', 'reveal'),
  clearTalkExport: () => plugin<TalkExportState>('lazywhale.history', 'clear'),
  phoneAccess: () => plugin<PhoneAccessState>('lazywhale.tailscale', 'state'),
  phoneRetry: () => plugin<PhoneAccessState>('lazywhale.tailscale', 'retry'),
  /** Opens Tailscale on the Mac, or its sign-in page. */
  phoneApp: () => plugin<PhoneAccessState>('lazywhale.tailscale', 'app'),
  phoneConnect: () => plugin<PhoneAccessState>('lazywhale.tailscale', 'connect'),
  phoneHttps: (on: boolean) => plugin<PhoneAccessState>('lazywhale.tailscale', 'https', { on }),
  pets: () => plugin<PetsView>('lazywhale.pets', 'view'),
  retryDesktopPet: () => plugin('lazywhale.pets', 'retry'),
  setPluginOn: (id: string, on: boolean) => postJSON<{ ok: true }>(`api/plugins/${enc(id)}/on`, { on }),
  setPluginSettings: (id: string, values: Record<string, unknown>) => postJSON<{ ok: true }>(`api/plugins/${enc(id)}/settings`, values),
  restartPlugin: (id: string) => postJSON<{ ok: true }>(`api/plugins/${enc(id)}/restart`),
  cron: () => plugin<CronView>('lazywhale.cron', 'view'),
  /** Your words as an automation (with `now`: as a change to that one); nothing is saved. `schedule` is empty when they do not say how often. */
  cronUnderstand: (text: string, now: CronFields) => plugin<Pick<CronFields, 'name' | 'schedule' | 'goal' | 'template'> & { ask: string; note: string }>('lazywhale.cron', 'understand', { text, now }),
  cronCreate: (job: CronFields & { dryRun?: boolean }) => plugin<{ job: string }>('lazywhale.cron', 'create', job),
  cronEdit: (id: string, job: Partial<CronFields>) => plugin<{ ok: true }>('lazywhale.cron', 'edit', { ...job, id }),
  notAlone: (id: string, reason?: string) => postJSON<{ ok: boolean; rule?: string | null; title?: string | null }>(`api/actions/${enc(id)}/not-alone`, { reason }),
  lookSeen: () => postJSON<{ ok: boolean }>('api/auto/look/seen', {}),
  planDo: (id: string, op: 'approve' | 'reject' | 'continue' | 'cancel', b: { remove?: number[]; reason?: string } = {}) => postJSON<{ ok: boolean }>(`api/plans/${enc(id)}/${op}`, b),
  cronDo: (id: string, op: 'on' | 'pause' | 'run' | 'dry' | 'delete') => plugin<{ ok: true; task?: string }>('lazywhale.cron', 'op', { id, op }),
  dailyStatus: (before?: string, limit = 7) => getJSON<DailyStatusView>(`api/status/daily?limit=${limit}${before ? `&before=${before}` : ''}`),
  dailyStatusIndex: () => getJSON<{ days: DailyStatusIndexDay[] }>('api/status/daily/index'),
  /** Today, refreshed when out of date (opening the tab), or at once (`force`: Refresh). */
  dailyStatusToday: (force = false) => postJSON<{ started: boolean }>('api/status/daily/today', { force }),
  /** Today so far (no date), or any past day. */
  dailyStatusWrite: (date?: string) => postJSON<{ ok: true; date: string }>('api/status/daily/write', date ? { date } : {}),
  dictStatus: () => voice<DictStatus>('dictionary'),
  dictEntries: (which: 'draft' | 'active') => voice<DictEntry[]>('entries', { which }),
  dictBuild: () => voice('build'),
  /** star / unstar: only the terms whose star you changed; every other star stays as saved. */
  dictSave: (which: 'draft' | 'active', drop: string[], add: Partial<DictEntry>[], star: string[], unstar: string[]) => voice<{ ok: boolean; count: number }>('save', { which, drop, add, star, unstar }),
  /** `shown`: the text the edit box started from, which the server compares the correction with. */
  voiceEdited: (id: string, text: string, shown: string) => voice<{ learned: { term: string; heard: string }[] }>('edited', { id, text, shown }),
  accounts: () => getJSON<import('@ws/shared').AccountsState>('api/accounts'),
  accountsDo: (what: 'check' | 'sign-in' | 'sign-in/code' | 'sign-in/cancel' | 'continue' | `${string}/remove` | `${string}/primary` | `${string}/tasks` | `${string}/ack`, body?: unknown) => postJSON<import('@ws/shared').AccountsState>(`api/accounts/${what}`, body),
  about: () => getJSON<About>('api/version'),
  plugins: () => getJSON<PluginInfo[]>('api/plugins'),
  pluginCatalog: (again = false) => postJSON<PluginCatalog>('api/plugins/catalog', { again }),
  /** The newest lines of the log, of one plugin or of all; `problems`: only warnings and errors. */
  pluginUsage: (id: string) => getJSON<PluginUsage>(`api/plugins/${enc(id)}/usage`),
  logs: (from: string | undefined, problems: boolean) => getJSON<LogLine[]>(`api/logs?${new URLSearchParams({ ...(from && { from }), ...(problems && { problems: '1' }) })}`),
  backups: () => getJSON<{ file: string; at: string; mb: number }[]>('api/backups'),
  llmUsage: (hours = 24) => getJSON<{ hours: number; held: { kind: string; text: string } | null; rows: { who: string; model: string; calls: number; failed: number; costUsd: number; input: number; cacheWrite: number; cacheRead: number; output: number; avgMs: number }[] }>(`api/llm/usage?hours=${hours}`),
  catalog: () => getJSON<import('@ws/shared').CatalogView>('api/gate/catalog'),
  checkouts: (task: string) => getJSON<import('@ws/shared').Checkout[]>(`api/tasks/${task}/checkouts`),
  catalogShapes: () => getJSON<import('@ws/shared').CatalogShape[]>('api/gate/catalog/shapes'),
  catalogShapeIgnore: (key: string, ignore: boolean) => postJSON<import('@ws/shared').CatalogShape[]>('api/gate/catalog/shapes/ignore', { key, ignore }),
  catalogShapeDraft: (key: string) => postJSON<{ task: import('@ws/shared').TaskSummary; existed: boolean }>('api/gate/catalog/shapes/draft', { key }),
  catalogReload: () => postJSON<import('@ws/shared').CatalogView>('api/gate/catalog/reload', {}),
  gateShadow: () => getJSON<import('@ws/shared').GateShadow>('api/gate/shadow'),
  /** Download Qwen3-ASR now, also right after a failure. */
  voiceInstallQwen: () => voice('installQwen'),
  /** A recording starts: the server loads the recognizer's model meanwhile, or downloads it; `install` says how that goes. */
  voiceWarm: () => voice<{ ok: true; install: VoiceStatus['qwen']['install'] }>('warm'),
  voiceTranscribe: (audio: Blob, task: string | null, signal?: AbortSignal) =>
    request<VoiceHeard>('POST', `api/plugins/lazywhale.voice/file/transcribe${task ? `?task=${enc(task)}` : ''}`, audio, signal),
  /** Recognizes a recording the server kept again (Retry, or Recent recordings in Settings). */
  voiceRetry: (id: string, task: string | null, signal?: AbortSignal) =>
    voice<VoiceHeard>('retry', { id, task }, signal),
  voiceRecordings: () => voice<VoiceRecording[]>('recordings'),
  voicePolish: (text: string, task: string | null, target: VoiceTarget, signal?: AbortSignal, id?: string) =>
    voice<{ text: string; ms: number }>('polish', { text, task, target, id }, signal),
};

export function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.status ? `${err.message} (${err.status})` : err.message;
  return err instanceof Error ? err.message : String(err);
}

// ---- live events ----

/** Cards hidden at your click stay hidden only while the server still lists them. */
const showAgain = (s: Pick<Snapshot, 'queue' | 'signals'>) => {
  const listed = new Set([...s.queue.map((q) => q.id), ...s.signals.filter((x) => x.state !== 'seen').map((x) => `signal:${x.id}`)]);
  keepHidden((id) => listed.has(id));
};

function applyEvent(qc: QueryClient, ev: ServerEvent) {
  switch (ev.type) {
    case 'snapshot': qc.setQueryData<Snapshot>(qk.snapshot, ev.data); showAgain(ev.data); return;
    case 'session-activity': qc.setQueryData<SessionActivity[]>(qk.activity, ev.data); return;
    case 'memory': void qc.invalidateQueries({ queryKey: ['memory'] }); return;
    case 'daily-status': void qc.invalidateQueries({ queryKey: ['daily-status'] }); void qc.invalidateQueries({ queryKey: ['daily-status-index'] }); return;
    case 'accounts': void qc.invalidateQueries({ queryKey: ['accounts'] }); return;
    case 'plugin':
      // A plugin's page keys its data by the plugin's id; '*': a plugin started, failed or stopped.
      void qc.invalidateQueries({ queryKey: ev.id === '*' ? ['plugin'] : ['plugin', ev.id] });
      void qc.invalidateQueries({ queryKey: ['plugins'] });
      return;
    case 'task-events': void qc.invalidateQueries({ queryKey: ['task'] }); return;
    case 'session-messages': void qc.invalidateQueries({ queryKey: qk.messages(ev.id) }); return;
    case 'session-message': {
      const msg = ev.data;
      qc.setQueryData<SessionMessage[]>(qk.messages(msg.sessionId), (old) => {
        if (!old) return old;
        if (old.some((m) => m.seq === msg.seq)) return old;
        return [...old, msg].sort((a, b) => a.seq - b.seq);
      });
      return;
    }
  }
  qc.setQueryData<Snapshot>(qk.snapshot, (old) => {
    if (!old) return old;
    switch (ev.type) {
      case 'tasks': return { ...old, tasks: ev.data };
      case 'queue': return { ...old, queue: ev.data };
      case 'actions': return { ...old, actions: ev.data as ActionItem[] };
      case 'sessions': return { ...old, sessions: ev.data };
      case 'status': return { ...old, status: ev.data };
      case 'dispatch': return { ...old, dispatch: ev.data };
      case 'orphans': return { ...old, orphans: ev.data };
      case 'signals': return { ...old, signals: ev.data };
      case 'conversations': return { ...old, conversations: ev.data };
      case 'watch': return { ...old, watch: ev.data };
      case 'settings': return { ...old, settings: ev.data };
    }
    return old;
  });
  if (ev.type === 'queue' || ev.type === 'signals') { const s = qc.getQueryData<Snapshot>(qk.snapshot); if (s) showAgain(s); }
}

/** After a restart: is this page still the one the server has? */
async function checkPage() {
  try {
    const r = await fetch(window.location.pathname, { headers: { accept: 'text/html' }, cache: 'no-cache' });
    const open = [...document.querySelectorAll('script[src], link[href]')].map((e) => e.getAttribute('src') ?? e.getAttribute('href') ?? '');
    if (r.ok && isNewer(await r.text(), open)) setOlder();
  } catch { /* away */ }
}
/** How long a stop the server announced counts as one: after that, the link is lost. */
const LEAVING_MS = 2 * 60_000;

/** Keeps one WebSocket to /ws open (reconnecting with backoff) and folds events into the query cache. */
export function useLiveEvents() {
  const qc = useQueryClient();
  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let back: number | undefined;
    let leaving: Leaving | null = null;
    let attempt = 0;
    const left = (why: Leaving | null) => {
      leaving = why; setLeaving(why);
      window.clearTimeout(back);
      if (why) back = window.setTimeout(() => left(null), LEAVING_MS);
    };
    let stopped = false;
    const connect = () => {
      if (stopped) return;
      setConnection(attempt === 0 ? 'connecting' : 'down');
      let opened = false;
      ws = openSocket('ws');
      ws.onopen = () => {
        opened = true;
        if (attempt > 0) void checkPage();
        attempt = 0;
        left(null);
        setConnection('open');
        reportNotifier(ws!);
        void qc.invalidateQueries({ queryKey: ['session-messages'] });
        void qc.invalidateQueries({ queryKey: ['task'] });
        void qc.invalidateQueries({ queryKey: ['accounts'] });
      };
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        try {
          const ev = JSON.parse(e.data) as ServerEvent;
          if (ev.type === 'notify') showNote(ev.data); else if (ev.type === 'leaving') left(ev.why); else applyEvent(qc, ev);
        } catch { /* ignore malformed frames */ }
      };
      ws.onclose = () => {
        if (stopped) return;
        setConnection('down');
        // It was quit: nothing to wait for.
        if (leaving === 'quit') left(null);
        // Refused, or the server is away: it says which.
        if (!opened) { void checkBrowser(); void checkPage(); }
        attempt += 1;
        timer = window.setTimeout(connect, leaving ? 700 : Math.min(15000, 500 * 2 ** Math.min(attempt, 5)) + Math.random() * 400);
      };
    };
    connect();
    watchNotifier();
    return () => { stopped = true; window.clearTimeout(timer); window.clearTimeout(back); ws?.close(); };
  }, [qc]);
}
