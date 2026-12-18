// manateewallet.com/developers: each Run button runs its cell's code against
// the testnet wallet, from the click.
//
// The lines between "// #region <cell>" and "// #endregion" are what the page
// shows in that cell: build.mjs copies them from this file, so the code shown
// is the code that runs. The rest of this file reads the form and shows what
// came back. Nothing is read from the page's address.

import { Account, Asset, buildAuthorizationEntryPreimage, Contract, Keypair, nativeToScVal, Networks, Operation, TransactionBuilder, xdr } from '@stellar/stellar-sdk/base';
import { Api as RpcApi, Server as RpcServer } from '@stellar/stellar-sdk/rpc';

// #region connect
// Once, when your page loads.
import { ManateeWallet } from "@lightsail-network/manatee-wallet-sdk";
const wallet = new ManateeWallet({ network: "testnet" });
// #endregion

/* global TESTNET_RPC */
const rpc = new RpcServer(TESTNET_RPC);

// ---------- Showing what came back, as it came back ----------

/** The last answer of a wallet method, and the last simulation: recorded for display only. */
let answer;
let simulation;
let prepared;

function recordAnswers(target) {
  for (const name of ['getAddress', 'signAuthEntry', 'signMessage', 'getNetwork', 'submitOperations', 'getOperationsStatus']) {
    const method = target[name];
    target[name] = (...args) =>
      method.apply(target, args).then((result) => {
        answer = result;
        return result;
      });
  }
  return target;
}
recordAnswers(wallet);
const prepare = wallet.prepare;
wallet.prepare = () => (prepared = recordAnswers(prepare.call(wallet)));
const simulate = rpc.simulateTransaction;
rpc.simulateTransaction = (...args) => simulate.apply(rpc, args).then((sim) => (simulation = sim));

/** In the errors cell: the answer is shown under it, so these have nothing more to do. */
const showContinueButton = () => {};
const report = () => {};

const $ = (id) => document.getElementById(id);
const runButtons = () => document.querySelectorAll('[data-run], .tries button, #disconnect');

/** The answer as it came back. */
function shown(value) {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

function show(out, value, failed) {
  out.textContent = shown(value);
  out.classList.toggle('err', Boolean(failed));
  out.hidden = false;
}

/** Runs a cell from the click. One at a time: the wallet takes one request at a time. */
function run(out, cell) {
  answer = undefined;
  simulation = undefined;
  prepared = undefined;
  out.hidden = true;
  for (const b of runButtons()) b.disabled = true;
  let done;
  try {
    done = cell();
  } catch (e) {
    done = Promise.reject(e);
  }
  done
    .then(
      () => {
        if (answer !== undefined) show(out, answer, Boolean(answer.error));
      },
      (e) => {
        prepared?.close();
        if (answer?.error) show(out, answer, true);
        else if (simulation && RpcApi.isSimulationError(simulation)) show(out, { simulation: simulation.error }, true);
        else if (simulation && !simulation.result?.auth?.length) show(out, 'The call needs no authorization.', true);
        else show(out, e instanceof Error ? e.message : String(e), true);
      },
    )
    .finally(() => {
      for (const b of runButtons()) b.disabled = false;
    });
}

// ---------- The state the cells share, like a notebook's ----------

const connected = { address: undefined };

function needConnected() {
  if (!connected.address) throw new Error('Run getAddress first.');
  return connected;
}

// ---------- The call form ----------

const TYPES = ['Address', 'i128', 'u128', 'i64', 'u64', 'i32', 'u32', 'bool', 'String', 'Symbol', 'Bytes'];

/** Where the classic payment of the errors cell would go, and the call's default recipient. */
const RECIPIENT = 'GDDJHRNZHK7JI7V6REX7CSULL6JSLKALOGVF4DZPMI7XYHJ3P76HKLWR';

/**
 * The contract call form: Contract, Function and typed Arguments, by the ids
 * of its fields. The submitOperations cell has it; signAuthEntry and the
 * errors cell use its call too. The first Address argument takes the
 * connected address.
 */
function callForm({ contract, fn, args, add }) {
  const form = { contract: $(contract), fn: $(fn), args: $(args) };
  $(add).addEventListener('click', () => argRow(form, 'Address', '').focus());
  argRow(form, 'Address', '', 'address');
  argRow(form, 'Address', RECIPIENT);
  argRow(form, 'i128', '10000000');
  return form;
}

function argRow(form, type, value, placeholder = '') {
  const n = form.args.querySelectorAll('.argrow').length + 1;
  const row = document.createElement('div');
  row.className = 'argrow';
  const select = document.createElement('select');
  select.className = 'input';
  select.setAttribute('aria-label', `Type of argument ${n}`);
  for (const t of TYPES) select.add(new Option(t, t, false, t === type));
  const input = document.createElement('input');
  input.className = 'input';
  input.spellcheck = false;
  input.value = value;
  input.placeholder = placeholder;
  input.setAttribute('aria-label', `Argument ${n}`);
  row.append(select, input);
  form.args.append(row);
  return input;
}

function scVal(type, text, n) {
  const value = text.trim();
  try {
    switch (type) {
      case 'Address':
        return nativeToScVal(value, { type: 'address' });
      case 'i32':
      case 'u32':
        if (!/^-?\d+$/.test(value)) throw new Error('not a whole number');
        return nativeToScVal(Number(value), { type: type });
      case 'i64':
      case 'u64':
      case 'i128':
      case 'u128':
        if (!/^-?\d+$/.test(value)) throw new Error('not a whole number');
        return nativeToScVal(BigInt(value), { type: type });
      case 'bool':
        if (value !== 'true' && value !== 'false') throw new Error('true or false');
        return nativeToScVal(value === 'true');
      case 'String':
        return nativeToScVal(text, { type: 'string' });
      case 'Symbol':
        return nativeToScVal(value, { type: 'symbol' });
      case 'Bytes': {
        const hex = value.replace(/^0x/, '');
        if (!/^([0-9a-fA-F]{2})*$/.test(hex)) throw new Error('hex bytes');
        return nativeToScVal(Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16)));
      }
      default:
        throw new Error('unknown type');
    }
  } catch (e) {
    throw new Error(`Argument ${n}: ${e instanceof Error ? e.message : e}`);
  }
}

