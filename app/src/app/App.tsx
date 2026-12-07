import { DebugTools } from '../debug/DebugTools';
import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { I18nProvider, type Locale } from '../i18n';
import { WalletProvider } from '../wallet/context';
import type { WalletService } from '../wallet/WalletService';
import { ScannerProvider, type QrScanner } from '../device/scanner';
import type { Services } from './services';
import { CancelPasskeyOnLeave } from './CancelPasskeyOnLeave';
import { ResumePending } from './ResumePending';
import { RequireCreation, RequireWallet, StartRedirect } from './guards';
import { PATHS } from './paths';
import { TimingContext, type Timing } from './timing';
import { NetworkProvider } from './network';
import type { NetworkId } from '../config/networks';
import { Welcome } from '../screens/onboarding/Welcome';
import { Unsupported } from '../screens/onboarding/Unsupported';
import { CreatePasskey } from '../screens/onboarding/CreatePasskey';
import { RecoveryCode } from '../screens/onboarding/RecoveryCode';
import { RecoveryVerify } from '../screens/onboarding/RecoveryVerify';
import { Activate } from '../screens/onboarding/Activate';
import { SettingUp } from '../screens/onboarding/SettingUp';
import { Ready } from '../screens/onboarding/Ready';
import { SignIn } from '../screens/onboarding/SignIn';
import { Join } from '../screens/onboarding/Join';
import { Home } from '../screens/wallet/Home';
import { Send } from '../screens/wallet/Send';
import { SendReview } from '../screens/wallet/SendReview';
import { SendStatus } from '../screens/wallet/SendStatus';
import { Receive } from '../screens/wallet/Receive';
import { TopUp } from '../screens/wallet/TopUp';
import { SendFlowProvider } from '../screens/wallet/sendFlow';
import { Settings } from '../screens/settings/Settings';
import { AddPasskey } from '../screens/settings/AddPasskey';
import { PairDevice } from '../screens/settings/PairDevice';
import { Protection } from '../screens/settings/Protection';
import { ReplaceRecovery } from '../screens/settings/ReplaceRecovery';
import { FeeAccount } from '../screens/settings/FeeAccount';
import { Network } from '../screens/settings/Network';

// The screen picker exists only in development builds.
const DevPage = import.meta.env.DEV ? lazy(() => import('../screens/dev/DevPage')) : null;

export function AppRoutes() {
  const wallet = (screen: ReactNode) => <RequireWallet>{screen}</RequireWallet>;
  return (
    <>
      {/* Before <Routes>: see CancelPasskeyOnLeave. */}
      <CancelPasskeyOnLeave />
      <ResumePending />
      <SendFlowProvider>
        <Routes>
          <Route path="/" element={<StartRedirect />} />
          <Route path={PATHS.welcome} element={<Welcome />} />
          <Route path={PATHS.unsupported} element={<Unsupported />} />
          <Route path={PATHS.create} element={<CreatePasskey />} />
          <Route path={PATHS.recoveryCode} element={<RequireCreation stages={['recovery-code']}><RecoveryCode /></RequireCreation>} />
          <Route path={PATHS.verify} element={<RequireCreation stages={['recovery-code']}><RecoveryVerify /></RequireCreation>} />
          <Route path={PATHS.activate} element={<RequireCreation stages={['activate', 'setup']}><Activate /></RequireCreation>} />
          <Route path={PATHS.settingUp} element={<RequireCreation stages={['setup']}><SettingUp /></RequireCreation>} />
          <Route path={PATHS.ready} element={wallet(<Ready />)} />
          <Route path={PATHS.signIn} element={<SignIn />} />
          <Route path={PATHS.join} element={<Join />} />

          <Route path={PATHS.home} element={wallet(<Home />)} />
          <Route path={PATHS.send} element={wallet(<Send />)} />
          <Route path={PATHS.review} element={wallet(<SendReview />)} />
          <Route path={PATHS.status} element={wallet(<SendStatus />)} />
          <Route path={PATHS.receive} element={wallet(<Receive />)} />
          <Route path={PATHS.topUp} element={wallet(<TopUp />)} />

          <Route path={PATHS.settings} element={wallet(<Settings />)} />
          <Route path={PATHS.addPasskey} element={wallet(<AddPasskey />)} />
          <Route path={PATHS.addDevice} element={wallet(<PairDevice />)} />
          <Route path="/settings/protection/:id" element={wallet(<Protection />)} />
          <Route path={PATHS.replaceRecovery} element={wallet(<ReplaceRecovery />)} />
          <Route path={PATHS.feeAccount} element={wallet(<FeeAccount />)} />
          {/* Reachable signed out too: the way around an RPC server that is down or blocked. */}
          <Route path={PATHS.network} element={<Network />} />

          {DevPage && (
            <Route
              path={PATHS.dev}
              element={
                <Suspense fallback={null}>
                  <DevPage />
                </Suspense>
              }
            />
          )}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </SendFlowProvider>
    </>
  );
}

/** Everything the screens need around them. Tests render AppRoutes inside their own router. */
export function AppProviders({
  service,
  scanner,
  timing,
  locale,
  network = 'mainnet',
  children,
}: {
  service: WalletService;
  scanner: QrScanner;
  timing?: Timing;
  locale?: Locale;
  network?: NetworkId;
  children: ReactNode;
}) {
  return (
    <I18nProvider locale={locale}>
      <NetworkProvider network={network}>
      <TimingContext.Provider value={timing ?? { pollMs: 1500 }}>
        <ScannerProvider scanner={scanner}>
          <WalletProvider service={service}>{children}</WalletProvider>
        </ScannerProvider>
      </TimingContext.Provider>
      </NetworkProvider>
    </I18nProvider>
  );
}

export function App({ services }: { services: Services }) {
  return (
    <AppProviders service={services.wallet} scanner={services.scanner} timing={services.timing} network={services.network}>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
      <DebugTools />
    </AppProviders>
  );
}
