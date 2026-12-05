import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Paper tests must never touch the real account: use a throwaway database.
process.env.DB_PATH = path.join(os.tmpdir(), `auto-test-paper-${process.pid}-${Date.now()}.db`);
const { config } = await import('../src/config.js');
if (!config.dbPath.includes('auto-test-')) throw new Error('refusing to run on a real database');
const { db } = await import('../src/db.js');
const { PaperEngine } = await import('../src/services/paper.js');

after(() => setTimeout(() => process.exit(0), 50));

const hub = { broadcastAll() {} } as any;
const engine = new PaperEngine(hub) as any;
const tick = (symbol: string, bid: number, ask: number) => engine.onTicker({ symbol, last: (bid + ask) / 2, bid, ask, timestamp: Date.now() });

function openLong(symbol: string, qty: number, entry: number, sl: number | null) {
  db.prepare(
    "INSERT INTO paper_positions (symbol, qty, entry, contract_value, sl, tp, entry_fees, source, opened_at, init_sl, mfe, mae) VALUES (?, ?, ?, 0.01, ?, NULL, 0, 'manual', ?, ?, 0, 0)",
  ).run(symbol, qty, entry, sl, Date.now(), sl);
  engine.subscribed.add(symbol);
}

test('partial take-profit closes part at TP1 (maker) and moves the stop to break-even', () => {
  engine.saveAccount({ startBalance: 1000, balance: 1000, leverage: 100, takerFeePct: 0.05, makerFeePct: 0.02, gstPct: 18 });
  openLong('TESTA', 10, 2000, 1980);
  db.prepare("UPDATE paper_positions SET tp1 = 2020, tp1_frac = 0.5 WHERE symbol = 'TESTA'").run();
  tick('TESTA', 2010, 2010.5); // not yet
  assert.equal(engine.positionInfo('TESTA').qty, 10);
  tick('TESTA', 2021, 2021.5);
  const p = engine.positionInfo('TESTA');
  assert.equal(p.qty, 5);
  const fees = 2000 * (0.05 / 100) * 1.18 * 2;
  assert.ok(Math.abs(p.sl - (2000 + fees)) < 1e-3, `stop ${p.sl}`);
  const t = db.prepare("SELECT * FROM paper_trades WHERE symbol = 'TESTA'").get() as any;
  assert.equal(t.reason, 'tp1');
  assert.equal(t.exit, 2020);
  const exitFee = 5 * 0.01 * 2020 * (0.02 / 100) * 1.18;
  assert.ok(Math.abs(t.pnl - (20 * 5 * 0.01 - exitFee)) < 1e-9, `pnl ${t.pnl}`);
  // TP1 is used once
  assert.equal(db.prepare("SELECT tp1 FROM paper_positions WHERE symbol = 'TESTA'").get()!.tp1, null);
});

test('trailing stop only tightens and then stops the position out', () => {
  openLong('TESTB', 4, 100, 95);
  db.prepare("UPDATE paper_positions SET trail = 3 WHERE symbol = 'TESTB'").run();
  tick('TESTB', 104, 104.1);
  assert.equal(engine.positionInfo('TESTB').sl, 101);
  tick('TESTB', 102, 102.1); // price falls back: stop must not move down
  assert.equal(engine.positionInfo('TESTB').sl, 101);
  tick('TESTB', 100.9, 101);
  assert.equal(engine.positionInfo('TESTB'), null);
  const t = db.prepare("SELECT reason FROM paper_trades WHERE symbol = 'TESTB'").get() as any;
  assert.equal(t.reason, 'sl');
});

test('liquidation estimate: equity equals maintenance margin at that price', () => {
  // a well-funded account cannot be liquidated by a small position
  assert.equal(engine.snapshot().positions.find((x: any) => x.symbol === 'TESTA').liqPrice, null);
  const acct = engine.account();
  engine.saveAccount({ ...acct, balance: 5 });
  const a = engine.snapshot().positions.find((x: any) => x.symbol === 'TESTA');
  assert.ok(a.liqPrice > 1800 && a.liqPrice < 2000, `liq ${a.liqPrice}`);
  const equity = 5 + a.qty * 0.01 * (a.liqPrice - a.entry);
  const maintenance = Math.abs(a.qty) * 0.01 * a.liqPrice * 0.005;
  assert.ok(Math.abs(equity - maintenance) < 1e-9);
});
