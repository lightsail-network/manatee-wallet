import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Group } from './Frame';

/** The style group of the screen a sheet belongs to, so its styles apply in the portal. */
export const GroupContext = createContext<Group>('wallet');

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The sheet's Tab stops in order: visible controls, one per radio group. */
function tabStops(sheet: HTMLElement): HTMLElement[] {
  return [...sheet.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
    if (el.closest('[hidden]')) return false;
    if (el instanceof HTMLInputElement && el.type === 'radio' && el.name) {
      const group = [...sheet.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${el.name}"]`)];
      return el === (group.find((r) => r.checked) ?? group[0]);
    }
    return true;
  });
}

/** Focus from the keyboard: shows the focus ring, also on a control that already has focus. */
function focusFromKeyboard(el: HTMLElement): void {
  if (document.activeElement === el) el.blur();
  el.focus({ focusVisible: true });
}

/**
 * A bottom sheet on phones, a centred dialog from 900 px (manatee.css).
 * Modal: the page behind is inert, Tab stays inside, Escape and a tap on the
 * backdrop close it, and focus goes back where it was.
 */
export function Sheet({ open, onClose, labelledBy, className, children }: { open: boolean; onClose: () => void; labelledBy: string; className?: string; children: ReactNode }) {
  const group = useContext(GroupContext);
  const sheet = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = document.getElementById('root');
    root?.setAttribute('inert', '');
    const title = sheet.current?.querySelector<HTMLElement>('h2');
    if (title) {
      title.tabIndex = -1;
      title.focus();
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close.current();
      } else if (event.key === 'Tab' && sheet.current) {
        // Tab moves among the sheet's own stops and wraps round: it never leaves.
        event.preventDefault();
        const stops = tabStops(sheet.current);
        if (stops.length === 0) return;
        const at = stops.indexOf(document.activeElement as HTMLElement);
        const next = at === -1 ? (event.shiftKey ? stops.length - 1 : 0) : (at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
        const target = stops[next];
        if (target) focusFromKeyboard(target);
      }
    };
    // A pane that changes inside the sheet can take the focused control with
    // it; focus then goes back to the sheet's title, not to the page behind.
    const keepFocus = new MutationObserver(() => {
      const current = sheet.current;
      if (!current || current.contains(document.activeElement)) return;
      const heading = current.querySelector<HTMLElement>('h2');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
    });
    if (sheet.current) keepFocus.observe(sheet.current, { childList: true, subtree: true });
    document.addEventListener('keydown', onKey);
    return () => {
      keepFocus.disconnect();
      document.removeEventListener('keydown', onKey);
      root?.removeAttribute('inert');
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div className={`ui-${group}`}>
      <div
        className="sheet-backdrop open"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div ref={sheet} className={className ? `sheet ${className}` : 'sheet'} role="dialog" aria-modal="true" aria-labelledby={labelledBy}>
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
