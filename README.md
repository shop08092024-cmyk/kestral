# Kestrel Terminal

A self-hosted web charting & trading terminal for **Delta Exchange India**: live charts, a pro-style drawing toolbar, indicators (including your own JavaScript ones), multi-chart layouts, a guarded trading panel and server-side alerts with Telegram/webhook delivery.

> Original UI and branding. It's not affiliated with any other charting product or exchange.

---

## Quick start

Requirements: **Node.js 22.5+** (uses the built-in `node:sqlite`, so there are no native modules to compile). Tested on Node 22.18, Windows 11.

```bash
npm install          # installs root, server and web workspaces
cp .env.example .env # optional: the server creates .env with a fresh ENCRYPTION_KEY if missing
npm run dev          # backend on :4000 + Vite dev server on :5173
```

Open **http://localhost:5173**.

1. Charts, the watchlist and the order book work right away with public data. You don't need keys for them.
2. Click **Connect exchange** (top right) or ⚙ → *Exchange accounts*. Paste your API key and secret, then click **Test connection** and **Save**.
3. Keys are encrypted with AES-256-GCM and stored in SQLite. After saving, only the masked key is shown (`abcd••••••wxyz`). On every start, the backend auto-connects with the active account and the badge shows **Connected / Invalid keys / Offline**.

> Delta India API keys that have trading permission usually require **IP whitelisting**. Add the public IP of the machine that runs the backend in Delta → API Keys. If it's missing, the test shows the exact exchange error (e.g. `ip_not_whitelisted_for_api_key (client_ip: …)`).

### Production

```bash
npm run build   # type-checks + builds web/dist and server/dist
npm start       # serves API, WebSocket and the built UI on http://localhost:4000
```

### Scripts

| command | what it does |
|---|---|
| `npm run dev` | backend (tsx watch) + frontend (Vite, HMR) |
| `npm run build` | production build of both |
| `npm start` | run the built server (serves `web/dist`) |
| `npm run typecheck` | strict TypeScript check of both packages |
| `npm test -w server` | unit tests: indicators, metrics, no-look-ahead, fills and fees, paper TP1 / trailing / liquidation, trade reviews |

---

## Configuration (`.env`)

| variable | default | notes |
|---|---|---|
| `PORT` | `4000` | backend HTTP + WebSocket port |
| `ENCRYPTION_KEY` | auto-generated | 64 hex chars (32 bytes). **Back it up.** If you lose or change it, saved keys can't be decrypted and you'll need to re-enter them. |
| `DB_PATH` | `./data/terminal.db` | SQLite file, relative to `server/` |
| `DELTA_REST_BASE` | `https://api.india.delta.exchange` | |
| `DELTA_WS_URL` | `wss://socket.india.delta.exchange` | |
| `CORS_ORIGIN` | `http://localhost:5173` | comma-separated list |

---

## Features

**Market data**
- The full live product list is loaded dynamically: ~260 perpetuals (BTCUSD, ETHUSD, XAUTUSD, PAXGUSD, …), ~1000 options and spot.
- Historical candles come from REST, are paged automatically (2000 per request) and are lazy-loaded further back as you scroll left.
- Live updates come over WebSocket, so there are no gaps or duplicates:
  - The live stream is subscribed *before* history loads, and bars that arrive in between are buffered and merged.
  - A live bar with the same timestamp replaces the last bar, and older ones are ignored.
  - A jump of more than one bar triggers a REST gap repair.
  - After any reconnect (browser↔server or server↔Delta), the bars since the last known bar are refetched.
- The server→Delta WebSocket has a heartbeat (`enable_heartbeat`, 40 s watchdog), exponential-backoff reconnect and ref-counted subscriptions that are restored after reconnects. The browser→server WebSocket has ping/pong and auto-reconnect. A status dot shows the feed health.
- Custom timeframes (e.g. `7m`, `45m`, `3h`, `2D`) are aggregated from the closest native resolution, both for history and live.

**Charts**
- Chart types: candles, hollow candles, Heikin Ashi, OHLC bars, line, area.
- Timeframes: 1m 3m 5m 15m 30m 1h 2h 4h 1D 1W, plus custom ones.
- Symbol search with fuzzy matching and type filters (`/` or `Ctrl+K`).
- Watchlist with live prices and 24h %, drag to reorder.
- Crosshair with an O/H/L/C/Δ%/Vol legend.
- Price scale: linear, log or percent. Wheel zoom, drag pan, axis drag scaling, zoom buttons, auto-fit (`Alt+R`).
- Layouts with 1, 2 (side by side or stacked) or 4 charts. Crosshair, symbol and timeframe sync are optional.
- Dark and light themes.

