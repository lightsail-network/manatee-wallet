// What a release bundle must not hold: the mock wallet, the screen picker
// (DevPage), or a local network's contract addresses. Plain TypeScript with
// no imports, so both the build check (Node) and the tests (Vitest) use it.

/** Names only the mock wallet has. */
const MOCK_MARKERS = ['sampleQr', 'setupStopsOnce', 'MockWalletService', 'Opened, no request yet'];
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

/**
 * What the authorisation page's scripts (/connect and every chunk it loads)
 * must not hold: the wallet's routes (it never shows the wallet's screens)
 * and the wallet service, which moves the fee account's excess in the
 * background (the page sends no transaction but the one asked for).
 */
const CONNECT_FORBIDDEN = ['/settings/recovery-code', '/create/recovery-code', 'moveExcess'];

export function connectProblems(connectScripts: string): string[] {
  return CONNECT_FORBIDDEN.filter((marker) => connectScripts.includes(marker)).map((marker) => `the authorisation page loads wallet code (${marker})`);
}

/** The scripts a page loads: its module scripts and preloads, and what they import, by file name under assets/. */
export function scriptGraph(html: string, read: (file: string) => string | null): string[] {
  const seen = new Set<string>();
  const queue = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)].map((m) => m[1] as string);
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = read(file);
    if (text === null) continue;
    // `from "./x.js"`, `import("./x.js")`, and a bare `import "./x.js"` (a chunk loaded for its side effects).
    for (const m of text.matchAll(/(?:\bfrom|\bimport\s*\(?)\s*["']\.\/([^"']+\.js)["']/g)) queue.push(m[1] as string);
  }
  return [...seen];
}
