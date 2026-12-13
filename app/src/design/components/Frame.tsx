// The page frame: a cross-section of a shallow sea. See manatee.css.
//   <Screen group="wallet">  <Shore/> <Sea/>            water page
//                            <Shore/> <Sea toBed/> <Bed/> water page ending on the bed
//                            <Dive/> <Bed as="main"/>   bed page (settings and keys)

import { Children, createContext, isValidElement, useContext, type ReactNode } from 'react';
import { Link } from 'react-router';
import { cx } from './cx';
import { ChevronLeft } from './Icons';
import { useMessages } from '../../i18n';
import { GroupContext } from './Sheet';

export type Group = 'onboarding' | 'wallet' | 'settings';

/** Page styles come in three groups; the wrapper scopes them (see styles/*.css). */
export function Screen({ group, wide, className, children }: { group: Group; wide?: boolean; className?: string; children: ReactNode }) {
  return (
    <GroupContext.Provider value={group}>
      <div className={`ui-${group}`}>
        <div className={cx('app', wide && 'wide', className)}>{children}</div>
      </div>
    </GroupContext.Provider>
  );
}

/** The network's name for the header: set on testnet and local builds, null on mainnet. */
export const NetworkLabelContext = createContext<string | null>(null);

/**
 * The network's name, in quiet capitals: beside the brand, as part of the
 * name, or at the header's end when the header starts with a back link.
 */
function withNetwork(children: ReactNode, label: string | null): ReactNode {
  if (!label) return children;
  const name = <span className="network-name">{label}</span>;
  const [first, ...rest] = Children.toArray(children);
  if (isValidElement(first) && first.type === Brand) {
    return (
      <>
        <span className="brand-line">
          {first}
          {name}
        </span>
        {rest.length > 0 && <span className="head-end">{rest}</span>}
      </>
    );
  }
  return (
    <>
      {first}
      <span className="head-end">
        {rest}
        {name}
      </span>
    </>
  );
}

/** The header. `network={false}`: the page names the network itself (welcome's "Testnet", or "Beta" on mainnet). */
export function Shore({ network = true, children }: { network?: boolean; children: ReactNode }) {
  const label = useContext(NetworkLabelContext);
  return <header className="shore">{withNetwork(children, network ? label : null)}</header>;
}

export function Dive({ children }: { children: ReactNode }) {
  const label = useContext(NetworkLabelContext);
  return <header className={cx('dive', label && 'with-network')}>{withNetwork(children, label)}</header>;
}

export function Brand() {
  return <span className="brand">{useMessages().common.brand}</span>;
}

export function BackLink({ to, label }: { to: string; label?: string }) {
  const m = useMessages();
  return (
    <Link className="back" to={to}>
      <ChevronLeft />
      {label ?? m.common.back}
    </Link>
  );
}

export function Sea({ toBed, className, children }: { toBed?: boolean; className?: string; children: ReactNode }) {
  return (
    <main id="main" className={cx('sea', toBed && 'to-bed', className)}>
      <Waterline />
      {children}
    </main>
  );
}

export function Bed({ as = 'main', label, className, children }: { as?: 'main' | 'section'; label?: string; className?: string; children: ReactNode }) {
  const Tag = as;
  return (
    <Tag id={as === 'main' ? 'main' : undefined} className={cx('bed', className)} aria-label={label}>
      <Grass />
      {children}
    </Tag>
  );
}

export function Waterline() {
  return (
    <svg className="waterline" viewBox="0 0 430 24" preserveAspectRatio="none" aria-hidden="true">
      <path fill="#c9eee7" d="M0 24V12c36-10 72-10 108 0s72 10 108 0 72-10 108 0 72 10 106 0v12z" />
      <path fill="none" stroke="#fff" strokeWidth="2.5" strokeOpacity=".75" vectorEffect="non-scaling-stroke" d="M0 12c36-10 72-10 108 0s72 10 108 0 72-10 108 0 72 10 106 0" />
    </svg>
  );
}

const BLADES_BACK = ['M20 70Q24 40 14 12', 'M64 70Q60 44 70 20', 'M110 70Q114 38 104 8', 'M156 70Q152 46 162 24', 'M202 70Q206 40 196 14', 'M248 70Q244 44 254 18', 'M294 70Q298 38 288 10', 'M340 70Q336 46 346 22', 'M386 70Q390 40 380 12', 'M424 70Q420 46 428 26'];
const BLADES_FRONT = ['M6 70Q4 52 12 38', 'M40 70Q44 48 36 28', 'M86 70Q84 54 92 40', 'M132 70Q136 50 128 32', 'M178 70Q176 54 184 42', 'M224 70Q228 48 220 30', 'M270 70Q268 54 276 38', 'M316 70Q320 50 312 34', 'M362 70Q360 54 368 40', 'M406 70Q410 50 402 30'];

export function Grass() {
  return (
    <svg className="grass" viewBox="0 0 430 64" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
      <g fill="none" stroke="#4a9474" strokeWidth="9" strokeLinecap="round">
        {BLADES_BACK.map((d) => <path key={d} d={d} />)}
      </g>
      <g fill="none" stroke="#225e47" strokeWidth="11" strokeLinecap="round">
        {BLADES_FRONT.map((d) => <path key={d} d={d} />)}
      </g>
    </svg>
  );
}

/** "Step 2 of 4" with pips, on the right of the shore during creation. */
export function Trail({ step, of = 4 }: { step: number; of?: number }) {
  const m = useMessages();
  return (
    <p className="trail">
      <span>{m.common.stepOf(step, of)}</span>
      <span className="pips" aria-hidden="true">
        {Array.from({ length: of }, (_, i) => (
          <i key={i} className={i + 1 < step ? 'done' : i + 1 === step ? 'now' : undefined} />
        ))}
      </span>
    </p>
  );
}
