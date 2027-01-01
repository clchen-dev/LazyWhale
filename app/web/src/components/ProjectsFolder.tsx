import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { InConfig, Row, Value } from './SettingsRow';

/** Settings → General: the folder the user's projects are in (server/src/projects.ts). */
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
    try { const r = await api.setProjects(to); qc.setQueryData(['projects'], r); close(); toast(tr(`已保存。新任务会在 ${r.path} 中查找项目`, `Saved. New tasks look for projects in ${r.path}`)); }
    catch (e) { setWrong((e as Error).message); }
    setBusy(false);
  };
  return (
    <Row label={tr('项目文件夹', 'Your projects')} hint={<>{tr('存放你所有项目的文件夹。任务只在项目的独立副本中工作，不会直接改动原项目。如果这个文件夹里有 AGENTS.md，每个任务都会先阅读它。', 'The folder your projects are in. A task works on its own copy of a project, so yours stays as it is. An AGENTS.md in this folder is read by every task.')}{p.fixed && <> <InConfig keyName="workspace.repo" /></>}{p.problem && path === null && <div className="bad">{p.problem}</div>}</>}>
      {path === null ? <>
        <Value text={p.path} copy={p.fixed} />
        {!p.fixed && <button type="button" className="btn sm" onClick={() => setPath(p.path)}>{tr('更改', 'Change')}</button>}
      </> : (
        <form className="projects-folder" onSubmit={(e) => { e.preventDefault(); void save(path); }}>
          <input className="input" aria-label={tr('项目文件夹路径', 'Projects folder')} spellCheck={false} autoComplete="off" autoCapitalize="none" autoFocus value={path} disabled={busy} aria-invalid={wrong ? true : undefined} onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') close(); }} />
          {wrong && <div className="bad small" role="alert">{wrong}</div>}
          <div className="projects-do">
            {p.path !== p.first && <button type="button" className="btn sm quiet" disabled={busy} onClick={() => void save('')}>{tr('恢复默认', 'Use the default')}</button>}
            <button type="button" className="btn sm" disabled={busy} onClick={close}>{tr('取消', 'Cancel')}</button>
            <button type="submit" className="btn sm primary" disabled={busy || !path.trim()}>{tr('保存', 'Save')}</button>
          </div>
        </form>
      )}
    </Row>
  );
}
