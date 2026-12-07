import { afterEach, describe, expect, it } from 'vitest';
import { bytesToHex } from '@manatee/core';
import { toBase64Url } from '../lib/base64url';
import { BrowserPasskeyProvider } from '../wallet/real/passkeys/BrowserPasskeyProvider';
import { clearLog, debugOn, formatLog, initDebugFromUrl, logEntries, setDebug } from './passkeyLog';

const RP = { id: 'localhost', name: 'Manatee Wallet', origin: 'http://localhost' };
const fill = (n: number, byte: number) => new Uint8Array(n).fill(byte);
const ab = (bytes: Uint8Array) => bytes.slice().buffer;

// Known secret bytes: none of them may reach the log, in any encoding.
const CREDENTIAL_ID = Uint8Array.from({ length: 32 }, (_, i) => 0x40 + i);
const CHALLENGE = fill(32, 0xee);
const PRF = fill(32, 0xaa);
const SIGNATURE = fill(71, 0xbb);
const USER_HANDLE = fill(41, 0xcc);

function encodings(bytes: Uint8Array): string[] {
  const base64 = btoa(String.fromCharCode(...bytes));
  return [bytesToHex(bytes), toBase64Url(bytes), base64, [...bytes].join(',')];
}

/** A browser whose assertion carries the secrets above; its signature does not verify, which does not matter here. */
function browser() {
  const authenticatorData = new Uint8Array(37);
  authenticatorData[32] = 0x1d; // UP UV BE BS
  const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: toBase64Url(CHALLENGE), origin: RP.origin }));
  const credential = {
    type: 'public-key',
    rawId: ab(CREDENTIAL_ID),
    authenticatorAttachment: 'platform',
    response: { authenticatorData: ab(authenticatorData), clientDataJSON: ab(clientDataJSON), signature: ab(SIGNATURE), userHandle: ab(USER_HANDLE) },
    getClientExtensionResults: () => ({ prf: { results: { first: ab(PRF) } } }),
  };
  return {
    create: () => Promise.reject(new Error('not used')),
    get: () => Promise.resolve(credential as unknown as Credential),
  };
}

afterEach(() => {
  setDebug(false);
  clearLog();
});

describe('the passkey debug log', () => {
  it('records nothing while off', async () => {
    await new BrowserPasskeyProvider({ relyingParty: RP, credentials: browser() }).get({ challenge: CHALLENGE, credentialIds: [CREDENTIAL_ID] });
    expect(logEntries()).toHaveLength(0);
  });

  it('describes an assertion without PRF bytes, signature, user handle, challenge or the whole credential id', async () => {
    setDebug(true);
    await new BrowserPasskeyProvider({ relyingParty: RP, credentials: browser() }).get({ challenge: CHALLENGE, credentialIds: [CREDENTIAL_ID], purpose: 'sign-in', start: 'now' });
    expect(logEntries()).toHaveLength(1);
    const text = formatLog();
    const json = JSON.stringify(logEntries());
    // What it does say.
    expect(text).toContain('get sign-in [now] rp=localhost');
    expect(text).toContain(`creds=[${toBase64Url(CREDENTIAL_ID).slice(0, 8)}…(32)]`);
    expect(text).toContain('ext=prf-eval');
    expect(text).toContain('flags=UP UV BE BS');
    expect(text).toContain('att=platform');
    expect(text).toContain('sig=71');
    expect(text).toContain('userHandle=yes');
    expect(text).toContain('prf=results.first ArrayBuffer(32)');
    // What it never says.
    for (const secret of [PRF, SIGNATURE, USER_HANDLE, CHALLENGE, CREDENTIAL_ID]) {
      for (const encoded of encodings(secret)) {
        expect(text).not.toContain(encoded);
        expect(json).not.toContain(encoded);
      }
    }
  });

  it('is turned on and off by ?debug, which leaves the address', () => {
    window.history.replaceState(null, '', '/settings?debug&x=2');
    initDebugFromUrl();
    expect(debugOn()).toBe(true);
    expect(window.location.search).toBe('?x=2');
    window.history.replaceState(null, '', '/settings?debug=0');
    initDebugFromUrl();
    expect(debugOn()).toBe(false);
    expect(window.location.search).toBe('');
  });
});
