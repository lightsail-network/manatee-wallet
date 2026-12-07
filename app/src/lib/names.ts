// Passkey labels are stored on chain in the account's rule name: at most 20
// bytes of UTF-8, and public.

export const MAX_NAME_BYTES = 20;

export type NameCheck = { ok: true; name: string } | { ok: false; reason: 'empty' | 'too-long' };

export function checkPasskeyName(raw: string): NameCheck {
  const name = raw.trim();
  if (!name) return { ok: false, reason: 'empty' };
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) return { ok: false, reason: 'too-long' };
  return { ok: true, name };
}

/** The next default label: manatee#01, manatee#02, … after the ones in use. */
export function nextPasskeyName(existing: readonly string[]): string {
  let highest = 0;
  for (const name of existing) {
    const match = /^manatee#(\d+)$/.exec(name);
    if (match?.[1]) highest = Math.max(highest, Number(match[1]));
  }
  return `manatee#${String(highest + 1).padStart(2, '0')}`;
}
