import { Link } from 'react-router';
import { useMessages } from '../i18n';
import { PATHS } from './paths';

/**
 * A passkey action the fee account cannot pay for (an idle wallet's first
 * transaction also restores what the network archived): the existing low fee
 * notice, and the top-up first.
 */
export function FeeShort() {
  const m = useMessages();
  return (
    <div>
      <p className="notice warn">
        <b>{m.home.lowTitle}</b>
      </p>
      <div className="stack">
        <Link className="btn" to={PATHS.topUp}>
          {m.home.topUp}
        </Link>
      </div>
    </div>
  );
}
