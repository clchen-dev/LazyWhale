// Fetch helpers for the LazyWhale server and the live /ws event client.
import { withBase, wsBase } from './lib/base';
import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

import type { ApiBalance, ApiDraft, ApiModels, ModelApi, ModelApis, PastTalk, PastTalkPage, AddedServer, ToolDraft, ToolSignIn, ToolSignInState, ToolKey, AppConnection, ConnectionTest, AutoRulesView, CronView, CronOverlap, Conversation, Signal, DoctorReport, SlotStatus, PluginInfo, PetsView, TalkExportState, UiThemesView, DailyStatusView, DailyStatusIndexDay, DictEntry, VoiceHeard, VoiceRecording, VoiceStatus, VoiceTarget, DictStatus, NoteTest, UpdateNotes, MemoryNote, MemoryView, SyncResult, SignalSource, WatchHealth, ActionItem, ServerEvent, SessionActivity, SessionMessage, SessionSummary, Snapshot, TaskDetail, TaskSummary, Freshness, SearchHit, TaskLinks } from '@ws/shared';
import { qk, setConnection } from './store';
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
      headers: body === undefined ? undefined : { 'content-type': blob ? blob.type || 'application/octet-stream' : 'application/json' },
      body: body === undefined ? undefined : blob ?? JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError(0, tr('无法连接 LazyWhale 服务', 'Cannot reach the LazyWhale server'));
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
export interface About { name: string; startedAt: string; configFile: string; dataDir: string; configHome: string; pluginFiles: Record<string, string>; secretsDir: string; legacyConfig: boolean }

