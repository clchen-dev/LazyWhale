import { Link } from '@tanstack/react-router';
import { useSnapshot } from '../queries';
import { taskWords } from '../lib/taskWords';

/** A task as the page names it: by its title. "Task-4" only when the title is not known here (an old, closed task). */
export function useTaskTitle(id: string | null | undefined): string {
  const t = useSnapshot().data?.tasks.find((x) => x.id === id);
  return t?.title.trim() ? taskWords(t.title) : taskWords(id ?? '');
}

export function TaskLink({ id, arrow = false, className = 'chip link task-link', after }: { id: string; arrow?: boolean; className?: string; after?: string }) {
  const title = useTaskTitle(id);
  const no = taskWords(id);
  return <Link to="/task/$id" params={{ id }} className={className} title={title === no ? no : `${no} · ${title}`}><span className="task-link-t">{title}</span>{after}{arrow && ' →'}</Link>;
}
