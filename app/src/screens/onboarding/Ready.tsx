import { Link } from 'react-router';
import { Address, Brand, CopyButton, cx, Manatee, Screen, Sea, Shore, Title } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import { useSession, useWalletService } from '../../wallet/context';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useRead } from '../../app/useRead';

/** The account is deployed and checked: only now is its address handed out. */
export function Ready() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const service = useWalletService();
  const session = useSession();
  const { value: balances } = useRead(() => service.getBalances(), [service]);
  const amount = balances ? fmt(balances.wallet) : '';
  usePage(m.ready.title);

  return (
    <Screen group="onboarding" className="ready">
      <Shore>
        <Brand />
      </Shore>
      <Sea>
        <Manatee />
        <Title>{m.ready.title}</Title>
        <p className={cx('amount', amount.length > 16 && 'long-amount')}>
          {balances ? <>{amount} <small>{m.common.xlm}</small></> : ' '}
        </p>
        <p className="aside-fee">{balances ? m.ready.feeBalance(fmt(balances.fee, { maxDecimals: 2 })) : ' '}</p>

        <section className="section">
          <h2>{m.ready.addressHeading}</h2>
          <Address value={session.address} />
          <CopyButton className="btn quiet copy-under" text={session.address} label={m.common.copyWalletAddress} />
        </section>

        <div className="stack">
          <Link className="btn" to={PATHS.home}>
            {m.common.openMyWallet}
          </Link>
        </div>
      </Sea>
    </Screen>
  );
}
