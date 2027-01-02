// What LazyWhale or one plugin wrote down about its work in the last days (app/server/src/core/log.ts): on a plugin's own page,
// and all of it under Settings → About → Logs. Problems first: most who open this look for one.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { LogLine } from '@ws/shared';
import { api } from '../api';
import { toast } from '../store';
import { copyText } from '../lib/clipboard';
import { fmtTime } from '../lib/format';
import { tr } from '../lib/i18n';
import { nameOf } from '../routes/PluginSettings';

const LEVEL = { info: () => tr('logs.info'), warn: () => tr('logs.warning'), error: () => tr('logs.error') };
const detail = (l: LogLine) => Object.entries({ ...(l.task && { task: l.task }), ...(l.call && { call: l.call }), ...l.data }).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n');
const asText = (l: LogLine) => [`${l.at} ${l.level} [${l.from}] ${l.text}`, ...detail(l).split('\n').filter(Boolean).map((x) => `  ${x}`)].join('\n');

/** `from`: one plugin's id; without it, everything, each line with where it is from. */
export function Logs({ from }: { from?: string }) {
  const [all, setAll] = useState(false);
  const q = useQuery({ queryKey: ['logs', from ?? '', all], queryFn: () => api.logs(from, !all), refetchInterval: 5000 });
  const plugins = useQuery({ queryKey: ['plugins'], queryFn: api.plugins, staleTime: 30_000, enabled: !from }).data;
  const who = (id: string) => { const p = plugins?.find((x) => x.id === id); return p ? nameOf(p) : id; };
  const lines = q.data;
  return (
    <div className="logs">
      <div className="logs-bar">
        <span className="seg" role="group" aria-label={tr('logs.show')}>
          <button type="button" aria-pressed={!all} onClick={() => setAll(false)}>{tr('logs.problems')}</button>
          <button type="button" aria-pressed={all} onClick={() => setAll(true)}>{tr('common.all')}</button>
        </span>
        {!!lines?.length && <button type="button" className="btn sm quiet" onClick={() => void copyText(lines.map(asText).join('\n')).then(() => toast(tr('common.copied')))}>{tr('common.copy')}</button>}
      </div>
      {q.isError ? <p className="bad small">{tr('logs.notRead')}</p>
        : !lines ? <p className="dim small">{tr('common.loading2')}</p>
        : !lines.length ? <p className="dim small">{all ? tr('logs.nothing') : tr('logs.noProblems')}</p>
        : <ol>{lines.map((l, i) => <Line key={`${l.at}:${i}`} l={l} who={from ? null : who(l.from)} />)}</ol>}
    </div>
  );
}

function Line({ l, who }: { l: LogLine; who: string | null }) {
  const more = detail(l);
  const head = <><time dateTime={l.at}>{fmtTime(l.at)}</time>{l.level !== 'info' && <b className={l.level}>{LEVEL[l.level]()}</b>}{who && <i>{who}</i>}<span>{l.text}</span></>;
  return <li>{more ? <details><summary>{head}</summary><pre>{more}</pre></details> : <div>{head}</div>}</li>;
}
