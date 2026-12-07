import { Sheet } from '../../../design/components';
import { LOCALES, useI18n, type Locale } from '../../../i18n';

/** Choosing a language selects it and closes the sheet. Lists the translations that exist. */
export function LanguageSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { locale, messages: m, setLocale } = useI18n();
  const locales = Object.keys(LOCALES) as Locale[];
  return (
    <Sheet open={open} onClose={onClose} labelledBy="language-title">
      <h2 id="language-title">{m.settings.language}</h2>
      <fieldset className="radios">
        <legend className="sr">{m.settings.language}</legend>
        {locales.map((code) => (
          <label className="radio" key={code}>
            <span className="what" lang={LOCALES[code].locale}>
              {LOCALES[code].languageName}
            </span>
            <input
              type="radio"
              name="lang"
              value={code}
              checked={code === locale}
              onChange={() => {
                setLocale(code);
                setTimeout(onClose, 180);
              }}
            />
          </label>
        ))}
      </fieldset>
    </Sheet>
  );
}
