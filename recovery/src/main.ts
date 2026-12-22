/**
 * The recovery tool's page: the wallet's own screens, reached with the 24
 * words. Nothing is stored in the browser; the words and the keys derived
 * from them are cleared when the person leaves.
 */
import {
  type ClassicAsset,
  type FeePayer,
  type ListedAsset,
  type Outcome,
  type TxRecord,
  ArchivedEntriesError,
  AuthorizationMismatchError,
  ContractCallError,
  FeeTooHighError,
  NetworkError,
  RpcError,
  SharedCodeArchivedError,
  canReceiveAsset,
  checkSend,
  feeRules,
  findWalletByRecoveryCode,
  readStellarAsset,
  readTokenBalance,
  simulateRead,
  submitRecord,
  supportsMlDsaPasskeys,
} from '@manatee/chain';
import {
  type ClassifiedRule,
  type NewPasskey,
  type PairingCode,
  PAIRING,
  checkRecoveryCode,
  classifyDestination,
  decodeContractAddress,
  expectStringBytes,
  expectU32,
  makePairingCode,
  verifyAddRequest,
} from '@manatee/core';
import {
  MAX_DECIMALS,
  amountDigits,
  explorerLink,
  formatAmount,
  isKnownWord,
  nextPasskeyName,
  parseAmount,
  plainAmount,
  shorten,
  showAmount,
  showBalance,
  spreadWords,
  tokenName,
} from './logic.ts';
import { type NetworkChoice, type NetworkSettings, DEFAULT_RPC_URL, isAllowedRpcUrl, knownSettings, missingContracts, settingsFromNetworkFile, toChainConfig } from './networks.ts';
import {
  type Payment,
  type RelayItem,
  type Session,
  type Task,
  type WalletInfo,
  NothingToMoveError,
  addPasskeyTask,
  forgetKeys,
  intoWalletTask,
  loadWallet,
  moveTask,
  payment,
  relayPayer,
  relaySignersTask,
  removePasskeyTask,
} from './tasks.ts';
import { type Lang, LANGS, T, TEXT, defaultLang, lang, setLang } from './text.ts';
import {
  type Child,
  type Screen,
  address,
  assetName,
  bed,
  btn,
  bubbles,
  chevronDown,
  coin,
  copyButton,
  deviceMark,
  diveBack,
  downloadMark,
  pageMark,
  errorLine,
  h,
  home,
  kv,
  lead,
  manatee,
  qr,
  right,
  shoreBack,
  shoreBrand,
  stack,
  tick,
  title,
  unverified,
  waiting,
  water,
} from './ui.ts';

// ------------------------------------------------------------------ state (memory only)

let choice: NetworkChoice = 'mainnet';
/** A loaded network file (choice 'custom'). */
let fileSettings: NetworkSettings | null = null;
/** An RPC URL the person typed; otherwise the network's default. */
let typedRpc: string | null = null;
let rpcOpen = false;
/** The words in their boxes, until the wallet is found or the person leaves. */
let typed: string[] = Array.from({ length: 24 }, () => '');
let settings: NetworkSettings | null = null;
let session: Session | null = null;
let info: WalletInfo | null = null;
let pairing: { code: PairingCode; madeAt: number; used: boolean } | null = null;

const XLM_DECIMALS = 7;
const XLM_COIN = { code: 'XLM', icon: 'XLM.png' } as const;
/** About what one transaction costs on the network in use. */
const fee = () => showAmount((settings as NetworkSettings).feeEstimate, XLM_DECIMALS);

const page = document.getElementById('page') as HTMLElement;

/** Switches the page's language: its text, `<html lang>` and the title. Nothing is stored. */
function applyLang(next: Lang): void {
  setLang(next);
  document.documentElement.lang = T.locale;
  document.title = T.pageTitle;
}

/** Counts what was drawn: work that finishes after the person moved on draws nothing. */
let view = 0;

function render(screen: Screen, options: { focus?: boolean } = {}): void {
  view += 1;
  page.className = screen.group;
  page.replaceChildren(screen.root);
  if (options.focus === false) return;
  window.scrollTo(0, 0);
  const heading = page.querySelector('h1');
  heading?.setAttribute('tabindex', '-1');
  heading?.focus({ preventScroll: true });
}

/** The network's name beside the tool's, when it is not Mainnet. */
function networkLabel(): string | null {
  return choice === 'mainnet' ? null : choice === 'testnet' ? T.testnet : T.otherNetwork;
}

const s = () => session as Session;
const wallet = () => info as WalletInfo;

/** What to tell the person about an error. */
function explain(e: unknown): string {
  if (e instanceof NetworkError || e instanceof RpcError) return T.unreachable;
  if (e instanceof NothingToMoveError) return T.nothingToMove;
  if (e instanceof AuthorizationMismatchError) return T.untrustedRpc;
  if (e instanceof ArchivedEntriesError) return T.oldRpc;
  if (e instanceof SharedCodeArchivedError) return T.codeArchived;
  if (e instanceof FeeTooHighError) return T.feeHighLead(showAmount(e.fee, XLM_DECIMALS));
  return e instanceof Error ? e.message : String(e);
}

/**
 * Runs `work` behind a waiting line in `frame`. On failure it shows the
 * reason with a retry, which runs `work` again and, once it succeeds,
 * resolves the same promise, so the caller goes on from where it was.
 */
function busy<R>(frame: (body: Child[]) => Screen, text: string, work: () => Promise<R>, back: () => void): Promise<R | undefined> {
  return new Promise((resolve) => {
    const attempt = async () => {
      render(frame([waiting(text)]));
      const mine = view;
      try {
        const result = await work();
        if (mine === view) resolve(result);
      } catch (e) {
        if (mine !== view) return;
        render(frame([errorLine(explain(e)), stack(btn(T.retry, () => void attempt()), btn(T.back, back, 'btn quiet'))]));
      }
    };
    void attempt();
  });
}

// ------------------------------------------------------------------ 0. the intro

/** The Terms of Use, on the wallet's website: only a link, the tool fetches nothing for it. */
const TERMS_URL = 'https://manateewallet.com/terms';

