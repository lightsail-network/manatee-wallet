import { useSearchParams } from 'react-router';
import { Brand, Screen, Sea, Shore, Title } from '../../design/components';
import { useMessages } from '../../i18n';
import { usePage } from '../../app/usePage';
import { SupportedList } from './SupportedList';

export function Unsupported() {
  const m = useMessages();
  const [params] = useSearchParams();
  // After a passkey was made: creating a wallet, or joining one (no wallet is made there).
  const after = params.get('after');
  const afterCreate = after === 'create' || after === 'join';
  usePage(params.get('reason') === 'network' ? m.unsupported.network : afterCreate ? m.unsupported.afterCreateTitle : m.unsupported.title);
  // The wallet's contracts are not on this network yet: nothing about the browser to say.
  if (params.get('reason') === 'network') {
    return (
      <Screen group="onboarding">
        <Shore>
          <Brand />
        </Shore>
        <Sea>
          <Title>{m.unsupported.network}</Title>
        </Sea>
      </Screen>
    );
  }
  return (
    <Screen group="onboarding">
      <Shore>
        <Brand />
      </Shore>
      <Sea>
        {afterCreate ? (
          <>
            {/* The browser is fine: where the passkey was saved gives no PRF. */}
            <Title>{m.unsupported.afterCreateTitle}</Title>
            <p className="lead">{after === 'join' ? m.unsupported.afterJoin : m.unsupported.afterCreate}</p>
            <SupportedList />
          </>
        ) : (
          <>
            <Title>{m.unsupported.title}</Title>
            <p className="lead">{m.unsupported.before}</p>
            <SupportedList />
          </>
        )}
      </Sea>
    </Screen>
  );
}
