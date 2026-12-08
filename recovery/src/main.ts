/**
 * The recovery tool's page. One column, one thing asked at a time. Nothing is
 * stored in the browser; the words and the keys derived from them are
 * cleared when the person is done or leaves.
 */
import {
  type ChainConfig,
  type FeePayer,
  type ListedAsset,
  type Outcome,
  ArchivedEntriesError,
  AuthorizationMismatchError,
  FeeTooHighError,
  NetworkError,
  RpcError,
  SharedCodeArchivedError,
  checkSend,
  exportRecoveryCall,
  findWalletByRecoveryCode,
  readClassicAccount,
  readContract,
  readTokenBalance,
  simulateRead,
  submitRecord,
  supportsMlDsaPasskeys,
} from '@manatee/chain';
import {
  type ClassifiedRule,
  type PairingCode,
  PAIRING,
  checkRecoveryCode,
  classifyDestination,
  decodeContractAddress,
  encodeAccountAddress,
  expectU32,
  generateRecoveryCode,
  makePairingCode,
  normaliseRecoveryCode,
  verifyAddRequest,
} from '@manatee/core';
import { TEXT, type Text, fill } from './i18n.ts';
import { type Lang, MAX_DECIMALS, defaultLang, formatAmount, nextPasskeyName, parseAmount, sameWords, shorten, wordsProblem } from './logic.ts';
import {
  KNOWN_NETWORKS,
  type NetworkChoice,
  type NetworkSettings,
  DEFAULT_RPC_URL,
  isAllowedRpcUrl,
  knownSettings,
  missingContracts,
  settingsFromNetworkFile,
  toChainConfig,
} from './networks.ts';
import {
  type Session,
  type Task,
  type WalletInfo,
  NothingToMoveError,
  moveAllTask,
  planMoveAll,
  addPasskeyTask,
  feeSignersTask,
  feeAccountPayer,
  forgetKeys,
  loadWallet,
  moveTask,
  removePasskeyTask,
  replaceCodeTask,
  takeBackTask,
} from './tasks.ts';

// ------------------------------------------------------------------ state (memory only)

let lang: Lang = defaultLang(navigator.languages ?? [navigator.language]);
let t: Text = TEXT[lang];
let settings: NetworkSettings | null = null;
let choice: NetworkChoice = 'mainnet';
let cfg: ChainConfig | null = null;
let session: Session | null = null;
let info: WalletInfo | null = null;
/** Re-renders the current screen (after a language switch). */
let current: () => void = () => screenNetwork();

const main = document.getElementById('main') as HTMLElement;
const XLM_DECIMALS = 7;

// ------------------------------------------------------------------ DOM helpers

type Child = Node | string | null | undefined | false;
type Props = Record<string, string | boolean | ((e: Event) => void) | undefined>;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v as string;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

