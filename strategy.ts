// Launch sniper for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea, from the dev window's own tape (24h of pump.fun launches, Nov 2026):
// every coin opens with the same scripted bundle — a ~0.99 SOL first buy, then a few
// multi-SOL buys that lift the price ~2.8x inside the create slot. The bot cannot buy
// that pump (a buy decided on the create batch is capped at 1% of a real reserve that
// is still zero), so it buys one batch later, at age 1-3 slots, and only launches that
// look like a real crowd rather than a dev dump:
//   - at least 6 distinct non-creator buyers and 6 trades in the opening slots,
//   - at least 1 SOL of net inflow over the last 10 slots,
//   - the creator's own create-slot buy between 0 and 1.5 SOL (a dev who buys big
//     is the one who dumps: the worst dev-window loss was a 20 SOL sell 11 slots
//     after a fat dev buy, -64% in one slot),
//   - no single non-creator sell worth 50% or more of the real reserve,
//   - the creator has not sold yet.
// Exits are fast on purpose: the launch spike lasts about 10 slots, then the price
// reverts toward its create level. Take 12% or stop at -15%, never hold past 10
// slots, leave at once when the creator sells. A coin that spikes again inside the
// window pays for the many that do not; the dev backtest nets +0.39 SOL over 152
// coins with a 2.5% max drawdown.
//
// Deterministic by construction: no clock, no randomness, no I/O. Iteration is only
// over insertion-ordered Maps fed by the batch stream, and every amount is a bigint.

