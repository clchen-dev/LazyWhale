import { parseCron } from '@lazywhale/cron-contract';
import type { PluginContext } from '@lazywhale/plugin-sdk';
import type { JobFields } from './store.ts';

/*
 * An automation said in your own words: "every weekday at 8, tell me which of my pull requests have new comments".
 * One short question to the model turns them into a name, a time and what each run does, or into the question that has
 * to be answered first. Nothing is saved here.
 */

/** `ask`: what has to be known first; the rest is then not complete. `note`: what you should know, in one sentence. */
export interface Understood { name: string; schedule: string; goal: string; template: string; ask: string; note: string }

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (d: Date) => `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()]} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

const prompt = (said: string, now: Partial<JobFields> | null, kinds: { id: string; label: string }[], lang: string) => `Someone tells you, in their own words (often dictated, so expect slips), about work that is to be done again and again on a schedule. They are not technical. Turn their words into an automation; you do not do the work. A line "(You asked: …)" is your own earlier question; what follows it is their answer.

- name: what it is, 2 to 6 words, in the language of their words, without the time.
- schedule: a cron expression (minute hour day-of-month month day-of-week) in local time; it is ${clock(new Date())} now. "Morning" without an hour is 08:00, "noon" 12:00, "evening" 20:00; a day or a week without an hour is 09:00. Leave it empty when they do not say how often, or when it is to happen only once.
- goal: what each run does, in the language of their words, said to an assistant who starts fresh each time and knows nothing else: what to look at, what to produce, where it goes. Keep every detail, name, link and [Image: …] line they gave, and add nothing they did not ask for. Leave the schedule out. When they do not say where the result goes, it is reported on the task's own page.
- template: the kind of work: ${kinds.map((k) => `${k.id} (${k.label})`).join(', ')}. When unsure: generic.
- ask: empty, unless it cannot be set up without an answer. Then one short, friendly question (in ${lang === 'zh' ? 'Chinese' : 'English'}, plain words, no cron expression), with an example answer when that helps. Ask when: what is to be done is not said or makes no sense; how often is not said; it is to happen only once (say that an automation repeats, and ask how often, or whether they only want it done once); or it writes to somebody or somewhere and they do not say to whom or where. Ask for everything that is missing in the one question. Otherwise do not ask, take the obvious reading: they see the result of a trial run before anything repeats, and correct it then. "My PR" or "that PR of mine", without a number or link, are all their open pull requests; "my messages" are all of them; "the news" is the general news; "my weekly report" is about what they did, from whatever their tools show. Never ask what the content should be made of, and never for a confirmation.
- note: empty, as a rule. One short, plain sentence in the same language as ask when the schedule cannot be kept exactly as they said it (every two weeks, the last day of the month): give the nearest one and say what it is.
${now ? `
It exists already, and their words say what to change. Leave every field empty that stays as it is, and give a field that changes whole, keeping everything in it that they do not mention word for word. An empty schedule then means that it does not change. Ask only when you cannot tell what is to change.
${JSON.stringify({ name: now.name, schedule: now.schedule, goal: now.goal, template: now.template })}
` : ''}
Their words:
${said.slice(0, 8000)}`;

const schema = (kinds: { id: string }[], change: boolean) => ({
  type: 'object',
  properties: { name: { type: 'string' }, schedule: { type: 'string' }, goal: { type: 'string' }, template: { type: 'string', enum: [...(change ? [''] : []), ...kinds.map((k) => k.id)] }, ask: { type: 'string' }, note: { type: 'string' } },
  required: ['name', 'schedule', 'goal', 'template', 'ask', 'note'],
});

export async function understand(ctx: PluginContext, said: string, now: Partial<JobFields> | null, signal?: AbortSignal): Promise<Understood> {
  const kinds = await ctx.tasks.types();
  const a = await ctx.models.json<{ [k in keyof Understood]?: unknown }>({ prompt: prompt(said, now, kinds, ctx.env.lang), schema: schema(kinds, !!now), urgent: true, timeoutMs: 90_000 }, signal);
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const goal = text(a.goal) || now?.goal || '', wanted = text(a.schedule), ok = parseCron(wanted).ok;
  // A time the model got wrong is no time: it is asked for.
  const schedule = ok ? wanted : wanted ? '' : now?.schedule ?? '';
  const same = !!now && !text(a.goal) && !wanted && !text(a.name) && !text(a.template);
  return {
    name: text(a.name).slice(0, 80) || now?.name || goal.slice(0, 40), goal, schedule,
    template: kinds.some((k) => k.id === a.template) ? String(a.template) : now?.template || 'generic',
    ask: text(a.ask).slice(0, 500) || (same ? ctx.tr('whatToChange') : !goal ? ctx.tr('didNotUnderstand') : !schedule ? ctx.tr('howOften') : ''),
    note: text(a.note).slice(0, 300),
  };
}