function screenIntro(options: { focus?: boolean } = {}): void {
  // Served from a site there is an address to check; opened from a file there is not.
  const served = location.protocol === 'https:' || location.protocol === 'http:';
  const can = ([what, rest]: readonly [string, string]) => h('li', { class: 'done' }, h('span', {}, h('b', {}, what), rest));
  const download = h('a', { class: 'download', href: location.href.split('#')[0] ?? '', download: 'manatee-recovery.html' }, downloadMark(), h('span', {}, h('b', {}, T.downloadTitle), T.downloadLine));
  render(
    water(
      shoreBrand(null, languageButton(() => screenIntro({ focus: false }))),
      [
        h(
          'section',
          { class: 'two intro' },
          h('div', { class: 'aside' }, manatee()),
          title(T.introTitle),
          lead(T.introLead),
          h('ul', { class: 'checklist can' }, can(T.canMove), can(T.canAdd)),
          served
            ? h('div', { class: 'notice warn domain' }, h('b', {}, T.checkTitle), h('span', { class: 'host' }, T.host), T.checkLine)
            : h('div', { class: 'notice warn domain' }, h('b', {}, T.fileTitle), T.fileLine),
          stack(btn(T.haveCard, () => screenWords())),
          h(
            'div',
            { class: 'tool-foot' },
            h('p', { class: 'keep' }, deviceMark(), h('span', {}, h('b', {}, T.keepTitle), T.keepLine)),
            served ? download : null,
            h('a', { class: 'terms', href: TERMS_URL, target: '_blank', rel: 'noopener noreferrer' }, pageMark(), h('b', {}, T.termsOfUse)),
          ),
        ),
      ],
      { wide: true },
    ),
    options,
  );
}

/** The intro's way to the language list: the current language's name, as a link. */
function languageButton(redraw: () => void): HTMLElement {
  const b = h('button', { class: 'leave', type: 'button', 'aria-haspopup': 'dialog', lang: T.locale }, T.languageName);
  b.addEventListener('click', () => languageSheet(redraw));
  return b;
}

/** Closes the language list, if it is open. */
let closeSheet: (() => void) | null = null;

/**
 * The language list, as the wallet's language sheet: each language in its
 * own words. Choosing one switches, redraws the screen behind (whatever was
 * typed stays, it lives outside the screen) and closes the list. The page
 * behind is inert while it is open; Escape and a tap outside close it.
 */
function languageSheet(redraw: () => void): void {
  closeSheet?.();
  const heading = h('h2', { id: 'language-title', tabindex: '-1' }, T.language);
  const legend = h('legend', { class: 'sr' }, T.language);
  const radios = LANGS.map((code) => {
    const input = h('input', { type: 'radio', name: 'lang', value: code });
    input.checked = code === lang;
    input.addEventListener('change', () => {
      applyLang(code);
      heading.textContent = legend.textContent = T.language;
      redraw();
      setTimeout(() => closeSheet === close && close(), 180);
    });
    return h('label', { class: 'radio' }, h('span', { class: 'what', lang: TEXT[code].locale }, TEXT[code].languageName), input);
  });
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'language-title' }, heading, h('fieldset', { class: 'radios' }, legend, ...radios));
  const backdrop = h('div', { class: 'sheet-backdrop open' }, sheet);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  const holder = h('div', { class: 'ui-settings' }, backdrop);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    close();
  };
  function close(): void {
    closeSheet = null;
    document.removeEventListener('keydown', onKey);
    holder.remove();
    page.inert = false;
    // Back to what opened it (drawn again after a switch).
    page.querySelector<HTMLElement>('[aria-haspopup="dialog"]')?.focus({ preventScroll: true });
  }
  closeSheet = close;
  document.addEventListener('keydown', onKey);
  page.inert = true;
  document.body.append(holder);
  heading.focus();
}

// ------------------------------------------------------------------ 1. the words

function rpcUrl(): string {
  if (typedRpc !== null) return typedRpc;
  if (choice === 'custom') return fileSettings?.rpcUrl ?? '';
  return DEFAULT_RPC_URL[choice];
}

function chosenSettings(): NetworkSettings | null {
  if (choice === 'custom') return fileSettings === null ? null : { ...fileSettings, rpcUrl: rpcUrl() };
  return knownSettings(choice, rpcUrl());
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function screenWords(message = '', options: { focus?: boolean } = {}): void {
  const bad = new Set<number>();
  const err = errorLine(message);
  const go = btn(T.continue, () => void submit());
  const boxes: HTMLLIElement[] = [];
  const inputs: HTMLInputElement[] = [];

  const showBad = () => {
    boxes.forEach((li, i) => li.classList.toggle('bad', bad.has(i)));
    go.disabled = bad.size > 0;
    err.textContent = bad.size > 0 ? T.unknownWords([...bad].sort((a, b) => a - b).map((i) => i + 1)) : err.dataset['other'] ?? '';
  };
  const check = (i: number) => {
    if (isKnownWord(typed[i] ?? '')) bad.delete(i);
    else bad.add(i);
  };
  /** Words spread over the boxes from a paste, or a space typed into one. */
  const spread = (text: string, box: number): boolean => {
    const s = spreadWords(text, box);
    if (s === null) return false;
    s.words.forEach((w, k) => {
      const i = s.from + k;
      typed[i] = w;
      (inputs[i] as HTMLInputElement).value = w;
      check(i);
    });
    showBad();
    (inputs[Math.min(s.from + s.words.length, 23)] as HTMLInputElement).focus();
    return true;
  };

  for (let i = 0; i < 24; i += 1) {
    const input = h('input', {
      'aria-label': T.word(i + 1),
      autocomplete: 'off',
      autocapitalize: 'none',
      autocorrect: 'off',
      spellcheck: 'false',
      'data-secret': '',
    });
    input.value = typed[i] ?? '';
    input.addEventListener('paste', (e) => {
      const text = e.clipboardData?.getData('text') ?? '';
      if (spread(text, i)) e.preventDefault();
    });
    input.addEventListener('input', () => {
      if (/\s/.test(input.value.trim()) && spread(input.value, i)) return;
      const word = input.value.trim();
      typed[i] = word;
      if (bad.has(i) && isKnownWord(word)) {
        bad.delete(i);
        showBad();
      }
    });
    input.addEventListener('change', () => {
      check(i);
      showBad();
    });
    inputs.push(input);
    boxes.push(h('li', {}, input));
  }
  for (let i = 0; i < 24; i += 1) if ((typed[i] ?? '') !== '') check(i);

  const pick = (c: NetworkChoice) => {
    // A default RPC follows the network; one the person typed stays.
    if (typedRpc === DEFAULT_RPC_URL.mainnet || typedRpc === DEFAULT_RPC_URL.testnet) typedRpc = null;
    choice = c;
    screenWords('', { focus: false });
  };
  const seg = h(
    'div',
    { class: 'seg', role: 'radiogroup', 'aria-label': T.network },
    ...(['mainnet', 'testnet'] as const).map((c) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(choice === c), onclick: () => pick(c) }, c === 'mainnet' ? T.mainnet : T.testnet)),
  );

  const rpc = h('input', { class: 'input', id: 'rpc-url', type: 'url', inputmode: 'url', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'https://' });
  rpc.value = rpcUrl();
  rpc.addEventListener('input', () => {
    const v = rpc.value.trim();
    typedRpc = v === '' ? null : v;
  });
  const file = h('input', { type: 'file', accept: '.json,application/json', id: 'network-file', hidden: true });
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    if (!f) return;
    void f.text().then((text) => {
      try {
        fileSettings = settingsFromNetworkFile(text);
        choice = 'custom';
        typedRpc = null;
        screenWords('', { focus: false });
      } catch {
        err.dataset['other'] = T.badFile;
        showBad();
      }
    });
  });
  const more = h(
    'button',
    { class: 'more-row', type: 'button', 'aria-expanded': String(rpcOpen), onclick: () => ((rpcOpen = !rpcOpen), screenWords('', { focus: false })) },
    T.rpcServer,
    h('span', {}, rpcOpen ? '' : hostOf(rpcUrl()), chevronDown()),
  );
  const panel = rpcOpen
    ? [
        h('div', { class: 'field' }, h('label', { for: 'rpc-url' }, T.rpcUrl), rpc),
        h(
          'p',
          { class: 'hint network-file' },
          choice === 'custom' ? `${T.networkFileLoaded} ` : '',
          T.networkFile[0],
          h('button', { type: 'button', onclick: () => file.click() }, T.networkFile[1]),
          T.networkFile[2],
        ),
        file,
      ]
    : [file];

  const submit = async () => {
    err.dataset['other'] = '';
    const code = checkRecoveryCode(typed.join(' '));
    if (!code.valid) {
      if (code.problems.includes('unknown-words')) {
        for (const w of code.unknownWords) bad.add(w.position - 1);
        return showBad();
      }
      err.dataset['other'] = code.problems.includes('word-count') ? T.wordsCount : T.wordsChecksum;
      return showBad();
    }
    const chosen = chosenSettings();
    const fail = (text: string) => {
      err.dataset['other'] = text;
      showBad();
    };
    if (chosen === null || missingContracts(chosen).length > 0) return fail(T.notAvailable);
    if (!isAllowedRpcUrl(chosen.rpcUrl)) {
      rpcOpen = true;
      return screenWords(T.badRpcUrl, { focus: false });
    }
    await find(chosen, code.normalised);
  };

  render(
    water(
      shoreBack(networkLabel(), T.back, screenIntro),
      [
        title(T.wordsTitle),
        lead(T.wordsLead),
        h('div', { class: 'field net' }, seg),
        h('ol', { class: 'word-boxes' }, ...boxes),
        err,
        stack(go),
        more,
        ...panel,
      ],
    ),
    options,
  );
  err.dataset['other'] = message;
  showBad();
}

