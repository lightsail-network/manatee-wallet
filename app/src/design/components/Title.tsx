import type { ReactNode } from 'react';
import { cx } from './cx';

/**
 * The page title. It takes focus when a screen or a step appears (see
 * usePageFocus), so screen readers announce where the person is.
 */
export function Title({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <h1 className={cx('title', className)} tabIndex={-1} data-page-title="">
      {children}
    </h1>
  );
}
