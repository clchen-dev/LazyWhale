import { useState, type ReactNode } from 'react';
import { askIn, useAllowed } from '../lib/browser';
import { tr } from '../lib/i18n';

const four = () => String(crypto.getRandomValues(new Uint32Array(1))[0]! % 10_000).padStart(4, '0');

/** In front of the whole page while this browser may not change anything: one button here, one in the dialog on the Mac. */
export function LetIn({ children }: { children: ReactNode }) {
  const ok = useAllowed(), [number, setNumber] = useState<string | null>(null), [said, setSaid] = useState<string | null>(null);
  if (ok) return children;
  const ask = async () => {
    const n = four();
    setNumber(n); setSaid(null);
    const r = await askIn(n);
    setNumber(null); setSaid(r === '' ? tr('api.cannotReachTheLazywhale') : r);
  };
  return (
    <main className="letin">
      <div className="letin-c">
        <h1>{tr('letIn.title')}</h1>
        {number === null ? <>
          <p>{tr('letIn.why')}</p>
          {said && <p className="bad" role="alert">{said}</p>}
          <button type="button" className="btn on" autoFocus onClick={() => void ask()}>{said ? tr('letIn.askAgain') : tr('letIn.ask')}</button>
        </> : <div role="status">
          <p>{tr('letIn.clickAllow')}</p>
          <p className="letin-n">{number}</p>
          <p className="dim small">{tr('letIn.sameNumber')}</p>
        </div>}
      </div>
    </main>
  );
}
