import { useMessages } from '../../i18n';

export function ExchangeTag({ name }: { name: string }) {
  const m = useMessages();
  return (
    <span className="tag exchange-tag">
      <svg viewBox="0 0 16 16" role="img" aria-label={m.send.exchangeIcon} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M1.5 5 8 1.5 14.5 5zM3.5 7.5v4M8 7.5v4M12.5 7.5v4M1.5 14h13" />
      </svg>
      {name}
    </span>
  );
}
