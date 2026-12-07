import { useEffect } from 'react';

const TITLE = '#main [data-page-title], [data-page-title]';

function focusTitle(): boolean {
  const title = document.querySelector<HTMLElement>(TITLE);
  if (!title) return false;
  title.focus({ preventScroll: true });
  return true;
}

/**
 * Moves focus to the page title when a screen or a step within it appears,
 * and scrolls to the top: the same thing a page load would do. While the
 * screen is up, it also catches focus that would fall to the page body: a
 * title that only appears once data has loaded, or a focused control that a
 * new step removed.
 */
export function usePageFocus(key: string): void {
  useEffect(() => {
    window.scrollTo?.(0, 0);
    focusTitle();
    let focused: Element | null = document.activeElement;
    const onFocus = (event: FocusEvent) => {
      focused = event.target instanceof Element ? event.target : null;
    };
    const observer = new MutationObserver(() => {
      const lost = document.activeElement === null || document.activeElement === document.body;
      // Only when focus fell because what had it went away, not after a click on empty space.
      if (lost && (focused === null || focused === document.body || !focused.isConnected)) focusTitle();
    });
    document.addEventListener('focusin', onFocus);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      document.removeEventListener('focusin', onFocus);
    };
  }, [key]);
}
