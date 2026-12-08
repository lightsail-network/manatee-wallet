import { useI18n } from '../i18n';
import { useNetworkId } from './network';
import { printBlankCard, usePrintCard } from './printCard';

/** "Print a blank card": the card from this wallet's address, the network and the language. No words. */
export function PrintCardButton({ address }: { address: string }) {
  const { locale, messages: m } = useI18n();
  const network = useNetworkId();
  usePrintCard();
  return (
    <button className="link print" type="button" onClick={() => printBlankCard({ address, network, locale })}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path
          d="M5.5 7.5V2.8h9v4.7M5.5 14.5H3.8A1.8 1.8 0 0 1 2 12.7V9.3a1.8 1.8 0 0 1 1.8-1.8h12.4A1.8 1.8 0 0 1 18 9.3v3.4a1.8 1.8 0 0 1-1.8 1.8h-1.7M5.5 11.5h9v5.7h-9z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
      </svg>
      <span>{m.recovery.printCard}</span>
    </button>
  );
}
