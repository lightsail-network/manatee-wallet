import { useId, useState } from 'react';
import { InfoButton, Switch } from '../../design/components';
import { useMessages } from '../../i18n';

export function RelaySwitch({ label, details, checked, onPress, about, locked }: {
  label: string;
  about?: string;
  details: string;
  checked: boolean;
  locked?: boolean;
  onPress: () => void;
}) {
  const m = useMessages();
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="field ask">
      <div className="askrow">
        <span className="q">
          {label} <InfoButton label={about ?? m.common.aboutSwitch} controls={id} open={open} onToggle={() => setOpen(!open)} />
        </span>
        <Switch label={label} checked={checked} locked={locked} onPress={onPress} />
      </div>
      <p className="hint info-text" id={id} hidden={!open}>{details}</p>
    </div>
  );
}
