import type { NetworkId } from '../../config/networks';
import { LOCALES, type Locale } from '../../i18n';
import { groupAddress } from '../../lib/address';
import { qrPath } from './QrCode';

/**
 * Everything the printed recovery card is made from. Never the words: the
 * card is blank, and the words are written on it by hand.
 */
export interface CardInput {
  readonly address: string;
  readonly network: NetworkId;
  readonly locale: Locale;
}

/**
 * The blank recovery card, as printed: the title (with the network's name
 * off mainnet), 24 numbered lines and a date line to write on, the wallet
 * address with its QR code, and where the recovery tool is. Black only.
 * Styles: card.css.
 */
export function RecoveryCard({ address, network, locale }: CardInput) {
  const m = LOCALES[locale];
  const groups = groupAddress(address);
  const qr = qrPath(address);
  return (
    <article className="rc" lang={m.locale}>
      <header className="rc-head">
        <h1>{m.card.title}</h1>
        {network !== 'mainnet' && <span className="rc-net">{m.common.networks[network]}</span>}
      </header>
      <section className="rc-code">
        <div className="rc-code-head">
          <h2>{m.card.code}</h2>
          <p className="rc-date">{m.card.date}</p>
        </div>
        <ol className="rc-lines">
          {Array.from({ length: 24 }, (_, i) => (
            <li key={i} />
          ))}
        </ol>
      </section>
      <section className="rc-where">
        <div className="rc-who">
          <h2>{m.card.address}</h2>
          <p className="rc-addr" aria-label={address}>
            {[groups.slice(0, 7), groups.slice(7)].map((row, r) => (
              <span key={r} className="rc-row">
                {row.map((group, i) => (
                  <span key={i} className="rc-group">
                    {[...group].map((c, j) => (
                      <span key={j}>{c}</span>
                    ))}
                  </span>
                ))}
              </span>
            ))}
          </p>
        </div>
        <svg className="rc-qr" viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={m.common.qrLabel} shapeRendering="crispEdges">
          <path fill="#000" d={qr.path} />
        </svg>
      </section>
      <footer className="rc-foot">
        <p className="rc-tool">
          <span>{m.card.tool}</span>
          <b>manateewallet.com/recovery</b>
        </p>
        <p className="rc-keep">
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M10 2.2 18.6 17.4H1.4z" fill="none" stroke="#000" strokeWidth="1.9" strokeLinejoin="round" />
            <path d="M10 7.6v4.6" stroke="#000" strokeWidth="2" strokeLinecap="round" />
            <circle cx="10" cy="14.7" r="1.15" />
          </svg>
          {m.card.keep}
        </p>
      </footer>
    </article>
  );
}