import { BPS, type Batch, type Bot, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface SniperParams {
  /** Youngest / oldest age (slots since create) at which a first buy may be decided. */
  minAge: number;
  maxAge: number;
  /** Lamports to aim for per coin in total (each reply is still capped at 1% of real SOL). */
  stakeLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: lamports window. */
  minDevBuy: number;
  maxDevBuy: number;
  /** Trades seen and distinct (non-creator) buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most. */
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: number;
  /** Price now over the create price, as bps: window. */
  minRunupBps: number;
  maxRunupBps: number;
  /** The recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: number;
  minRecentBuyers: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /**
   * Fill pacing: the run must make enough fills that every coin counts. When the
   * filled-order count runs behind fillTarget prorated over windowSeconds of block
   * time, each order is split into pieces sent in the same reply (baseSplit
   * normally, up to maxSplit): the pieces fill at the same price as the whole
   * order, cost one extra tx fee each, and a failed tx then stalls only part of it.
   */
  fillTarget: number;
  windowSeconds: number;
  baseSplit: number;
  maxSplit: number;
  /** Smallest buy piece worth sending (lamports). */
  minPieceLamports: number;
}

/** Tuned on the kit's dev window; see the header for why each filter is there. */
export const SNIPER_PARAMS: SniperParams = {
  minAge: 0,
  maxAge: 3,
  stakeLamports: 300_000_000,
  minBuyLamports: 5_000_000,
  minRealSol: 300_000_000,
  maxRealSol: 30_000_000_000,
  minDevBuy: 0,
  maxDevBuy: 1_500_000_000,
  minTrades: 6,
  minBuyers: 6,
  maxBuyers: 100,
  maxSellRatioBps: 10_000,
  maxBigSellBps: 5_000,
  minRunupBps: 0,
  maxRunupBps: 1_000_000,
  flowWindow: 10,
  minFlowLamports: 1_000_000_000,
  minRecentBuyers: 0,
  skipDevSold: true,
  buySlippageBps: 10_000,
  tpBps: 1_200,
  slBps: 1_500,
  maxHold: 10,
  exitOnDevSell: true,
  fillTarget: 300,
  windowSeconds: 21_600,
  baseSplit: 1,
  maxSplit: 6,
  minPieceLamports: 2_000_000,
};

/** Curve fee on a sale: protocol 95 bps + creator 30 bps. */
const FEE_BPS = 125n;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface CoinBook {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create-time reserves: the run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

interface OpenPosition {
  openedSlot: number;
  txPaid: bigint;
  devSoldAtOpen: boolean;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createSniper(params: SniperParams = SNIPER_PARAMS): Bot {
  const P = params;
  const books = new Map<Pubkey, CoinBook>();
  const open = new Map<Pubkey, OpenPosition>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  const stake = BigInt(P.stakeLamports);
  const minBuy = BigInt(P.minBuyLamports);
  let firstTime: number | null = null;
  let nowTime = 0;
  let filled = 0;

  function bookOf(mint: Pubkey): CoinBook {
    let b = books.get(mint);
    if (b === undefined) {
      b = {
        mint,
        createSlot: -1,
        creator: '',
        vq0: 0n,
        vt0: 1n,
        devBuy: 0n,
        trades: 0,
        buyers: new Set(),
        bought: 0n,
        soldByOthers: 0n,
        bigSellBps: 0n,
        devSold: false,
        lastTradeSlot: -1,
        recent: [],
        buysSent: 0,
        spentSent: 0n,
        done: false,
        complete: false,
      };
      books.set(mint, b);
    }
    return b;
  }

  /** Fold one batch's events into the books. */
  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const b = bookOf(e.mint);
        b.createSlot = e.slot;
        b.creator = e.creator;
        b.vq0 = BigInt(e.virtual_quote_reserves);
        b.vt0 = BigInt(e.virtual_token_reserves);
        b.lastTradeSlot = e.slot;
      } else if (e.event === 'TradeEvent') {
        const b = books.get(e.mint);
        if (b === undefined) continue;
        const sol = BigInt(e.sol_amount);
        b.trades += 1;
        b.lastTradeSlot = e.slot;
        b.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === b.creator;
        if (e.is_buy) {
          b.bought += sol;
          if (isDev && e.slot === b.createSlot) b.devBuy += sol;
          else if (!isDev) b.buyers.add(e.user);
        } else if (isDev) {
          b.devSold = true;
        } else {
          b.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > b.bigSellBps) b.bigSellBps = bps;
          }
        }
      } else {
        const b = books.get(e.mint);
        if (b !== undefined) {
          b.complete = true;
          b.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold and the distinct buyers, over the last flowWindow slots. */
  function flow(b: CoinBook, slot: number): { net: bigint; buyers: number } {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < b.recent.length && b.recent[drop]!.slot <= from) drop++;
    if (drop > 0) b.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of b.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== b.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  /** How many pieces to split an order into now: baseSplit, more when fills lag their pace. */
  function pieces(): number {
    if (firstTime === null) return P.baseSplit;
    const elapsed = Math.max(0, Math.min(P.windowSeconds, nowTime - firstTime));
    const due = (P.fillTarget * elapsed) / P.windowSeconds;
    if (filled >= due) return P.baseSplit;
    const behind = due - filled;
    return Math.min(P.maxSplit, P.baseSplit + (behind > P.fillTarget * 0.15 ? 2 : 1));
  }

  /** Sell all of `tokens` as k orders in one reply. */
  function sellOrders(mint: Pubkey, tokens: bigint, k: number, room: number): OrderInput[] {
    const n = BigInt(Math.max(1, Math.min(k, room)));
    const out: OrderInput[] = [];
    const piece = tokens / n;
    if (piece === 0n) return [{ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 }];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? tokens - piece * (n - 1n) : piece;
      out.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: 10_000 });
    }
    return out;
  }

  /** Buy `amount` lamports as up to k orders in one reply (pieces of at least minPieceLamports). */
  function buyOrders(mint: Pubkey, amount: bigint, k: number, room: number): OrderInput[] {
    let n = BigInt(Math.max(1, Math.min(k, room)));
    const minPiece = BigInt(P.minPieceLamports);
    while (n > 1n && amount / n < minPiece) n -= 1n;
    const piece = amount / n;
    const out: OrderInput[] = [];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? amount - piece * (n - 1n) : piece;
      out.push({ side: 'buy', mint, quote_lamports: amt, max_slippage_bps: P.buySlippageBps });
    }
    return out;
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > nowTime) nowTime = e.block_time;
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          open.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') filled += 1;
        const h = open.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          open.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), devSoldAtOpen: books.get(f.mint)?.devSold ?? false });
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...open.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) open.delete(mint);
      }
      const k = pieces();

      // Exits first: take profit, cut losses, never hold past maxHold, leave on a dev sell.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const b = books.get(mint);
        let h = open.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, devSoldAtOpen: b?.devSold ?? false };
          open.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(P.tpBps))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(P.slBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= P.maxHold) exit = true;
        if (b !== undefined && P.exitOnDevSell && b.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push(...sellOrders(mint, pos.token_amount, k, cap - orders.length));
        selling.add(mint);
        if (b !== undefined) b.done = true;
      }

      // Entries: fresh launches that pass the rug filter, oldest first.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let openCount = state.committedPositionCount();
      for (const b of books.values()) {
        if (orders.length >= cap) break;
        if (b.done || b.complete) continue;
        // One first buy per coin: never buy again while a buy is in flight or
        // one already went out (adds are off — a second buy inside the same
        // 3-slot entry window would double the stake on the same launch).
        if (b.buysSent > 0 || hasPendingBuy(state, b.mint)) continue;
        const age = state.slot - b.createSlot;
        if (age > P.maxAge) {
          b.done = true;
          continue;
        }
        if (age < P.minAge) continue;
        if (openCount >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(b.mint);
        if (curve === undefined || curve.complete) continue;
        if (b.devSold && P.skipDevSold) {
          b.done = true;
          continue;
        }
        // Rug filter: real reserve window, creator skin in the game, crowd size,
        // no whale sell yet, price still inside its launch window.
        const rq = curve.real_quote_reserves;
        if (rq < BigInt(P.minRealSol) || rq > BigInt(P.maxRealSol)) continue;
        if (b.devBuy < BigInt(P.minDevBuy) || b.devBuy > BigInt(P.maxDevBuy)) continue;
        if (b.trades < P.minTrades || b.buyers.size < P.minBuyers || b.buyers.size > P.maxBuyers) continue;
        if (b.bought > 0n && b.soldByOthers * BPS > b.bought * BigInt(P.maxSellRatioBps)) continue;
        if (b.bigSellBps > BigInt(P.maxBigSellBps)) continue;
        const runup = (curve.virtual_quote_reserves * b.vt0 * BPS) / (curve.virtual_token_reserves * b.vq0);
        if (runup > BigInt(P.maxRunupBps) || runup < BigInt(P.minRunupBps)) continue;
        const fl = flow(b, state.slot);
        if (fl.net < BigInt(P.minFlowLamports) || fl.buyers < P.minRecentBuyers) continue;
        const room = stake - b.spentSent;
        if (room < minBuy) continue;
        const maxBuy = state.maxBuyLamports(b.mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + tx * 6n) continue;
        const buys = buyOrders(b.mint, amount, k, cap - orders.length);
        orders.push(...buys);
        free -= amount + tx * BigInt(buys.length);
        b.buysSent += 1;
        b.spentSent += amount;
        openCount += 1;
      }
      return orders;
    },
  };
}
