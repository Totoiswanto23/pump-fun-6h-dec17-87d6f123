// Broad-flow momentum paper bot for make.fun pumpfun-replay/v2 (Dec 17 sprint).
//
// Idea: on pump.fun most fresh coins die quietly; the ones that keep moving
// first show wide, one-sided flow -- many distinct buyers, buy volume
// dominating sell volume, and a steady (not vertical) upward drift while the
// real SOL reserve is still small. This bot only buys that shape, risks a
// modest ticket (0.055-0.070 SOL of the 10 SOL paper book, scaled by flow
// score), and takes profit quickly behind a trailing stop. A tight stop-loss, a
// stale-flow exit and a hard time limit are the backstops. Late in the run,
// small probe tickets on fresh active mints keep the distinct-mint guardrail
// (a >= 0.01 SOL round trip on >= 20 coins) comfortably cleared, and an
// equity brake shrinks tickets if the book slips.
//
// Deterministic: no clock, no randomness, no environment reads. Every
// decision is a pure function of the batches the harness sends, so the two
// grading executions produce byte-identical action logs.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

// ---- entry filter (rolling window over each mint's trades) ----
const WINDOW_SLOTS = 900; // look back this many slots
const MIN_WINDOW_TRADES = 30;
const MIN_UNIQUE_BUYERS = 22;
const MIN_BUY_SHARE = 0.88; // buy volume / total volume in window
const MIN_BUY_VOLUME_SOL = 10;
const MIN_DRIFT = 1.12; // price now / price at window start
const MAX_DRIFT = 1.45; // already vertical: too late, skip
const MIN_REAL_RESERVE_SOL = 4;
const MAX_REAL_RESERVE_SOL = 35;

// ---- sizing / pacing ----
const TICKET_MIN_SOL = 0.055;
const TICKET_MAX_SOL = 0.07;
const ENTRY_GAP_SLOTS = 1700; // min slots between main entries
const BUY_SLIPPAGE_BPS = 1500;
const SELL_SLIPPAGE_BPS = 5000; // exits must land; price already moved

// ---- exits (multiples of entry price, fees included in cost) ----
const TAKE_PROFIT = 1.2;
const STOP_LOSS = 0.92;
const TRAIL_ARM = 1.18; // trailing stop arms once peak ratio reaches this
const TRAIL_GIVEBACK = 0.9; // sell if price falls to 85% of the peak
const MAX_HOLD_SLOTS = 3600;
const STALE_SLOTS = 400; // no trade on the mint for this long: get out

// ---- guardrail probes ----
const PROBE_AFTER_SLOTS = 14000; // elapsed slots before probes may start
const PROBE_TARGET_MINTS = 26; // probe until this many distinct mints bought
const PROBE_TICKET_SOL = 0.012;
const PROBE_MIN_BUY_SHARE = 0.5;
const PROBE_MIN_WINDOW_TRADES = 4;
const PROBE_HOLD_SLOTS = 200;
const PROBE_GAP_SLOTS = 250;

// ---- equity brake (SOL) ----
const BRAKE_SOFT_SOL = 9.4; // below: tickets x 0.65
const BRAKE_HARD_SOL = 8.8; // below: probes only, no main entries

interface TradeMark {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: string;
  price: number; // virtual quote per virtual token, post-trade
}

interface MintFlow {
  trades: TradeMark[];
  lastTradeSlot: number;
}

interface HeldInfo {
  entrySlot: number;
  peakRatio: number;
  probe: boolean;
}

const flows = new Map<string, MintFlow>();
const held = new Map<string, HeldInfo>();
const attempted = new Set<string>(); // mints we already sent a buy for
const bought = new Set<string>(); // mints with a filled buy
const probeMints = new Set<string>();
const sellPending = new Set<string>();
let firstSlot: number | null = null;
let lastEntrySlot = -1_000_000_000;
let lastProbeSlot = -1_000_000_000;

function solOf(lamports: bigint): number {
  return Number(lamports) / 1e9;
}