export const api = {
  snapshot: () => getJSON<Snapshot>('api/snapshot'),
  notifyStatus: () => getJSON<{ on: boolean; page: boolean }>('api/notify'),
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
  dispatch: (text: string) => postJSON('api/dispatch', { text }),
  startTask: (id: string) => postJSON(`api/tasks/${enc(id)}/start`),
  startNow: (id: string) => postJSON(`api/tasks/${enc(id)}/start-now`),
  /** The board's "+": an empty task that starts at once and waits for your first instruction. */
  newTask: (executor?: string) => postJSON<{ task: TaskSummary }>('api/tasks/blank', { executor }),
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
  doneTask: (id: string, summary?: string) => postJSON(`api/tasks/${enc(id)}/done`, { summary }),
  closeNow: (id: string) => postJSON(`api/tasks/${enc(id)}/close-now`),
  /** A cleaned-up task goes back to work under the same id: a fresh worktree, the old session when its conversation is still kept. */
  reopenTask: (id: string, text?: string) => postJSON(`api/tasks/${enc(id)}/reopen`, { text }),
  teardown: (id: string, force: boolean) => postJSON(`api/tasks/${enc(id)}/teardown`, { force }),
  /** Approves the cards at once, in this order; the server tells their sessions one after another afterwards. */
  approveAll: (ids: string[]) => postJSON<{ approved: string[]; failed: { id: string; error: string }[] }>('api/actions/approve-all', { ids }),
  decide: (id: string, decision: 'approve' | 'reject', extra: { editedPayload?: string; reason?: string; always?: boolean } = {}) =>
    postJSON(`api/actions/${enc(id)}/decide`, { decision, ...extra }),
  choose: (id: string, option: number) => postJSON(`api/actions/${enc(id)}/choose`, { option }),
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
  projects: () => getJSON<import('@ws/shared').Projects>('api/projects'),
  setProjects: (path: string) => postJSON<import('@ws/shared').Projects>('api/projects', { path }),
  setSettings: (patch: Record<string, unknown>) => postJSON<{ ok: boolean; queued: string[] }>('api/settings', patch),
  checkCards: (ids?: string[]) => postJSON<{ ok: boolean; results: Record<string, Freshness> }>('api/cards/check', ids ? { ids } : {}),
  interrupt: (sessionId: string) => postJSON(`api/sessions/${enc(sessionId)}/interrupt`),
  resumeSession: (sessionId: string) => postJSON<SessionSummary>(`api/sessions/${enc(sessionId)}/resume`),
  /** Puts a message LazyWhale judged "nothing needed" back in front of you, as a note. */
  restoreSignal: (id: string) => postJSON<{ ok: boolean }>(`api/signals/${enc(id)}/restore`),
  dismissSignal: (id: string, handed = false) => postJSON(`api/signals/${enc(id)}/dismiss`, { handed }),
  dispatchText: (text: string) => postJSON('api/dispatch', { text }),
  sweep: () => postJSON('api/orphans/sweep'),
  sync: () => postJSON<SyncResult>('api/sync'),
  modelApis: () => getJSON<ModelApis>('api/model-apis'),
  /** Without a model: only looks, and answers which models there are. */
  addModelApi: (draft: ApiDraft) => postJSON<ModelApi | ApiModels>('api/model-apis', { draft }),
  setModelApi: (id: string, change: { key?: string; model?: string; name?: string }) => postJSON<ModelApi>(`api/model-apis/${enc(id)}`, change),
  testModelApi: (id: string) => postJSON<ModelApi>(`api/model-apis/${enc(id)}/test`),
  removeModelApi: (id: string) => postJSON(`api/model-apis/${enc(id)}/remove`),
  modelApiModels: (id: string) => getJSON<ApiModels>(`api/model-apis/${enc(id)}/models`),
  modelApiBalance: (id: string) => getJSON<{ balance: ApiBalance[] | null }>(`api/model-apis/${enc(id)}/balance`),
  addedTools: () => getJSON<AddedServer[]>('api/tools'),
  readTool: (text: string) => postJSON<ToolDraft[]>('api/tools/read', { text }),
  addTool: (draft: ToolDraft) => postJSON<AddedServer | ToolSignIn>('api/tools', { draft }),
  signInTool: (id: string) => postJSON<AddedServer | ToolSignIn>(`api/tools/${enc(id)}/login`),
  toolSignIn: (key: string) => getJSON<ToolSignInState>(`api/tools/login/${enc(key)}`),
  testTool: (id: string) => postJSON<AddedServer>(`api/tools/${enc(id)}/test`),
  setTool: (id: string, change: { on?: boolean; scope?: 'all' | string[]; name?: string; release?: { tool: string; on: boolean }; key?: ToolKey & { value: string } }) => postJSON<AddedServer>(`api/tools/${enc(id)}`, change),
  removeTool: (id: string) => postJSON(`api/tools/${enc(id)}/remove`),
  connections: () => getJSON<AppConnection[]>('api/signals/connections'),
  testConnection: (id: SignalSource) => postJSON<ConnectionTest>(`api/signals/connections/${enc(id)}/test`),
  connectMail: (id: SignalSource, address: string, code: string) => postJSON<{ ok: boolean; account: string }>(`api/signals/connections/${enc(id)}/connect`, { address, code }),
  disconnectMail: (id: SignalSource) => postJSON(`api/signals/connections/${enc(id)}/disconnect`),
  checkWatch: (source?: SignalSource) => postJSON<{ ok: boolean; watch: WatchHealth[] }>('api/signals/check', source ? { source } : {}),
  restoreAction: (id: string) => postJSON<{ ok: boolean }>(`api/actions/${enc(id)}/restore`),
  follow: (id: string, body: { now?: boolean; on?: boolean; inHours?: number; keep?: boolean }) => postJSON<{ ok: boolean; did?: string; at?: string }>(`api/tasks/${enc(id)}/follow`, body),
  memory: (q?: string) => getJSON<MemoryView>(`api/memory${q ? `?q=${enc(q)}` : ''}`),
  memoryNote: (id: number) => getJSON<MemoryNote & { uses: { place: string; ref: string | null; at: string; flag: boolean; outcome: string | null }[] }>(`api/memory/${id}`),
  consolidate: () => postJSON<{ ok: boolean }>('api/memory/consolidate'),
  memorySay: (text: string, note?: number) => postJSON<{ ok: boolean; made: number; reply: string; written?: boolean }>('api/memory/say', { text, note }),
  memoryUndo: (change: number) => postJSON<{ ok: boolean }>(`api/memory/changes/${change}/undo`),
  memoryDo: (id: number, verb: 'accept' | 'refuse' | 'confirm' | 'keep' | 'edit' | 'delete' | 'direct', body: Record<string, unknown> = {}) => postJSON<{ ok: boolean; file?: string }>(`api/memory/${id}/${verb}`, body),
  removeOrphan: (id: string) => postJSON<{ ok: boolean; error?: string }>('api/orphans/remove', { id }),
  /** An image pasted into a text box: saved on this Mac; `path` goes into the message. */
  uploadImage: (image: Blob) => request<{ path: string; url: string }>('POST', 'api/uploads', image),
  /** Any file, as it is: its name in a header, so a .json file is not read as JSON. */
  uploadFile: async (f: File) => {
    const res = await fetch(withBase('api/uploads'), { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name || 'file') }, body: f });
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
  pets: () => plugin<PetsView>('lazywhale.pets', 'view'),
  retryDesktopPet: () => plugin('lazywhale.pets', 'retry'),
  setPluginOn: (id: string, on: boolean) => postJSON<{ ok: true }>(`api/plugins/${enc(id)}/on`, { on }),
  setPluginSettings: (id: string, values: Record<string, unknown>) => postJSON<{ ok: true }>(`api/plugins/${enc(id)}/settings`, values),
  restartPlugin: (id: string) => postJSON<{ ok: true }>(`api/plugins/${enc(id)}/restart`),
  cron: () => plugin<CronView>('lazywhale.cron', 'view'),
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

export function wsUrl(path: string): string {
  return wsBase() + path.replace(/^\/+/, '');
}

function applyEvent(qc: QueryClient, ev: ServerEvent) {
  switch (ev.type) {
    case 'snapshot': qc.setQueryData<Snapshot>(qk.snapshot, ev.data); return;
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
}

/** Keeps one WebSocket to /ws open (reconnecting with backoff) and folds events into the query cache. */
export function useLiveEvents() {
  const qc = useQueryClient();
  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let attempt = 0;
    let stopped = false;
    const connect = () => {
      if (stopped) return;
      setConnection(attempt === 0 ? 'connecting' : 'down');
      ws = new WebSocket(wsUrl('ws'));
      ws.onopen = () => {
        attempt = 0;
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
          if (ev.type === 'notify') showNote(ev.data); else applyEvent(qc, ev);
        } catch { /* ignore malformed frames */ }
      };
      ws.onclose = () => {
        if (stopped) return;
        setConnection('down');
        attempt += 1;
        timer = window.setTimeout(connect, Math.min(15000, 500 * 2 ** Math.min(attempt, 5)) + Math.random() * 400);
      };
    };
    connect();
    watchNotifier();
    return () => { stopped = true; window.clearTimeout(timer); ws?.close(); };
  }, [qc]);
}
