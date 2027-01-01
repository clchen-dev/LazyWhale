// The words of a task's chat for what is not said by anyone: the steps an agent took, a step that was held or refused,
// and what it is doing now. The commands themselves are one click away; the line says what happened, in words.
import type { SessionMessage, StepKind } from '@ws/shared';
import { tr } from './i18n';

/** An executor that does not tell the sort (Codex) writes a command as it is, and a tool as server.tool. */
const kindOf = (m: SessionMessage): StepKind => m.kind ?? (/^[\w-]+\.[\w-]+$/.test(m.text) ? 'other' : 'run');
const ORDER: StepKind[] = ['read', 'edit', 'search', 'web', 'run', 'agent', 'other'];
const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const WORDS: Record<StepKind, (n: number) => string> = {
  read: (n) => tr(`读取了 ${n} 个文件`, `read ${s(n, 'file')}`),
  edit: (n) => tr(`修改了 ${n} 个文件`, `edited ${s(n, 'file')}`),
  search: (n) => tr(`搜索了 ${n} 次`, `searched ${s(n, 'time')}`),
  web: (n) => tr(`查阅了 ${n} 次网页`, `looked at the web ${s(n, 'time')}`),
  run: (n) => tr(`运行了 ${n} 条命令`, `ran ${s(n, 'command')}`),
  agent: (n) => tr(`派出了 ${n} 个子 Agent`, `started ${s(n, 'helper')}`),
  other: (n) => tr(`使用了 ${n} 次工具`, `used a tool ${s(n, 'time')}`),
};

/** "Read 2 files, ran 5 commands". A file read or changed twice counts once. */
export function stepsInWords(list: SessionMessage[]): string {
  const seen = new Map<StepKind, { n: number; files: Set<string> }>();
  for (const m of list) {
    const k = kindOf(m), x = seen.get(k) ?? { n: 0, files: new Set<string>() };
    x.n++; x.files.add(m.text); seen.set(k, x);
  }
  const t = ORDER.flatMap((k) => { const x = seen.get(k); return x ? [WORDS[k](k === 'read' || k === 'edit' ? x.files.size : x.n)] : []; }).join(tr('，', ', '));
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** What one step is, in a few words: what the agent says it is for, else the file's name. '' when there is only the call itself. */
export function stepName(m: SessionMessage): string {
  if (m.what) return m.what;
  const k = kindOf(m);
  const file = (k === 'read' || k === 'edit') && m.text.replace(/^\S+\s+/, '').split('/').at(-1);
  return file ? (k === 'read' ? tr(`读取 ${file}`, `Read ${file}`) : tr(`修改 ${file}`, `Edit ${file}`)) : '';
}

const firstSentence = (t: string) => { const one = /^[\s\S]*?(?:[。！？]|[.!?](?=\s|$)|\n|$)/.exec(t)?.[0].trim() || t; return one.length > 160 ? `${one.slice(0, 159)}…` : one; };

/** A notice in the chat, short. What the gate tells the agent is written for the agent: the page says what it means for you. */
export function noticeInWords(text: string): string {
  const t = text.trim();
  if (t.startsWith('[Request interrupted by user')) return tr('已按你的要求停止', 'You stopped it');
  const held = /(?:held|still waiting) as (A-\d+)(?: \(([\s\S]*?)\) for )?/.exec(t);
  if (held) return tr(`已拦下，等你批准：${held[2] ? `${held[2]}（${held[1]}）` : held[1]}`, `Held for your approval: ${held[2] ? `${held[2]} (${held[1]})` : held[1]}`);
  const no = /LazyWhale (?:action gate|hard rule|硬性规则|硬规则)\s*[:：]\s*([\s\S]+)/.exec(t);
  if (no) return tr(`没有执行：${firstSentence(no[1]!)}`, `Not run: ${firstSentence(no[1]!)}`);
  return firstSentence(t);
}

/** What it is doing now. Claude Code's own line ("Frolicking… (42m 50s · ↓ 13.0k tokens)") is a joke word and counts: only the time is kept. */
export function doingInWords(line: string | null | undefined): string {
  const t = line?.trim() ?? '';
  const claude = /^[^\s(]+(?:…|\.\.\.)\s*(?:\(([\s\S]*)\)?)?$/.exec(t);
  if (t && !claude) return t;
  const time = /^((?:\d+[dhms]\s*)+)/.exec(claude?.[1] ?? '')?.[1]?.trim();
  return time ? tr(`正在处理 · ${time}`, `Working · ${time}`) : tr('正在处理…', 'Working…');
}
