import { CopyButton } from '../../design/components';
import { useMessages } from '../../i18n';

/** The password managers that work, and a way to take the link elsewhere. */
export function SupportedList() {
  const m = useMessages();
  return (
    <>
      <section className="section">
        <h2>{m.common.supportedHeading}</h2>
        <ul className="works">
          {m.common.supported.map((name) => (
            <li key={name}>
              <b>{name}</b>
            </li>
          ))}
        </ul>
      </section>
      <div className="stack">
        <CopyButton className="btn" text={location.origin} label={m.common.copyLink} copiedLabel={m.common.linkCopied} />
      </div>
    </>
  );
}
