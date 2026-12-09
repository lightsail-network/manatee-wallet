// The authorisation page's parts: the frame (shore, water, bed), who asks,
// the call as it is, and the result marks. Plain markup over the app's
// styles and popup.css.

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Address } from '../design/components/Address';
import { Bubbles, ResultMark } from '../design/components/Icons';
import { Title } from '../design/components/Title';
import { useMessages } from '../i18n';
import { shortAddress } from '../lib/address';
import type { ArgView, CallView, ValueView } from './describe';
import { originParts } from './protocol';

/** The network's name off mainnet, for the header; null on mainnet. */
export const NetworkTag = createContext<string | null>(null);

/** The waterline at the top of the water, as on the wallet's pages. */
function Waterline() {
  return (
    <svg className="waterline" viewBox="0 0 430 24" preserveAspectRatio="none" aria-hidden="true">
      <path fill="#c9eee7" d="M0 24V12c36-10 72-10 108 0s72 10 108 0 72-10 108 0 72 10 106 0v12z" />
      <path fill="none" stroke="#fff" strokeWidth="2.5" strokeOpacity=".75" vectorEffect="non-scaling-stroke" d="M0 12c36-10 72-10 108 0s72 10 108 0 72-10 108 0 72 10 106 0" />
    </svg>
  );
}

/** The page: the shore with the wallet's name, the water, and the bed with the decision. */
export function Popup({ children, decide }: { children: ReactNode; decide?: ReactNode }) {
  const m = useMessages();
  const tag = useContext(NetworkTag);
  return (
    <div className="ui-wallet ui-popup">
      <div className="app">
        <header className="shore">
          <span className="brand">{m.common.brand}</span>
          {tag && <span className="tag network">{tag}</span>}
        </header>
        <main id="main" className="sea">
          <Waterline />
          {children}
        </main>
        {decide ? (
          <footer className="bed decide">
            <div className="grass-edge" aria-hidden="true" />
            {decide}
          </footer>
        ) : (
          <footer className="bed bare">
            <div className="grass-edge" aria-hidden="true" />
          </footer>
        )}
      </div>
    </div>
  );
}

function Globe() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18" />
      </g>
    </svg>
  );
}

export function KeyIcon() {
  return (
    <svg className="key" viewBox="0 0 64 64" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="20" cy="32" r="11" />
        <path d="M31 32h25M48 32v9M56 32v7" />
      </g>
    </svg>
  );
}

/** The site, exactly as the browser reports it: scheme, host and port. The last two labels in bold. */
export function Asker({ origin }: { origin: string }) {
  const m = useMessages();
  const parts = originParts(origin);
  return (
    <p className="asker">
      <span>{m.connect.askedBy}</span>
      <span className="site">
        <Globe />
        <span className="host">
          <span>{parts.lead}</span>
          <b>
            {parts.domain}
            {parts.port}
          </b>
        </span>
      </span>
    </p>
  );
}

/** Bytes in cells like an address: groups of eight, four to a row; a long string's first two rows, an ellipsis, its last row. */
function Hex({ head, tail }: { head: readonly string[]; tail: readonly string[] | null }) {
  const group = (g: string, key: string) => (
    <span key={key} className="group">
      {[...g].map((c, i) => (
        <span key={i}>{c}</span>
      ))}
    </span>
  );
  return (
    <p className="hex">
      <code>
        <span className="vh">{tail ? `${head.join('')} … ${tail.join('')}` : head.join('')}</span>
        <span className="cells" aria-hidden="true">
          {head.map((g, i) => group(g, `h${i}`))}
          {tail && <span className="gap">…</span>}
          {tail?.map((g, i) => group(g, `t${i}`))}
        </span>
      </code>
    </p>
  );
}

