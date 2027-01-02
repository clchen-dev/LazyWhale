// A message into a task that survives a dropped connection (app/server/src/core/onceSent.ts): when the browser gave up on
// the request, the page asks how it went, with the same id, instead of taking it for "not sent".

/** `post({text, id})` sends; `post({id, ask: true})` only asks, and answers `known: false` for a message that never arrived. */
export async function sendOnce(text: string, post: (body: { id: string; text?: string; ask?: true }) => Promise<unknown>, dropped: (e: unknown) => boolean, o: { every?: number; tries?: number } = {}): Promise<void> {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  let first: unknown;
  try { await post({ id, text }); return; } catch (e) { if (!dropped(e)) throw e; first = e; }
  for (let i = 0; i < (o.tries ?? 40); i++) {
    await new Promise((r) => setTimeout(r, o.every ?? 1500));
    try {
      const r = await post({ id, ask: true }) as { known?: boolean } | undefined;
      if (r?.known === false) throw first;
      return;
    } catch (e) { if (e === first || !dropped(e)) throw e; }
  }
  throw first;
}
