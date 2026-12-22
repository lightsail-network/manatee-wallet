import type { CSSProperties } from 'react';

/**
 * An amount's width in digits (separators count about half a digit), for
 * the stylesheet to size it so it fits its column: see .amount in wallet.css.
 */
export function amountStyle(text: string): CSSProperties {
  const width = [...text].reduce((n, c) => n + (/\d/.test(c) ? 1 : 0.5), 0);
  return { '--digits': String(Math.max(width, 6)) } as CSSProperties;
}