const lookingFrame = (body: Child[]) => water(shoreBack(networkLabel(), T.back, () => screenWords()), [title(T.wordsTitle), ...body]);

/** Checks the RPC is on the chosen network, then looks the wallet up (from the index, or at the address given). */
async function find(chosen: NetworkSettings, words: string, at?: string): Promise<void> {
  const cfg = toChainConfig(chosen);
  const result = await busy(
    lookingFrame,
    T.looking,
    async () => {
      const net = await cfg.rpc.getNetwork();
      if (net.passphrase !== chosen.passphrase) return 'other-network' as const;
      return findWalletByRecoveryCode(cfg, words, at);
    },
    () => screenWords(),
  );
  if (result === undefined) return;
  if (result === 'other-network') {
    rpcOpen = true;
    return screenWords(T.rpcOtherNetwork);
  }
  if (result.state === 'found') {
    settings = chosen;
    session = { cfg, found: result, assets: chosen.assets };
    typed = typed.map(() => '');
    return openWallet();
  }
  forgetKeys(result);
  if (result.state === 'not-registered') return screenAddress(chosen, words);
  const message = { 'no-account': T.noAccount, revoked: T.revoked, unsupported: T.unsupported }[result.state];
  render(lookingFrame([h('p', { class: 'notice warn', role: 'alert' }, message), stack(btn(T.startAgain, clearAll, 'btn quiet'))]));
}

function screenAddress(chosen: NetworkSettings, words: string): void {
  const a = h('textarea', { class: 'input', id: 'wallet-address', rows: 3, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'C…' });
  const err = errorLine();
  const go = () => {
    const v = a.value.replace(/\s+/g, '').toUpperCase();
    try {
      decodeContractAddress(v);
    } catch {
      err.textContent = T.badWalletAddress;
      return;
    }
    void find(chosen, words, v);
  };
  render(
    water(shoreBack(networkLabel(), T.back, () => screenWords()), [
      title(T.addressTitle),
      lead(T.addressLead),
      h('div', { class: 'field' }, h('label', { for: 'wallet-address' }, T.walletAddress), a),
      err,
      stack(btn(T.continue, go)),
    ]),
  );
}

// ------------------------------------------------------------------ 2. the wallet: home

async function openWallet(): Promise<void> {
  const loaded = await busy(
    (body) => water(shoreBrand(networkLabel()), [title(T.wordsTitle), ...body]),
    T.looking,
    () => loadWallet(s()),
    clearAll,
  );
  if (loaded === undefined) return;
  info = loaded;
  screenWallet();
}

/** The Relay account's signers need changing: added keys (a passkey cannot pay fees yet) or only removed ones. */
const relayUpdateLine = (i: WalletInfo) => ((i.relay.change?.add?.length ?? 0) > 0 || i.relay.change?.masterWeight !== undefined ? T.updateRelayAdd : T.updateRelayRemove);

