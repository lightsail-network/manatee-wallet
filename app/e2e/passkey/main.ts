// A bare page for the browser test: exposes the real BrowserPasskeyProvider
// on window, with bytes as hex so the test can pass them across.

import { bytesToHex, hexToBytes, type PasskeyPublicKey } from '@manatee/core';
import { BrowserPasskeyProvider } from '../../src/wallet/real/passkeys/BrowserPasskeyProvider';
import type { CeremonyResult } from '../../src/wallet/real/passkeys/PasskeyProvider';

const relyingParty = { id: 'localhost', name: 'Manatee Wallet', origin: location.origin };
const provider = new BrowserPasskeyProvider({ relyingParty });
/** As on a network with the ML-DSA passkey contracts: ML-DSA-87, -65 and -44 before ES256. */
const withMlDsa = new BrowserPasskeyProvider({ relyingParty, algorithms: [-50, -49, -48, -7] });

type HexResult = { ok: true; value: Record<string, string | boolean | null> } | { ok: false; reason: string; problem?: string; message?: string };

function hexed<T extends object>(result: CeremonyResult<T>): HexResult {
  if (!result.ok) return result.reason === 'failed' ? { ok: false, reason: result.reason, problem: result.problem, message: result.message } : { ok: false, reason: result.reason };
  const value: Record<string, string | boolean | null> = {};
  for (const [key, v] of Object.entries(result.value)) {
    if (key === 'publicKey' && v && typeof v === 'object' && 'bytes' in v) {
      // A created passkey's key: its bytes, and its algorithm beside them.
      const k = v as PasskeyPublicKey;
      value[key] = bytesToHex(k.bytes);
      value['algorithm'] = k.algorithm;
    } else value[key] = v instanceof Uint8Array ? bytesToHex(v) : (v as boolean | null);
  }
  return { ok: true, value };
}

const harness = {
  capabilities: () => provider.capabilities(),
  create: async (userIdHex: string, challengeHex: string) =>
    hexed(await provider.create({ userId: hexToBytes(userIdHex), userName: 'Manatee Wallet test', challenge: hexToBytes(challengeHex) })),
  createOfferingMlDsa: async (userIdHex: string, challengeHex: string) =>
    hexed(await withMlDsa.create({ userId: hexToBytes(userIdHex), userName: 'Manatee Wallet test', challenge: hexToBytes(challengeHex) })),
  get: async (challengeHex: string, credentialIdHex?: string) =>
    hexed(await provider.get({ challenge: hexToBytes(challengeHex), ...(credentialIdHex ? { credentialIds: [hexToBytes(credentialIdHex)] } : {}) })),
};

declare global {
  interface Window {
    passkeyHarness: typeof harness;
  }
}

window.passkeyHarness = harness;
document.body.dataset.ready = 'true';
