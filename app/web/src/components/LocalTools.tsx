// One of LazyWhale's own local tools on the Connectors page (docs/LOCAL-TOOLS.md): Set up, what is left to do, then ready.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { LocalTool } from '@ws/shared';
import { ApiError, api } from '../api';
import { tr } from '../lib/i18n';
import { confirmed } from '../lib/confirmed';
import { taskWords } from '../lib/taskWords';
import { toast } from '../store';
import { Arrow, inView, said, secret } from './AddedTools';
import { Switch } from './SettingsRow';

export function LocalRow({ t, open, onOpen }: { t: LocalTool; open: boolean; onOpen: () => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [bad, setBad] = useState<{ text: string; detail: string | null } | null>(null);
  const [works, setWorks] = useState(false);
  const act = async (what: Parameters<typeof api.localTool>[1], v?: Record<string, unknown>) => {
    setBusy(what); setBad(null); setWorks(false);
    try { qc.setQueryData(['tools', 'local'], await api.localTool(t.id, what, v)); return true; } catch (e) {
      setBad({ text: said(e), detail: e instanceof ApiError && typeof e.data.detail === 'string' ? e.data.detail : null });
      void qc.invalidateQueries({ queryKey: ['tools', 'local'] });
      return false;
    } finally { setBusy(null); }
  };
  const setUp = () => { if (!open) onOpen(); void act('setup'); };
  const ready = t.state === 'ready', s = t.step, id = `local-${t.id}`;
  const chip = ready ? (!t.on ? <span className="chip off">{tr('common.off')}</span> : t.error ? <span className="chip bad">{tr('common.needsAttention')}</span> : null)
    : t.state === 'installing' ? <span className="chip off">{tr('localTools.installing')}</span> : t.state === 'step' ? <span className="chip off">{tr('localTools.oneStepLeft')}</span> : t.state === 'failed' ? <span className="chip bad">{tr('common.needsAttention')}</span> : null;
  const save = async () => { if (await act('key', { key })) { setKey(''); toast(tr('localTools.works')); } };
  return (
    <section className={`capp ${open ? 'open' : ''}`} aria-label={t.name}>
      <div className="capp-h">
        <button type="button" className="capp-main" aria-expanded={open} aria-controls={id} onClick={onOpen}>
          <i className={`conn-dot ${ready && t.on ? (t.error ? 'bad' : 'ok') : t.state === 'failed' ? 'bad' : ''}`} aria-hidden />
          <span className="capp-t">
            <span className="capp-n"><b>{t.name}</b>{chip}</span>
            <span className="capp-s">{ready && t.on && !t.error ? `${tr('localTools.ready')} · ` : ''}{t.about}</span>
            {!open && t.error && <span className="capp-why bad">{t.error}</span>}
          </span>
        </button>
        {t.state === 'off' && !open && <button type="button" className="btn sm" disabled={busy !== null} onClick={setUp}>{tr('localTools.setUp')}</button>}
        <button type="button" className="capp-go" tabIndex={-1} aria-hidden onClick={onOpen}><Arrow /></button>
      </div>
      {open && (
        <div className="capp-b" id={id}>
          {t.error && <p className="capp-full bad" role="alert">{t.error}</p>}
          {t.detail && <pre className="capp-raw">{t.detail}</pre>}
          {t.state === 'off' && <div className="capp-do"><button type="button" className="btn you" disabled={busy !== null} onClick={setUp}>{tr('localTools.setUp')}</button></div>}
          {t.state === 'installing' && <p className="capp-full" role="status">{tr('localTools.installing')}</p>}
          {t.state === 'failed' && <div className="capp-do"><button type="button" className="btn you" disabled={busy !== null} onClick={setUp}>{tr('localTools.tryAgain')}</button></div>}
          {s && <>
            <p className="capp-full">{s.text}</p>
            <div className="capp-do">{s.link ? <a className="btn you" href={s.link} target="_blank" rel="noopener noreferrer">{s.button}</a>
              : <button type="button" className={`btn ${s.key && key ? '' : 'you'}`} disabled={busy !== null} onClick={() => void act('open', { what: s.id })}>{s.button}</button>}</div>
            {s.key && <form className="tooldo localkey" onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <input className="input" {...secret} aria-label={tr('common.pasteItHere')} placeholder={tr('common.pasteItHere')} value={key} onChange={(e) => setKey(e.target.value)} />
              <button type="submit" className={`btn ${key ? 'you' : ''}`} disabled={!key.trim() || busy !== null}>{busy === 'key' ? tr('localTools.connecting') : tr('common.connect')}</button>
            </form>}
          </>}
          {ready && <dl className="capp-d">
            <dt>{tr('localTools.allowedSites')}</dt>
            <dd>{t.sites.length === 0 ? <span className="dim">{tr('localTools.noSites')}</span> : t.sites.map((x) => (
              <span className="toolkey" key={`${x.task} ${x.site}`}>{x.site} · {taskWords(x.task)}<button type="button" className="btn sm quiet" disabled={busy !== null} onClick={() => void act('forget', { ...x })}>{tr('localTools.takeBack')}</button></span>
            ))}</dd>
          </dl>}
          {bad && bad.text !== t.error && <><p className="capp-test bad" role="alert" ref={inView}>{bad.text}</p>{bad.detail && <pre className="capp-raw">{bad.detail}</pre>}</>}
          {works && !t.error && <p className="capp-test ok" role="status">{tr('localTools.works')}</p>}
          {t.state !== 'off' && <div className="capp-do">
            {ready && <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void act('test').then(setWorks)}>{busy === 'test' ? tr('common.testing') : tr('common.test')}</button>}
            <button type="button" className="btn sm" disabled={busy !== null || t.state === 'installing'} onClick={async () => { if (!ready || await confirmed(tr('localTools.removeIt', { name: t.name }), { yes: tr('common.remove'), bad: true })) void act('remove'); }}>{tr('addedTools.remove')}</button>
            <span className="grow" />
            {ready && <span className="capp-sw"><span>{tr('addedTools.offerToTasks')}</span><Switch on={t.on} disabled={busy !== null} label={tr('addedTools.offerToTasks2', { name: t.name })} onFlip={(on) => void act('on', { on })} /></span>}
          </div>}
        </div>
      )}
    </section>
  );
}
