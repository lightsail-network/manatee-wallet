import { WarnIcon } from '../../design/components';
import { useMessages } from '../../i18n';
import type { NewPasskeyType } from '../../wallet/types';

/** P-256 (preselected) or ML-DSA-87, before a passkey is created to add. */
export function PasskeyType({ value, onChange }: { value: NewPasskeyType; onChange: (type: NewPasskeyType) => void }) {
  const m = useMessages();
  return (
    <fieldset className="radios passkey-type">
      <legend>{m.common.passkeyType}</legend>
      <label className="radio">
        <span className="what">P-256</span>
        <input type="radio" name="passkey-type" value="P-256" checked={value === 'P-256'} onChange={() => onChange('P-256')} />
      </label>
      <label className="radio">
        <span className="what">
          ML-DSA-87
          <span className="caution" id="ml-dsa-note">
            <WarnIcon />
            {m.common.mlDsaNote}
          </span>
        </span>
        <input type="radio" name="passkey-type" value="ML-DSA-87" aria-describedby="ml-dsa-note" checked={value === 'ML-DSA-87'} onChange={() => onChange('ML-DSA-87')} />
      </label>
    </fieldset>
  );
}
