// What a release bundle must not hold: the mock wallet, the screen picker
// (DevPage), or a local network's contract addresses. Plain TypeScript with
// no imports, so both the build check (Node) and the tests (Vitest) use it.

/** Names only the mock wallet has. */
const MOCK_MARKERS = ['sampleQr', 'setupStopsOnce', 'MockWalletService'];
/** Text only development builds show: the recovery code skip (app/devSkip.ts). */
const DEV_ONLY_MARKERS = ['Skip the words (development only)'];
/** Text only the screen picker has. */
const PICKER_MARKERS = ['Manatee Wallet: screens and states', 'The screen picker works with the mock wallet only.'];

/** Problems found in `bundle` (all its JavaScript); `localNetworkFile` is app/local-network.json's text, when there is one. */
export function bundleProblems(bundle: string, localNetworkFile: string | null): string[] {
  const problems: string[] = [];
  for (const marker of MOCK_MARKERS) if (bundle.includes(marker)) problems.push(`the mock wallet is in the bundle (${marker})`);
  for (const marker of PICKER_MARKERS) if (bundle.includes(marker)) problems.push(`the screen picker is in the bundle (${marker})`);
  for (const marker of DEV_ONLY_MARKERS) if (bundle.includes(marker)) problems.push(`a development-only control is in the bundle (${marker})`);
  for (const address of new Set(localNetworkFile?.match(/\bC[A-Z2-7]{55}\b/g) ?? [])) {
    if (bundle.includes(address)) problems.push(`a local network address is in the bundle (${address})`);
  }
  return problems;
}
