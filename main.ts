// Second-leg launch sniper: a deterministic paper-trading bot for the
// pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// The grader runs this file as `node main.ts`. It speaks hello / batch /
// orders on stdin/stdout through the vendored SDK shim, which owns the wire:
// one reply per batch, orders decided on a slot filling two slots later.
// The strategy itself lives in strategy.ts; this entrypoint only wires the
// shipped parameters into the shim and hands it every batch.
//
// Nothing here reads the clock, the environment, the network or a random
// source, so two executions over the same replay produce byte-identical
// order logs -- the property the harness checks before it ranks an entry.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
