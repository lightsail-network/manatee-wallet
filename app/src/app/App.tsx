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
import { RequireCreation, RequireSwaps, RequireWallet, StartRedirect } from './guards';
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
import { Swap } from '../screens/wallet/Swap';
import { SwapReview } from '../screens/wallet/SwapReview';
import { SwapStatus } from '../screens/wallet/SwapStatus';
import { Receive } from '../screens/wallet/Receive';
import { TopUp } from '../screens/wallet/TopUp';
import { SendFlowProvider } from '../screens/wallet/sendFlow';
import { SwapFlowProvider } from '../screens/wallet/swapFlow';
import { Settings } from '../screens/settings/Settings';
import { AddPasskey } from '../screens/settings/AddPasskey';
import { PairDevice } from '../screens/settings/PairDevice';
import { Protection } from '../screens/settings/Protection';
import { ReplaceRecovery } from '../screens/settings/ReplaceRecovery';
import { RecoverySettings } from '../screens/settings/RecoverySettings';
import { FeeAccount } from '../screens/settings/FeeAccount';
import { Network } from '../screens/settings/Network';
import { Contacts } from '../screens/contacts/Contacts';
import { ContactsQr } from '../screens/contacts/ContactsQr';
import { ContactsScan } from '../screens/contacts/ContactsScan';
import { ContactsImport } from '../screens/contacts/ContactsImport';

// The screen picker exists only in development builds.
const DevPage = import.meta.env.DEV ? lazy(() => import('../screens/dev/DevPage')) : null;

export function AppRoutes() {
  return (
    <>
      {/* Before <Routes>: see CancelPasskeyOnLeave. */}
      <CancelPasskeyOnLeave />
      <ResumePending />
      <SendFlowProvider>
        <SwapFlowProvider>
        <Routes>
          <Route path="/" element={<StartRedirect />} />
          <Route path={PATHS.welcome} element={<Welcome />} />
          <Route path={PATHS.unsupported} element={<Unsupported />} />
          <Route path={PATHS.create} element={<CreatePasskey />} />
          <Route path={PATHS.signIn} element={<SignIn />} />
          <Route path={PATHS.join} element={<Join />} />
          {/* People can switch RPC servers before signing in. */}
          <Route path={PATHS.network} element={<Network />} />

          <Route element={<RequireCreation stages={['recovery-code']} />}>
            <Route path={PATHS.recoveryCode} element={<RecoveryCode />} />
            <Route path={PATHS.verify} element={<RecoveryVerify />} />
          </Route>
          <Route element={<RequireCreation stages={['activate', 'setup']} />}>
            <Route path={PATHS.activate} element={<Activate />} />
          </Route>
          <Route element={<RequireCreation stages={['setup']} />}>
            <Route path={PATHS.settingUp} element={<SettingUp />} />
          </Route>

          <Route element={<RequireWallet />}>
            <Route path={PATHS.ready} element={<Ready />} />
            <Route path={PATHS.home} element={<Home />} />
            <Route path={PATHS.send} element={<Send />} />
            <Route path={PATHS.review} element={<SendReview />} />
            <Route path={PATHS.status} element={<SendStatus />} />
            <Route element={<RequireSwaps />}>
              <Route path={PATHS.swap} element={<Swap />} />
              <Route path={PATHS.swapReview} element={<SwapReview />} />
              <Route path={PATHS.swapStatus} element={<SwapStatus />} />
            </Route>
            <Route path={PATHS.receive} element={<Receive />} />
            <Route path={PATHS.topUp} element={<TopUp />} />

            <Route path={PATHS.settings} element={<Settings />} />
            <Route path={PATHS.addPasskey} element={<AddPasskey />} />
            <Route path={PATHS.addDevice} element={<PairDevice />} />
            <Route path="/settings/protection/:id" element={<Protection />} />
            <Route path={PATHS.recoverySettings} element={<RecoverySettings />} />
            <Route path={PATHS.replaceRecovery} element={<ReplaceRecovery />} />
            <Route path={PATHS.feeAccount} element={<FeeAccount />} />
            <Route path={PATHS.contacts} element={<Contacts />} />
            <Route path={PATHS.contactsQr} element={<ContactsQr />} />
            <Route path={PATHS.contactsScan} element={<ContactsScan />} />
            <Route path={PATHS.contactsImport} element={<ContactsImport />} />
          </Route>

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
        </SwapFlowProvider>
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
