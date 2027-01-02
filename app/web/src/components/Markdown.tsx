import { isValidElement, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { tr } from '../lib/i18n';
import { taskWords } from '../lib/taskWords';
import { ownImage, safeHref } from '../lib/safeHref';
import { remarkWhole } from '../lib/preview';
import { Thumb } from './Pictures';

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
        <span>{tr('markdown.draftPreview')}</span>
        <button type="button" className="btn sm" onClick={() => setRaw((v) => !v)}>{raw ? tr('common.showPreview') : tr('common.showRawText')}</button>
      </div>
      {raw ? <pre className="md-draft-raw">{source}</pre> : <Markdown text={asPosted(source)} exact />}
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
  // its sender that you read it, and when (docs/SECURITY-UPGRADE.md S17). LazyWhale's own images (uploads) still show.
  img: ({ node: _node, src, alt }) => {
    const url = typeof src === 'string' ? src : '';
    if (ownImage(url)) return <Thumb urls={[url]} i={0} alt={alt} />;
    const href = safeHref(url);
    return href ? <a href={href} target="_blank" rel="noopener noreferrer">{tr('markdown.image')}{alt || href}</a> : <span>{alt}</span>;
  },
  pre: ({ node: _node, children, ...props }) => {
    const code = Array.isArray(children) ? children[0] : children;
    const cls = isValidElement<{ className?: string; children?: ReactNode }>(code) ? code.props.className ?? '' : '';
    if (/language-(markdown|md)\b/.test(cls) && isValidElement<{ children?: ReactNode }>(code)) return <Draft source={plain(code.props.children).replace(/\n$/, '')} />;
    return <pre {...props}>{children}</pre>;
  },
};

/** In a text that goes out, a picture is its address and a ```markdown block is the block that is sent. */
const exactly: Components = { a: components.a, img: ({ src, alt }) => <span>{tr('markdown.image')}{alt} ({String(src ?? '')})</span> };

/**
 * Claude message text. Raw HTML in the source is not rendered. `exact`: a text that goes out, or a draft of one, so
 * what the formatting would hide is written out (lib/preview.ts) and no word of it is changed.
 */
export function Markdown({ text, exact = false }: { text: string; exact?: boolean }) {
  return (
    <div className="md">
      <ReactMarkdown components={exact ? exactly : components} remarkPlugins={exact ? [remarkGfm, remarkWhole] : [remarkGfm, remarkTasks]}>{text}</ReactMarkdown>
    </div>
  );
}