/** The contract call in a form. Rows left empty are skipped. */
function readForm(form) {
  const contract = form.contract.value.trim();
  const fn = form.fn.value.trim();
  const args = [...form.args.querySelectorAll('.argrow')]
    .map((row, i) => ({ type: row.querySelector('select').value, text: row.querySelector('input').value, n: i + 1 }))
    .filter((a) => a.text.trim() !== '')
    .map((a) => scVal(a.type, a.text, a.n));
  return { contract, fn, args };
}

const callFields = callForm({ contract: 'send-contract', fn: 'send-fn', args: 'send-args', add: 'send-add-arg' });

/** The form's first argument, where the connected address goes. */
const firstArg = () => callFields.args.querySelector('.argrow input');

// ---------- The cells ----------

async function connectCell() {
  // #region connect
  // In a click handler.
  const { address, error } = await wallet.getAddress();
  // #endregion
  if (error) return;
  connected.address = address;
  const first = firstArg();
  if (first && first.value === '') first.value = address;
  $('disconnect').hidden = false;
}

/** Forgets the address, here and in the SDK: the next getAddress opens the wallet again. */
function disconnect() {
  wallet.disconnect();
  const first = firstArg();
  if (first && first.value === connected.address) first.value = '';
  connected.address = undefined;
  for (const id of ['connect-out', 'send-out', 'status-out', 'entry-out', 'errors-out']) $(id).hidden = true;
  for (const b of document.querySelectorAll('.tries button')) b.setAttribute('aria-pressed', 'false');
  $('disconnect').hidden = true;
  $('run-connect').focus();
}

async function sendCell() {
  const { address } = needConnected();
  const { contract, fn, args } = readForm(callFields);
  const yourRequestId = $('send-request-id').value || undefined;
  // #region send
  const operation = new Contract(contract).call(fn, ...args);

  const { requestId, error } = await wallet.submitOperations(
    [operation.toXDR("base64")],
    {
      address,
      networkPassphrase: Networks.TESTNET,
      requestId: yourRequestId,
    },
  );
  // #endregion
  // For the cell below: it asks the status.
  if (!error) $('status-request-id').value = requestId;
}

