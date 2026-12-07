import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { cx } from './cx';
import { ChevronRight } from './Icons';

/** A whole row that navigates somewhere. The chevron marks navigation only. */
export function MoreLink({ to, className, children }: { to: string; className?: string; children: ReactNode }) {
  return (
    <Link className={cx('more', className)} to={to}>
      {children}
      <ChevronRight />
    </Link>
  );
}
