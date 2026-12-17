import { RECOVERY_TOOL_URL } from '../../app/paths';
import { LOCALES, type Locale } from '../../i18n';
import { groupAddress } from '../../lib/address';
import { qrPath } from './QrCode';
import { CardHeaderArt, CardFooterArt } from './RecoveryCardArt';

const RECOVERY_HOST = new URL(RECOVERY_TOOL_URL).hostname;

/**
 * Everything the printed recovery card is made from. Never the words: the
 * card is blank, and the words are written on it by hand.
 */
export interface CardInput {
  readonly address: string;
  readonly locale: Locale;
}

/** The same blank card on every network. Print layout in card.css. */
export function RecoveryCard({ address, locale }: CardInput) {
  const m = LOCALES[locale];
  const groups = groupAddress(address);
  const qr = qrPath(address);
  return (
    <article className="rc" lang={m.locale}>
      <header className="rc-head">
        <CardHeaderArt />
        <div>
          <p>{m.common.brand}</p>
          <h1>{m.card.heading}</h1>
        </div>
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
          <p className="rc-tool">
            <span>{m.card.tool}</span>
            <b>{RECOVERY_HOST}</b>
          </p>
        </div>
        <div className="rc-qr-tile">
          <svg className="rc-qr" viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={m.common.qrLabel} shapeRendering="crispEdges">
            <path fill="#000" d={qr.path} />
          </svg>
        </div>
      </section>
      <footer className="rc-foot">
        <CardFooterArt />
        <p className="rc-keep">
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <rect x="4" y="10" width="16" height="12" rx="3" fill="#ffce7a" />
            <path d="M7 10V7a5 5 0 0 1 10 0v3M12 15v2" />
          </svg>
          {m.card.keep}
        </p>
      </footer>
    </article>
  );
}
