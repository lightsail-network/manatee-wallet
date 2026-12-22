import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ResultMark, Title } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import type { SubmissionOutcome } from '../../wallet/types';
import { explorerTx, PATHS } from '../../app/paths';
import { useNetworkId } from '../../app/network';

/** How a send or a swap stands: `what` it was, and `lead` says more; its rows and buttons are the children. */
export function Result({ mark, title, what, lead, children }: { mark: 'wait' | 'done' | 'bad'; title: string; what: string; lead?: string; children?: ReactNode }) {
  return (
    <section className="result">
      <ResultMark kind={mark} />
      <Title>{title}</Title>
      <p className="what">{what}</p>
      {lead !== undefined && <p className="lead">{lead}</p>}
      {children}
    </section>
  );
}

/** What it cost, and where to see it. */
export function Receipt({ outcome }: { outcome: Extract<SubmissionOutcome, { status: 'confirmed' }> }) {
  const m = useMessages();
  const fmt = useFormatXlm();
  const explorer = explorerTx(useNetworkId(), outcome.hash);
  return (
    <>
      <dl className="kv">
        <dt>{m.review.networkFee}</dt>
        <dd>{m.common.amountXlm(fmt(outcome.fee))}</dd>
      </dl>
      {explorer !== null && (
        <a className="explorer" href={explorer} target="_blank" rel="noopener noreferrer">
          {m.status.explorer}
        </a>
      )}
    </>
  );
}

/** The network did not answer in time: the same signed transaction can be sent again. */
export function NotConfirmed({ what, lead, onRetry }: { what: string; lead: string; onRetry: () => void }) {
  const m = useMessages();
  return (
    <Result mark="bad" title={m.status.notConfirmed} what={what} lead={lead}>
      <div className="stack">
        <button className="btn" type="button" onClick={onRetry}>
          {m.common.tryAgain}
        </button>
        <BackHome quiet />
      </div>
    </Result>
  );
}

/** `quiet`: there is something else to do first. */
export function BackHome({ quiet = false }: { quiet?: boolean }) {
  const m = useMessages();
  return (
    <Link className={quiet ? 'btn ghost' : 'btn'} to={PATHS.home}>
      {m.common.backToHome}
    </Link>
  );
}
