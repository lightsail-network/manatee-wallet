import type { ClipboardEvent } from 'react';
import { groupAddress } from '../../lib/address';

/**
 * A full address in groups of four, for copying by eye. Every character sits
 * centred in a cell of the same width, so the groups line up in columns in the
 * UI's own font; the gaps between groups are layout, not spaces, so selecting
 * and copying gives the plain address. Screen readers get the address as one
 * text; the cells are hidden from them. `ends` sets the first and last group
 * in bold, for checking an address against another copy; when the last group
 * is shorter than four (an M or W address ends in one character), the group
 * before it too.
 */
export function Address({ value, label, className, ends }: { value: string; label?: string; className?: string; ends?: boolean }) {
  const groups = groupAddress(value);
  const last = groups.length - 1;
  const tail = (groups[last]?.length ?? 4) < 4 ? last - 1 : last;
  return (
    <p className={className ? `addr ${className}` : 'addr'} aria-label={label}>
      <code onCopy={copyPlain}>
        <span className="vh addr-text">{value}</span>
        <span className="cells" aria-hidden="true">
          {groups.map((group, i) => {
            const bold = ends && (i === 0 || i >= tail);
            return (
              <span key={i} className={bold ? 'group end' : 'group'}>
                {[...group].map((c, j) => (
                  <span key={j}>{c}</span>
                ))}
              </span>
            );
          })}
        </span>
      </code>
    </p>
  );
}

/** Copies what is selected of the address without the line breaks the layout may add. */
function copyPlain(event: ClipboardEvent<HTMLElement>): void {
  const selected = document.getSelection()?.toString() ?? '';
  if (!selected) return;
  event.clipboardData.setData('text/plain', selected.replace(/\s+/g, ''));
  event.preventDefault();
}
