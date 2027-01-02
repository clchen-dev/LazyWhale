import { definePlugin, RateLimited, SignInNeeded, type Message } from '@lazywhale/plugin-sdk';

/*
 * The smallest useful connector: the new posts of one JSON Feed (https://www.jsonfeed.org/version/1.1/).
 * docs/ADD-A-CONNECTOR.md walks through it.
 */
interface Feed { title: string; items: { id: string; url?: string; title?: string; content_text?: string; date_published?: string; authors?: { name?: string }[] }[] }
/** Where the next look goes on: the posts seen so far. */
interface State { seen: string[] }

export default definePlugin({
  activate(ctx) {
    const read = async (signal: AbortSignal): Promise<Feed> => {
      const address = ctx.settings.get<string>('address');
      if (!address) throw new Error(ctx.tr('noAddress'));
      const res = await fetch(address, { signal });
      // The two answers LazyWhale knows what to do with. Every other error is an ordinary failure: it tries again later.
      if (res.status === 429) throw new RateLimited('Feed: asked to wait', Number(res.headers.get('retry-after')));
      if (res.status === 401 || res.status === 403) throw new SignInNeeded('Feed: not allowed to read it');
      if (!res.ok) throw new Error(`Feed: HTTP ${res.status}`);
      return await res.json() as Feed;
    };
    ctx.connectors.provide('feed', {
      test: async (signal) => ({ account: (await read(signal)).title }),
      look: async (state, signal) => {
        const last = state as State | null, seen = new Set(last?.seen), { items } = await read(signal);
        const messages = items.filter((x) => !seen.has(x.id)).map((x): Message => ({
          id: `feed:${x.id}`, kind: 'mention', title: x.title ?? x.id, text: x.content_text ?? '', url: x.url ?? null,
          author: x.authors?.[0]?.name ?? null, at: x.date_published ?? new Date().toISOString(), sourceKey: `feed:${x.id}`,
        }));
        // The first look finds what was there before: a baseline, which nobody is told about.
        return { messages: last ? messages : [], baseline: !last, state: { seen: items.map((x) => x.id) } };
      },
    });
  },
});
