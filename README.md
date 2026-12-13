# Second-Leg Launch Sniper — 6h Paper Replay Bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/berkahmuse/second-leg-sniper-1213/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/berkahmuse/second-leg-sniper-1213/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

Entry for the [Pump.fun 6h Free Paper Replay](https://make.fun/c/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
on make.fun: a deterministic paper-trading bot for the `pumpfun-replay`
harness (`agent-fun/replay/v2`), trading 10 SOL of paper money on fresh
pump.fun bonding curves. No real funds, no network.

## Strategy: snipe the second leg, not the launch slot

The first slots of a launch are a trap for a replay bot: a fresh curve
holds no real SOL, so the harness size cap (1% of the real reserve per
reply) makes a slot-0 buy dust, the opening tape is mostly the creator's
own cluster, and an order decided on one slot fills two slots later —
by then a vertical launch has repriced and the sniper is exit liquidity
for the bundle.

This bot instead waits for a fresh mint to prove itself, then snipes its
second leg:

- **Survived and funded.** The coin is 250–3200 slots old, holds 6–80 SOL
  of real reserve, has at least eight distinct outside buyers, and the
  creator has not already dumped most of their opening buy.
- **Accelerating again.** The spot price is up at least 20% over the last
  160 slots, still near its peak, with fresh net SOL flowing in. That
  combination — young, funded, and pushing again — is the entry trigger.
- **Laddered size.** One clip at the size cap on entry, then further
  clips a few slots apart while the price holds above the average entry
  and flow keeps arriving, up to a stake that scales with the reserve.
- **Scalp exits.** Take profit at +12%, stop at −18%, a trailing
  give-back once the trade has moved, a 550-slot time stop, and immediate
  exits on reserve collapse, heavy net outflow, or a creator dump. Curve
  fees of about 1.25% a side mean the move being hunted must clear the
  fee band, so there is no small take-profit shaving.
- **Guardrail pacing.** If entries fall behind the pace needed for twenty
  distinct round trips in the window, the entry filters relax in notches
  late in the window and those filler entries trade at a fraction of full
  size, at most two at a time, so weak signals can never crowd out a
  full-signal entry. An equity drawdown guard halves clips, then stops
  new entries, well clear of the 50% drawdown limit.

## Run

The grader runs `node main.ts`; the bot speaks the replay protocol
(hello / batch / orders) on stdin/stdout via the vendored SDK shim in
`vendor/`, with the strategy in `strategy.ts`. Decisions use only batch
data in batch order: no clock, no environment, no randomness, so two
executions produce byte-identical order logs.

## License

MIT, see `LICENSE`.
