import { DEV_TAG, type TaskSummary } from '@ws/shared';
import { tr } from './i18n';

/**
 * A label on a task's board row. Two kinds:
 * - user: the task's #tags. Stored on the task, you edit them on its page, and they count toward the per-tag running
 *   limits (`limits.tags`).
 * - system: one of LazyWhale's own settings, shown as a small mark at the end of the row's second line. Computed from the task's fields on every render,
 *   never stored, so it cannot disagree with the setting it shows. The server drops a user tag that starts with
 *   `system:`, so a typed tag never poses as one.
 * A new LazyWhale label is one more entry in SYSTEM_LABELS.
 */
export type TaskLabel = { kind: 'user'; name: string } | { kind: 'system'; key: SystemLabelKey };

interface SystemLabelDef {
  key: string;
  /** Shown while this is true. */
  on: (t: TaskSummary) => boolean;
  /** The mark: an SVG path on a 24 × 24 field, drawn as a line. */
  icon: string;
  /** What the setting means and where to change it (the tooltip). */
  hint: () => string;
}

/** Keep awake: a cup of coffee, on the row and on the task page's button. */
export const CUP = 'M6 2v2M10 2v2M14 2v2M16 8H4a1 1 0 0 0-1 1v8a4 4 0 0 0 4 4h6a4 4 0 0 0 4-4V8h1a4 4 0 1 1 0 8h-1';

export const SYSTEM_LABELS = [
  {
    key: 'keep-awake',
    on: (t) => t.resident && t.state !== 'dropped' && t.state !== 'archived',
    icon: CUP,
    // It only shows: a click on the row opens the task, where the button that turns it off stands on top.
    hint: () => tr('labels.keptAwakeThisTasks'),
  },
  {
    // Every request about LazyWhale itself goes to this one task. Kept as a tag, so you can give it to a task of yours.
    key: 'develops-lazywhale',
    on: (t) => t.tags.includes(DEV_TAG) && t.state !== 'dropped' && t.state !== 'archived',
    icon: 'M15 6.500a4 4 0 0 0-5.300 4.900L4 17.100 6.900 20l5.700-5.700A4 4 0 0 0 17.500 9l-2.400 2.400-2.500-2.500z',
    hint: () => tr('labels.takesRequestsAbout'),
  },
] as const satisfies readonly SystemLabelDef[];

export type SystemLabelKey = (typeof SYSTEM_LABELS)[number]['key'];

export const systemLabel = (key: SystemLabelKey): SystemLabelDef => SYSTEM_LABELS.find((d) => d.key === key)!;

/** The row's labels: the task's #tags first, then the LazyWhale labels that are on. */
export const labelsOf = (t: TaskSummary): TaskLabel[] => [
  ...t.tags.filter((name) => name !== DEV_TAG).map((name): TaskLabel => ({ kind: 'user', name })),
  ...SYSTEM_LABELS.filter((d) => d.on(t)).map((d): TaskLabel => ({ kind: 'system', key: d.key })),
];