function lamportsOf(sol: number): bigint {
  return BigInt(Math.round(sol * 1e9));
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    if (firstSlot === null) firstSlot = slot;
    const elapsed = slot - firstSlot;
    const orders: OrderInput[] = [];

    // Fold fills: remember which mints really filled, clear sell pendings.
    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'filled') bought.add(f.mint);
      if (f.side === 'sell') sellPending.delete(f.mint);
    }

    // Record this batch's trades into each mint's rolling window.
    const touched = new Set<string>();
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      touched.add(e.mint);
      let flow = flows.get(e.mint);
      if (flow === undefined) {
        flow = { trades: [], lastTradeSlot: e.slot };
        flows.set(e.mint, flow);
      }
      const vt = Number(BigInt(e.virtual_token_reserves));
      const vq = Number(BigInt(e.virtual_quote_reserves));
      flow.trades.push({
        slot: e.slot,
        isBuy: e.is_buy,
        sol: Number(BigInt(e.quote_amount)) / 1e9,
        user: e.user,
        price: vt > 0 ? vq / vt : 0,
      });
      flow.lastTradeSlot = e.slot;
      const cutoff = slot - WINDOW_SLOTS;
      while (flow.trades.length > 0 && flow.trades[0].slot < cutoff) flow.trades.shift();
    }

    // ---- exits first: they free position slots for entries below ----
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (sellPending.has(mint)) continue;
      let info = held.get(mint);
      if (info === undefined) {
        info = { entrySlot: slot, peakRatio: 1, probe: probeMints.has(mint) };
        held.set(mint, info);
      }
      const vt = Number(curve.virtual_token_reserves);
      const vq = Number(curve.virtual_quote_reserves);
      if (vt <= 0 || pos.token_amount <= 0n) continue;
      const priceNow = vq / vt; // lamports per token unit
      const entryPrice = Number(pos.cost_lamports) / Number(pos.token_amount);
      if (entryPrice <= 0) continue;
      const ratio = priceNow / entryPrice;
      if (ratio > info.peakRatio) info.peakRatio = ratio;
      const flow = flows.get(mint);
      const lastTrade = flow === undefined ? info.entrySlot : flow.lastTradeSlot;
      const holdLimit = info.probe ? PROBE_HOLD_SLOTS : MAX_HOLD_SLOTS;
      const shouldSell =
        ratio >= TAKE_PROFIT ||
        ratio <= STOP_LOSS ||
        (info.peakRatio >= TRAIL_ARM && ratio <= info.peakRatio * TRAIL_GIVEBACK) ||
        slot - info.entrySlot >= holdLimit ||
        slot - lastTrade >= STALE_SLOTS;
      if (shouldSell && orders.length < state.hello.caps.max_orders_per_batch) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
        sellPending.add(mint);
        held.delete(mint);
      }
    }
    // Forget held-info for positions that are gone (completed / flattened).
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint)) held.delete(mint);
    }

    // ---- equity estimate for the brake ----
    let equitySol = solOf(state.cash);
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined) continue;
      const vt = Number(curve.virtual_token_reserves);
      if (vt <= 0) continue;
      equitySol += (Number(pos.token_amount) * (Number(curve.virtual_quote_reserves) / vt)) / 1e9;
    }

    // ---- entries ----
    const maxPositions = state.hello.caps.max_open_positions;
    let committed = state.committedPositionCount();
    // Sells sent this batch will free their slots once filled; do not count
    // on them yet (the cap counts held + pending buys at fill time).
    const txFee = state.txFeeLamports();
    let freeCash = state.freeCashLamports();

    interface Candidate {
      mint: string;
      score: number;
      ticketSol: number;
      probe: boolean;
    }
    const candidates: Candidate[] = [];
    const probesWanted =
      elapsed >= PROBE_AFTER_SLOTS && bought.size + attempted.size < PROBE_TARGET_MINTS + 8
        ? bought.size < PROBE_TARGET_MINTS
        : false;

    for (const mint of touched) {
      if (attempted.has(mint) || state.positions.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const flow = flows.get(mint);
      if (flow === undefined || flow.trades.length === 0) continue;
      const reserveSol = solOf(curve.real_quote_reserves);
      let buyVol = 0;
      let sellVol = 0;
      const buyers = new Set<string>();
      for (const t of flow.trades) {
        if (t.isBuy) {
          buyVol += t.sol;
          buyers.add(t.user);
        } else {
          sellVol += t.sol;
        }
      }
      const totalVol = buyVol + sellVol;
      if (totalVol <= 0) continue;
      const buyShare = buyVol / totalVol;
      const firstPrice = flow.trades[0].price;
      const vt = Number(curve.virtual_token_reserves);
      const priceNow = vt > 0 ? Number(curve.virtual_quote_reserves) / vt : 0;
      const drift = firstPrice > 0 ? priceNow / firstPrice : 0;

      const mainShape =
        flow.trades.length >= MIN_WINDOW_TRADES &&
        buyers.size >= MIN_UNIQUE_BUYERS &&
        buyShare >= MIN_BUY_SHARE &&
        buyVol >= MIN_BUY_VOLUME_SOL &&
        drift >= MIN_DRIFT &&
        drift <= MAX_DRIFT &&
        reserveSol >= MIN_REAL_RESERVE_SOL &&
        reserveSol <= MAX_REAL_RESERVE_SOL;

      if (mainShape && equitySol >= BRAKE_HARD_SOL && slot - lastEntrySlot >= ENTRY_GAP_SLOTS) {
        // Flow score in [0,1]: wider and more one-sided flow, bigger ticket.
        const score =
          0.4 * Math.min(1, (buyShare - MIN_BUY_SHARE) / 0.12) +
          0.35 * Math.min(1, buyers.size / 45) +
          0.25 * Math.min(1, buyVol / 30);
        let ticket = TICKET_MIN_SOL + (TICKET_MAX_SOL - TICKET_MIN_SOL) * score;
        if (equitySol < BRAKE_SOFT_SOL) ticket *= 0.65;
        candidates.push({ mint, score, ticketSol: ticket, probe: false });
      } else if (
        probesWanted &&
        flow.trades.length >= PROBE_MIN_WINDOW_TRADES &&
        buyShare >= PROBE_MIN_BUY_SHARE &&
        reserveSol >= 2 &&
        slot - lastProbeSlot >= PROBE_GAP_SLOTS
      ) {
        candidates.push({
          mint,
          score: buyShare + Math.min(1, flow.trades.length / 40),
          ticketSol: PROBE_TICKET_SOL,
          probe: true,
        });
      }
    }

    // Best main candidate first; probes only fill a leftover slot.
    candidates.sort((a, b) => Number(a.probe) - Number(b.probe) || b.score - a.score);
    for (const c of candidates) {
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (committed >= maxPositions) break;
      if (!c.probe && slot - lastEntrySlot < ENTRY_GAP_SLOTS) continue;
      if (c.probe && slot - lastProbeSlot < PROBE_GAP_SLOTS) continue;
      const cap = state.maxBuyLamports(c.mint);
      let amount = lamportsOf(c.ticketSol);
      if (amount > cap) amount = cap;
      // Guardrail round trips need >= 0.01 SOL; never send a dust buy.
      if (amount < lamportsOf(0.012)) continue;
      if (freeCash < amount + txFee) continue;
      orders.push({
        side: 'buy',
        mint: c.mint,
        quote_lamports: amount,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      attempted.add(c.mint);
      if (c.probe) {
        probeMints.add(c.mint);
        lastProbeSlot = slot;
      } else {
        lastEntrySlot = slot;
      }
      freeCash -= amount + txFee;
      committed += 1;
      // One main entry per gap window; probes may share the batch.
      if (!c.probe) break;
    }

    return orders;
  },
});
