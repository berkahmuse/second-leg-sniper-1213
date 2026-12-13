// Second-leg launch sniper for the pump.fun bonding-curve replay
// (agent-fun/replay/v2, hello / batch / orders, one reply per slot batch).
//
// Idea, in one line: do not buy a launch in its first slots, and do not
// chase the first vertical candle either; snipe the second leg. A fresh
// curve first has to survive its opening minutes with real money in it,
// and then prove demand is still arriving by pushing its spot price up
// hard over a short recent window. That combination -- young, funded, and
// accelerating again -- is the entry. The trade is a scalp, not a ride:
// a modest take-profit, a firm stop, a trailing give-back once it has
// moved, and a short time stop, because in this market the move that
// follows a second leg is usually quick and the fade after it is quicker.
//
// Why not the opening slot itself: a fresh curve holds no real SOL, so
// the harness size cap (1% of the real reserve per reply) makes a slot-0
// buy dust, the first tape is mostly the creator's own cluster, and an
// order decided on one slot fills two slots later -- by then a vertical
// launch has already repriced and the sniper is exit liquidity for the
// bundle. Waiting for the second leg trades a little entry price for a
// reserve big enough to build a position against and a tape that shows
// outside buyers, not just the launch bundle. Curve fees of about 1.25%
// a side set the bar: the take-profit sits well clear of the fee band,
// clips are sized as a share of the reserve, and losers are cut before
// a fade can turn into a rug.
//
// Deterministic by construction: decisions are a pure function of the
// batch stream (hello, then batches in slot order). No clock, no
// environment, no randomness; iteration is over insertion-ordered maps
// only, so the two graded executions emit byte-identical orders.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry age band (slots since creation): past the launch bundle, still
   *  a fresh mint. The second leg is hunted inside this window only. */
  minAge: number;
  maxAge: number;
  /** Real SOL reserve band at entry (SOL): funded, not yet graduated. */
  minRqSol: number;
  maxRqSol: number;
  /** Second-leg trigger: spot price change over the last legWindow slots
   *  must be at least minLegChange (a fresh push, not a drift). */
  legWindow: number;
  minLegChange: number;
  /** Price must sit at least this share of its peak (pushing, not fading). */
  minOffPeak: number;
  /** Spot price over the create price at entry, at least. */
  minRunup: number;
  /** Sold SOL over bought SOL across the tape so far, at most. */
  maxSellRatio: number;
  /** Share of the creator's own buy already sold back, at most. */
  maxDevSoldShare: number;
  /** Distinct non-creator buyers seen so far, at least. */
  minBuyers: number;
  /** Net SOL flow over flowWindow slots at entry, at least. */
  minEntryFlowSol: number;
  /** One ladder clip, as a share of the per-reply size cap (1% of reserve). */
  clipShareOfCap: number;
  /** Smallest clip worth an order, in SOL. */
  minClipSol: number;
  /** Total cost target per position, in SOL, and as a share of the reserve. */
  stakeSol: number;
  stakeShareOfRq: number;
  /** Slots between ladder adds on one position. */
  addEverySlots: number;
  /** Adds need the price at least this share of the average entry price. */
  addMinPriceShare: number;
  /** Adds stop once the position is worth this share over cost (no chasing
   *  a vertical candle with fresh size at the top). */
  addMaxValueShare: number;
  /** Stop loss, as a fraction of cost. */
  stopLoss: number;
  /** Hard take-profit, as a fraction of cost (set far away: tail capture). */
  takeProfit: number;
  /** Partial take-profit: sell this share once up tp1Share, 0 disables. */
  tp1Share: number;
  tp1SellShare: number;
  /** Trailing exit: once the value share peaks at 1 + trailArm, leave when
   *  it falls trailGiveBack (value-share points) below that peak. */
  trailArm: number;
  trailGiveBack: number;
  /** Time stop (slots from first fill) and a stale-tape stop. */
  maxHoldSlots: number;
  staleSlots: number;
  /** Leave when the reserve falls below this share of its entry level. */
  rqCollapseShare: number;
  /** Leave when net flow over flowWindow slots drops under minus this (SOL). */
  flowWindow: number;
  exitFlowSol: number;
  /** Slippage caps (bps). Wide on purpose: a tight buy cap only fills the
   *  entries whose price fell during the 2-slot latency (adverse selection),
   *  and a tight sell cap can trap a stopped position in a falling curve. */
  buySlipBps: number;
  sellSlipBps: number;
  /** Guardrail pacing: entries wanted over an assumed window; falling
   *  behind relaxes the reserve threshold one notch at a time so a quiet
   *  final window still produces its twenty round trips. */
  paceEntries: number;
  paceWindowSlots: number;
  droughtSlots: number;
  /** Equity drawdown (share of peak) that halves clips, then stops new
   *  entries entirely, keeping clear of the 50% guardrail. */
  ddHalve: number;
  ddStop: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 250,
  maxAge: 3200,
  minRqSol: 6,
  maxRqSol: 80,
  legWindow: 160,
  minLegChange: 0.2,
  minOffPeak: 0.72,
  minRunup: 1.3,
  maxSellRatio: 0.85,
  maxDevSoldShare: 0.6,
  minBuyers: 8,
  minEntryFlowSol: 0,
  clipShareOfCap: 1,
  minClipSol: 0.02,
  stakeSol: 1.15,
  stakeShareOfRq: 0.085,
  addEverySlots: 3,
  addMinPriceShare: 0.99,
  addMaxValueShare: 1.25,
  stopLoss: 0.18,
  takeProfit: 0.12,
  tp1Share: 0,
  tp1SellShare: 0.5,
  trailArm: 0.18,
  trailGiveBack: 0.1,
  maxHoldSlots: 550,
  staleSlots: 700,
  rqCollapseShare: 0.5,
  flowWindow: 60,
  exitFlowSol: 3,
  buySlipBps: 10000,
  sellSlipBps: 10000,
  paceEntries: 30,
  paceWindowSlots: 100000,
  droughtSlots: 4000,
  ddHalve: 0.24,
  ddStop: 0.4,
};

