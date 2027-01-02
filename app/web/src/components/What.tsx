import { ACTION_VERBS, type ActionVerb, type ActionWhat } from '@ws/shared';
import { tr } from '../lib/i18n';
import { safeHref } from '../lib/safeHref';

/** Where an action goes: the service whose icon stands in front of its verb. */
export type Service = 'github' | 'slack' | 'jira' | 'confluence' | 'gmail' | 'other';
const SERVICE_NAME: Record<Service, string> = { github: 'GitHub', slack: 'Slack', jira: 'Jira', confluence: 'Confluence', gmail: 'Gmail', other: '' };

export function serviceOf(verb: ActionVerb): Service {
  if (/^(approve|request_changes|review_comment|pr_|push$|force_push$|issue$|code_api$)/.test(verb)) return 'github';
  if (/^(post|reply_thread|dm|react|canvas)$/.test(verb)) return 'slack';
  if (verb.startsWith('mail_')) return 'gmail';
  if (verb.startsWith('ticket_')) return 'jira';
  if (verb.startsWith('doc_')) return 'confluence';
  return 'other';
}

/**
 * The service's mark, 15px, in front of a verb: where the action lands, before a word is read. GitHub's takes the text
 * colour (it is black or white by theme); the others keep their own colours. An action of no known service gets a
 * plain "outward" arrow.
 */
export function ServiceIcon({ service }: { service: Service }) {
  const name = SERVICE_NAME[service] || tr('what.outwardAction');
  const p = { className: `svc svc-${service}`, viewBox: '0 0 24 24', width: 15, height: 15, role: 'img' as const, 'aria-label': name };
  const title = <title>{name}</title>;
  switch (service) {
    case 'github': return (
      <svg {...p}>{title}<path fill="currentColor" d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" /></svg>
    );
    case 'slack': return (
      <svg {...p}>{title}
        <path fill="#E01E5A" d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313z" />
        <path fill="#36C5F0" d="M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312z" />
        <path fill="#2EB67D" d="M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312z" />
        <path fill="#ECB22E" d="M15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z" />
      </svg>
    );
    case 'jira': return (
      <svg {...p}>{title}<path fill="#2684FF" d="M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z" /></svg>
    );
    // Confluence and Gmail are drawn plainly here (a page, an envelope) in each product's colour, not as their logos.
    case 'confluence': return (
      <svg {...p}>{title}<path fill="#1868DB" fillRule="evenodd" d="M5 1h10l5 5v15a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2zm9 1.8V7h4.2L14 2.8zM7 11v2h10v-2H7zm0 4v2h10v-2H7zm0-8v2h5V7H7z" /></svg>
    );
    case 'gmail': return (
      <svg {...p}>{title}<path fill="#EA4335" fillRule="evenodd" d="M2 4h20a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm1.4 2.3V18h17.2V6.300L12 12.900 3.4 6.300z" /></svg>
    );
    default: return (
      <svg {...p}>{title}<path fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" d="M4 12h14M12 5l7 7-7 7" /></svg>
    );
  }
}

/**
 * The verb as one label in up to three parts: the service's icon on a neutral ground, the fixed word in its tone's
 * tint, and with `count` the "×n" on the tone's full colour.
 */
export function Verb({ verb, title, count }: { verb: ActionVerb; title?: string; count?: number }) {
  const known = verb in ACTION_VERBS ? verb : 'other', v = ACTION_VERBS[known];
  return (
    <span className="verb-wrap" title={title}>
      <span className="verb-ico"><ServiceIcon service={serviceOf(verb)} /></span>
      <span className={`chip verb tone-${v.tone}`}>{tr(`verb.${known}`)}</span>
      {count !== undefined && <span className={`chip verb verb-n tone-${v.tone}`}><b>×{count}</b></span>}
    </span>
  );
}

/**
 * An action as "verb · object": the service's icon, the fixed word for what it does (ACTION_VERBS, coloured by its
 * tone), what it touches as a link when there is one, and a short addition (the status a ticket moves to, the branches
 * of a new PR). The same in a single card and in a row of a summary card. `title`: the hover text (the class and the
 * old one-line summary).
 */
export function What({ w, title, big = false }: { w: ActionWhat; title?: string; big?: boolean }) {
  const href = safeHref(w.url);
  return (
    <>
      <Verb verb={w.verb} title={title} />
      <span className={big ? 'title' : 'what-obj'}>
        {href ? <a href={href} target="_blank" rel="noopener noreferrer" className="linky">{w.object}</a> : w.object}
        {w.extra && <span className="dim what-extra"> · {w.extra}</span>}
      </span>
    </>
  );
}
