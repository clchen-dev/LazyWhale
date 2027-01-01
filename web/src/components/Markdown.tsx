import { isValidElement, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { tr } from '../lib/i18n';
import { taskWords } from '../lib/taskWords';
import { ownImage, safeHref } from '../lib/safeHref';

const plain = (n: ReactNode): string =>
  typeof n === 'string' ? n : Array.isArray(n) ? n.map(plain).join('') : isValidElement<{ children?: ReactNode }>(n) ? plain(n.props.children) : '';

/**
 * GitHub, Slack and Jira show a single newline in a comment as a line break; plain Markdown joins the lines. For a
 * preview of text that will be posted there, turn single newlines (outside code fences) into hard breaks.
 */
export function asPosted(text: string): string {
  let fence = false;
  const lines = text.split('\n');
  return lines.map((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const next = lines[i + 1];
    return !fence && l.trim() && next !== undefined && next.trim() && !/^\s*(```|~~~)/.test(next) ? l + '  ' : l;
  }).join('\n');
}

/** A ```markdown block (a draft comment a session shows you): rendered, with the source one click away. */
function Draft({ source }: { source: string }) {
  const [raw, setRaw] = useState(false);
  return (
    <div className="md-draft">
      <div className="md-draft-h">
        <span>{tr('草稿预览', 'Draft preview')}</span>
        <button type="button" className="btn sm" onClick={() => setRaw((v) => !v)}>{raw ? tr('查看预览', 'Show preview') : tr('查看原文', 'Show raw text')}</button>
      </div>
      {raw ? <pre className="md-draft-raw">{source}</pre> : <Markdown text={asPosted(source)} />}
    </div>
  );
}

interface Node { type: string; value?: string; children?: Node[] }
/** Task numbers in running text read as 任务 4; code, links' addresses and paths keep them. */
const remarkTasks = () => (tree: Node) => {
  const walk = (n: Node) => { if (n.type === 'text' && n.value) n.value = taskWords(n.value); else n.children?.forEach(walk); };
  walk(tree);
};

const components: Components = {
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
  // An image from outside (in a mail, a Jira comment, a Slack message) is a link, not loaded: loading it would tell
  // its sender that you read it, and when. LazyWhale's own images (uploads) still show.
  img: ({ node: _node, src, alt }) => {
    const url = typeof src === 'string' ? src : '';
    if (ownImage(url)) return <img src={url} alt={alt ?? ''} />;
    const href = safeHref(url);
    return href ? <a href={href} target="_blank" rel="noopener noreferrer">{tr('[图片] ', '[image] ')}{alt || href}</a> : <span>{alt}</span>;
  },
  pre: ({ node: _node, children, ...props }) => {
    const code = Array.isArray(children) ? children[0] : children;
    const cls = isValidElement<{ className?: string; children?: ReactNode }>(code) ? code.props.className ?? '' : '';
    if (/language-(markdown|md)\b/.test(cls) && isValidElement<{ children?: ReactNode }>(code)) return <Draft source={plain(code.props.children).replace(/\n$/, '')} />;
    return <pre {...props}>{children}</pre>;
  },
};

/** Claude message text. Raw HTML in the source is not rendered. */
export function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown components={components} remarkPlugins={[remarkGfm, remarkTasks]}>{text}</ReactMarkdown>
    </div>
  );
}
