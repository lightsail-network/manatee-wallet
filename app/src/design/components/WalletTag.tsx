import { shortAddress } from '../../lib/address';
import { useMessages } from '../../i18n';

/** Which wallet it is, in short: both devices show the same tile while one adds the other, to compare at a glance. */
export function WalletTag({ address }: { address: string }) {
  const m = useMessages();
  return (
    <p className="addr wallet-tag">
      <span>{m.home.walletAddress}</span>
      <code>{shortAddress(address)}</code>
    </p>
  );
}
