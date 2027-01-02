import type { CatalogPlugin } from '@ws/shared';

const plain = (s: string) => s.normalize('NFKC').toLowerCase();
/** Every word typed is somewhere in the plugin: its name or description in any language, its tags, its kind or its id. */
export function matches(p: CatalogPlugin, typed: string, kinds: string[] = []): boolean {
  const in_ = plain([p.id, ...Object.values(p.name), ...Object.values(p.description), ...p.tags, ...p.kinds, ...kinds].join('\n'));
  return plain(typed).split(/\s+/).filter(Boolean).every((w) => in_.includes(w));
}
