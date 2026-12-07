import { useEffect, useRef, useState, type FormEvent } from 'react';
import { BackLink, Bed, Dive, NetworkProblem, Screen, Title } from '../../design/components';
import { useMessages } from '../../i18n';
import { useWalletService, useWalletState } from '../../wallet/context';
import type { NetworkSettings } from '../../wallet/types';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useNetworkId } from '../../app/network';
import { isNetworkUnavailable } from '../../wallet/errors';
import { useDevState } from '../../app/devState';

type Message = { kind: 'hint' | 'error' | 'ok'; text: string };

// Development only; empty (and dropped) in a production build.
const DEMO: Record<string, string> = import.meta.env.DEV ? {
  'custom-ok': 'https://stellar-rpc.example.org',
  'custom-bad': 'http://stellar-rpc.example.org',
  // An endpoint of the other public network than this build's.
  'custom-other': import.meta.env.VITE_NETWORK === 'testnet' ? 'https://mainnet-rpc.example.org' : 'https://testnet-rpc.example.org',
  'custom-down': 'https://rpc.example.invalid',
} : {};

/** The RPC endpoint: the default, or the person's own endpoint on this build's network. */
export function Network() {
  const m = useMessages();
  const { session } = useWalletState();
  const service = useWalletService();
  const networkName = m.common.networks[useNetworkId()];
  const [settings, setSettings] = useState<NetworkSettings | null>(null);
  const [mode, setMode] = useState<'default' | 'custom'>('default');
  const [url, setUrl] = useState('');
  const [message, setMessage] = useState<Message>({ kind: 'hint', text: m.network.hint(networkName) });
  const [saved, setSaved] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);
  const dev = useDevState();
  usePage(m.network.title);

  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    service.getNetwork().then((n) => {
      setUnavailable(false);
      setSettings(n);
      setMode(n.current.mode);
      if (n.current.mode === 'custom') setUrl(n.current.url);
      // Development: ?state=custom-ok|custom-bad|custom-other|custom-down.
      const demo = dev ? DEMO[dev] : undefined;
      if (demo) {
        setMode('custom');
        setUrl(demo);
        void check('custom', demo);
      }
    }, (error: unknown) => {
      if (!isNetworkUnavailable(error)) throw error;
      setUnavailable(true);
    });
  }, [service, dev, attempt]); // check is recreated each render; running it once per load is intended

  const [saving, setSaving] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await check(mode, url);
    } finally {
      setSaving(false);
    }
  }

  async function check(mode: 'default' | 'custom', url: string) {
    if (mode === 'default') {
      await service.saveNetwork({ mode: 'default' });
      setSaved(true);
      setTimeout(() => setSaved(false), 1400);
      return;
    }
    setMessage({ kind: 'hint', text: m.network.checking });
    const result = await service.saveNetwork({ mode: 'custom', url });
    if (result.ok) return setMessage({ kind: 'ok', text: m.network.connected(networkName) });
    const text = { 'not-https': m.network.notHttps, 'other-network': m.network.otherNetwork(networkName), 'no-answer': m.network.noAnswer }[result.reason];
    setMessage({ kind: 'error', text });
  }

  return (
    <Screen group="settings">
      <Dive>
        {session ? <BackLink to={PATHS.settings} label={m.common.settings} /> : <BackLink to={PATHS.welcome} />}
      </Dive>
      <Bed>
        <section>
          <Title>
            <span id="network-title">{m.network.title}</span>
          </Title>
          <p className="lead">{m.network.lead}</p>

          {unavailable && <NetworkProblem onRetry={() => setAttempt((n) => n + 1)} />}

          {!unavailable && (
          <form className="section network-form" noValidate aria-labelledby="network-title" onSubmit={(e) => void save(e)}>
            <fieldset className="radios">
              <legend className="sr">{m.network.legend}</legend>
              <label className="radio">
                <span className="what">
                  {m.network.default}
                  <span>{settings?.defaultUrl}</span>
                </span>
                <input
                  type="radio"
                  name="rpc"
                  value="default"
                  checked={mode === 'default'}
                  onChange={() => {
                    setMode('default');
                    setMessage({ kind: 'hint', text: m.network.hint(networkName) });
                  }}
                />
              </label>
              <label className="radio">
                <span className="what">{m.network.custom}</span>
                <input
                  type="radio"
                  name="rpc"
                  value="custom"
                  checked={mode === 'custom'}
                  onChange={() => {
                    setMode('custom');
                    requestAnimationFrame(() => urlRef.current?.focus());
                  }}
                />
              </label>
              {mode === 'custom' && (
                <div className="custom-url" id="custom">
                  <div className="field">
                    <label htmlFor="url">{m.network.urlLabel}</label>
                    <input
                      ref={urlRef}
                      className="input"
                      id="url"
                      type="url"
                      inputMode="url"
                      placeholder="https://"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      aria-describedby="url-msg"
                      aria-invalid={message.kind === 'error' || undefined}
                      value={url}
                      onChange={(e) => {
                        setUrl(e.target.value);
                        setMessage({ kind: 'hint', text: m.network.hint(networkName) });
                      }}
                    />
                    <p className={message.kind} id="url-msg" role="status">
                      {message.text}
                    </p>
                  </div>
                </div>
              )}
            </fieldset>
            <div className="stack">
              <button className="btn" type="submit" aria-busy={saving || undefined} disabled={saving}>
                {saved ? m.network.saved : m.network.save}
              </button>
            </div>
          </form>
          )}
        </section>
      </Bed>
    </Screen>
  );
}
