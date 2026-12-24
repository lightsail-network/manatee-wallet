// The authorisation page's parts: the frame (shore, water, bed), who asks,
// the call as it is, a token call as what it does, and the result marks.
// Plain markup over the app's styles and popup.css.

import { Fragment, createContext, useContext, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Address } from '../design/components/Address';
import { AssetName, ChevronDown, Coin } from '../design/components/Coin';
import { Bubbles, ResultMark } from '../design/components/Icons';
import { Title } from '../design/components/Title';
import { useFormatXlm, useMessages, type Messages } from '../i18n';
import { shortAddress } from '../lib/address';
import { DECIMALS, formatUnits } from '../lib/amount';
import { type InsideCall, type TokenChange, isUnverified } from './changes';
import type { ArgView, CallView, ValueView } from './describe';
import { originParts } from './protocol';
import { type TokenAmount, type TokenAsset, type TokenPart, type TokenView, amountSize } from './token';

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
          <span className="brand-line">
            <span className="brand">{m.common.brand}</span>
            {tag && <span className="network-name">{tag}</span>}
          </span>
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
      return <Address value={v.address} />;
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

/** A function's name, which may break after an underscore. */
function FnName({ name }: { name: string }) {
  return name.split(/(?<=_)/).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

/** A call's arguments in order; with `names`, each one's name before its type. */
function Args({ args, names }: { args: readonly ArgView[]; names?: readonly string[] | undefined }) {
  return (
    <ol className="args">
      {args.map((a, i) => (
        <li key={i}>
          <Label arg={a} {...(names?.[i] !== undefined ? { name: names[i] } : {})} />
          <Value arg={a} />
        </li>
      ))}
    </ol>
  );
}

/** The call as it is: function, contract, arguments in order; with `names`, each argument's name before its type. */
export function CallCard({ call, names, className, id, hidden }: { call: CallView; names?: readonly string[] | undefined; className?: string; id?: string; hidden?: boolean }) {
  const m = useMessages();
  return (
    <section className={className ? `callcard ${className}` : 'callcard'} id={id} hidden={hidden}>
      <div className="part">
        <h2>{m.connect.function}</h2>
        <p className="fn">
          <FnName name={call.fn} />
        </p>
      </div>
      <div className="part">
        <h2>{m.connect.contract}</h2>
        <Address value={call.contract} />
      </div>
      {call.args.length > 0 && (
        <div className="part">
          <h2>{m.connect.arguments}</h2>
          <Args args={call.args} names={names} />
        </div>
      )}
    </section>
  );
}

/** The call in one line, where the card would be too much. A token call: its asset's mark (or that it is unverified), the amount and code, and where it goes or who may spend. */
export function Brief({ call, token }: { call: CallView; token?: TokenView | null }) {
  const m = useMessages();
  const fmt = useFormatXlm();
  if (token) {
    const code = token.asset.code;
    const { amount } = token;
    const what = amount === null ? code : amount.kind === 'unlimited' ? m.connect.unlimited(code) : amount.kind === 'up-to' ? m.connect.upTo(fmt(amount.stroops), code) : `${fmt(amount.stroops)} ${code}`;
    return (
      <p className="callline token">
        {token.asset.issuer === null ? (
          <Coin asset={token.asset} />
        ) : (
          <>
            <BlankCoin />
            <span className="tag warn">{m.connect.unverified}</span>
          </>
        )}
        <b>{what}</b>
        {token.line && (
          <>
            <span>{token.line.word === 'to' ? m.connect.lineTo : m.connect.lineFor}</span>
            <code>{shortAddress(token.line.address)}</code>
          </>
        )}
      </p>
    );
  }
  return (
    <p className="callline">
      <code>{call.fn}</code>
      <span>{m.connect.on}</span>
      <code>{shortAddress(call.contract)}</code>
    </p>
  );
}

/** A token call's title. */
export function tokenTitle(m: Messages, token: TokenView): string {
  return m.connect.token[token.title];
}

/**
 * The amount opposite the asset, in large type stepped down by its length:
 * "Up to" over it for an allowance. One too long for any line (beyond what a
 * classic balance can hold) may break, only after a thousands separator.
 */
function Quantity({ amount, claimed }: { amount: TokenAmount; claimed: boolean }) {
  const m = useMessages();
  const fmt = useFormatXlm();
  return <Figure text={amount.kind === 'unlimited' ? m.connect.unlimitedAmount : fmt(amount.stroops)} claimed={claimed} {...(amount.kind === 'up-to' ? { over: m.connect.upToAmount } : {})} />;
}

function Figure({ text, over, claimed }: { text: string; over?: string; claimed?: boolean }) {
  const m = useMessages();
  const size = amountSize(text);
  const group = m.format.group;
  const pieces = size === 'xxs' && group ? text.split(group) : [text];
  return (
    <span className={`qty size-${size}${claimed ? ' claimed' : ''}`}>
      {over && <span className="ty">{over}</span>}
      <b>
        {pieces.flatMap((p, i) => (i < pieces.length - 1 ? [<span key={i}>{p + group}</span>, <wbr key={`${i}w`} />] : [<span key={i}>{p}</span>]))}
      </b>
    </span>
  );
}

/** An address the call names, under its heading; the wallet's own with its tag. A muxed one with what it is made of, one step in. */
function TokenAddressPart({ part }: { part: TokenPart }) {
  const m = useMessages();
  const heading = part.role === 'from' ? m.connect.from : part.role === 'to' ? m.review.to : m.connect.spender;
  const muxed = part.address.muxed;
  return (
    <div className="part">
      <h2>
        {heading}
        {part.mine && <span className="tag mine">{m.connect.yourWallet}</span>}
      </h2>
      <Address value={part.address.address} />
      {muxed && (
        <div className="made">
          <div>
            <p className="ty">{muxed.kind === 'M' ? m.connect.account : m.connect.address}</p>
            <Address value={muxed.base} />
          </div>
          <div>
            <p className="ty">{m.connect.muxedId}</p>
            <p className="num">{muxed.id.toString()}</p>
          </div>
        </div>
      )}
    </div>
  );
}

/** The mark of an asset the wallet does not list: none of its own, as its code may be a listed one's. */
function BlankCoin() {
  return (
    <span className="coin blank" aria-hidden="true">
      ?
    </span>
  );
}

/** An asset the wallet does not list: that it is unverified first, then what it goes by. */
function Unverified({ name }: { name: string }) {
  const m = useMessages();
  return (
    <>
      <BlankCoin />
      <span className="asset-name">
        <span className="tag warn">{m.connect.unverified}</span>
        <b className="soft">{name}</b>
      </span>
    </>
  );
}

/**
 * An asset and its amount. A listed one as the wallet's home has it. Any
 * other may borrow a listed one's code: its row is set apart on sand, with
 * its issuer in full.
 */
function AssetPart({ asset, figure, heading }: { asset: TokenAsset; figure: ReactNode; heading?: string | undefined }) {
  const m = useMessages();
  return (
    <div className={asset.issuer === null ? 'part' : 'part apart'}>
      {heading && <h2>{heading}</h2>}
      <div className="tok">
        {asset.issuer === null ? (
          <>
            <Coin asset={asset} />
            <AssetName asset={asset} />
          </>
        ) : (
          <Unverified name={asset.code} />
        )}
        {figure}
      </div>
      {asset.issuer !== null && (
        <>
          <p className="ty">{m.connect.issuer}</p>
          <Address value={asset.issuer} />
        </>
      )}
    </div>
  );
}

/** A token call as what it does: the asset as the wallet's home lists it and the amount opposite, then the addresses it names, then when an allowance ends. */
export function TokenCard({ token, heading }: { token: TokenView; heading?: string }) {
  const m = useMessages();
  const { asset } = token;
  return (
    <section className="callcard token">
      <AssetPart asset={asset} heading={heading} figure={token.amount && <Quantity amount={token.amount} claimed={asset.issuer !== null} />} />
      {token.parts.map((p) => (
        <TokenAddressPart key={p.role} part={p} />
      ))}
      {token.expires && (
        <div className="part">
          <p className="fact">
            <span>{m.connect.expires}</span>
            <b>{m.connect.inAbout(token.expires.count, token.expires.unit)}</b>
          </p>
        </div>
      )}
    </section>
  );
}

/** The sign before an amount that leaves or comes in. */
const signOf = (amount: bigint) => (amount < 0n ? '\u2212' : '+');
const sizeOf = (amount: bigint) => (amount < 0n ? -amount : amount);

/** One token's change: the asset as the wallet's home lists it, the amount opposite. */
function ChangeRow({ change }: { change: TokenChange & { asset: TokenAsset } }) {
  const m = useMessages();
  const { asset, amount } = change;
  const text = signOf(amount) + formatUnits(sizeOf(amount), DECIMALS, m.format);
  return <AssetPart asset={asset} figure={<Figure text={text} claimed={asset.issuer !== null} {...(change.estimated ? { over: m.connect.estimated } : {})} />} />;
}

/**
 * The change of a token the wallet cannot verify: its contract for a name,
 * and the amount lighter. Its decimals are its own word, asked for once the
 * row is there; only the sign until they come, or when they do not.
 */
function UnverifiedRow({ change, decimalsOf }: { change: TokenChange; decimalsOf: (contract: string) => Promise<number | null> }) {
  const m = useMessages();
  const { contract, amount } = change;
  const [decimals, setDecimals] = useState<number | null>(null);
  const ask = useRef(decimalsOf);
  useEffect(() => {
    let live = true;
    ask.current(contract).then(
      (found) => {
        if (live) setDecimals(found);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [contract]);
  const figure = decimals === null ? '' : formatUnits(sizeOf(amount), decimals, { ...m.format, minDecimals: Math.min(2, decimals) });
  return (
    <div className="part apart">
      <div className="tok">
        <Unverified name={shortAddress(contract)} />
        <Figure text={signOf(amount) + figure} claimed {...(change.estimated ? { over: m.connect.estimated } : {})} />
      </div>
    </div>
  );
}

/** Unverified tokens coming in that are shown at once: a call can name any number of them. */
const FIRST_UNVERIFIED = 2;

/**
 * What a call does to the wallet's tokens, over the call itself: what leaves,
 * what comes in, what it lets others spend. Of the unverified tokens that
 * come in, the first few; the rest behind a link that says how many.
 */
export function ChangesCard({ changes, allowances, decimalsOf }: { changes: readonly TokenChange[]; allowances: readonly TokenView[]; decimalsOf: (contract: string) => Promise<number | null> }) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const incoming = changes.filter((c) => c.amount > 0n && isUnverified(c));
  const first = changes.length - incoming.length + FIRST_UNVERIFIED;
  const more = changes.length - first;
  return (
    <>
      {changes.length > 0 && (
        <section className="callcard token">
          {(open ? changes : changes.slice(0, first)).map((c) => {
            const key = `${c.contract}${c.estimated}`;
            return c.asset ? <ChangeRow key={key} change={{ ...c, asset: c.asset }} /> : <UnverifiedRow key={key} change={c} decimalsOf={decimalsOf} />;
          })}
          {more > 0 && (
            <div className="part apart">
              <button className="calltoggle" type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
                <span>{m.connect.moreUnverified(more)}</span>
                <ChevronDown />
              </button>
            </div>
          )}
        </section>
      )}
      {allowances.map((a, i) => (
        <TokenCard key={i} token={a} heading={tokenTitle(m, a)} />
      ))}
    </>
  );
}

/** A call inside, in one line; it opens to its contract and arguments, whose names are asked for then. */
function InsideRow({ inside, namesOf }: { inside: InsideCall; namesOf: (call: CallView) => Promise<readonly string[] | null> }) {
  const m = useMessages();
  const { call, depth, approved, mine, code } = inside;
  const [open, setOpen] = useState(false);
  const [names, setNames] = useState<readonly string[] | null>(null);
  const asked = useRef(false);
  const id = useId();
  const toggle = () => {
    setOpen((o) => !o);
    if (asked.current) return;
    asked.current = true;
    namesOf(call).then(setNames, () => undefined);
  };
  return (
    <li style={{ '--d': Math.min(depth, 6) } as CSSProperties}>
      <button className="row-call" type="button" aria-expanded={open} aria-controls={id} onClick={toggle}>
        <code>
          <FnName name={call.fn} />
        </code>
        {approved ? <span className="tag signed">{m.connect.youApprove}</span> : mine && <span className="tag mine">{m.connect.yourWallet}</span>}
        <span className="on">{code ?? shortAddress(call.contract)}</span>
        <ChevronDown />
      </button>
      <div className="inside-call" id={id} hidden={!open}>
        {open && (
          <>
            <p className="ty">{m.connect.contract}</p>
            <Address value={call.contract} />
            {call.args.length > 0 && <Args args={call.args} names={names ?? undefined} />}
          </>
        )}
      </div>
    </li>
  );
}

/** Every call made inside, in order, a step in for each level. */
export function InsideCard({ calls, namesOf, id, hidden }: { calls: readonly InsideCall[]; namesOf: (call: CallView) => Promise<readonly string[] | null>; id: string; hidden: boolean }) {
  return (
    <section className="callcard" id={id} hidden={hidden}>
      <ol className="outline">
        {calls.map((c, i) => (
          <InsideRow key={i} inside={c} namesOf={namesOf} />
        ))}
      </ol>
    </section>
  );
}

/** Under a card, out to its edges: the link that opens what is folded, and the fee. */
export function CallToggle({ label, open, controls, onToggle, fee }: { label: string; open: boolean; controls: string; onToggle: () => void; fee: ReactNode }) {
  return (
    <div className="under">
      <button className="calltoggle" type="button" aria-expanded={open} aria-controls={controls} onClick={onToggle}>
        <span>{label}</span>
        <ChevronDown />
      </button>
      {fee}
    </div>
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
