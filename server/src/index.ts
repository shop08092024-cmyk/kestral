import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { config } from './config.js';
import './db.js';
import { errorHandler } from './lib/http.js';
import { authStatus, login, requireAuth } from './lib/auth.js';
import { TunnelWatcher } from './services/tunnel.js';
import { accountsRouter } from './routes/accounts.js';
import { alertsRouter } from './routes/alerts.js';
import { marketRouter } from './routes/market.js';
import { storageRouter } from './routes/storage.js';
import { tradingRouter } from './routes/trading.js';
import { startAccountMonitor } from './services/accounts.js';
import { signalsRouter } from './routes/signals.js';
import { flowRouter } from './routes/flow.js';
import { paperRouter } from './routes/paper.js';
import { performanceRouter } from './routes/performance.js';
import { researchRouter } from './routes/research.js';
import { StrategyLab } from './services/lab.js';
import { TradeReviewer } from './services/review.js';
import { OpportunityScanner } from './services/scanner.js';
import { PerformanceService } from './services/performance.js';
import { AutoTrader } from './services/autotrade.js';
import { LevelsEngine } from './services/levels.js';
import { MarketData } from './services/marketdata.js';
import { OrderFlowRecorder } from './services/orderflow.js';
import { PaperEngine } from './services/paper.js';
import { AlertEngine } from './services/alerts.js';
import { NewsService } from './services/news.js';
import { SignalEngine } from './services/signals.js';
import { StreamHub } from './services/stream.js';

const app = express();
app.disable('x-powered-by');
app.use(cors({ origin: [...config.corsOrigins, config.remoteOrigin], allowedHeaders: ['Content-Type', 'Authorization'] }));
app.use(express.json({ limit: '6mb' }));
app.use('/api', requireAuth);
app.post('/api/auth/login', login);
app.get('/api/auth/status', authStatus);

const server = http.createServer(app);
const hub = new StreamHub(server);
const alertEngine = new AlertEngine(hub);
const news = new NewsService(hub);
const orderFlow = new OrderFlowRecorder(hub);
const paper = new PaperEngine(hub);
const marketData = new MarketData();
const levels = new LevelsEngine(hub, news, orderFlow, marketData);
const autoTrader = new AutoTrader(paper, news);
const signalEngine = new SignalEngine(hub, news, orderFlow, levels, autoTrader, marketData);
const lab = new StrategyLab();
const scanner = new OpportunityScanner(lab, news);
signalEngine.attachScanner(scanner);

const tunnel = new TunnelWatcher();
app.get('/api/tunnel', (req, res) => res.json(tunnel.info()));
app.get('/api/health', (_req, res) => res.json({ ok: true, time: Date.now() }));
app.use('/api/accounts', accountsRouter);
app.use('/api/market', marketRouter);
app.use('/api/storage', storageRouter);
app.use('/api/trading', tradingRouter);
app.use('/api/alerts', alertsRouter(alertEngine));
app.use('/api/signals', signalsRouter(signalEngine, news, levels, autoTrader));
app.use('/api/flow', flowRouter(orderFlow));
app.use('/api/paper', paperRouter(paper));
app.use('/api/research', researchRouter(lab, scanner, new TradeReviewer()));
app.use('/api/performance', performanceRouter(new PerformanceService(paper, autoTrader, orderFlow)));
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// Serve the production build of the web app if present
if (fs.existsSync(path.join(config.webDist, 'index.html'))) {
  app.use(express.static(config.webDist));
  app.get('*', (_req, res) => res.sendFile(path.join(config.webDist, 'index.html')));
}

app.use(errorHandler);

server.listen(config.port, () => {
  console.log(`[server] Kestrel backend listening on http://localhost:${config.port}`);
  startAccountMonitor();
});

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
