// Early-momentum scalp bot for the pumpfun-replay/v2 harness.
//
// Idea, in one line: most fresh pump.fun coins die and momentum tops are
// exit liquidity, so buy only young coins that have already attracted real
// SOL, several distinct buyers and a buy-dominated recent tape, then sell
// quickly into strength at a small take-profit, cut losers at a tight stop
// or on time, and allow a cooled-down re-entry when a sold coin sets up
// again. Adding into strength and letting winners run both tested worse on
// the dev window than banking the small move. Slot time is
// the only clock (about 2.5 slots per second), every decision is a pure
// function of the hello/batch stream, and nothing is read from disk, the
// network or the environment, so two runs on the same data agree exactly.
//
// Protocol (agent-fun/replay/v2): one JSON object per line on stdin. A
// "hello" line carries capital, caps and fees; each "batch" line carries
// that slot's events, marks, fills and account, and must be answered with
// one "reply" line holding the orders for that batch seq; a "done" line
// ends the run with no reply. Orders are buys sized in lamports of SOL or
// sells sized in token base units, each with a unique client_id and a
// slippage cap in basis points.

const SOL = 1000000000;
const TX_FALLBACK = 105000;

let caps = { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16 };
let txFee = TX_FALLBACK;
let cash = 0;
let startSlot = -1;
let orderSeq = 0;

const coins = new Map();      // mint -> tape statistics and latest curve
const held = new Map();       // mint -> { tokens, cost } from the account
const pending = new Map();    // client_id -> { mint, side, slot }
const pendingMint = new Set();
const peakOf = new Map();     // mint -> highest price seen while held
const entriesOf = new Map();  // mint -> completed entries this run
const boughtMints = new Set();
const cooldownUntil = new Map();
const lastSellAttempt = new Map();
const entrySlotOf = new Map();

function coin(mint, slot) {
  let c = coins.get(mint);
  if (!c) {
    c = {
      mint, createdSlot: null, firstSlot: slot, lastSlot: slot, trades: 0,
      price: 0, firstPrice: 0, peakPrice: 0, realQuote: 0, complete: false,
      tape: [], buyers: new Set(),
    };
    coins.set(mint, c);
  }
  return c;
}

function priceOf(virtualQuote, virtualToken) {
  const vt = Number(virtualToken);
  if (!(vt > 0)) return 0;
  return Number(virtualQuote) / vt;
}

// Buy/sell pressure over the last `window` slots of a coin's tape.
function pressure(c, slot, window) {
  let buyVol = 0, sellVol = 0, buys = 0, sells = 0, biggest = 0;
  const users = new Set();
  let oldPrice = 0;
  for (let i = c.tape.length - 1; i >= 0; i--) {
    const t = c.tape[i];
    if (slot - t.slot > window) { oldPrice = t.price; break; }
    if (t.isBuy) { buyVol += t.quote; buys++; users.add(t.user); if (t.quote > biggest) biggest = t.quote; }
    else { sellVol += t.quote; sells++; }
    oldPrice = t.price;
  }
  const total = buyVol + sellVol;
  return {
    buyVol, sellVol, buys, sells, users: users.size,
    buyShare: total > 0 ? buyVol / total : 0,
    biggestShare: buyVol > 0 ? biggest / buyVol : 1,
    drift: oldPrice > 0 && c.price > 0 ? c.price / oldPrice : 1,
  };
}

function applyEvent(e) {
  const c = coin(e.mint, e.slot);
  c.lastSlot = e.slot;
  if (e.event === 'CreateEvent') {
    c.createdSlot = e.slot;
    c.price = priceOf(e.virtual_quote_reserves, e.virtual_token_reserves);
    if (c.price > 0 && c.firstPrice === 0) c.firstPrice = c.price;
    c.peakPrice = Math.max(c.peakPrice, c.price);
    c.realQuote = 0;
  } else if (e.event === 'TradeEvent') {
    c.trades++;
    c.price = priceOf(e.virtual_quote_reserves, e.virtual_token_reserves);
    if (c.price > 0 && c.firstPrice === 0) c.firstPrice = c.price;
    c.peakPrice = Math.max(c.peakPrice, c.price);
    c.realQuote = Number(e.real_quote_reserves);
    if (e.is_buy) c.buyers.add(e.user);
    c.tape.push({ slot: e.slot, isBuy: !!e.is_buy, quote: Number(e.quote_amount), price: c.price, user: e.user });
    if (c.tape.length > 400) c.tape.splice(0, c.tape.length - 400);
  } else if (e.event === 'CompleteEvent') {
    c.complete = true;
  }
}

