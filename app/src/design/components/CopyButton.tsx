import { useEffect, useRef, useState } from 'react';
import { copyText } from '../../lib/clipboard';
import { useMessages } from '../../i18n';

/** Copies text and says on its own label, for a moment, whether that worked. */
export function CopyButton({
  text,
  label,
  copiedLabel,
  className = 'link',
  onResult,
}: {
  text: string;
  label: string;
  copiedLabel?: string;
  className?: string;
  /** Told whether the clipboard took the text. */
  onResult?: (copied: boolean) => void;
}) {
  const m = useMessages();
  const [shown, setShown] = useState<'label' | 'copied' | 'failed'>('label');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      className={className}
      type="button"
      onClick={() => {
        void copyText(text).then((ok) => {
          // Only what the clipboard really took is called copied.
          setShown(ok ? 'copied' : 'failed');
          onResult?.(ok);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setShown('label'), 1600);
        });
      }}
    >
      <span aria-live="polite">{shown === 'copied' ? (copiedLabel ?? m.common.copied) : shown === 'failed' ? m.common.copyFailed : label}</span>
    </button>
  );
}
