/** An on/off switch. It reports a press; the owner decides what happens. */
export function Switch({ checked, label, onPress }: { checked: boolean; label: string; onPress: () => void }) {
  return <button className="switch" type="button" role="switch" aria-checked={checked} aria-label={label} onClick={onPress} />;
}