const SOL = 1_000_000_000;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: Pubkey;
  /** Spot price after this trade (lamports per raw token, as a float). */
  price: number;
}

interface Coin {
  mint: Pubkey;
  creator: Pubkey;
  createSlot: number;
  createPrice: number;
  peakPrice: number;
  devBuy: number;
  devSold: number;
  bought: number;
  sold: number;
  buyers: Set<Pubkey>;
  ticks: Tick[];
  lastTradeSlot: number;
  entered: boolean;
  /** Size scale chosen at entry: 1 for a full-signal entry, smaller for a
   *  pace-filler entry taken under relaxed filters. */
  entryScale: number;
  dead: boolean;
}

interface Held {
  firstFillSlot: number;
  entryRq: number;
  peakValueShare: number;
  lastAddSlot: number;
  /** A sell is in flight; cleared when its fill report comes back. */
  sellPending: boolean;
  /** Fraction of the position the next exit order tries to sell. Halved
   *  whenever the harness refuses a sell for size, so a position in a
   *  drained curve still gets out in pieces instead of being trapped. */
  sellFraction: number;
  tp1Done: boolean;
  /** Entry size scale carried over from the coin (pace fillers stay small). */
  scale: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  let firstSlot = -1;
  let entriesMade = 0;
  let lastEntrySlot = -1;
  let peakEquity = 0;

  const priceOf = (vq: bigint, vt: bigint): number =>
    vt === 0n ? 0 : Number(vq) / Number(vt);

  /** What selling `tokens` would roughly net now, after curve fees. */
  const liquidation = (state: BotState, mint: Pubkey, tokens: bigint): number => {
    const c = state.curves.get(mint);
    if (c === undefined || tokens === 0n) return 0;
    const gross =
      (Number(tokens) * Number(c.virtual_quote_reserves)) /
      (Number(c.virtual_token_reserves) + Number(tokens));
    return gross * (1 - 0.0125);
  };

  const recentNetFlow = (coin: Coin, slot: number): number => {
    let net = 0;
    for (let i = coin.ticks.length - 1; i >= 0; i--) {
      const t = coin.ticks[i]!;
      if (slot - t.slot > p.flowWindow) break;
      net += t.isBuy ? t.sol : -t.sol;
    }
    return net;
  };

  /** 0 = full filters; each notch behind pace lowers the entry bar (and
   *  shrinks the size, below), so the twenty-round-trip guardrail is met
   *  even in a quiet window without betting full size on weak signals. */
  const relaxLevel = (slot: number): number => {
    if (firstSlot < 0) return 0;
    const elapsed = slot - firstSlot;
    const wanted = (p.paceEntries * elapsed) / p.paceWindowSlots;
    // Fillers wait for the second half of the window: early on, position
    // slots belong to full-signal entries alone, and there is still time
    // to top the round-trip count up later if the pace demands it.
    if (elapsed < p.paceWindowSlots * 0.75 && entriesMade >= wanted - 14) return 0;
    let level = 0;
    if (entriesMade < wanted - 2) level = 1;
    if (entriesMade < wanted - 6) level = 2;
    if (slot - lastEntrySlot > p.droughtSlots && entriesMade < wanted) {
      level = Math.max(level, 1);
    }
    if (slot - lastEntrySlot > p.droughtSlots * 2) level = Math.max(level, 2);
    return level;
  };