**Drawing tools** (left toolbar, grouped)
- Lines: trend line, ray, extended line, horizontal line and ray, vertical line, parallel channel, price line.
- Fibonacci: retracement, trend-based extension, time zones, fan.
- Shapes: rectangle, circle/ellipse, triangle, path/polyline (double-click to finish), freehand brush.
- Annotations: text, callout, arrow, price label, note.
- Measure: price range, date range, date & price range, long and short position. The position tools take entry, target and stop, and show R:R, % and P&L for the quantity you set. They can also send the setup to the order ticket.
- Patterns: XABCD (with ratios), head & shoulders (with neckline), Elliott impulse (0–5) and correction (ABC).
- Every drawing can be selected, dragged and resized by its handles. You can change its colour, width and style (solid/dashed/dotted), lock, hide, clone or delete it, or create an alert from it.
- Right-click opens a context menu, and the object tree lists every drawing.
- Magnet mode has three settings: off, weak or strong snap to OHLC.
- Undo/redo with `Ctrl+Z` / `Ctrl+Y` (100 steps). "Remove all" asks for confirmation.
- Drawings are saved per **symbol + timeframe** in SQLite and restored on load.

**Indicators**
- Built in: SMA, EMA, VWAP (daily session), Bollinger Bands, RSI, MACD, Stochastic, ATR, SuperTrend, Volume, Open Interest (derivatives, from Delta's `OI:` series).
- You can edit inputs and colours, and hide or remove any indicator. Each one can sit on the price pane or in its own pane, and panes can be resized by dragging. Up to 4 copies of the same overlay can be stacked (e.g. EMA 50 + EMA 200).
- **Custom indicator editor**: write a JS function body that receives `candles` and `params` and returns series. Helpers `sma, ema, rma, stdev, trueRange, highest, lowest` are available. The code is validated on sample data before saving.

**Trading panel** (uses the active saved account)
- Shows balances, equity, today's P&L, open positions and open orders, refreshed by polling.
- Market, limit, stop-market and stop-limit orders, plus reduce-only.
- Every order goes through a **confirmation dialog**. The backend refuses orders without `confirmed: true`, and nothing in the app places orders automatically, not even alerts.
- **Hard safety limits** are enforced server-side: max order size (contracts), max order notional (USD) and max daily loss. The daily loss is the equity drop since the first reading of the IST trading day. Once it's hit, only reduce-only orders are allowed. Blocked attempts are logged in `order_log`.
- "Close…" on a position prefills a reduce-only order, which still needs confirmation. Cancelling an order needs a second click.

**Alerts**
- Price alerts can trigger on crossing, crossing up, crossing down, greater than or less than, either once or every time (at most once a minute).
- Drawing alerts work on trend lines, rays and extended lines (the level follows the line over time) and on horizontal and price lines.
- Alerts are evaluated **on the server** against the live ticker, so they fire even when no tab is open.
- Delivery: in-app toast, browser notification, Telegram bot, and an optional JSON webhook. Settings are under ⚙ → *Notifications*, each with a test button.

**AI signals (Claude)** (right panel → ✦ tab, below Objects)
- After every closed **15m** candle on **XAUTUSD** and **ETHUSD**, the server sends Claude (Opus 5.5, low effort) the last 96 15m candles, 48 1h candles, EMA 20/50/200, RSI, ATR, upcoming USD news and its previous signal. Claude replies with a structured signal: long, short or none, plus entry, stop, target, confidence and a short explanation.
- It runs through the **locally logged-in Claude Code CLI** (`claude -p`), so it uses your Claude subscription limits and needs no API key. Each call runs with no tools, in an empty folder (`server/data/claude-work`), and ignores CLAUDE.md, hooks, plugins and MCP servers.
- Long/short signals are drawn on the chart as arrows. Open signals also show their entry, stop and target zones. They appear as a toast and browser notification, and through Telegram/webhook if enabled. The server tracks each signal's outcome: target hit, stopped, or expired after 6h.
- "Analyse now" re-runs the last closed candle, and the toggle pauses the engine. **Signals never place orders.**
- `CLAUDE_BIN` in `.env` overrides the path of the `claude` executable.

**Economic calendar (Forex Factory)**
- The free weekly export (`nfs.faireconomy.media/ff_calendar_thisweek.json`) is downloaded at most once an hour, because it's rate-limited, and cached in SQLite. No account is needed. The export has no "actual" values.
- USD high- and medium-impact events are listed in the AI tab and passed to Claude. High-impact events trigger a warning 5 minutes before release.

**Order-flow heatmap** (top bar → *Heatmap* or *Split*)
- XAUTUSD and ETHUSD. The colour shows resting order-book size over time (blue = thin, white/yellow/orange = large). It also shows best bid/ask lines, trade bubbles (green = aggressive buys, red = aggressive sells) and the current book on the right.
- The server records one column every 2s and keeps 3 hours **in memory**. Delta has no historical depth, so history starts again whenever the server restarts. Delta pushes the book roughly every 3–4s.
- Scroll to zoom price, drag to move, double-click to follow price again. Hover for sizes.

**Depth map** (top bar, next to *Heatmap*)
- A denser view of the same recording: thin liquidity lines (blue, white, yellow, orange, red), a white bid/ask price trace, large trade bubbles, a current order book column (COB), a volume-at-price column covering the recorded history (not the whole exchange session), and book imbalance / volume delta meters.

**Performance dashboard** (top bar -> *Dashboard*, `web/src/components/Dashboard.tsx`, data from `GET /api/performance?scope=ai|all`)
- Equity, equity path, drawdown, win rate, expectancy per trade, profit factor, average R, fees share, streaks, hold time.
- How far winners and losers went for and against them (R), from excursions recorded on every tick.
- Edge ranker by symbol/side and setup, results by session and exit type, confidence calibration over all AI signals (traded or not), reasons signals were not traded, a decision log and plain-English findings.

**Trading engine notes**
- **Heatmap-only mode** (`orderFlowOnly`, AI tab -> rules): Claude gets the heatmap, depth map, a per-minute order-flow timeline, Binance order books, funding / open interest / liquidations, the calendar and headlines. No candles, indicators, SMC, sessions or hourly levels (hourly levels stop updating). The heatmap is checked every 15s (no candle schedule), needs 5 min of recorded history after a restart, and Claude is asked (at most once per 3 min per symbol, not while a fixed-exit trade is open or the daily limits are reached; an answer older than 90s is not traded) only near a persistent wall, on a strong trade imbalance or a lopsided near-price book. Candles are still used locally to score past signals. Prompt: `server/src/services/flowPrompt.ts`.
- **Fixed pip mode** (AI tab -> rules -> *Fixed profit and loss per trade*): each AI trade uses `marginInr` as margin (as many contracts as fit) with take-profit `targetPips` and stop `stopPips` from entry (10 pips = 1 USD of price). Claude only picks direction and timing; it does not manage the trade. Fees come on top. This replaces the two risk rules below. `targetInr` above 0 sets the take-profit to earn that many rupees after fees instead of `targetPips`; `noStop` places no stop-loss, so a losing trade stays open until take-profit, a manual close or account-wide liquidation (the daily loss limit counts only closed trades). With `noStop`, `maxLossInr` above 0 adds a safety exit at that loss after fees (it fills at market, so a price jump can lose more).
- Paper fees include 18% GST; take-profits pay the maker fee (resting limit order), market entries and stops the taker fee.
- Risk per AI trade = Claude's share of the lower of `riskInr` and `maxRiskPctEquity`% of current equity.
- While an AI trade is open, Claude reviews it after every closed 15m candle and may hold, tighten the stop (never widen) or close early (`ai-exit`). A close can be followed by a new trade on the same answer.
- Claude is asked on a closed 15m candle that breaks or sweeps the last 3 hours' range, has a volume spike, touches an hourly key level or tests an unbroken order block / unfilled fair value gap. Each prompt includes its own recent track record.

**Outside data given to Claude** (`server/src/services/marketdata.ts`, free public sources, no keys)
- Binance futures: Bitcoin, ETHUSDT and XAUUSDT candles with aggressive-buy share, order-book snapshot, open interest, funding, long/short account ratio, and live liquidations (recorded in memory for 1h, resets on restart).
- Delta India funding rate and open interest.
- Yahoo Finance (unofficial, may be delayed or stop working): US dollar index, US 10-year yield, COMEX gold futures (gold), Nasdaq 100 futures (ETH). Quotes older than 30 minutes are marked stale.
- Headlines: FXStreet, Cointelegraph and Google News RSS, filtered by keyword. They are unverified; there is no separate feed for actual calendar results, and ETF fund flows are not included.
- Smart Money Concepts are also described to Claude (`server/src/lib/smc.ts` is a copy of `web/src/chart/smc.ts`; keep them in step).
- A failed source is skipped. The AI tab shows how many sources are working.

**Smart Money Concepts** (top bar -> *SMC*)
- Drawn automatically on every chart: BOS / CHoCH, up to 3 unbroken order blocks and 3 unfilled fair value gaps per side, equal highs/lows and sweeps, and the premium / equilibrium / discount range.
- Calculated in the browser from closed candles of the chart's own timeframe (no AI calls). A swing is confirmed 5 candles after it forms. Updates after every closed candle, or every 5, 15 or 60 minutes. These drawings are not saved and are not yet part of Claude's signal input.

**Paper trading** (right panel → flask tab)
- A virtual account (default $10,000, 10×) filled against live bid/ask: market, limit and stop orders, SL/TP, netting positions, fees, simplified liquidation, history and stats. AI signals can be copied into the ticket with *Try in paper trading*.
- It's completely separate from the exchange account and never calls the trading API.
- Not simulated: funding, GST, queue position and slippage beyond the best price. Orders and stops are only evaluated while the server runs.

**Hourly key levels and sessions**
- Every hour Claude builds a map for XAUTUSD and ETHUSD: 4-8 support, resistance and pivot levels, a bias, a plan, a Tokyo / London / New York read and the news that matters. Inputs: session highs and lows (daylight saving handled), previous days, 1h and 15m candles, heatmap liquidity walls and trade delta, and the Forex Factory calendar (high/medium events of all currencies, holidays, all USD events).
- Levels are drawn on the chart and heatmap (toggle in the AI tab). The 15m signals receive the same session, heatmap, level and news context.

**Auto paper trading** (AI tab toggle)
- Scheduled long/short signals are traded on the **paper account only** ("Analyse now" never trades). Rules enforced in code: minimum confidence (60%), risk per trade (0.5% of equity at the stop), reward:risk after fees of at least 1.2, position value at most 3x equity, no entries from 30 min before to 15 min after high-impact USD news, daily AI loss stop (2%), daily trade cap (8), one position per symbol. An opposite signal closes the AI position and reverses it. Positions you opened or added to are never touched. Each signal records why it was or wasn't traded.

**Current scalp settings (override the descriptions above)**
- Signals run on **15m** candles. Only ETHUSD (leads BTC/SOL/XRP/DOGE, correlation 0.86-0.94 on 10 days of weekday 5m data) and XAUTUSD (leads PAXG, 0.99) are analysed.
- Token saver: Claude is asked only when the closed candle touches an hourly key level or closes beyond the last hour's range. "Analyse now" always asks.
- No fixed stop or target. Claude reads the chart levels, heatmap and depth map (book ladder and volume at price) and chooses the stop, the predicted price, the risk size (10-100% of the maximum rupee risk) and an optional price at which the stop moves to break-even (entry plus fees). The take-profit is placed $2.50 before the predicted price. There is no minimum reward-to-risk; a take-profit that would not cover fees is rejected.
- Still enforced in code: maximum rupee risk, margin and liquidation distance, confidence minimum, daily loss and trade limits, high-impact USD news window, one position per symbol. An open AI trade is not reversed.

### Research views (Scanner, Lab, Journal)

The view switcher in the top bar has three research views (API under `/api/research`):

- **Scanner**: ranks XAUTUSD, ETHUSD, BTCUSD, SOLUSD and PAXGUSD (refreshed every 60s) using 15m/1h/4h structure (SMC trend + EMA50), the 1h regime, the nearest untested order block or FVG in the bias direction, liquidity levels, cost per trade and the latest Lab result. The score out of 100 is a checklist, not a probability. A setup is shown only when the higher timeframes agree, a zone exists, reward:risk ≥ 1.5, costs < 0.25R, volatility is normal and no high-impact USD news is due within the hour. In candle mode this summary is also added to Claude's prompt. In heatmap mode it is not, because no candle data goes to Claude there.
  - Regime (`server/src/lib/quant.ts`): efficiency ratio ≥ 0.35 with EMA20/50 agreeing = trending; < 0.2 = ranging (accumulation / distribution after a prior 3-ATR fall / rise). Volatility is the ATR percentile.
- **Lab**: bar-by-bar backtests over Delta candles (`server/src/lib/backtest.ts`), with no look-ahead (tested). Strategies: order-block retest, FVG continuation, liquidity-sweep reversal, plus two baselines (EMA cross and 30 random-entry runs). Costs are maker/taker fees + GST, slippage, and an *assumed* constant funding rate. Stop and target in the same bar count as a stop, and on a limit's fill bar only the stop counts. Validation runs a 70/30 split and a 5-window walk-forward, where reward:risk 1.5/2/3 is chosen on one window and measured on the next. To be marked "edge", a strategy needs at least 30 unseen trades, positive expectancy after costs, profit factor > 1.1, and a result above the 95th percentile of random entries.
- **Journal**: every closed paper trade with Claude's setup and reasoning. Each trade gets a review from 1m candles covering the trade and the 6h after it: excursions in R, early entry, stop hit and then price reversed ("stop too tight"), profit given back, target too close or never reached, and a simple better alternative. Recurring tags are counted at the top.

Paper positions also support a **first take-profit** (closes a set share, then moves the stop to break-even plus fees), a **trailing stop** (a fixed distance behind the best price; it only tightens) and an **estimated liquidation price**. Set these with "Exits" on a position card.

First results (Dec 2026, 1h, 365 days, default costs): ETHUSD order-block retest passed (+0.15R over 145 unseen trades, PF 1.22), but it is one pass among several strategies tested, so confirm it on new data. Every XAUTUSD strategy lost: fees and spread cost 0.3–0.8R per trade at gold's stop sizes.

Tests: `npm test -w server`. Paper tests use a throwaway `auto-test-` database.

### Remote / phone access

The website part can be hosted on Vercel (`web/`, see `web/vercel.json`). The server keeps running on this computer and is reached through a free Cloudflare quick tunnel.

- `scripts/start-if-down.ps1` starts the app if it is down, then runs `scripts/start-tunnel.ps1`. That script starts `cloudflared` and writes the public address to `scripts/tunnel-url.txt`. The address changes every time the tunnel starts. When `PUBLIC_SITE_URL` is set in `.env`, the server prints a one-tap link (`<site>/?server=<tunnel>`) and sends it on Telegram if Telegram is configured.
- Remote access needs a password: `APP_PASSWORD` in `.env`, generated on first start. A login lasts 30 days, and changing the password signs everyone out. After 8 wrong passwords an address is blocked for 15 minutes.
- Requests made directly on this computer need no login.
- Remote users can never use the real Delta account. `/api/trading` and `/api/accounts` return 403 to them.
- The site works only while this computer is on and the tunnel is running.

---

## Architecture

```
web/  (React + TS + Vite + Tailwind + zustand)
  src/chart/ChartController.ts   one KLineChart instance: data merge, drawings, undo/redo, indicators
  src/chart/overlays/            custom drawing tools (fib, shapes, annotations, measure, positions, patterns)
  src/chart/indicators/          built-in + custom indicator engine
  src/components/                TopBar, DrawingToolbar, ChartPane, TradingPanel, AlertsPanel, Settings…
  src/lib/stream.ts              browser WebSocket client (reconnect, heartbeat, resync events)
server/  (Express + ws + node:sqlite)
  src/providers/types.ts         ⟵ the provider interfaces (MarketDataProvider, MarketStream, TradingProvider)
  src/providers/delta/           Delta REST (HMAC-SHA256 signing), WebSocket stream, mappers
  src/providers/registry.ts      provider registry
  src/services/stream.ts         browser hub: multiplexes subscriptions, aggregates custom timeframes
  src/services/alerts.ts         server-side alert engine
  src/services/safety.ts         order safety limits
  src/lib/crypto.ts              AES-256-GCM + HMAC helpers
```

The browser only talks to the backend (`/api/*` and `/ws`). API secrets never leave the server after saving: the backend decrypts them in memory and signs requests (`signature = HMAC_SHA256(secret, METHOD + timestamp + path + query + body)`).

SQLite tables: `accounts` (encrypted keys), `kv` (layout, watchlist, preferences, custom indicators, notification and safety settings), `drawings`, `alerts`, `alert_events`, `daily_equity`, `order_log`.

### Why KLineChart (vs. Lightweight Charts)

Most of the work in this project is the drawing tools. KLineChart (v9, Apache-2.0) already ships an overlay engine with:
- hit-testing, selection, drag handles and resizing
- magnet snapping, lock and visibility
- per-overlay styles and event callbacks
- built-in log and percent axes
- an indicator framework with resizable panes

Lightweight Charts renders very well but has no drawing system. You'd have to build hit-testing, handles, selection, dragging and persistence yourself on top of its primitives API. KLineChart handles 10k+ bars comfortably on canvas, so it was the shorter path to a complete feature set.

One small upstream quirk is patched at build time (`web/vite.config.ts`). KLineChart 9 silently drops a second click that lands within 500 ms of the first if it isn't a double-click, so drawing quickly lost points. The patch is a source transform, so `node_modules` isn't modified.

---

## Adding a new data provider / broker

1. **Implement the interfaces** in `server/src/providers/types.ts`:
   - `MarketDataProvider`:
     - `nativeTimeframes`, `maxCandlesPerRequest`
     - `getProducts()`, `getTickers()`, `getCandles(symbol, tf, fromMs, toMs)`, `getOrderBook()`
     - optional `getOpenInterest()`
     - a `stream: MarketStream`
   - `MarketStream` is an `EventEmitter`. It ref-counts `subscribeCandles/subscribeTicker`, reconnects by itself, and emits `candle (symbol, tf, candle)`, `ticker (ticker)`, `status`, and `reconnected`.
   - `TradingProvider` (optional): `testConnection`, `getAccount`, `getPositions`, `getOpenOrders`, `placeOrder`, `cancelOrder`. Throw `ProviderError(message, 'auth' | 'network' | 'request')` so the UI can tell invalid keys from offline.
2. **Normalize** everything to the shared types: candle `time` in epoch **ms** and ascending order, numbers as numbers. See `providers/delta/mappers.ts` for an example.
3. **Register** it in `server/src/providers/registry.ts`:
   ```ts
   marketProviders.set('kite', new KiteMarketData());
   tradingProviders.set('kite', new KiteTrading());
   export const EXCHANGES = [..., { id: 'kite', name: 'Zerodha Kite' }];
   ```
   The Settings page then offers it in the exchange dropdown. Saved accounts carry their `exchange`, and trading routes call `getTrading(account.exchange)`.
4. Market routes and the WebSocket hub accept a `provider` parameter (default `delta`). Custom timeframes, gap repair and alerts work automatically with any provider that honours the interface. Brokers that need OAuth logins (Kite, Upstox) can store their access token as the account "secret" and refresh it inside the provider.

---

## Keyboard shortcuts

| keys | action |
|---|---|
| `/`, `Ctrl+K` | symbol search |
| `Ctrl+Z` / `Ctrl+Y` | undo / redo drawings |
| `Esc` | cancel drawing, back to cursor |
| `Delete` | delete selected drawing |
| `Alt+T` / `Alt+H` / `Alt+F` | trend line / horizontal line / fib retracement |
| `Alt+I` | indicators |
| `Alt+R` | reset view / auto-fit |

---

## Notes & limitations

- **The trading panel hasn't been exercised against a funded live account yet.** All read and write calls follow Delta's v2 API, and the signing and error paths were verified with invalid keys. Start with a tiny order and keep the safety limits tight until you've confirmed behaviour on your account.
- Stop orders are sent as Delta `stop_loss_order` with `stop_price`. Take-profit or bracket orders aren't exposed yet.
- Daily loss is measured from account equity, not from realized fills, so deposits and withdrawals during the day affect it.
- Trend-line alerts treat the line as extended in both directions.
- Heikin Ashi bars loaded via "scroll back" are computed from that chunk, so there can be a small seam at the chunk boundary.
- Brush strokes snap horizontally to bar positions, so they're smoother when zoomed out.
- Custom indicator code runs unsandboxed in your own browser. Only paste code you trust.