function applyBatch(batch) {
  if (startSlot < 0) startSlot = batch.slot;
  for (const f of batch.fills || []) {
    const p = pending.get(f.client_id);
    if (p) { pending.delete(f.client_id); pendingMint.delete(p.mint); }
    if (f.status === 'filled' && f.side === 'buy') boughtMints.add(f.mint);
  }
  cash = Number(batch.account.cash_lamports);
  held.clear();
  for (const pos of batch.account.positions || []) {
    const tokens = Number(pos.token_amount);
    // Keep the exact token string: base-unit amounts exceed double precision,
    // and a sell rounded up past the balance is rejected every time.
    if (tokens > 0) held.set(pos.mint, { tokens, tokensExact: String(pos.token_amount), cost: Number(pos.cost_lamports) });
  }
  for (const mint of [...peakOf.keys()]) {
    if (!held.has(mint) && !pendingMint.has(mint)) {
      peakOf.delete(mint); entrySlotOf.delete(mint);
    }
  }
  for (const m of batch.marks || []) {
    const c = coin(m.mint, m.slot);
    const p = priceOf(m.virtual_quote_reserves, m.virtual_token_reserves);
    if (p > 0) { c.price = p; c.peakPrice = Math.max(c.peakPrice, p); }
    c.realQuote = Number(m.real_quote_reserves);
  }
  for (const e of batch.events || []) applyEvent(e);
}

function maxBuy(c) {
  if (c.complete) return 0;
  return Math.floor(c.realQuote * caps.max_order_bps_of_real_reserve / 10000);
}

function committedCount() {
  const mints = new Set(held.keys());
  for (const p of pending.values()) if (p.side === 'buy') mints.add(p.mint);
  return mints.size;
}

function freeCash() {
  let free = cash;
  for (const p of pending.values()) {
    free -= txFee;
    if (p.side === 'buy') free -= p.quote;
  }
  return free;
}

// Exit rules for one held coin. Returns a sell order or null. The trailing
// stop only arms after a real gain, so ordinary noise does not shake the
// position out before the move it was bought for has had a chance to run.
function exitOrder(mint, slot) {
  const pos = held.get(mint);
  const c = coins.get(mint);
  if (!pos || !c || c.complete || pendingMint.has(mint)) return null;
  if (slot - (lastSellAttempt.get(mint) ?? -10000) < 80) return null;
  const entryPrice = pos.cost / pos.tokens;
  if (!(entryPrice > 0) || !(c.price > 0)) return null;
  const multiple = c.price / entryPrice;
  const peak = Math.max(peakOf.get(mint) || 0, c.price);
  peakOf.set(mint, peak);
  const peakMultiple = peak / entryPrice;
  const heldSlots = slot - (entrySlotOf.get(mint) ?? slot);
  const tape = pressure(c, slot, 120);
  let reason = null;
  if (multiple <= 0.88) reason = 'stop';
  else if (multiple >= 1.08) reason = 'take-profit';
  else if (peakMultiple >= 1.07 && c.price <= 0.92 * peak) reason = 'trail';
  else if (peakMultiple >= 2.6 && c.price <= 0.78 * peak) reason = 'trail-wide';
  else if (tape.sells >= 3 && tape.buyShare <= 0.28 && c.price <= 0.84 * peak && multiple < 1.35) reason = 'dump';
  else if (heldSlots > 900 && multiple < 1.02) reason = 'time';
  else if (heldSlots > 5200 && multiple < 1.50) reason = 'stale';
  if (!reason) return null;
  lastSellAttempt.set(mint, slot);
  cooldownUntil.set(mint, slot + 500);
  entriesOf.set(mint, (entriesOf.get(mint) || 0) + 1);
  return { side: 'sell', mint, token_amount: pos.tokensExact, max_slippage_bps: 6000 };
}