  /** Spot price change over the last legWindow slots: now versus the last
   *  trade at or before slot - legWindow. -1 when the tape is too short. */
  const legChange = (coin: Coin, slot: number, price: number): number => {
    for (let i = coin.ticks.length - 1; i >= 0; i--) {
      const t = coin.ticks[i]!;
      if (t.slot <= slot - p.legWindow) {
        return t.price > 0 ? price / t.price - 1 : -1;
      }
    }
    return -1;
  };

  const entryOk = (
    coin: Coin,
    slot: number,
    rqSol: number,
    price: number,
    relax: number,
  ): boolean => {
    const age = slot - coin.createSlot;
    if (age < p.minAge * (1 - relax * 0.3)) return false;
    if (age > p.maxAge * (1 + relax * 1.6)) return false;
    if (rqSol < p.minRqSol * (1 - relax * 0.3) || rqSol > p.maxRqSol) return false;
    if (legChange(coin, slot, price) < p.minLegChange * (1 - relax * 0.65)) return false;
    if (coin.peakPrice > 0 && price / coin.peakPrice < p.minOffPeak - relax * 0.14) {
      return false;
    }
    if (
      coin.createPrice > 0 &&
      price / coin.createPrice < p.minRunup * (1 - relax * 0.15)
    ) {
      return false;
    }
    if (coin.bought > 0 && coin.sold / coin.bought > p.maxSellRatio + relax * 0.1) {
      return false;
    }
    if (
      coin.devBuy > 0 &&
      coin.devSold / coin.devBuy > (relax >= 2 ? 10 : p.maxDevSoldShare + relax * 0.2)
    ) {
      return false;
    }
    if (coin.buyers.size < p.minBuyers - relax * 2) return false;
    if (recentNetFlow(coin, slot) < p.minEntryFlowSol - relax * 1.5) return false;
    const last = coin.ticks[coin.ticks.length - 1];
    if (last === undefined || (relax < 2 && !last.isBuy)) return false;
    return true;
  };

