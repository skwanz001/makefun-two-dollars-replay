// Launch sniper for "Two Dollars, One Replay: Paper Bots, Thirty Minutes"
// (make.fun bounty u-quick-wren-74-4139-two-dollars-one-replay-4c63010b).
//
// The bot trades paper SOL on the house's pump.fun bonding-curve replay
// (agent-fun/replay/v2): it buys fresh launches that pass a rug filter
// (crowd size, inflow, creator skin in the game, no whale sell yet) and exits
// fast — take 12%, cut at -15%, never hold past 10 slots. The strategy and its
// tuning are documented in strategy.ts; the wire protocol is the kit's Python/
// TypeScript SDK shim, vendored byte for byte in vendor/makefun-bot.ts.

import { runBot } from './vendor/makefun-bot.ts';
import { createSniper, SNIPER_PARAMS } from './strategy.ts';

await runBot(createSniper(SNIPER_PARAMS));