function screenWallet(): void {
  const i = wallet();
  const text = showBalance(i.balance, XLM_DECIMALS);
  const amount = h('p', { class: 'amount' }, text, h('small', {}, 'XLM'));
  amount.style.setProperty('--digits', String(amountDigits(text)));
  const listed = i.holdings.filter((x) => x.asset !== null);
  render(
    home(
      shoreBrand(networkLabel(), h('button', { class: 'leave', type: 'button', onclick: clearAll }, T.leave)),
      [
        manatee('float'),
        h(
          'div',
          { class: 'balance' },
          h('h1', { class: 'vh' }, T.balance),
          amount,
          h('p', { class: 'addr-copy' }, h('span', { class: 'vh' }, T.walletAddress), h('code', {}, shorten(s().found.account)), copyButton(s().found.account, T.copyAddress)),
        ),
        h('div', { class: 'actions' }, btn(T.moveAssets, () => screenMove(newMove())), btn(T.addPasskey, () => screenAdd('wallet'), 'btn quiet')),
        i.relay.change !== null
          ? h('div', { class: 'notice relay-first' }, h('b', {}, T.updateRelay), relayUpdateLine(i), h('br'), btn(T.update, () => screenRelayUpdate(screenWallet), 'btn small'))
          : null,
        // Everything in the Relay account, in one notice with one way into the wallet.
        i.relay.items.length > 0
          ? h(
              'div',
              { class: 'notice relay-first' },
              h('b', {}, T.inRelay(i.relay.items.map((item) => `${showAmount(item.amount, XLM_DECIMALS)} ${item.code}`))),
              btn(T.moveIntoWallet, () => confirmInto(i.relay.items, screenWallet), 'btn small'),
            )
          : null,
        listed.length > 0 ? holdings(listed.map((x) => ({ code: x.code, domain: x.asset?.domain ?? '', icon: x.asset?.icon ?? null, amount: x.amount, open: () => screenMove(newMove(x.token)) }))) : null,
        i.wallet.knownCode ? null : h('p', { class: 'notice warn' }, T.unknownCode),
      ],
      [h('a', { class: 'more only', href: '#', onclick: (e: Event) => (e.preventDefault(), screenSettings()) }, T.passkeysAndSettings, right())],
    ),
  );
}

/** The other assets held, as the wallet's home lists them: three rows, the rest folded behind a toggle. */
function holdings(rows: readonly { code: string; domain: string; icon: string | null; amount: bigint; open: () => void }[]): HTMLElement {
  const row = (r: (typeof rows)[number]) =>
    h('li', {}, h('a', { class: 'holding', href: '#', onclick: (e: Event) => (e.preventDefault(), r.open()) }, coin(r), assetName(r.code, r.domain), h('span', { class: 'bal' }, showAmount(r.amount, XLM_DECIMALS))));
  const shown = rows.slice(0, 3);
  const folded = rows.slice(3);
  const card = h('section', { class: 'holdings-card' }, h('h2', { class: 'vh' }, T.otherAssets), h('ul', { class: 'holdings' }, ...shown.map(row)));
  if (folded.length === 0) return card;
  const fold = h('div', { class: 'fold', id: 'assets-more' }, h('div', {}, h('ul', { class: 'holdings' }, ...folded.map(row))));
  fold.inert = true;
  const label = h('span', { class: 'label' }, T.more(folded.length));
  const down = chevronDown();
  down.setAttribute('class', 'down');
  const toggle = h('button', { class: 'fold-toggle', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'assets-more' }, h('span', { class: 'peek', 'aria-hidden': 'true' }, ...folded.slice(0, 3).map((r) => coin(r))), label, down);
  toggle.addEventListener('click', () => {
    const open = !fold.classList.contains('open');
    fold.classList.toggle('open', open);
    fold.inert = !open;
    toggle.setAttribute('aria-expanded', String(open));
    label.textContent = open ? T.showLess : T.more(folded.length);
  });
  card.append(fold, toggle);
  return card;
}

// ------------------------------------------------------------------ 3. settings

/** The algorithm under a passkey's name, and whether it is post-quantum, as the wallet's settings say. */
function passkeyKind(r: ClassifiedRule): { alg: string; strong: boolean } {
  if (r.kind === 'ml-dsa-passkey') return { alg: r.passkey.algorithm, strong: true };
  if (r.kind === 'p256-hardened') return { alg: 'P-256 + ML-DSA-87', strong: true };
  return { alg: 'P-256', strong: false };
}

function screenSettings(options: { focus?: boolean } = {}): void {
  const i = wallet();
  const cards = i.wallet.view.passkeys.map((p) => {
    const { alg, strong } = passkeyKind(p);
    return h(
      'div',
      { class: 'card' },
      h('div', { class: 'head' }, h('p', {}, h('span', { class: 'name' }, p.rule.name), h('span', { class: 'alg' }, alg)), h('span', { class: strong ? 'tag strong' : 'tag' }, strong ? T.postQuantum : T.standard)),
      h('div', { class: 'acts' }, btn(T.remove, () => screenRemove(p.rule.id, p.rule.name, alg), 'link')),
    );
  });
  const row = (label: string, go: () => void) => h('a', { class: 'more first', href: '#', onclick: (e: Event) => (e.preventDefault(), go()) }, label, right());
  render(
    bed(
      diveBack(networkLabel(), T.wallet, screenWallet),
      [
        title(T.settings),
        h(
          'div',
          { class: 'split' },
          h('div', { class: 'col-keys' }, h('section', { class: 'section' }, h('h2', {}, T.passkeys), ...cards, stack(btn(T.addPasskey, () => screenAdd('settings'), 'btn ghost')))),
          h(
            'div',
            { class: 'col-more' },
            h('section', { class: 'section' }, h('h2', {}, T.wallet), row(T.relayAccount, screenRelay)),
            h(
              'section',
              { class: 'section' },
              h('h2', {}, T.general),
              row(T.rpcServer, screenRpc),
              h('button', { class: 'more', type: 'button', 'aria-haspopup': 'dialog', onclick: () => languageSheet(() => screenSettings({ focus: false })) }, T.language, right()),
            ),
          ),
        ),
      ],
      { wide: true },
    ),
    options,
  );
}

const relayCoin = (item: RelayItem) => (item.asset === null ? XLM_COIN : item.asset);

function screenRelay(): void {
  const r = wallet().relay;
  render(
    bed(diveBack(networkLabel(), T.settings, screenSettings), [
      title(T.relayAccount),
      lead(T.relayLead),
      h('section', { class: 'section' }, h('h2', {}, T.feeBalance), h('p', { class: 'fee-bal' }, `${showBalance(r.feeBalance, XLM_DECIMALS)} XLM`)),
      r.items.length > 0
        ? h(
            'section',
            { class: 'section' },
            h('h2', {}, T.inIt),
            h(
              'ul',
              { class: 'holdings in-relay' },
              ...r.items.map((item) =>
                h('li', {}, h('span', { class: 'holding' }, coin(relayCoin(item)), assetName(item.code, item.asset?.domain ?? 'Stellar'), h('span', { class: 'bal' }, showAmount(item.amount, XLM_DECIMALS)))),
              ),
            ),
            stack(btn(T.moveIntoWallet, () => confirmInto(r.items, screenRelay), 'btn quiet')),
          )
        : null,
      r.change !== null ? h('div', { class: 'notice' }, h('b', {}, T.updateRelay), relayUpdateLine(wallet())) : null,
      r.change !== null ? stack(btn(T.update, () => screenRelayUpdate(screenRelay), 'btn quiet')) : null,
      r.account !== null && !r.signs ? h('p', { class: 'notice warn' }, T.relayUnreachable) : null,
      h('section', { class: 'section' }, h('h2', {}, T.address), address(r.address)),
    ]),
  );
}