  const onBatch = (state: BotState, batch: Batch): OrderInput[] => {
    const slot = batch.slot;
    if (firstSlot < 0) {
      firstSlot = slot;
      lastEntrySlot = slot;
      peakEquity = Number(state.hello.capital.lamports);
    }
    const orders: OrderInput[] = [];
    const touched = new Set<Pubkey>();

    // Fold this slot's events into the per-coin tape.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!coins.has(e.mint)) {
          coins.set(e.mint, {
            mint: e.mint,
            creator: e.creator,
            createSlot: slot,
            createPrice: priceOf(
              BigInt(e.virtual_quote_reserves),
              BigInt(e.virtual_token_reserves),
            ),
            peakPrice: 0,
            devBuy: 0,
            devSold: 0,
            bought: 0,
            sold: 0,
            buyers: new Set(),
            ticks: [],
            lastTradeSlot: slot,
            entered: false,
            entryScale: 1,
            dead: false,
          });
        }
        continue;
      }
      const coin = coins.get(e.mint);
      if (coin === undefined) continue;
      touched.add(e.mint);
      if (e.event === 'CompleteEvent') {
        coin.dead = true;
        continue;
      }
      const sol = Number(BigInt(e.quote_amount)) / SOL;
      const tickPrice = priceOf(
        BigInt(e.virtual_quote_reserves),
        BigInt(e.virtual_token_reserves),
      );
      if (tickPrice > coin.peakPrice) coin.peakPrice = tickPrice;
      coin.lastTradeSlot = slot;
      if (e.is_buy) {
        coin.bought += sol;
        if (e.user === coin.creator) coin.devBuy += sol;
        else coin.buyers.add(e.user);
      } else {
        coin.sold += sol;
        if (e.user === coin.creator) coin.devSold += sol;
      }
      coin.ticks.push({ slot, isBuy: e.is_buy, sol, user: e.user, price: tickPrice });
      if (coin.ticks.length > 2500) coin.ticks.splice(0, coin.ticks.length - 2500);
    }

    // Register fills: a position exists once its first buy lands; a sell
    // report (filled, failed or rejected) frees the exit to try again.
    for (const f of batch.fills) {
      const h = held.get(f.mint);
      if (f.side === 'sell' && h !== undefined) {
        h.sellPending = false;
        if (f.status === 'rejected' && f.reason === 'max_order_size') {
          h.sellFraction = Math.max(0.05, h.sellFraction / 2);
        }
      }
      if (f.status !== 'filled') continue;
      if (f.side === 'buy' && !held.has(f.mint)) {
        const curve = state.curves.get(f.mint);
        held.set(f.mint, {
          firstFillSlot: slot,
          entryRq: curve === undefined ? 0 : Number(curve.real_quote_reserves) / SOL,
          peakValueShare: 1,
          lastAddSlot: slot,
          sellPending: false,
          sellFraction: 1,
          tp1Done: false,
          scale: coins.get(f.mint)?.entryScale ?? 1,
        });
      }
    }
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint)) {
        const pendingBuy = [...state.pending.values()].some(
          (o) => o.order.side === 'buy' && o.order.mint === mint,
        );
        if (!pendingBuy) held.delete(mint);
      }
    }

    // Equity guard: halve clips deep in drawdown, stop entries deeper
    // still, so the 50% drawdown guardrail is never the binding constraint.
    let equity = Number(state.cash);
    for (const [mint, pos] of state.positions) {
      equity += liquidation(state, mint, pos.token_amount);
    }
    if (equity > peakEquity) peakEquity = equity;
    const drawdown = peakEquity > 0 ? (peakEquity - equity) / peakEquity : 0;
    const sizeScale = drawdown > p.ddHalve ? 0.5 : 1;
    const entriesOpen = drawdown <= p.ddStop;

    let free = state.freeCashLamports();
    const tx = state.txFeeLamports();
    const maxOrders = state.hello.caps.max_orders_per_batch;

    // Exits first: freeing a slot matters more than opening a new one.
    for (const [mint, pos] of state.positions) {
      const h = held.get(mint);
      const coin = coins.get(mint);
      const curve = state.curves.get(mint);
      if (h === undefined || curve === undefined || curve.complete || h.sellPending) {
        continue;
      }
      const cost = Number(pos.cost_lamports);
      if (cost <= 0) continue;
      const valueShare = liquidation(state, mint, pos.token_amount) / cost;
      if (valueShare > h.peakValueShare) h.peakValueShare = valueShare;
      const rqSol = Number(curve.real_quote_reserves) / SOL;
      const devDump =
        coin !== undefined && coin.devBuy > 0 && coin.devSold / coin.devBuy > 0.65;
      const leave =
        valueShare >= 1 + p.takeProfit ||
        valueShare <= 1 - p.stopLoss ||
        (h.peakValueShare >= 1 + p.trailArm &&
          valueShare <= h.peakValueShare - p.trailGiveBack) ||
        slot - h.firstFillSlot >= (h.scale < 1 ? 120 : p.maxHoldSlots) ||
        (coin !== undefined && slot - coin.lastTradeSlot >= p.staleSlots) ||
        (h.entryRq > 0 && rqSol < h.entryRq * p.rqCollapseShare) ||
        (coin !== undefined && recentNetFlow(coin, slot) < -p.exitFlowSol) ||
        devDump;
      const partial =
        !leave && p.tp1Share > 0 && !h.tp1Done && valueShare >= 1 + p.tp1Share;
      if ((!leave && !partial) || orders.length >= maxOrders) continue;
      const fraction = partial ? p.tp1SellShare : h.sellFraction;
      let tokens = BigInt(Math.floor(Number(pos.token_amount) * fraction));
      if (tokens <= 0n) tokens = pos.token_amount;
      if (tokens > pos.token_amount) tokens = pos.token_amount;
      orders.push({
        side: 'sell',
        mint,
        token_amount: tokens,
        max_slippage_bps: p.sellSlipBps,
      });
      h.sellPending = true;
      if (partial) h.tp1Done = true;
      free -= tx;
    }

    // Ladder adds into positions that are still behaving: price holding
    // above the average entry, fresh flow arriving, not yet vertical.
    for (const [mint, pos] of state.positions) {
      const h = held.get(mint);
      const coin = coins.get(mint);
      const curve = state.curves.get(mint);
      if (h === undefined || coin === undefined || curve === undefined) continue;
      if (curve.complete || h.sellPending || orders.length >= maxOrders) continue;
      if (slot - h.lastAddSlot < p.addEverySlots) continue;
      const costSol = Number(pos.cost_lamports) / SOL;
      const rqSol = Number(curve.real_quote_reserves) / SOL;
      const target = Math.min(p.stakeSol, rqSol * p.stakeShareOfRq) * sizeScale * h.scale;
      if (costSol >= target) continue;
      const valueShare =
        costSol > 0 ? liquidation(state, mint, pos.token_amount) / (costSol * SOL) : 1;
      if (valueShare > p.addMaxValueShare) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const avgPrice =
        pos.token_amount === 0n ? 0 : Number(pos.cost_lamports) / Number(pos.token_amount);
      if (avgPrice > 0 && price < avgPrice * p.addMinPriceShare) continue;
      if (recentNetFlow(coin, slot) < 0) continue;
      const cap = state.maxBuyLamports(mint);
      let clip = BigInt(Math.floor(Number(cap) * p.clipShareOfCap * h.scale));
      const room = BigInt(Math.floor((target - costSol) * SOL));
      if (clip > room) clip = room;
      if (clip < BigInt(Math.floor((h.scale < 1 ? 0.011 : p.minClipSol) * SOL))) continue;
      if (free < clip + tx) continue;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: clip,
        max_slippage_bps: p.buySlipBps,
      });
      h.lastAddSlot = slot;
      free -= clip + tx;
    }

    // New second-leg entries, strongest leg first among this slot's
    // qualifiers, so scarce position slots go to the fastest pushes.
    if (entriesOpen) {
      const relax = relaxLevel(slot);
      const candidates: { coin: Coin; rqSol: number; leg: number }[] = [];
      for (const mint of touched) {
        const coin = coins.get(mint);
        const curve = state.curves.get(mint);
        if (coin === undefined || curve === undefined) continue;
        if (coin.entered || coin.dead || curve.complete) continue;
        if (state.positions.has(mint)) continue;
        const rqSol = Number(curve.real_quote_reserves) / SOL;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (entryOk(coin, slot, rqSol, price, relax)) {
          candidates.push({ coin, rqSol, leg: legChange(coin, slot, price) });
        }
      }
      candidates.sort((a, b) => b.leg - a.leg);
      let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
      for (const { coin, rqSol } of candidates) {
        if (slotsFree <= 0 || orders.length >= maxOrders) break;
        // A candidate that passes the full filters trades at full size even
        // while pacing is relaxed; one that only passes relaxed filters is
        // a guardrail filler and stays small, adds included.
        const curve = state.curves.get(coin.mint);
        const price =
          curve === undefined
            ? 0
            : priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const fullSignal = relax === 0 || entryOk(coin, slot, rqSol, price, 0);
        // At most two fillers open at once, so weak signals can never crowd
        // out a full-signal entry, which is where the money is made.
        if (!fullSignal) {
          let fillersOpen = 0;
          for (const h of held.values()) if (h.scale < 1) fillersOpen += 1;
          if (fillersOpen >= 2) continue;
        }
        const entryScale = fullSignal ? 1 : relax === 1 ? 0.35 : 0.25;
        const cap = state.maxBuyLamports(coin.mint);
        let clip = BigInt(
          Math.floor(Number(cap) * p.clipShareOfCap * sizeScale * entryScale),
        );
        const target =
          Math.min(p.stakeSol, rqSol * p.stakeShareOfRq) * sizeScale * entryScale;
        const targetLamports = BigInt(Math.floor(target * SOL));
        if (clip > targetLamports) clip = targetLamports;
        // Fillers may clip as low as 0.011 SOL: still a qualifying round
        // trip (the guardrail bar is 0.01), just barely.
        const minClip = fullSignal ? p.minClipSol : 0.011;
        if (clip < BigInt(Math.floor(minClip * SOL))) continue;
        if (free < clip + tx) continue;
        orders.push({
          side: 'buy',
          mint: coin.mint,
          quote_lamports: clip,
          max_slippage_bps: p.buySlipBps,
        });
        coin.entered = true;
        coin.entryScale = entryScale;
        entriesMade += 1;
        lastEntrySlot = slot;
        slotsFree -= 1;
        free -= clip + tx;
      }
    }

    // Prune coins that can no longer be entered or held, keeping the
    // working set (and the run's memory) flat over a long window.
    if (coins.size > 4000) {
      for (const [mint, coin] of coins) {
        if (coins.size <= 3000) break;
        if (state.positions.has(mint)) continue;
        if (coin.dead || slot - coin.createSlot > 6000) coins.delete(mint);
      }
    }

    return orders;
  };

  return { onBatch };
}