// Score a coin that is not held. Zero means "not now"; higher is a cleaner
// confirmed-momentum setup. `explore` loosens the gates late in the run if
// too few distinct coins have been traded for the guardrail.
function entryScore(c, slot, explore) {
  if (c.complete || held.has(c.mint) || pendingMint.has(c.mint)) return 0;
  if ((entriesOf.get(c.mint) || 0) >= 2) return 0;
  if (slot < (cooldownUntil.get(c.mint) || 0)) return 0;
  const age = c.createdSlot === null ? slot - c.firstSlot : slot - c.createdSlot;
  const realSol = c.realQuote / SOL;
  const cap = maxBuy(c);
  if (cap < (explore ? 0.012 : 0.018) * SOL) return 0;
  if (realSol < (explore ? 0.7 : 2.0) || realSol > 26) return 0;
  if (age < 4 || age > (explore ? 2600 : 650)) return 0;
  if (c.trades < (explore ? 3 : 7) || c.buyers.size < (explore ? 2 : 5)) return 0;
  if (!(c.price > 0) || !(c.firstPrice > 0)) return 0;
  const runMultiple = c.price / c.firstPrice;
  if (runMultiple < (explore ? 1.02 : 1.15) || runMultiple > 2.0) return 0;
  if (c.peakPrice > 0 && c.price < 0.85 * c.peakPrice) return 0;
  const tape = pressure(c, slot, 220);
  if (tape.buys < 2 || tape.users < (explore ? 2 : 3)) return 0;
  if (tape.buyShare < (explore ? 0.52 : 0.65)) return 0;
  if (tape.biggestShare > 0.62) return 0;
  if (tape.drift < 0.98 || tape.drift > 1.9) return 0;
  if (slot - c.lastSlot > 140) return 0;
  let score = 0;
  score += Math.min(3, Math.log(runMultiple) * 2.2);
  score += (tape.buyShare - 0.5) * 4;
  score += Math.min(1.6, tape.users / 6);
  score += Math.min(1.2, realSol / 25);
  score += Math.min(1, Math.max(0, tape.drift - 1) * 1.4);
  score -= Math.max(0, age - 1600) / 4000;
  return score;
}

function decide(batch) {
  const slot = batch.slot;
  const orders = [];
  const room = () => orders.length < caps.max_orders_per_batch;
  const send = (order) => {
    orderSeq++;
    const clientId = 'o' + orderSeq;
    pending.set(clientId, { mint: order.mint, side: order.side, slot, quote: Number(order.quote_lamports || 0) });
    pendingMint.add(order.mint);
    orders.push({ ...order, client_id: clientId });
  };

  // 1. Exits first: freeing a slot is worth more than a fresh entry.
  for (const mint of [...held.keys()]) {
    if (!room()) break;
    const order = exitOrder(mint, slot);
    if (order) send(order);
  }

  // 2. Fresh entries, best score first. Stake is the size cap (1% of the
  //    real reserve) up to a small per-coin ceiling: many small probes, no
  //    adds into strength (that tested as buying the top).
  const elapsed = slot - startSlot;
  const explore = elapsed > 12000 && boughtMints.size < 24;
  let slotsFree = caps.max_open_positions - committedCount();
  if (slotsFree > 0 && room()) {
    const ranked = [];
    for (const c of coins.values()) {
      const score = entryScore(c, slot, explore);
      if (score > 0) ranked.push({ c, score });
    }
    ranked.sort((a, b) => b.score - a.score || (a.c.mint < b.c.mint ? -1 : 1));
    for (const { c, score } of ranked) {
      if (slotsFree <= 0 || !room()) break;
      const ceiling = (explore ? 0.035 : 0.045) * SOL;
      const amount = Math.min(maxBuy(c) * 0.98, ceiling, freeCash() - txFee);
      if (amount < 0.012 * SOL) continue;
      if (!entrySlotOf.has(c.mint)) entrySlotOf.set(c.mint, slot);
      send({ side: 'buy', mint: c.mint, quote_lamports: String(Math.floor(amount)), max_slippage_bps: 2500 });
      slotsFree--;
    }
  }
  return orders;
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.type === 'hello') {
      caps = msg.caps || caps;
      cash = Number(msg.capital.lamports);
      txFee = Number(msg.fees.base_fee_lamports) + Number(msg.fees.priority_fee_lamports);
    } else if (msg.type === 'batch') {
      applyBatch(msg);
      const orders = decide(msg);
      process.stdout.write(JSON.stringify({ type: 'reply', seq: msg.seq, orders }) + '\n');
    } else if (msg.type === 'done') {
      process.exit(0);
    }
  }
});
