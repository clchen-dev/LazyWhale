import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { InConfig, Row, Value } from './SettingsRow';

/** Settings → General: the folder the user's projects are in (app/server/src/projects.ts). */
export function ProjectsFolder() {
  const qc = useQueryClient();
  const { data: p } = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const [path, setPath] = useState<string | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!p) return null;
  const close = () => { setPath(null); setWrong(null); };
  const save = async (to: string) => {
    setBusy(true); setWrong(null);
    try { const r = await api.setProjects(to); qc.setQueryData(['projects'], r); close(); toast(tr('projects.saved', { path: r.path })); }
    catch (e) { setWrong((e as Error).message); }
    setBusy(false);
  };
  return (
    <Row label={tr('projects.yourProjects')} hint={<>{tr('projects.hint')}{p.fixed && <> <InConfig keyName="workspace.repo" /></>}{p.problem && path === null && <div className="bad">{p.problem}</div>}</>}>
      {path === null ? <>
        <Value text={p.path} copy={p.fixed} />
        {!p.fixed && <button type="button" className="btn sm" onClick={() => setPath(p.path)}>{tr('common.change')}</button>}
      </> : (
        <form className="projects-folder" onSubmit={(e) => { e.preventDefault(); void save(path); }}>
          <input className="input" aria-label={tr('projects.folder')} spellCheck={false} autoComplete="off" autoCapitalize="none" autoFocus value={path} disabled={busy} aria-invalid={wrong ? true : undefined} onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') close(); }} />
          {wrong && <div className="bad small" role="alert">{wrong}</div>}
          <div className="projects-do">
            {p.path !== p.first && <button type="button" className="btn sm quiet" disabled={busy} onClick={() => void save('')}>{tr('projects.useFirst')}</button>}
            <button type="button" className="btn sm" disabled={busy} onClick={close}>{tr('common.cancel')}</button>
            <button type="submit" className="btn sm primary" disabled={busy || !path.trim()}>{tr('common.save')}</button>
          </div>
        </form>
      )}
    </Row>
  );
}
