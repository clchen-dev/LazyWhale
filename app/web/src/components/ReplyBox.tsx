// The one input box used everywhere: Enter sends, Shift+Enter is a new line, and the button does exactly what Enter does.
// The mic next to it types speech into the box (lib/voice.ts); nothing is sent until you press Enter. Images pasted or
// dropped into it go with the message (components/Attach.tsx). What is in the box is its draft (lib/drafts.ts, by the
// `draft` key), with the files already uploaded: it stays when you switch tabs, open another task or reload, and goes
// only when the message was sent (a send that fails keeps it).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { errorText } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { getDraft, setDraft, useDraft } from '../lib/drafts';
import { fitText } from '../lib/fitText';
import { TALK_KEY, insertAt, useVoice } from '../lib/voice';
import { VoiceButton, VoicePanel } from './Voice';
import { AttachButton, AttachRow, useAttachments } from './Attach';

export function ReplyBox({ draft, placeholder, onSend, sendLabel = tr('发送', 'Send'), allowEmpty = false, minRows = 2, autoFocus = false, id, className = '', always = false, chat = false, onStop }: {
  /** The box's name: its draft and its voice input are kept under it (lib/drafts.ts lists the names). */
  draft: string;
  placeholder: string;
  /**
   * `always`: the 以后都这样 box was ticked (only offered with the `always` prop). Return (or resolve to) false when it
   * was not sent (the caller already said why): the text and files stay. A throw keeps them too, with the error shown.
   */
  onSend: (text: string, always: boolean) => unknown;
  sendLabel?: string;
  /** Sending with nothing typed is allowed (e.g. a reject with no reason). */
  allowEmpty?: boolean;
  minRows?: number;
  autoFocus?: boolean;
  id?: string;
  className?: string;
  /**
   * The box of a chat: one rounded bar (files on the left, the mic and a round send button on the right), empty as soon as
   * you send. The answer to the request can take a minute (a sleeping session wakes first), so nothing waits for it;
   * what could not be sent comes back into the box.
   */
  chat?: boolean;
  /** In a chat whose agent is at work: a Stop button where Send is (beside it once you type). It may reject. */
  onStop?: () => Promise<unknown>;
  /** Offer 以后都这样: what is typed also becomes a memory candidate. */
  always?: boolean;
}) {
  const [keep, setKeep] = useState(false);
  const [stored, store] = useDraft(draft);
  const text = stored ?? '';
  const setText = (v: string) => store(v || null);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const running = !!onStop;
  // Until it has stopped; after 8 s it can be pressed again.
  useEffect(() => { if (!running) { setStopping(false); return; } if (!stopping) return; const t = setTimeout(() => setStopping(false), 8000); return () => clearTimeout(t); }, [running, stopping]);
  const stop = () => { setStopping(true); onStop?.().catch((e) => { setStopping(false); toast(errorText(e), true); }); };
  const ref = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // As tall as its text, wrapped lines too: after each change, and when its width changes.
  useLayoutEffect(() => { if (ref.current) fitText(ref.current); }, [text, minRows]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let w = el.clientWidth;
    const o = new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; fitText(el); } });
    o.observe(el);
    return () => o.disconnect();
  }, []);
  const talk = TALK_KEY();
  const voice = useVoice('chat', draft, box, (add) => {
    const { next, caret } = insertAt(ref.current, getDraft(draft) ?? '', add);
    setText(next);
    requestAnimationFrame(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(caret, caret); } });
  });
  const att = useAttachments(draft);
  // Not while an image is still uploading or one failed: it would go without it.
  const can = !busy && !att.uploading && !att.failed && (allowEmpty || !!text.trim() || att.items.length > 0);
  const send = async () => {
    if (!can) return;
    if (chat) {
      const said = att.message(text.trim());
      const back = () => { const typed = getDraft(draft); setDraft(draft, typed ? `${said}\n${typed}` : said); };
      setText(''); att.clear();
      try { if ((await onSend(said, false)) === false) back(); } catch (e) { back(); toast(tr(`发送失败，文字已放回输入框：${errorText(e)}`, `Not sent, your words are back in the box: ${errorText(e)}`), true); }
      return;
    }
    setBusy(true);
    try { if ((await onSend(att.message(text.trim()), always && keep && !!text.trim())) === false) return; setText(''); setKeep(false); att.clear(); } catch (e) { toast(tr(`发送失败：${errorText(e)}`, `Not sent: ${errorText(e)}`), true); } finally { setBusy(false); ref.current?.focus(); }
  };
  return (
    <div className={`replybox ${chat ? 'chat-box' : ''} ${className} ${att.dragging ? 'dropping' : ''}`} ref={box} {...att.dropProps}>
      <VoicePanel c={voice} />
      <AttachRow a={att} />
      {chat && <AttachButton a={att} />}
      <textarea id={id} ref={ref} value={text} autoFocus={autoFocus} aria-label={placeholder} title={tr('Enter 发送，Shift+Enter 换行', 'Enter to send, Shift+Enter for a new line') + (talk && tr(`，按住${talk}说话`, `, hold ${talk} to talk`))} placeholder={placeholder}
        rows={minRows}
        onChange={(e) => setText(e.target.value)} onPaste={att.onPaste}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
      {!chat && <AttachButton a={att} />}
      <VoiceButton c={voice} />
      {chat && onStop && (
        <button className="stop-pill" type="button" disabled={stopping} title={tr('停止当前的工作', 'Make it stop what it is doing')} onClick={stop}>
          <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden><rect width="12" height="12" rx="2.5" fill="currentColor" /></svg>{stopping ? tr('正在停止…', 'Stopping…') : tr('停止', 'Stop')}
        </button>
      )}
      {chat ? (!onStop || can) && (
        <button className="send-round" type="button" disabled={!can} aria-label={sendLabel} title={sendLabel} onClick={() => void send()}>
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden><path d="M10 16V4.5M5 9.2l5-5 5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      ) : <span className="replybox-side">
        {always && (
          <label className={`always small ${text.trim() ? '' : 'dim'}`} title={tr('勾选后，你写的这段话会写入记忆，今后的任务、卡片说明和提问都会参考它。记忆为手动模式时，会先在「后台 → 记忆」中等你确认。', 'When ticked, what you write goes to memory, and later tasks, card briefs and questions use it. With memory on manual, it first waits for you under Background → Memory.')}>
            <input type="checkbox" checked={keep} disabled={!text.trim()} onChange={(e) => setKeep(e.target.checked)} /> {tr('以后都这样', 'Always like this')}
          </label>
        )}
        <button className="btn you" type="button" disabled={!can} onClick={() => void send()}>{busy ? <span className="typing-dots btn-dots" role="status" aria-label={tr('正在发送…', 'Sending')}><i /><i /><i /></span> : sendLabel}</button>
      </span>}
    </div>
  );
}