function screenRpc(): void {
  const rpc = h('input', { class: 'input', id: 'rpc-url', type: 'url', inputmode: 'url', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
  rpc.value = settings?.rpcUrl ?? '';
  const err = errorLine();
  const save = btn(
    T.save,
    () =>
      void (async () => {
        const url = rpc.value.trim();
        const current = settings as NetworkSettings;
        if (!isAllowedRpcUrl(url)) return void (err.textContent = T.badRpcUrl);
        const next = { ...current, rpcUrl: url };
        const cfg = toChainConfig(next);
        save.disabled = true;
        try {
          const net = await cfg.rpc.getNetwork();
          if (net.passphrase !== current.passphrase) return void (err.textContent = T.rpcOtherNetwork);
        } catch (e) {
          return void (err.textContent = explain(e));
        } finally {
          save.disabled = false;
        }
        settings = next;
        typedRpc = url === DEFAULT_RPC_URL.mainnet || url === DEFAULT_RPC_URL.testnet ? null : url;
        s().cfg = cfg;
        screenSettings();
      })(),
    'btn quiet',
  );
  render(bed(diveBack(networkLabel(), T.settings, screenSettings), [title(T.rpcServer), h('div', { class: 'field' }, h('label', { for: 'rpc-url' }, T.rpcUrl), rpc), err, stack(save)]));
}

function screenRemove(ruleId: number, name: string, alg: string): void {
  render(
    bed(diveBack(networkLabel(), T.settings, screenSettings), [
      title(T.removeTitle(name)),
      lead(T.removeLead),
      stack(
        btn(
          T.remove,
          () =>
            screenConfirm({
              heading: T.youAreRemoving,
              going: () => [going(name, alg, 'next')],
              relayOnly: false,
              back: () => screenRemove(ruleId, name, alg),
              task: (viaRelay) => removePasskeyTask(s(), { ruleId, label: T.steps.remove(name), relay: viaRelay ? T.steps.relay : null }),
            }),
          'btn quiet',
        ),
        btn(T.keepIt, screenSettings, 'btn ghost'),
      ),
    ]),
  );
}

function screenRelayUpdate(back: () => void): void {
  const job: Job = {
    heading: T.youAreUpdating,
    going: () => [going(T.relayAccount, '', 'next')],
    relayOnly: true,
    back: () => screenRelayUpdate(back),
    task: () => relaySignersTask(s(), T.steps.relay),
  };
  render(bed(diveBack(networkLabel(), T.back, back), [title(T.updateRelay), lead(T.updateLead), stack(btn(T.review, () => screenConfirm(job), 'btn quiet'))]));
}

/** What is in the Relay account, into the wallet, after the person confirms: never on its own. */
function confirmInto(items: readonly RelayItem[], back: () => void): void {
  screenConfirm({
    heading: T.youAreMoving,
    // The first large; the rest a size down.
    going: () => items.map((item, k) => going(showAmount(item.amount, XLM_DECIMALS), item.code, k > 0 ? 'next' : undefined)),
    after: () => [h('section', { class: 'to' }, h('h2', {}, T.from), h('p', { class: 'lead from' }, T.intoWallet))],
    // One transaction each.
    fee: items.length > 1 ? T.aboutEach(fee()) : T.about(fee()),
    relayOnly: true,
    back,
    task: () => intoWalletTask(s(), items.map((item) => ({ ...item, label: T.steps.into(showAmount(item.amount, XLM_DECIMALS), item.code) }))),
  });
}

// ------------------------------------------------------------------ adding a passkey

function screenAdd(from: 'wallet' | 'settings', keep = false): void {
  const back = from === 'wallet' ? screenWallet : screenSettings;
  const current = settings as NetworkSettings;
  if (current.rpId === null || current.origin === null) {
    return render(bed(diveBack(networkLabel(), from === 'wallet' ? T.wallet : T.settings, back), [title(T.addPasskey), h('p', { class: 'notice warn', role: 'alert' }, T.noSite)]));
  }
  if (!keep || pairing === null) {
    pairing = { code: makePairingCode({ networkPassphrase: s().cfg.networkPassphrase, contractId: decodeContractAddress(s().found.account) }), madeAt: Date.now(), used: false };
  }
  const code = pairing.code.text;
  render(
    bed(
      diveBack(networkLabel(), from === 'wallet' ? T.wallet : T.settings, back),
      [
        h(
          'section',
          { class: 'two' },
          h('p', { class: 'steps' }, T.step(1)),
          title(T.addTitle),
          lead(T.addLead),
          h('div', { class: 'qr-block aside' }, qr(code), copyButton(code, T.copyPairing)),
          stack(btn(T.next, () => screenAddRequest(from), 'btn quiet')),
        ),
      ],
      { wide: true },
    ),
  );
}

function screenAddRequest(from: 'wallet' | 'settings'): void {
  const p = pairing as NonNullable<typeof pairing>;
  const current = settings as NetworkSettings;
  const request = h('textarea', { class: 'input', id: 'add-request', rows: 4, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'MANATEE-ADD-…' });
  const err = errorLine();
  const go = () => {
    if (p.used || Date.now() - p.madeAt > PAIRING.lifetimeMs) return void (err.textContent = T.usedPairing);
    const check = verifyAddRequest({ request: request.value.trim(), pairing: p.code, origin: current.origin ?? '', rpId: current.rpId ?? '' });
    if (!check.ok) return void (err.textContent = T.badRequest);
    if (check.passkey.publicKey.algorithm !== 'P-256' && !supportsMlDsaPasskeys(s().cfg)) return void (err.textContent = T.noMlDsa);
    const passkey: NewPasskey = check.passkey;
    const name = nextPasskeyName(wallet().wallet.view.passkeys.map((x) => x.rule.name));
    const alg = passkey.publicKey.algorithm === 'P-256' ? (passkey.hardeningKeyHash ? 'P-256 + ML-DSA-87' : 'P-256') : passkey.publicKey.algorithm;
    screenConfirm({
      heading: T.youAreAdding,
      going: () => [going(name, alg, 'next')],
      relayOnly: false,
      back: () => screenAddRequest(from),
      task: (viaRelay) => {
        p.used = true;
        return addPasskeyTask(s(), { passkey, name, label: T.steps.add(name), relay: viaRelay ? T.steps.relay : null });
      },
    });
  };
  render(
    bed(diveBack(networkLabel(), T.back, () => screenAdd(from, true)), [
      h('p', { class: 'steps' }, T.step(2)),
      title(T.requestTitle),
      lead(T.requestWarn),
      h('div', { class: 'field' }, h('label', { for: 'add-request' }, T.request), request),
      err,
      stack(btn(T.checkRequest, go, 'btn quiet')),
    ]),
  );
}

// ------------------------------------------------------------------ 4. moving assets

interface OtherToken {
  readonly contract: string;
  readonly name: string;
  readonly decimals: number;
  readonly balance: bigint;
  /** Its classic asset when it is a Stellar Asset Contract (to check a `G…` account can receive it), 'native' for XLM's. */
  readonly asset: ClassicAsset | 'native' | null;
}

interface MoveForm {
  to: string;
  /** A held asset's token, or 'other'. */
  pick: string;
  contract: string;
  other: OtherToken | null;
  /** The contract could not be read as a token. */
  otherBad: boolean;
  amount: string;
}

const newMove = (token?: string): MoveForm => ({ to: '', pick: token ?? s().cfg.nativeToken, contract: '', other: null, otherBad: false, amount: '' });

/** The destination as typed, without the spaces and line breaks people paste along with it. */
const cleanAddress = (text: string) => text.replace(/\s+/g, '').toUpperCase();

function screenMove(form: MoveForm, options: { focus?: boolean } = {}): void {
  const i = wallet();
  const cfg = s().cfg;
  const xlm = { token: cfg.nativeToken, code: 'XLM', asset: null as ListedAsset | null, amount: i.balance };
  const choices = [xlm, ...i.holdings.filter((x) => x.asset !== null)];
  const held = form.pick === 'other' ? null : (choices.find((c) => c.token === form.pick) ?? xlm);
  const other = form.pick === 'other' ? form.other : null;
  // What moves: a held asset, or a token read from its contract.
  const token = held ? { contract: held.token, code: held.code, decimals: XLM_DECIMALS, balance: held.amount, asset: held.asset as ClassicAsset | 'native' | null } : other ? { contract: other.contract, code: other.name, decimals: other.decimals, balance: other.balance, asset: other.asset } : null;

  const to = h('textarea', { class: 'input address', id: 'to', rows: 3, spellcheck: 'false', autocomplete: 'off', autocapitalize: 'characters', placeholder: T.toPlaceholder });
  to.value = form.to;
  const toErr = errorLine();
  const pickErr = errorLine();
  const amountErr = errorLine();
  const review = btn(token ? T.review : T.continue, () => void (token ? onReview() : readOther()));
  let blocked = false;
  const setBlocked = (code: string | null) => {
    blocked = code !== null;
    pickErr.textContent = code === null ? '' : T.cannotReceive(code);
    review.disabled = blocked;
  };

  // Whether a G/M account can receive the asset: checked as soon as both are known, before anything is signed.
  let checking = 0;
  const checkReceive = async () => {
    const mine = (checking += 1);
    setBlocked(null);
    const d = classifyDestination(cleanAddress(form.to));
    if (token === null || (d.kind !== 'G' && d.kind !== 'M') || token.asset === null || token.asset === 'native') return;
    try {
      const ok = await canReceiveAsset(cfg, { account: d.kind === 'M' ? d.base : d.address, asset: token.asset, amount: 0n });
      if (mine === checking && !ok) setBlocked(token.code);
    } catch {
      /* checked again before signing */
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  to.addEventListener('input', () => {
    form.to = to.value;
    toErr.textContent = '';
    clearTimeout(timer);
    timer = setTimeout(() => void checkReceive(), 300);
  });

  const chip = (label: (Node | string)[], selected: boolean, onclick: () => void) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(selected), onclick }, ...label);
  const chips = h(
    'div',
    { class: 'pick-assets', role: 'radiogroup', 'aria-label': T.asset },
    ...choices.map((c) => chip([coin(c.asset ?? XLM_COIN), c.code], form.pick === c.token, () => screenMove({ ...form, pick: c.token, amount: form.pick === c.token ? form.amount : '' }, { focus: false }))),
    chip([h('span', { class: 'coin blank', 'aria-hidden': 'true' }, '?'), T.otherToken], form.pick === 'other', () => screenMove({ ...form, pick: 'other', amount: '' }, { focus: false })),
  );

  const contract = h('textarea', { class: 'input address', id: 'token', rows: 3, spellcheck: 'false', autocomplete: 'off', autocapitalize: 'characters', placeholder: 'C…' });
  contract.value = form.contract;
  contract.addEventListener('input', () => {
    form.contract = contract.value;
    // Another contract: read again.
    if (form.other !== null || form.otherBad) {
      screenMove({ ...form, other: null, otherBad: false }, { focus: false });
      (document.getElementById('token') as HTMLTextAreaElement | null)?.focus();
    }
  });

  const amount = h('input', { id: 'amount', inputmode: 'decimal', autocomplete: 'off', placeholder: '0' });
  amount.value = form.amount;
  amount.addEventListener('input', () => {
    form.amount = amount.value;
    amountErr.textContent = '';
  });

  /** Reads the other token's name, decimals and the wallet's balance of it. */
  const readOther = async () => {
    const address = cleanAddress(form.contract);
    review.disabled = true;
    review.setAttribute('aria-busy', 'true');
    try {
      decodeContractAddress(address);
      const [symbol, decimals, balance, asset] = await Promise.all([
        simulateRead(cfg, address, 'symbol', []),
        simulateRead(cfg, address, 'decimals', []),
        readTokenBalance(cfg, address, s().found.account),
        readStellarAsset(cfg, address),
      ]);
      const places = expectU32(decimals, 'decimals');
      if (places > MAX_DECIMALS) throw new ContractCallError('decimals', 'too many decimals', []);
      const name = tokenName(new TextDecoder().decode(expectStringBytes(symbol, 'symbol'))) || shorten(address);
      screenMove({ ...form, contract: address, other: { contract: address, name, decimals: places, balance, asset }, otherBad: false }, { focus: false });
    } catch (e) {
      if (e instanceof NetworkError || e instanceof RpcError) {
        review.disabled = false;
        review.removeAttribute('aria-busy');
        return void (pickErr.textContent = T.unreachable);
      }
      screenMove({ ...form, other: null, otherBad: true }, { focus: false });
    }
  };

  const onReview = async () => {
    if (token === null || blocked) return;
    const dest = cleanAddress(form.to);
    const d = classifyDestination(dest);
    if (d.kind === 'invalid') return void (toErr.textContent = T.badDestination);
    if ((d.kind === 'M' || d.kind === 'W' ? d.base : d.address) === s().found.account) return void (toErr.textContent = T.toSelf);
    const value = parseAmount(form.amount, token.decimals);
    if (value === null) return void (amountErr.textContent = T.badAmount);
    if (value > token.balance) return void (amountErr.textContent = T.tooMuch);
    review.disabled = true;
    review.setAttribute('aria-busy', 'true');
    const mine = view;
    try {
      const check = await checkSend(cfg, { from: s().found.account, to: dest, amount: value, token: token.contract, ...(token.asset !== null && token.asset !== 'native' ? { asset: token.asset } : {}) });
      if (mine !== view) return;
      review.disabled = false;
      review.removeAttribute('aria-busy');
      if (check.problems.includes('cannot-receive')) return setBlocked(token.code);
      if (check.problems.includes('new-account-minimum')) return void (amountErr.textContent = T.newAccountMinimum);
      if (check.problems.includes('insufficient-balance')) return void (amountErr.textContent = T.tooMuch);
      if (check.problems.includes('to-self')) return void (toErr.textContent = T.toSelf);
      if (check.problems.length > 0) return void (toErr.textContent = T.badDestination);
      const shown = showAmount(value, token.decimals);
      screenConfirm({
        heading: T.youAreMoving,
        going: () => [going(shown, token.code)],
        after: () => [
          ...(other ? [h('div', { class: 'token-read on-confirm' }, ...unverified(other.name)), kv([[T.tokenContract, shorten(other.contract)]], 'kv token-kv')] : []),
          h('section', { class: 'to' }, h('h2', {}, T.to), address(dest)),
        ],
        warning: check.contractExists === false ? T.contractMissing : check.contractDestination ? T.contractWarning : null,
        fee: T.about(fee()),
        relayOnly: false,
        back: () => screenMove({ ...form, to: dest }),
        task: () => moveTask(s(), { to: dest, amount: value, token: token.contract, label: T.steps.move(shown, token.code) }),
      });
    } catch (e) {
      if (mine !== view) return;
      review.disabled = false;
      review.removeAttribute('aria-busy');
      toErr.textContent = explain(e);
    }
  };

  const amountField = token
    ? h(
        'div',
        { class: 'field' },
        h('label', { for: 'amount' }, T.amount),
        h('div', { class: 'amount-box' }, amount, h('span', { class: 'unit' }, token.code), btn(T.max, () => ((amount.value = form.amount = plainAmount(token.balance, token.decimals)), (amountErr.textContent = '')), 'chip')),
        amountErr,
        h('p', { class: 'hint avail' }, h('span', {}, T.available), h('span', {}, `${showAmount(token.balance, token.decimals)} ${token.code}`)),
      )
    : null;

  render(
    water(shoreBack(networkLabel(), T.wallet, screenWallet), [
      h('h1', { class: 'title form-title' }, T.moveAssets),
      h('div', { class: 'field' }, h('label', { for: 'to' }, T.to), to, toErr),
      h('div', { class: 'field' }, h('label', {}, T.asset), chips, pickErr),
      form.pick === 'other'
        ? h(
            'div',
            { class: 'field' },
            h('label', { for: 'token' }, T.tokenContract),
            contract,
            form.otherBad ? errorLine(T.notToken) : null,
            other ? h('div', { class: 'token-read' }, ...unverified(other.name), h('span', { class: 'bal' }, showAmount(other.balance, other.decimals))) : null,
          )
        : null,
      amountField,
      stack(review),
    ]),
    options,
  );
  void checkReceive();
}

// ------------------------------------------------------------------ confirming, paying, running

interface Job {
  readonly heading: string;
  readonly going: () => readonly HTMLElement[];
  /** Below what goes: the token, the address. */
  readonly after?: () => readonly HTMLElement[];
  readonly warning?: string | null;
  /**
   * About what it costs, said only where assets move: a transfer's fee is
   * known. Adding or removing a passkey and updating the Relay account also
   * pay rent that is not, so for them only who pays is said.
   */
  readonly fee?: string;
  /** It is the Relay account's own transaction (nobody else can pay). */
  readonly relayOnly: boolean;
  readonly back: () => void;
  /** The task, with or without the Relay account's part. */
  readonly task: (viaRelay: boolean) => Task;
}

/** One line of what goes: the amount (or name) large, the code (or kind) small after it. */
function going(big: string, small: string, cls?: string): HTMLElement {
  return h('li', cls ? { class: cls } : {}, big, small ? h('small', {}, small) : null);
}

function paidBy(p: Payment): string {
  if (p.kind === 'none') return '';
  return p.relay ? T.relayAccount : shorten(p.kind === 'pay' ? p.payer.address : p.address);
}

function screenConfirm(job: Job): void {
  const p = payment(wallet(), job.relayOnly);
  render(
    water(shoreBack(networkLabel(), T.back, job.back), [
      title(job.heading),
      h('ul', { class: 'going' }, ...job.going()),
      ...(job.after?.() ?? []),
      p.kind === 'none' ? h('p', { class: 'notice warn', role: 'alert' }, T.relayUnreachable) : kv([[T.feeFrom, paidBy(p)], ...(job.fee === undefined ? [] : [[T.networkFee, job.fee] as const])]),
      job.warning ? h('p', { class: 'notice warn' }, job.warning) : null,
      h('div', {}, p.kind === 'none' ? null : stack(btn(T.confirm, () => start(job))), h('a', { class: 'link cancel', href: '#', onclick: (e: Event) => (e.preventDefault(), screenWallet()) }, T.cancel)),
    ]),
  );
}

/** Confirmed: run it, once whoever pays can. */
function start(job: Job): void {
  const p = payment(wallet(), job.relayOnly);
  if (p.kind === 'pay') return void runTask(job, job.task(p.relay), p.payer);
  if (p.kind === 'fund') return screenFees(job, p.address, p.relay);
}

/**
 * The Relay account cannot pay: a few XLM to it first (laid out as the
 * wallet's Activate page). When it does not exist, the backup signer's own
 * account, on the same page. Goes on by itself once they arrive.
 */
function screenFees(job: Job, to: string, relay: boolean): void {
  render(
    water(
      shoreBack(networkLabel(), T.back, () => screenConfirm(job)),
      [
        h(
          'div',
          { class: 'two' },
          title(T.topUpTitle),
          lead(T.topUpLead),
          h('p', { class: 'status', role: 'status' }, bubbles(), h('span', {}, T.waitingXlm)),
          h('div', { class: 'fee-addr' }, qr(to), address(to), copyButton(to, T.copyAddress, 'btn quiet')),
          h('div', { class: 'min' }, h('span', {}, T.sendAbout), h('b', {}, `${formatAmount(feeRules(s().cfg).keepSpendable, XLM_DECIMALS)} XLM`)),
        ),
      ],
      { wide: true, group: 'ui-onboarding' },
    ),
  );
  const mine = view;
  const current = session;
  const poll = async () => {
    while (mine === view && session === current) {
      await new Promise((r) => setTimeout(r, 4000));
      if (mine !== view || session !== current) return;
      try {
        const fresh = await loadWallet(s());
        if (mine !== view) return;
        if ((relay ? fresh.sources.walletFeeAccount : fresh.sources.ownAccount).usable) {
          info = fresh;
          return start(job);
        }
      } catch {
        /* keep waiting */
      }
    }
  };
  void poll();
}

interface Progress {
  readonly step: number;
  readonly hashes: string[];
  /** A transaction sent without a conclusive answer: looked for (and sent again) before anything new is built. */
  readonly pending: TxRecord | null;
}

/**
 * Runs a task's steps in order, ticking them off. A step that would cost
 * more than the usual limit stops with the amount; if the person agrees, the
 * task goes on from that step with that amount as the limit.
 */
async function runTask(job: Job, task: Task, payer: FeePayer, from: Progress = { step: 0, hashes: [], pending: null }, maxFee?: bigint): Promise<void> {
  const session_ = s();
  const base = session_.cfg;
  if (maxFee !== undefined) session_.cfg = { ...base, feeLimits: { ...base.feeLimits, call: maxFee } };
  const hashes = from.hashes;
  let pending = from.pending;
  let index = from.step;
  const lines = task.steps.map((st) => h('li', {}, st.label));
  const mark = () => lines.forEach((li, k) => {
    li.className = k < index ? 'done' : k === index ? 'now' : '';
    li.querySelector('.bubbles')?.remove();
    if (k === index) li.append(' ', bubbles());
  });
  mark();
  render(water(shoreBrand(networkLabel()), [title(T.working), h('ol', { class: 'checklist' }, ...lines)]));
  const mine = view;
  try {
    for (; index < task.steps.length; index += 1) {
      mark();
      const step = task.steps[index] as Task['steps'][number];
      const p = step.payer === 'relay' ? relayPayer(session_) : payer;
      for (let round = 0; round < (step.repeat ?? 1); round += 1) {
        const record = pending ?? (await step.prepare(p));
        pending = null;
        if (record === null) break;
        const { outcome, record: sent } = await submitRecord(session_.cfg, record, { feePayer: p });
        if (outcome.status === 'no-answer') return screenFailed(job, task, payer, outcome, { step: index, hashes, pending: sent });
        if (outcome.status !== 'confirmed') return screenFailed(job, task, payer, outcome, { step: index, hashes, pending: null });
        hashes.push(outcome.hash);
        await step.confirmed?.();
      }
    }
    if (mine === view) screenDone(hashes);
  } catch (e) {
    if (e instanceof FeeTooHighError) {
      const fee = showAmount(e.fee, XLM_DECIMALS);
      render(
        water(shoreBrand(networkLabel()), [
          title(T.feeHighTitle),
          h('p', { class: 'notice warn', role: 'alert' }, T.feeHighLead(fee)),
          stack(btn(T.payFee(fee), () => void runTask(job, task, payer, { step: index, hashes, pending: null }, e.fee)), btn(T.back, () => void backAfter(job, hashes), 'btn quiet')),
        ]),
      );
      return;
    }
    screenFailed(job, task, payer, explain(e), { step: index, hashes, pending: null });
  } finally {
    session_.cfg = base;
  }
}

/** Back from a task that stopped: to its confirmation if nothing went through, else to the wallet as it is now. */
async function backAfter(job: Job, hashes: readonly string[]): Promise<void> {
  if (hashes.length === 0) return screenConfirm(job);
  await openWallet();
}

function screenFailed(job: Job, task: Task, payer: FeePayer, why: Outcome | string, resume: Progress): void {
  const message =
    typeof why === 'string' ? why : why.status === 'expired' ? T.expired : why.status === 'no-answer' ? T.noAnswer : why.status === 'failed' ? why.codes.join(' · ') : '';
  render(
    water(shoreBrand(networkLabel()), [
      title(typeof why !== 'string' && why.status === 'no-answer' ? T.noAnswerTitle : T.failedTitle),
      errorLine(message),
      stack(btn(T.retry, () => void runTask(job, task, payer, resume)), btn(T.back, () => void backAfter(job, resume.hashes), 'btn quiet')),
    ]),
  );
}

function screenDone(hashes: readonly string[]): void {
  const passphrase = s().cfg.networkPassphrase;
  render(
    water(shoreBrand(networkLabel()), [
      h(
        'section',
        { class: 'result' },
        h('div', { class: 'mark', 'aria-hidden': 'true' }, tick()),
        title(T.done),
        h(
          'ul',
          { class: 'hashes' },
          ...hashes.map((hash) => {
            const link = explorerLink(passphrase, hash);
            return h('li', { title: hash }, T.transaction(shorten(hash)), link ? ' · ' : null, link ? h('a', { href: link, target: '_blank', rel: 'noopener noreferrer' }, T.explorer) : null);
          }),
        ),
        stack(btn(T.toWallet, () => void openWallet())),
      ),
    ]),
  );
}

// ------------------------------------------------------------------ leaving

/** Forgets the words, the keys and the wallet; empties every field on the page. */
function forgetEverything(): void {
  if (session !== null) forgetKeys(session.found);
  session = null;
  info = null;
  pairing = null;
  typed = typed.map(() => '');
  for (const el of document.querySelectorAll('textarea, input')) (el as HTMLInputElement).value = '';
}

function clearAll(): void {
  closeSheet?.();
  forgetEverything();
  render(water(shoreBrand(null), [title(T.clearedTitle), lead(T.clearedLead), stack(btn(T.startAgain, screenIntro, 'btn quiet'))]));
}

// Leaving (or being put in the back-forward cache) clears everything; coming back shows the cleared page.
window.addEventListener('pagehide', clearAll);

// The browser's language, each time the page opens.
applyLang(defaultLang(navigator.languages.length > 0 ? navigator.languages : [navigator.language]));
screenIntro();