function show(render: () => Child[]): void {
  current = () => show(render);
  main.replaceChildren(...render().filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
  const title = main.querySelector('h1');
  title?.setAttribute('tabindex', '-1');
  title?.focus();
}

const title = (text: string) => h('h1', { class: 'title' }, text);
const lead = (text: string) => h('p', { class: 'lead' }, text);
const btn = (text: string, onclick: () => void, cls = 'btn') => h('button', { class: cls, type: 'button', onclick }, text);
const errorLine = () => h('p', { class: 'error', role: 'alert' });
const field = (label: string, input: HTMLInputElement | HTMLTextAreaElement, id: string) => {
  input.id = id;
  return h('div', { class: 'field' }, h('label', { for: id }, label), input);
};
const input = (props: Props = {}) =>
  h('input', { class: 'input', type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', ...props });
const kv = (rows: readonly [string, Node | string][]) => h('dl', { class: 'kv' }, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
const addr = (text: string) => h('p', { class: 'addr' }, text);

function waiting(text: string): Node[] {
  return [h('div', { class: 'waiting', role: 'status' }, h('span', { class: 'bubbles', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('b', {}, text))];
}

async function copy(text: string, button: HTMLButtonElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = t.copied;
  } catch {
    /* the text is on screen to select by hand */
  }
}

/** What to tell the person about an error. */
function explain(e: unknown): string {
  if (e instanceof NetworkError || e instanceof RpcError) return t.unreachable;
  if (e instanceof NothingToMoveError) return t.nothingToMove;
  if (e instanceof AuthorizationMismatchError) return t.untrustedRpc;
  if (e instanceof ArchivedEntriesError) return t.oldRpc;
  if (e instanceof SharedCodeArchivedError) return t.codeArchived;
  if (e instanceof FeeTooHighError) return fill(t.feeHighLead, { amount: formatAmount(e.fee, XLM_DECIMALS) });
  return e instanceof Error ? e.message : String(e);
}

/**
 * Runs `work` behind a waiting panel. On failure it shows the reason with a
 * retry, which runs `work` again and, once it succeeds, resolves the same
 * promise, so the caller goes on from where it was. Back resolves undefined.
 */
function busy<T>(text: string, work: () => Promise<T>, back: () => void): Promise<T | undefined> {
  return new Promise((resolve) => {
    const attempt = async () => {
      show(() => waiting(text));
      try {
        resolve(await work());
      } catch (e) {
        const message = explain(e);
        show(() => [
          title(t.failedTitle),
          h('p', { class: 'error', role: 'alert' }, message),
          h('div', { class: 'stack' }, btn(t.retry, () => void attempt()), btn(t.back, () => (resolve(undefined), back()), 'btn quiet')),
        ]);
      }
    };
    void attempt();
  });
}

// ------------------------------------------------------------------ header

function renderHeader(): void {
  const header = document.getElementById('header') as HTMLElement;
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  document.title = `${t.brand} · ${t.toolTitle}`;
  header.replaceChildren(
    h('span', { class: 'brand' }, t.brand),
    h('button', {
      class: 'link',
      type: 'button',
      lang: lang === 'zh' ? 'en' : 'zh-CN',
      onclick: () => {
        lang = lang === 'zh' ? 'en' : 'zh';
        t = TEXT[lang];
        renderHeader();
        // The screen is drawn again in the other language with what was typed in it.
        const typed = [...main.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[id], textarea[id]')]
          .filter((el) => el.type !== 'file')
          .map((el) => [el.id, el.value] as const);
        current();
        for (const [id, value] of typed) {
          const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
          if (el !== null && el.value === '') el.value = value;
        }
      },
    }, t.switchLang),
  );
}

// ------------------------------------------------------------------ 1. network

function screenNetwork(): void {
  show(() => {
    const err = errorLine();
    const defaultRpc = (c: NetworkChoice): string => (c === 'custom' ? '' : DEFAULT_RPC_URL[c]);
    const rpc = input({ type: 'url', inputmode: 'url', placeholder: 'https://', value: settings?.rpcUrl ?? defaultRpc(choice) });
    const custom = {
      passphrase: input({ value: choice === 'custom' ? (settings?.passphrase ?? '') : '' }),
      recoveryIndex: input({ value: choice === 'custom' ? (settings?.recoveryIndex ?? '') : '' }),
      mlDsaVerifier: input({ value: choice === 'custom' ? (settings?.mlDsaVerifier ?? '') : '' }),
      p256Verifier: input({ value: choice === 'custom' ? (settings?.p256Verifier ?? '') : '' }),
      mlDsaPasskeyVerifier: input({ value: choice === 'custom' ? (settings?.mlDsaPasskeyVerifier ?? '') : '' }),
      keyRegistry: input({ value: choice === 'custom' ? (settings?.keyRegistry ?? '') : '' }),
      hashes: input({ value: choice === 'custom' ? (settings?.accountWasmHashes.join(' ') ?? '') : '' }),
      rpId: input({ value: choice === 'custom' ? (settings?.rpId ?? '') : '' }),
      origin: input({ value: choice === 'custom' ? (settings?.origin ?? '') : '' }),
    };
    // The assets a loaded network file lists; typed settings have none.
    let fileAssets: readonly ListedAsset[] = choice === 'custom' ? (settings?.assets ?? []) : [];
    const file = h('input', { type: 'file', accept: '.json,application/json', class: 'file', id: 'network-file' });
    file.addEventListener('change', () => {
      const f = file.files?.[0];
      if (!f) return;
      void f.text().then((text) => {
        try {
          const s = settingsFromNetworkFile(text);
          rpc.value = s.rpcUrl;
          custom.passphrase.value = s.passphrase;
          custom.recoveryIndex.value = s.recoveryIndex ?? '';
          custom.mlDsaVerifier.value = s.mlDsaVerifier ?? '';
          custom.p256Verifier.value = s.p256Verifier ?? '';
          custom.mlDsaPasskeyVerifier.value = s.mlDsaPasskeyVerifier ?? '';
          custom.keyRegistry.value = s.keyRegistry ?? '';
          custom.hashes.value = s.accountWasmHashes.join(' ');
          custom.rpId.value = s.rpId ?? '';
          custom.origin.value = s.origin ?? '';
          fileAssets = s.assets;
          err.textContent = '';
        } catch {
          err.textContent = t.badFile;
        }
      });
    });
    const customBox = h(
      'div',
      { class: 'custom', hidden: choice !== 'custom' },
      field(t.passphrase, custom.passphrase, 'passphrase'),
      field(t.recoveryIndex, custom.recoveryIndex, 'recovery-index'),
      field(t.mlDsaVerifier, custom.mlDsaVerifier, 'ml-dsa-verifier'),
      field(t.p256Verifier, custom.p256Verifier, 'p256-verifier'),
      field(t.mlDsaPasskeyVerifier, custom.mlDsaPasskeyVerifier, 'ml-dsa-passkey-verifier'),
      field(t.keyRegistry, custom.keyRegistry, 'key-registry'),
      field(t.codeHashes, custom.hashes, 'code-hashes'),
      field(t.rpId, custom.rpId, 'rp-id'),
      field(t.origin, custom.origin, 'origin'),
      h('div', { class: 'field' }, h('label', { for: 'network-file', class: 'filelabel' }, t.loadFile), file),
    );
    const options = (['mainnet', 'testnet', 'custom'] as const).map((c) =>
      h('button', {
        type: 'button',
        role: 'radio',
        class: 'seg',
        'aria-checked': c === choice ? 'true' : 'false',
        onclick: () => {
          // A default RPC follows the network; one the person typed stays.
          const typed = rpc.value.trim();
          if (typed === '' || Object.values(DEFAULT_RPC_URL).includes(typed)) rpc.value = defaultRpc(c);
          choice = c;
          for (const b of seg.children) b.setAttribute('aria-checked', b === options[(['mainnet', 'testnet', 'custom'] as const).indexOf(c)] ? 'true' : 'false');
          customBox.hidden = c !== 'custom';
        },
      }, t[c]),
    );
    const seg = h('div', { class: 'segments', role: 'radiogroup', 'aria-label': t.network }, ...options);
    const go = async () => {
      err.textContent = '';
      const url = rpc.value.trim();
      if (!isAllowedRpcUrl(url)) {
        err.textContent = t.badRpcUrl;
        return;
      }
      const s: NetworkSettings =
        choice === 'custom'
          ? {
              rpcUrl: url,
              passphrase: custom.passphrase.value.trim(),
              recoveryIndex: custom.recoveryIndex.value.trim() || null,
              mlDsaVerifier: custom.mlDsaVerifier.value.trim() || null,
              p256Verifier: custom.p256Verifier.value.trim() || null,
              mlDsaPasskeyVerifier: custom.mlDsaPasskeyVerifier.value.trim() || null,
              keyRegistry: custom.keyRegistry.value.trim() || null,
              accountWasmHashes: custom.hashes.value.split(/[\s,]+/).filter((x) => /^[0-9a-f]{64}$/i.test(x)),
              rpId: custom.rpId.value.trim() || null,
              origin: custom.origin.value.trim() || null,
              assets: fileAssets,
            }
          : knownSettings(choice, url);
      if (missingContracts(s).length > 0) {
        err.textContent = t.notAvailable;
        return;
      }
      settings = s;
      const c = toChainConfig(s);
      const net = await busy(t.working, () => c.rpc.getNetwork(), screenNetwork);
      if (net === undefined) return;
      if (net.passphrase !== s.passphrase) {
        screenNetwork();
        (main.querySelector('.error') as HTMLElement).textContent = t.otherNetwork;
        return;
      }
      cfg = c;
      screenWords();
    };
    return [
      title(t.toolTitle),
      h('div', { class: 'field' }, h('span', { class: 'label' }, t.network), seg),
      customBox,
      field(t.rpcUrl, rpc, 'rpc-url'),
      err,
      h('div', { class: 'stack' }, btn(t.continue, () => void go())),
    ];
  });
  void KNOWN_NETWORKS;
}

// ------------------------------------------------------------------ 2. words

function screenWords(): void {
  show(() => {
    const words = h('textarea', { class: 'input words-input', rows: '5', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', autocorrect: 'off' });
    words.setAttribute('data-secret', '');
    const err = errorLine();
    const go = () => {
      const check = checkRecoveryCode(words.value);
      const p = wordsProblem(check);
      if (p !== null) {
        err.textContent =
          p.kind === 'count'
            ? fill(t.wordsCount, { count: p.count })
            : p.kind === 'unknown'
              ? fill(t.wordsUnknown, { positions: p.positions.map((n) => fill(t.wordN, { n })).join(lang === 'zh' ? '、' : ', ') })
              : t.wordsChecksum;
        return;
      }
      const normalised = check.normalised;
      words.value = '';
      void find(normalised);
    };
    return [title(t.wordsTitle), lead(t.wordsLead), field(t.wordsTitle, words, 'words'), err, h('div', { class: 'stack' }, btn(t.continue, go), btn(t.back, screenNetwork, 'btn quiet'))];
  });
}

async function find(words: string, address?: string): Promise<void> {
  const c = cfg as ChainConfig;
  const result = await busy(t.looking, () => findWalletByRecoveryCode(c, words, address), screenWords);
  if (result === undefined) return;
  if (result.state === 'found') {
    session = { cfg: c, found: result, assets: settings?.assets ?? [] };
    await openWallet();
    return;
  }
  if ('keys' in result) {
    const k = result.keys;
    forgetKeys({ keys: k } as Parameters<typeof forgetKeys>[0]);
  }
  if (result.state === 'not-registered') return screenAddress(words);
  const message = { 'no-account': t.noAccount, revoked: t.revoked, unsupported: t.unsupported }[result.state];
  show(() => [title(t.wordsTitle), h('p', { class: 'notice warn', role: 'alert' }, message), h('div', { class: 'stack' }, btn(t.startAgain, clearAll))]);
}

function screenAddress(words: string): void {
  show(() => {
    const a = input({ placeholder: 'C…' });
    const err = errorLine();
    const go = () => {
      const v = a.value.trim();
      try {
        decodeContractAddress(v);
      } catch {
        err.textContent = t.badAddress;
        return;
      }
      void find(words, v);
    };
    return [title(t.addressTitle), lead(t.addressLead), field(t.walletAddress, a, 'wallet-address'), err, h('div', { class: 'stack' }, btn(t.continue, go), btn(t.back, clearAll, 'btn quiet'))];
  });
}

// ------------------------------------------------------------------ 3. the wallet

async function openWallet(): Promise<void> {
  const s = session as Session;
  const loaded = await busy(t.working, () => loadWallet(s), clearAll);
  if (loaded === undefined) return;
  info = loaded;
  screenWallet();
}

const kindLabel = (r: ClassifiedRule) =>
  r.kind === 'ml-dsa-passkey'
    ? fill(t.kindMlDsa, { algorithm: r.passkey.algorithm })
    : ({ p256: t.kindP256, 'p256-hardened': t.kindHardened, recovery: t.kindRecovery, custom: t.kindCustom })[r.kind];

function screenWallet(): void {
  const s = session as Session;
  const i = info as WalletInfo;
  show(() => {
    const keys = h(
      'ul',
      { class: 'list keys' },
      ...i.wallet.view.rules.map((r) =>
        h(
          'li',
          { class: 'item' },
          h('span', { class: 'what' }, r.rule.name || '—', h('span', { class: 'value' }, kindLabel(r))),
          r.rule.id === s.found.rule.rule.id ? h('span', { class: 'tag' }, t.thisCode) : null,
        ),
      ),
    );
    return [
      title(t.walletTitle),
      !i.wallet.knownCode ? h('p', { class: 'notice warn' }, t.unknownCode) : null,
      h('p', { class: 'label' }, t.walletAddress),
      addr(s.found.account),
      kv([
        [t.balance, balanceLines(i)],
        [t.feeAccount, shorten(s.found.feeAccount)],
        [t.feeBalance, i.feeAccount === null ? t.none : `${formatAmount(i.feeAccount.spendable, XLM_DECIMALS)} XLM`],
      ]),
      h('section', { class: 'section' }, h('h2', {}, t.keys), keys),
      h(
        'div',
        { class: 'stack' },
        btn(t.moveAssets, () => screenMove()),
        btn(t.takeBack, () => screenTakeBack(), 'btn quiet'),
        btn(t.removePasskey, () => screenRemove(), 'btn quiet'),
        btn(t.replaceCode, () => screenReplace(), 'btn quiet'),
        btn(t.addPasskey, () => screenAdd(), 'btn quiet'),
        btn(t.feeSigners, () => screenFeeSigners(), 'btn quiet'),
        btn(t.done, clearAll, 'btn ghost'),
      ),
    ];
  });
}

// ------------------------------------------------------------------ tasks

function screenMove(withToken = false): void {
  const s = session as Session;
  const i = info as WalletInfo;
  show(() => {
    const to = input({ placeholder: 'G… M… C… W…' });
    const amount = input({ inputmode: 'decimal', placeholder: '0' });
    const token = input({ placeholder: 'C…' });
    let all = false;
    const allBtn = btn(t.everything, () => {
      all = !all;
      allBtn.setAttribute('aria-pressed', all ? 'true' : 'false');
      amount.disabled = all;
      if (all) amount.value = '';
    }, 'link');
    allBtn.setAttribute('aria-pressed', 'false');
    const err = errorLine();
    const go = async () => {
      err.textContent = '';
      const dest = to.value.trim();
      if (classifyDestination(dest).kind === 'invalid') return void (err.textContent = t.badDestination);
      const tokenAddress = withToken ? token.value.trim() : s.cfg.nativeToken;
      const facts = await busy(
        t.working,
        async () => {
          let decimals = XLM_DECIMALS;
          if (withToken) {
            decodeContractAddress(tokenAddress);
            decimals = expectU32(await simulateRead(s.cfg, tokenAddress, 'decimals', []), 'decimals');
            if (decimals > MAX_DECIMALS) throw new Error(t.badToken);
          }
          const balance = await readTokenBalance(s.cfg, tokenAddress, s.found.account);
          return { decimals, balance };
        },
        () => screenMove(withToken),
      ).catch(() => undefined);
      if (facts === undefined) return;
      screenMoveForm(dest, tokenAddress, facts, all, amount.value);
    };
    return [
      title(withToken ? t.moveTokenTitle : t.moveTitle),
      withToken ? field(t.tokenContract, token, 'token') : null,
      field(t.to, to, 'to'),
      field(t.amount, amount, 'amount'),
      allBtn,
      err,
      h('div', { class: 'stack' }, btn(t.continue, () => void go()), !withToken ? btn(t.otherToken, () => screenMove(true), 'link') : null, btn(t.back, screenWallet, 'btn quiet')),
    ];
  });
  void i;
}

/** XLM, then each listed asset held, one line each. */
function balanceLines(i: WalletInfo): Node {
  const lines = i.holdings.length === 0 ? [`0 XLM`] : i.holdings.map((x) => `${formatAmount(x.amount, XLM_DECIMALS)} ${x.code}`);
  return h('span', { class: 'lines' }, ...lines.map((line) => h('span', { class: 'line' }, line)));
}

function screenMoveForm(dest: string, token: string, facts: { decimals: number; balance: bigint }, all: boolean, amountText: string): void {
  const s = session as Session;
  // Everything: XLM and every listed asset held, not only XLM.
  if (all && token === s.cfg.nativeToken) return void screenMoveAll(dest);
  const amount = all ? facts.balance : parseAmount(amountText, facts.decimals);
  const back = () => screenMove(token !== s.cfg.nativeToken);
  const fail = (message: string) =>
    show(() => [title(t.moveTitle), h('p', { class: 'error', role: 'alert' }, message), h('div', { class: 'stack' }, btn(t.back, back, 'btn quiet'))]);
  if (amount === null || amount <= 0n) return fail(t.badAmount);
  if (amount > facts.balance) return fail(t.tooMuch);
  void (async () => {
    const check = await busy(t.working, () => checkSend(s.cfg, { from: s.found.account, to: dest, amount, token }), back);
    if (check === undefined) return;
    if (check.problems.includes('new-account-minimum')) return fail(t.newAccountMinimum);
    if (check.problems.length > 0) return fail(t.badDestination);
    const symbol = token === s.cfg.nativeToken ? 'XLM' : shorten(token);
    choosePayment(moveTask(s, { to: dest, amount, token }), [
      [t.what, `${t.steps.move} ${formatAmount(amount, facts.decimals)} ${symbol}`],
      [t.to, shorten(dest)],
    ], check.contractExists === false ? t.contractMissing : check.contractDestination ? t.contractWarning : null);
  })();
}

/**
 * Moving everything out: what is held, checked against the destination (an
 * account must be able to hold each asset), then one summary, in as few
 * transactions as the network's limits allow.
 */
async function screenMoveAll(dest: string): Promise<void> {
  const s = session as Session;
  const fail = (message: string) =>
    show(() => [title(t.moveTitle), h('p', { class: 'error', role: 'alert' }, message), h('div', { class: 'stack' }, btn(t.back, () => screenMove(), 'btn quiet'))]);
  const d = classifyDestination(dest);
  if (d.kind === 'invalid' || (d.kind === 'M' || d.kind === 'W' ? d.base : d.address) === s.found.account) return fail(t.badDestination);
  // Read again: what is held now.
  const fresh = await busy(t.working, () => loadWallet(s), () => screenMove());
  if (fresh === undefined) return;
  info = fresh;
  if (fresh.holdings.length === 0) return fail(t.nothingHeld);
  const plan = await busy(t.working, () => planMoveAll(s, dest, fresh.holdings), () => screenMove());
  if (plan === undefined) return;
  if (plan.moving.length === 0) return fail(plan.staying.some((x) => x.asset === null) && plan.staying.length === 1 ? t.newAccountMinimum : t.nothingCanGo);
  const warnings = [
    plan.staying.length > 0 ? fill(t.staysBehind, { codes: plan.staying.map((x) => x.code).join(lang === 'zh' ? '、' : ', ') }) : null,
    plan.contractExists === false ? t.contractMissing : plan.contractExists === true ? t.contractWarning : null,
  ].filter((w): w is string => w !== null);
  choosePayment(
    moveAllTask(s, { to: dest, holdings: plan.moving }),
    [[t.what, t.everythingWhat], ...plan.moving.map((x): [string, string] => [x.code, formatAmount(x.amount, XLM_DECIMALS)]), [t.to, shorten(dest)]],
    warnings.length > 0 ? warnings.join(' ') : null,
  );
}

function screenTakeBack(): void {
  const s = session as Session;
  const i = info as WalletInfo;
  const fee = i.feeAccount;
  if (fee === null) return showMessage(t.takeBackTitle, t.feeAccountGone);
  if (!i.sources.walletFeeAccount.usable) return showMessage(t.takeBackTitle, t.feeAccountUnreachable);
  show(() => {
    const to = input({ placeholder: 'G… C…' });
    const err = errorLine();
    const go = async () => {
      const dest = to.value.trim();
      const kind = classifyDestination(dest).kind;
      if ((kind !== 'G' && kind !== 'C') || dest === s.found.feeAccount) return void (err.textContent = t.badDestination);
      const exists = await busy(
        t.working,
        async () => (kind === 'G' ? (await readClassicAccount(s.cfg, dest)).state : (await readContract(s.cfg, dest)).state),
        screenTakeBack,
      );
      if (exists === undefined) return;
      if (exists === 'missing') return showMessage(t.takeBackTitle, t.destinationMissing);
      // Merged into a G… account, everything arrives (the reserves too); to a contract, what can be spent.
      const amount = kind === 'G' ? fee.balance : fee.spendable;
      confirmTask(takeBackTask(s, { to: dest }), i.sources.walletFeeAccount.payer, [
        [t.what, `${t.steps.sweep}: ${kind === 'G' ? '' : '≤ '}${formatAmount(amount, XLM_DECIMALS)} XLM`],
        [t.to, shorten(dest)],
      ]);
    };
    return [title(t.takeBackTitle), lead(t.takeBackLead), field(t.to, to, 'to'), err, h('div', { class: 'stack' }, btn(t.continue, () => void go()), btn(t.back, screenWallet, 'btn quiet'))];
  });
}

function screenRemove(): void {
  const s = session as Session;
  const i = info as WalletInfo;
  const passkeys = i.wallet.view.passkeys;
  if (passkeys.length === 0) return showMessage(t.removeTitle, t.noPasskeys);
  show(() => [
    title(t.removeTitle),
    h(
      'div',
      { class: 'stack' },
      ...passkeys.map((p) =>
        btn(`${p.rule.name} · ${kindLabel(p)}`, () =>
          choosePayment(removePasskeyTask(s, p.rule.id, i.sources.walletFeeAccount.usable), [[t.what, `${t.steps.removeRule}: ${p.rule.name}`]], null),
          'btn quiet'),
      ),
      btn(t.back, screenWallet, 'btn ghost'),
    ),
  ]);
}

/** New words to write down; coming back from typing them shows the same words again. */
function screenReplace(words: string = generateRecoveryCode()): void {
  show(() => [
    title(t.replaceTitle),
    lead(t.replaceLead),
    h('ol', { class: 'words', 'data-secret': '' }, ...words.split(' ').map((w) => h('li', {}, w))),
    h('div', { class: 'stack' }, btn(t.wroteDown, () => screenTypeBack(words)), btn(t.back, screenWallet, 'btn quiet')),
  ]);
}

function screenTypeBack(words: string): void {
  const s = session as Session;
  const i = info as WalletInfo;
  show(() => {
    const typed = h('textarea', { class: 'input words-input', rows: '5', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', 'data-secret': '' });
    const err = errorLine();
    const go = () => {
      if (!sameWords(words, typed.value, normaliseRecoveryCode)) return void (err.textContent = t.typeBackWrong);
      typed.value = '';
      choosePayment(replaceCodeTask(s, words, i.sources.walletFeeAccount.usable), [[t.what, t.replaceCode]], null, async (hashes) => {
        screenResult(hashes, t.newCodeActive);
      });
    };
    return [title(t.typeBackTitle), field(t.wordsTitle, typed, 'words-again'), err, h('div', { class: 'stack' }, btn(t.continue, go), btn(t.back, () => screenReplace(words), 'btn quiet'))];
  });
}

let pairing: { code: PairingCode; madeAt: number; used: boolean } | null = null;

function screenAdd(): void {
  const s = session as Session;
  const i = info as WalletInfo;
  if (settings?.rpId == null || settings.origin == null) return showMessage(t.addTitle, t.noSite);
  pairing = { code: makePairingCode({ networkPassphrase: s.cfg.networkPassphrase, contractId: decodeContractAddress(s.found.account) }), madeAt: Date.now(), used: false };
  const p = pairing;
  show(() => {
    const request = h('textarea', { class: 'input', rows: '4', autocomplete: 'off', spellcheck: 'false' });
    const err = errorLine();
    const copyBtn = btn(t.copy, () => void copy(p.code.text, copyBtn), 'link');
    const go = () => {
      if (p.used || Date.now() - p.madeAt > PAIRING.lifetimeMs) return void (err.textContent = t.usedPairing);
      const check = verifyAddRequest({ request: request.value.trim(), pairing: p.code, origin: settings?.origin ?? '', rpId: settings?.rpId ?? '' });
      if (!check.ok) return void (err.textContent = t.badRequest);
      if (check.passkey.publicKey.algorithm !== 'P-256' && !supportsMlDsaPasskeys(s.cfg)) return void (err.textContent = t.noMlDsa);
      p.used = true;
      const name = nextPasskeyName(i.wallet.view.passkeys.map((x) => x.rule.name));
      const withFee = i.sources.walletFeeAccount.usable;
      choosePayment(addPasskeyTask(s, check.passkey, name, withFee), [[t.what, `${t.steps.addRule}: ${name}`]], withFee ? null : t.addNoFee);
    };
    return [title(t.addTitle), lead(t.addLead), addr(p.code.text), copyBtn, field(t.addRequest, request, 'add-request'), err, h('div', { class: 'stack' }, btn(t.continue, go), btn(t.back, screenWallet, 'btn quiet'))];
  });
}

/**
 * Design 2: the fee account's signers brought in line with the wallet's keys
 * (after a passkey was added while the fee account could not pay, for
 * example). Paid by the fee account through the backup signer; when it holds
 * too little, the page asks for a few XLM there and goes on when they arrive.
 */
function screenFeeSigners(): void {
  const s = session as Session;
  const i = info as WalletInfo;
  const source = i.sources.walletFeeAccount;
  if (i.feeAccount === null) return showMessage(t.feeSignersTitle, t.feeAccountGone);
  if (!source.signs) return showMessage(t.feeSignersTitle, t.feeAccountUnreachable);
  const rows: Rows = [[t.what, t.steps.feeSigners]];
  if (source.usable) return confirmTask(feeSignersTask(s), source.payer, rows);
  waitForFunds(s.found.feeAccount, t.fundFeeTitle, null, (fresh) => fresh.sources.walletFeeAccount.usable, (fresh) => confirmTask(feeSignersTask(s), fresh.sources.walletFeeAccount.payer, rows));
}

function showMessage(heading: string, message: string): void {
  show(() => [title(heading), h('p', { class: 'notice warn', role: 'alert' }, message), h('div', { class: 'stack' }, btn(t.back, screenWallet, 'btn quiet'))]);
}

// ------------------------------------------------------------------ paying and confirming

type Rows = readonly [string, string][];
type After = (hashes: readonly string[]) => Promise<void>;

/** The tool picks who pays: the wallet's fee account, else the backup signer's own account (funding it first), or export on request. */
function choosePayment(task: Task, rows: Rows, warning: string | null, after?: After): void {
  const i = info as WalletInfo;
  const needsFeeAccount = task.steps.every((st) => st.payer === 'fee-account');
  if (i.sources.walletFeeAccount.usable) return confirmTask(task, i.sources.walletFeeAccount.payer, rows, warning, after);
  if (needsFeeAccount) return showMessage(t.payTitle, t.feeAccountUnreachable);
  if (i.sources.ownAccount.usable) return confirmTask(task, i.sources.ownAccount.payer, rows, warning, after);
  screenFund(task, rows, warning, after);
}

function screenFund(task: Task, rows: Rows, warning: string | null, after?: After): void {
  const s = session as Session;
  waitForFunds(
    encodeAccountAddress(s.found.keys.backup.publicKey),
    t.fundTitle,
    task.exportCall !== undefined ? () => screenExport(task, rows) : null,
    (fresh) => fresh.sources.ownAccount.usable,
    (fresh) => confirmTask(task, fresh.sources.ownAccount.payer, rows, warning, after),
  );
}

/** Shows an address to send a few XLM to, and goes on once `ready` says they arrived. */
function waitForFunds(
  address: string,
  heading: string,
  exportInstead: (() => void) | null,
  ready: (fresh: WalletInfo) => boolean,
  then: (fresh: WalletInfo) => void,
): void {
  const s = session as Session;
  let stopped = false;
  const stop = () => {
    stopped = true;
  };
  show(() => {
    const copyBtn = btn(t.copy, () => void copy(address, copyBtn), 'link');
    return [
      title(heading),
      lead(t.fundLead),
      addr(address),
      copyBtn,
      ...waiting(t.waitingFunds),
      h(
        'div',
        { class: 'stack' },
        exportInstead !== null ? btn(t.exportInstead, () => { stop(); exportInstead(); }, 'btn quiet') : null,
        btn(t.back, () => { stop(); screenWallet(); }, 'btn ghost'),
      ),
    ];
  });
  const poll = async () => {
    while (!stopped) {
      await new Promise((r) => setTimeout(r, 4000));
      if (stopped || session !== s) return;
      try {
        const fresh = await loadWallet(s);
        if (ready(fresh)) {
          info = fresh;
          if (!stopped) then(fresh);
          return;
        }
      } catch {
        /* keep waiting */
      }
    }
  };
  void poll();
}

function screenExport(task: Task, rows: Rows): void {
  const s = session as Session;
  show(() => {
    const source = input({ placeholder: 'G…' });
    const err = errorLine();
    const go = async () => {
      const v = source.value.trim();
      if (classifyDestination(v).kind !== 'G') return void (err.textContent = t.badDestination);
      const prepared = await busy(
        t.working,
        () => exportRecoveryCall(s.cfg, { found: s.found, source: v, call: task.exportCall! }),
        () => screenExport(task, rows),
      );
      if (prepared === undefined) return;
      show(() => {
        const out = h('textarea', { class: 'input', rows: '8', readonly: true, spellcheck: 'false' });
        out.value = prepared.record.envelope;
        const copyBtn = btn(t.copy, () => void copy(prepared.record.envelope, copyBtn), 'link');
        return [title(t.exportTitle), lead(t.exportLead), kv([...rows, [t.hash, shorten(prepared.record.hash)]]), field(t.envelope, out, 'envelope'), copyBtn, h('div', { class: 'stack' }, btn(t.toWallet, () => void openWallet(), 'btn quiet'))];
      });
    };
    return [title(t.exportTitle), field(t.exportSource, source, 'export-source'), err, h('div', { class: 'stack' }, btn(t.continue, () => void go()), btn(t.back, screenWallet, 'btn quiet'))];
  });
}

function confirmTask(task: Task, payer: FeePayer, rows: Rows, warning: string | null = null, after?: After): void {
  show(() => [
    title(t.confirmTitle),
    kv([...rows, [t.paidBy, shorten(payer.address)]]),
    warning ? h('p', { class: 'notice warn' }, warning) : null,
    h(
      'div',
      { class: 'stack' },
      btn(t.confirm, () => void runTask(task, payer, after)),
      task.exportCall !== undefined ? btn(t.exportInstead, () => screenExport(task, rows), 'link') : null,
      btn(t.back, screenWallet, 'btn quiet'),
    ),
  ]);
}

interface Progress {
  readonly step: number;
  readonly outcomes: Outcome[];
  readonly hashes: string[];
}

/**
 * Runs a task's steps in order. A step that would cost more than the usual
 * limit stops with the amount; if the person agrees, the task goes on from
 * that step with that amount as the limit.
 */
async function runTask(task: Task, payer: FeePayer, after?: After, from: Progress = { step: 0, outcomes: [], hashes: [] }, maxFee?: bigint): Promise<void> {
  const s = session as Session;
  const { outcomes, hashes } = from;
  const base = s.cfg;
  if (maxFee !== undefined) s.cfg = { ...base, feeLimits: { ...base.feeLimits, call: maxFee } };
  let index = from.step;
  let waitingForYes = false;
  show(() => waiting(t.working));
  try {
    for (; index < task.steps.length; index++) {
      const step = task.steps[index] as Task['steps'][number];
      // The backup signer of the code the session holds now: after a replacement switched it, the new one's.
      const p = step.payer === 'fee-account' ? feeAccountPayer(s) : payer;
      for (let round = 0; round < (step.repeat ?? 1); round++) {
        const record = await step.prepare(p, outcomes);
        if (record === null) break;
        const { outcome } = await submitRecord(s.cfg, record, { feePayer: p });
        outcomes.push(outcome);
        hashes.push(outcome.hash);
        if (outcome.status !== 'confirmed') return screenFailure(outcome, hashes);
        await step.confirmed?.();
      }
    }
    await task.after?.(outcomes);
    if (after) await after(hashes);
    else screenResult(hashes, null);
  } catch (e) {
    if (e instanceof FeeTooHighError) {
      waitingForYes = true;
      const resume: Progress = { step: index, outcomes, hashes };
      const amount = formatAmount(e.fee, XLM_DECIMALS);
      show(() => [
        title(t.feeHighTitle),
        h('p', { class: 'notice warn', role: 'alert' }, fill(t.feeHighLead, { amount })),
        hashList(hashes),
        h(
          'div',
          { class: 'stack' },
          btn(fill(t.payFee, { amount }), () => void runTask(task, payer, after, resume, e.fee)),
          btn(t.back, () => (task.cleanup?.(), void openWallet()), 'btn quiet'),
        ),
      ]);
      return;
    }
    const message = explain(e);
    show(() => [title(t.failedTitle), h('p', { class: 'error', role: 'alert' }, message), hashList(hashes), h('div', { class: 'stack' }, btn(t.toWallet, () => void openWallet(), 'btn quiet'))]);
  } finally {
    s.cfg = base;
    if (!waitingForYes) task.cleanup?.();
  }
}

const hashList = (hashes: readonly string[]) =>
  hashes.length === 0 ? null : h('ul', { class: 'list hashes' }, ...hashes.map((x) => h('li', { class: 'item' }, h('span', { class: 'what' }, t.hash, h('span', { class: 'value hash' }, x)))));

function screenFailure(outcome: Outcome, hashes: readonly string[]): void {
  const message = outcome.status === 'expired' ? t.expired : outcome.status === 'no-answer' ? t.noAnswer : outcome.status === 'failed' ? outcome.codes.join(' · ') : '';
  show(() => [title(t.failedTitle), h('p', { class: 'error', role: 'alert' }, message), hashList(hashes), h('div', { class: 'stack' }, btn(t.toWallet, () => void openWallet(), 'btn quiet'))]);
}

function screenResult(hashes: readonly string[], message: string | null): void {
  show(() => [title(t.doneTitle), message ? lead(message) : null, hashList(hashes), h('div', { class: 'stack' }, btn(t.toWallet, () => void openWallet()), btn(t.done, clearAll, 'btn ghost'))]);
}

// ------------------------------------------------------------------ leaving

/** Forgets the words, the keys and the wallet; empties every field and every list of words on the page. */
function forgetEverything(): void {
  if (session !== null) forgetKeys(session.found);
  session = null;
  info = null;
  pairing = null;
  for (const el of document.querySelectorAll('textarea, input')) (el as HTMLInputElement).value = '';
  for (const el of document.querySelectorAll('[data-secret]')) if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) el.replaceChildren();
}

function clearAll(): void {
  forgetEverything();
  show(() => [title(t.clearedTitle), lead(t.clearedLead), h('div', { class: 'stack' }, btn(t.startAgain, () => (cfg === null ? screenNetwork() : screenWords())))]);
}

// Leaving (or being put in the back-forward cache) clears everything; coming back shows the cleared page.
window.addEventListener('pagehide', clearAll);

renderHeader();
screenNetwork();
