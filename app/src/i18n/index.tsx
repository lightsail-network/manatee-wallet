import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { en } from './en';
import { zhHans } from './zh-Hans';
import { es } from './es';
import { ptBR } from './pt-BR';
import { fr } from './fr';
import { zhHant } from './zh-Hant';
import { DECIMALS, formatQuote, formatXlm, type FormatOptions, type Stroops } from '../lib/amount';

/** The shape every translation must have. */
export type Messages = typeof en;

/** Translations the app ships. The language sheet lists them in this order. */
export const LOCALES = { en, es, ptBR, fr, zhHans, zhHant } satisfies Record<string, Messages>;
export type Locale = keyof typeof LOCALES;

const STORAGE_KEY = 'manatee.locale';

function isLocale(value: string | null): value is Locale {
  return value !== null && Object.hasOwn(LOCALES, value);
}

/**
 * Which translation a browser language tag asks for, by its leading subtags:
 * Taiwan, Hong Kong, Macau and Traditional script read Traditional Chinese,
 * other Chinese Simplified, any Portuguese the Brazilian one; else English.
 */
const BROWSER_TAGS: readonly (readonly [RegExp, Locale])[] = [
  [/^zh-(tw|hk|mo|hant)(-|$)/, 'zhHant'],
  [/^zh(-|$)/, 'zhHans'],
  [/^pt(-|$)/, 'ptBR'],
  [/^es(-|$)/, 'es'],
  [/^fr(-|$)/, 'fr'],
];

export function localeForTag(tag: string): Locale {
  const lower = tag.trim().toLowerCase();
  return BROWSER_TAGS.find(([pattern]) => pattern.test(lower))?.[1] ?? 'en';
}

/** The saved choice, else the browser's first language, else English. */
export function initialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isLocale(saved)) return saved;
  } catch {
    // Storage can be blocked; the default is fine.
  }
  if (typeof navigator === 'undefined') return 'en';
  return localeForTag(navigator.languages?.[0] ?? navigator.language ?? '');
}

interface I18n {
  locale: Locale;
  messages: Messages;
  setLocale: (locale: Locale) => void;
}

const I18nContext = createContext<I18n | null>(null);

export function I18nProvider({ children, locale: fixed }: { children: ReactNode; locale?: Locale }) {
  const [locale, setLocaleState] = useState<Locale>(() => fixed ?? initialLocale());
  useEffect(() => {
    document.documentElement.lang = LOCALES[locale].locale;
    document.querySelector('meta[name="description"]')?.setAttribute('content', LOCALES[locale].description);
  }, [locale]);
  const value = useMemo<I18n>(
    () => ({
      locale,
      messages: LOCALES[locale],
      setLocale: (next) => {
        setLocaleState(next);
        try {
          localStorage.setItem(STORAGE_KEY, next);
        } catch {
          // Not saved; it still applies for this visit.
        }
      },
    }),
    [locale],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n outside I18nProvider');
  return value;
}

export function useMessages(): Messages {
  return useI18n().messages;
}

/** Formats an estimate, cut to six digits (see formatQuote), with the current language's separators. */
export function useFormatQuote(): (units: bigint, decimals?: number) => string {
  const { format } = useMessages();
  return (units, decimals = DECIMALS) => formatQuote(units, { group: format.group, decimal: format.decimal }, decimals);
}

/** Formats stroops with the current language's separators. */
export function useFormatXlm(): (stroops: Stroops, options?: FormatOptions) => string {
  const { format } = useMessages();
  return (stroops, options) => formatXlm(stroops, { group: format.group, decimal: format.decimal, ...options });
}
