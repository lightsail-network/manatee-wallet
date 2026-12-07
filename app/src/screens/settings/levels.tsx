import type { Messages } from '../../i18n';
import type { AccountRule, OverallProtection, PasskeyInfo } from '../../wallet/types';

/** Only the passkeys among the account's rules. */
export function passkeysOf(rules: readonly AccountRule[]): PasskeyInfo[] {
  return rules.filter((r): r is PasskeyInfo => r.kind === 'passkey');
}

/**
 * The account is only as strong as its weakest rule. A rule the
 * wallet does not recognise makes the whole account "custom".
 */
export function overallProtection(rules: readonly AccountRule[]): OverallProtection {
  if (rules.some((r) => r.kind === 'custom')) return 'custom';
  return passkeysOf(rules).some((p) => p.protection === 'standard') ? 'standard' : 'post-quantum';
}

export function levelLabel(m: Messages, level: OverallProtection): string {
  return level === 'post-quantum' ? m.common.postQuantum : level === 'custom' ? m.common.custom : m.common.standard;
}

export function LevelTag({ level, label, className }: { level: OverallProtection; label: string; className?: string }) {
  return <span className={['tag', level === 'post-quantum' && 'strong', className].filter(Boolean).join(' ')}>{label}</span>;
}

/** The passkey's algorithm, under its name: the same words in every language. */
export function algorithmLabel(passkey: PasskeyInfo): string {
  switch (passkey.key) {
    case 'ml-dsa-87':
      return 'ML-DSA-87';
    case 'ml-dsa-65':
      return 'ML-DSA-65';
    case 'ml-dsa-44':
      return 'ML-DSA-44';
    case 'p256':
      return passkey.protection === 'post-quantum' ? 'P-256 + ML-DSA-87' : 'P-256';
  }
}