/** The line above a value: its type; how many a list or a map holds; a byte string's length; the one address the wallet names. */
function Label({ arg, name }: { arg: ArgView; name?: string }) {
  const m = useMessages();
  const v = arg.value;
  return (
    <p className="ty">
      {name !== undefined && <b className="mapkey">{name}</b>}
      {v.kind === 'bytes' ? `Bytes (${v.length})` : v.kind === 'list' ? `${arg.type} (${v.items.length})` : v.kind === 'map' ? `${arg.type} (${v.entries.length})` : arg.type}
      {v.kind === 'address' && v.mine && <span className="tag mine">{m.connect.yourWallet}</span>}
    </p>
  );
}

/** A value on its own line(s) under its label, from the same left edge. A list or a map: the same list again, one step in. */
function Value({ arg }: { arg: ArgView }) {
  const m = useMessages();
  const v: ValueView = arg.value;
  switch (v.kind) {
    case 'address':
      return <Address value={v.address} ends />;
    case 'bytes':
      return <Hex head={v.head} tail={v.tail} />;
    case 'list':
      return (
        <ol className="args nest">
          {v.items.map((item, i) => (
            <li key={i}>
              <Label arg={item} />
              <Value arg={item} />
            </li>
          ))}
        </ol>
      );
    case 'map':
      return (
        <ul className="args nest keyed">
          {v.entries.flatMap((e, i) =>
            e.name !== null
              ? [
                  <li key={i}>
                    <Label arg={e.value} name={e.name} />
                    <Value arg={e.value} />
                  </li>,
                ]
              : [
                  // A key that is not a name: the entry as two values.
                  <li key={`${i}k`}>
                    <Label arg={e.key} name={m.connect.mapKey} />
                    <Value arg={e.key} />
                  </li>,
                  <li key={`${i}v`}>
                    <Label arg={e.value} name={m.connect.mapValue} />
                    <Value arg={e.value} />
                  </li>,
                ],
          )}
        </ul>
      );
    case 'none':
      return null;
    case 'text':
      return <p className="num">{v.quoted ? `\u201c${v.text}\u201d` : v.text}</p>;
  }
}

/** The call as it is: function, contract, arguments in order. */
export function CallCard({ call }: { call: CallView }) {
  const m = useMessages();
  return (
    <section className="callcard">
      <div className="part">
        <h2>{m.connect.function}</h2>
        <p className="fn">{call.fn}</p>
      </div>
      <div className="part">
        <h2>{m.connect.contract}</h2>
        <Address value={call.contract} ends />
      </div>
      {call.args.length > 0 && (
        <div className="part">
          <h2>{m.connect.arguments}</h2>
          <ol className="args">
            {call.args.map((a, i) => (
              <li key={i}>
                <Label arg={a} />
                <Value arg={a} />
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

/** The call in one line, where the card would be too much. */
export function Brief({ call }: { call: CallView }) {
  const m = useMessages();
  return (
    <p className="callline">
      <code>{call.fn}</code>
      <span>{m.connect.on}</span>
      <code>{shortAddress(call.contract)}</code>
    </p>
  );
}

/** A result: its mark, its title, and what follows. */
export function Result({ mark, title, children }: { mark: 'wait' | 'done' | 'bad'; title: string; children?: ReactNode }) {
  return (
    <section className="result" aria-live="polite">
      <ResultMark kind={mark} />
      <Title>{title}</Title>
      {children}
    </section>
  );
}

export function GoingBack({ site }: { site: string }) {
  const m = useMessages();
  return (
    <p className="back row">
      <Bubbles />
      {m.connect.goingBack(site)}
    </p>
  );
}

/**
 * True once the page has been visible for `ms` without a break: a button
 * that decides is not live sooner, so a double click that opened this window
 * cannot land on it.
 */
export function useArmed(ms: number): boolean {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const arm = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      setArmed(false);
      if (document.visibilityState !== 'visible') return;
      timer = setTimeout(() => setArmed(true), ms);
    };
    arm();
    document.addEventListener('visibilitychange', arm);
    return () => {
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener('visibilitychange', arm);
    };
  }, [ms]);
  return armed;
}
