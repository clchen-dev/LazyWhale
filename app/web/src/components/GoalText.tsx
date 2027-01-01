import { tr } from '../lib/i18n';
import { Markdown } from './Markdown';

/*
 * A task's goal as the page shows it. A goal made from Slack or Jira messages carries two appendices written for the
 * session (in English): the messages it came from, and what LazyWhale read around them when they arrived. The request
 * itself is shown first; the messages get a heading in the page's language; the surroundings are folded away, each
 * line once (older goals repeat them per message and run them together).
 */
const MESSAGES = /\n\nThe \d+ messages this came from:\n/;
const AROUND = /\n\nWhat LazyWhale read around it when it arrived[^\n]*:\n/;

export function GoalText({ text }: { text: string }) {
  const [rest, around = ''] = text.split(AROUND);
  const [main, messages = ''] = (rest ?? '').split(MESSAGES);
  const lines = [...new Set(around.split(/\n| (?=(?:earlier \(|before it in Slack:|ticket [A-Z]+-\d+ \[|PR \S+#\d+ \[))/).map((l) => l.replace(/^[-\s]+/, '').trim()).filter(Boolean))];
  return (
    <>
      <Markdown text={main ?? ''} />
      {messages && (
        <>
          <p className="dim small goal-h">{tr('来源消息', 'The messages this came from')}</p>
          <Markdown text={messages} />
        </>
      )}
      {lines.length > 0 && (
        <details className="raw goal-around">
          <summary className="small">{tr(`LazyWhale 当时读到的上下文（${lines.length} 条，可能已过时）`, `What LazyWhale read around it when it arrived (${lines.length}, may be out of date)`)}</summary>
          <ul className="small">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </details>
      )}
    </>
  );
}