async function statusCell() {
  const requestId = $('status-request-id').value;
  // #region status
  const result = await wallet.getOperationsStatus(requestId);
  // #endregion
  return result;
}

/** One operation in a transaction, for a simulation: placeholders for the sequence number and the fee. */
function bare(source, operation) {
  return new TransactionBuilder(new Account(source, '0'), { fee: '0', networkPassphrase: Networks.TESTNET }).addOperation(operation).setTimeout(300).build();
}

async function entryCell() {
  const { address } = needConnected();
  const { contract, fn, args } = readForm(callFields);
  // This page has no account of its own: a new key stands in for it. The
  // simulation does not need the account to exist.
  const tx = bare(Keypair.random().publicKey(), new Contract(contract).call(fn, ...args));
  // #region entry
  // tx: the same call, with your own account as the source.
  // Open the window first: the simulation takes a moment.
  const pending = wallet.prepare();
  const sim = await rpc.simulateTransaction(tx);
  const entry = sim.result.auth[0];
  const cred = entry.credentials.addressV2 ?? entry.credentials.address;
  cred.signatureExpirationLedger = sim.latestLedger + 100;

  // What gets signed: the network, the nonce, the expiry, the call
  // (and, for ADDRESS_V2 credentials, the account).
  const preimage = buildAuthorizationEntryPreimage(
    entry, cred.signatureExpirationLedger, Networks.TESTNET,
  );

  const { signedAuthEntry, error } = await pending.signAuthEntry(
    preimage.toXDR("base64"),
    { address, networkPassphrase: Networks.TESTNET },
  );

  // A contract account’s signature goes into the entry as it is.
  cred.signature = xdr.ScVal.fromXDR(signedAuthEntry, "base64");
  // #endregion
  return { entry, error };
}

/** What each "Make it fail" button asks for: operations, each base64 XDR, and the options. */
const TRIES = {
  mainnet: ({ address }) => {
    const { contract, fn, args } = readForm(callFields);
    return { operations: [new Contract(contract).call(fn, ...args).toXDR('base64')], opts: { address, networkPassphrase: Networks.PUBLIC } };
  },
  itself: ({ address }) => ({
    operations: [new Contract(address).call('version').toXDR('base64')],
    opts: { address, networkPassphrase: Networks.TESTNET },
  }),
  reject: ({ address }) => {
    const { contract, fn, args } = readForm(callFields);
    return { operations: [new Contract(contract).call(fn, ...args).toXDR('base64')], opts: { address, networkPassphrase: Networks.TESTNET } };
  },
  payment: ({ address }) => ({
    operations: [Operation.payment({ destination: RECIPIENT, asset: Asset.native(), amount: '1' }).toXDR('base64')],
    opts: { address, networkPassphrase: Networks.TESTNET },
  }),
};

async function errorsCell(which) {
  const { operations, opts } = TRIES[which](needConnected());
  // #region errors
  const { error } = await wallet.submitOperations(operations, opts);

  if (error) {
    // The person said no.
    if (error.code === -4) return;

    // The browser blocked the window: ask again from a click.
    if (error.reason === "popup-blocked") return showContinueButton();

    report(error.code, error.reason);
  }
  // #endregion
}

// ---------- Wiring ----------

$('run-connect').addEventListener('click', () => run($('connect-out'), connectCell));
$('disconnect').addEventListener('click', disconnect);
$('run-send').addEventListener('click', () => run($('send-out'), sendCell));
$('run-status').addEventListener('click', () => run($('status-out'), statusCell));
$('run-entry').addEventListener('click', () => run($('entry-out'), entryCell));
for (const button of document.querySelectorAll('.tries button')) {
  button.addEventListener('click', () => {
    for (const b of document.querySelectorAll('.tries button')) b.setAttribute('aria-pressed', String(b === button));
    run($('errors-out'), () => errorsCell(button.dataset.try));
  });
}

$('copy').addEventListener('click', (e) => {
  const button = e.currentTarget;
  navigator.clipboard?.writeText($('install').textContent).then(
    () => {
      button.textContent = 'Copied';
      setTimeout(() => (button.textContent = 'Copy'), 1500);
    },
    () => {},
  );
});
