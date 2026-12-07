// The rule for RPC endpoints the person may set: HTTPS only, with no user
// name or password in the URL (fetch refuses those, and they would be kept
// on the device). A development build also takes plain HTTP on localhost,
// for a local network.

export type RpcUrlCheck = { ok: true; url: URL } | { ok: false; reason: 'not-a-url' | 'not-https' | 'credentials' };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

export function checkRpcUrl(text: string, options: { allowLocalHttp: boolean }): RpcUrlCheck {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return { ok: false, reason: 'not-a-url' };
  }
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'credentials' };
  if (url.protocol === 'https:') return { ok: true, url };
  if (options.allowLocalHttp && url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)) return { ok: true, url };
  return { ok: false, reason: 'not-https' };
}
