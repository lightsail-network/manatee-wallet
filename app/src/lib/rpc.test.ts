import { describe, expect, it } from 'vitest';
import { checkRpcUrl } from './rpc';

describe('checkRpcUrl', () => {
  it('takes HTTPS endpoints only', () => {
    expect(checkRpcUrl('https://rpc.lightsail.network', { allowLocalHttp: false }).ok).toBe(true);
    expect(checkRpcUrl('http://rpc.example.org', { allowLocalHttp: false })).toEqual({ ok: false, reason: 'not-https' });
    expect(checkRpcUrl('http://localhost:8000/rpc', { allowLocalHttp: false })).toEqual({ ok: false, reason: 'not-https' });
    expect(checkRpcUrl('rpc.example.org', { allowLocalHttp: false })).toEqual({ ok: false, reason: 'not-a-url' });
  });

  it('never takes a user name or password in the URL', () => {
    expect(checkRpcUrl('https://user:secret@rpc.example.org', { allowLocalHttp: false })).toEqual({ ok: false, reason: 'credentials' });
    expect(checkRpcUrl('https://user@rpc.example.org', { allowLocalHttp: false })).toEqual({ ok: false, reason: 'credentials' });
    expect(checkRpcUrl('http://u:p@localhost:8000', { allowLocalHttp: true })).toEqual({ ok: false, reason: 'credentials' });
  });

  it('takes plain HTTP on localhost in development builds', () => {
    expect(checkRpcUrl('http://localhost:8000/rpc', { allowLocalHttp: true }).ok).toBe(true);
    expect(checkRpcUrl('http://127.0.0.1:8000', { allowLocalHttp: true }).ok).toBe(true);
    expect(checkRpcUrl('http://rpc.example.org', { allowLocalHttp: true })).toEqual({ ok: false, reason: 'not-https' });
  });
});
