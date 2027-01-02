// The words of a task's chat for what is not said by anyone: the steps an agent took, a step that was held or refused,
// and what it is doing now. The commands themselves are one click away; the line says what happened, in words.
import type { ActionState, SessionMessage, StepKind } from '@ws/shared';
import { byLanguage, tr } from './i18n';

/** An executor that does not tell the sort (Codex) writes a command as it is, and a tool as server.tool. */
const kindOf = (m: SessionMessage): StepKind => m.kind ?? (/^[\w-]+\.[\w-]+$/.test(m.text) ? 'other' : 'run');
const ORDER: StepKind[] = ['read', 'edit', 'search', 'web', 'run', 'agent', 'other'];

/** "Read 2 files, ran 5 commands". A file read or changed twice counts once. */
export function stepsInWords(list: SessionMessage[]): string {
  const seen = new Map<StepKind, { n: number; files: Set<string> }>();
  const calls = list.filter((m) => m.role === 'tool');
  if (!calls.length && list.length) return heldInWords(list.at(-1)!);
  for (const m of calls) {
    const k = kindOf(m), x = seen.get(k) ?? { n: 0, files: new Set<string>() };
    x.n++; x.files.add(m.text); seen.set(k, x);
  }
  const t = ORDER.flatMap((k) => { const x = seen.get(k); return x ? [tr(`steps.${k}`, { n: k === 'read' || k === 'edit' ? x.files.size : x.n })] : []; }).join(tr('common.text2'));
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** What one step is, in a few words: what the agent says it is for, else the file's name. '' when there is only the call itself. */
export function stepName(m: SessionMessage): string {
  if (m.what) return m.what;
  const k = kindOf(m);
  const file = (k === 'read' || k === 'edit') && m.text.replace(/^\S+\s+/, '').split('/').at(-1);
  return file ? (k === 'read' ? tr('steps.read2', { file }) : tr('steps.edit2', { file })) : '';
}

const firstSentence = (t: string) => { const one = /^[\s\S]*?(?:[。！？]|[.!?](?=\s|$)|\n|$)/.exec(t)?.[0].trim() || t; return one.length > 160 ? `${one.slice(0, 159)}…` : one; };

/** The card a step became, when this is the gate's word to the agent that it was held. */
export function heldCard(m: SessionMessage): { id: string; summary: string } | null {
  const t = m.role === 'note' || m.role === 'system' ? /(?:held|still waiting) as (A-\d+)(?: \(([\s\S]*?)\) for )?/.exec(m.text) : null;
  return t && { id: t[1]!, summary: t[2] ?? '' };
}
/** How each card stands, by its id. */
export type CardStates = ReadonlyMap<string, ActionState>;
const ENDED: Partial<Record<ActionState, string>> = byLanguage<Partial<Record<ActionState, string>>>(() => ({
  approved: tr('common.approved'), executed: tr('common.sent'), rejected: tr('common.rejected'), withdrawn: tr('common.withdrawn'), ignored: tr('common.ignored'), stale: tr('common.outOfDate'),
  superseded: tr('common.newerVersion'), redirected: tr('common.changedApproach'), refused: tr('common.refusedByHardRule'), expired: tr('common.expired'),
}));
/** A held step that waits for nobody any more, as one of the steps: what it was, and how it ended where that is known. */
export function heldInWords(m: SessionMessage, states?: CardStates): string {
  const c = heldCard(m);
  if (!c) return firstSentence(m.text.trim());
  const what = tr('steps.askedFor', { n: c.summary, id: c.id, hasN: !!c.summary }), state = states?.get(c.id), end = state && ENDED[state];
  return end ? `${what} · ${end}` : what;
}
/**
 * Messages, with the steps that follow each other put together. A held step stands on its own only while its card waits
 * for you; before and after that there is nothing for you to do, and it is one of the steps.
 */
export function grouped(list: SessionMessage[], states?: CardStates): (SessionMessage | SessionMessage[])[] {
  const out: (SessionMessage | SessionMessage[])[] = [];
  for (const m of list) {
    const last = out.at(-1), card = heldCard(m);
    if (m.role !== 'tool' && !(card && states?.get(card.id) !== 'pending')) out.push(m); else if (Array.isArray(last)) last.push(m); else out.push([m]);
  }
  return out;
}

/** A notice in the chat, short. What the gate tells the agent is written for the agent: the page says what it means for you. */
export function noticeInWords(text: string): string {
  const t = text.trim();
  if (t.startsWith('[Request interrupted by user')) return tr('steps.youStoppedIt');
  const held = /(?:held|still waiting) as (A-\d+)(?: \(([\s\S]*?)\) for )?/.exec(t);
  if (held) return tr('steps.heldForYourApproval', { n: held[2] ? held[2] : '', n2: held[2] || !held[2] || held[2] || !held[2] ? held[1] : '', hasN: !!held[2] });
  const no = /LazyWhale (?:action gate|hard rule|硬性规则|硬规则)\s*[:：]\s*([\s\S]+)/.exec(t);
  if (no) return tr('steps.notRun', { n: firstSentence(no[1]!) });
  return firstSentence(t);
}

/** What it is doing now. Claude Code's own line ("Frolicking… (42m 50s · ↓ 13.0k tokens)") is a joke word and counts: only the time is kept. */
export function doingInWords(line: string | null | undefined): string {
  const t = line?.trim() ?? '';
  const claude = /^[^\s(]+(?:…|\.\.\.)\s*(?:\(([\s\S]*)\)?)?$/.exec(t);
  if (t && !claude) return t;
  const time = /^((?:\d+[dhms]\s*)+)/.exec(claude?.[1] ?? '')?.[1]?.trim();
  return time ? tr('steps.working', { time }) : tr('common.working');
}
