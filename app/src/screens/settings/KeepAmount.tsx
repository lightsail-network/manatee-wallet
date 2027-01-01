import { KEEP_CHOICES } from '@manatee/chain';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useDevState } from '../../app/devState';
import { PATHS, type TopUpState } from '../../app/paths';
import { useOnce } from '../../app/useOnce';
import { Checklist, ChevronRight, Sheet } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import type { Stroops } from '../../lib/amount';
import { useWalletService } from '../../wallet/context';
import type { Balances } from '../../wallet/types';

type Panel = { kind: 'choose' } | { kind: 'low' } | { kind: 'saving'; stopped: boolean };

/**
 * What the Relay account keeps: a row with the amount in use, and a sheet to
 * choose another. Saving needs no passkey. A higher amount goes on to the
 * top-up page; with a lower one the rest moves into the wallet by itself.
 */
export function KeepAmount({ balances, refresh }: { balances: Balances; refresh: () => void }) {
  const m = useMessages();
  const fmt = useFormatXlm();
  const service = useWalletService();
  const navigate = useNavigate();
  const dev = useDevState();
  const [panel, setPanel] = useState<Panel | null>(dev === 'keep' ? { kind: 'choose' } : null);
  const [picked, setPicked] = useState<Stroops>(balances.feeTarget);
  const amount = (stroops: Stroops) => m.common.amountXlm(fmt(stroops, { minDecimals: 0 }));
  const close = () => setPanel(null);

  async function save(target: Stroops) {
    setPanel({ kind: 'saving', stopped: false });
    const result = await service.changeFeeTarget(target);
    if (result === 'low') setPanel({ kind: 'low' });
    else if (result === 'stopped') setPanel({ kind: 'saving', stopped: true });
    else if (target > balances.feeTarget && target > balances.fee) {
      void navigate(PATHS.topUp, { state: { from: PATHS.feeAccount, need: null, keep: target } satisfies TopUpState });
      return;
    } else close();
    refresh();
  }

  // Development: open with a change under way.
  useOnce(() => {
    const other = KEEP_CHOICES[2];
    if (dev !== 'keeping' || other === undefined) return;
    setPicked(other);
    void save(other);
  });

  return (
    <>
      <button
        className="more keep"
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          setPicked(balances.feeTarget);
          setPanel({ kind: 'choose' });
        }}
      >
        <span>{m.keep.title}</span>
        <span className="value">{amount(balances.feeTarget)}</span>
        <ChevronRight />
      </button>
      <Sheet
        open={panel !== null}
        onClose={() => {
          if (panel?.kind !== 'saving' || panel.stopped) close();
        }}
        labelledBy="keep-h"
        className={panel?.kind === 'choose' ? 'relay-sheet keep-sheet' : 'relay-sheet'}
      >
        {panel?.kind === 'choose' && (
          <>
            <h2 id="keep-h">{m.keep.title}</h2>
            <p className="lead">{m.keep.lead}</p>
            <p className="hint">{m.keep.hint}</p>
            <fieldset className="radios">
              <legend className="sr">{m.keep.title}</legend>
              {KEEP_CHOICES.map((choice) => (
                <label className="radio" key={String(choice)}>
                  <span className="what">{amount(choice)}</span>
                  <input type="radio" name="keep" value={String(choice)} checked={choice === picked} onChange={() => setPicked(choice)} />
                </label>
              ))}
            </fieldset>
            <div className="stack">
              <button type="button" className="btn" disabled={picked === balances.feeTarget} onClick={() => void save(picked)}>
                {m.keep.save}
              </button>
              <button type="button" className="link" onClick={close}>
                {m.common.close}
              </button>
            </div>
          </>
        )}
        {panel?.kind === 'saving' && (
          <>
            <h2 id="keep-h">{panel.stopped ? m.keep.stopped(amount(picked)) : m.keep.changing(amount(picked))}</h2>
            <Checklist items={[{ key: 'save', label: m.keep.step, state: 'now' }]} running={!panel.stopped} />
            {panel.stopped && (
              <div className="stack">
                <button type="button" className="btn" onClick={() => void save(picked)}>
                  {m.common.tryAgain}
                </button>
              </div>
            )}
          </>
        )}
        {panel?.kind === 'low' && (
          <>
            <h2 id="keep-h">{m.keep.low}</h2>
            <p className="lead">{m.relay.locks}</p>
            <div className="stack">
              <Link className="btn" to={PATHS.topUp}>
                {m.home.topUp}
              </Link>
              <button type="button" className="link" onClick={close}>
                {m.common.close}
              </button>
            </div>
          </>
        )}
      </Sheet>
    </>
  );
}
