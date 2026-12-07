import { useEffect } from 'react';
import { usePageFocus } from '../design/components';
import { useMessages } from '../i18n';

/**
 * Per screen: sets the document title and, whenever `step` changes, moves
 * focus to the visible page title.
 */
export function usePage(title: string, step = ''): void {
  const brand = useMessages().common.brand;
  useEffect(() => {
    document.title = title === brand ? brand : `${title} – ${brand}`;
  }, [title, brand]);
  usePageFocus(step);
}
