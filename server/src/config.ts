import dotenv from 'dotenv';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
/** server/ folder (works for both src/ via tsx and dist/ via node) */
export const SERVER_ROOT = path.resolve(here, '..');
/** repository root (contains .env) */
export const PROJECT_ROOT = path.resolve(SERVER_ROOT, '..');
const ENV_PATH = path.join(PROJECT_ROOT, '.env');

dotenv.config({ path: ENV_PATH });

function loadEncryptionKey(): Buffer {
  let hex = (process.env.ENCRYPTION_KEY ?? '').trim();
  if (!hex) {
    hex = crypto.randomBytes(32).toString('hex');
    let content = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
    if (/^ENCRYPTION_KEY=.*$/m.test(content)) {
      content = content.replace(/^ENCRYPTION_KEY=.*$/m, `ENCRYPTION_KEY=${hex}`);
    } else {
      content += `${content && !content.endsWith('\n') ? '\n' : ''}ENCRYPTION_KEY=${hex}\n`;
    }
    fs.writeFileSync(ENV_PATH, content);
    console.warn(`[config] ENCRYPTION_KEY was not set - generated a new one and saved it to ${ENV_PATH}`);
  }
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error('ENCRYPTION_KEY must be 64 hex characters (32 bytes). See .env.example');
  }
  return Buffer.from(hex, 'hex');
}

/** Password for remote access; generated once and saved to .env if missing (change it there). */
function loadAppPassword(): string {
  let pw = (process.env.APP_PASSWORD ?? '').trim();
  if (!pw) {
    pw = crypto.randomBytes(9).toString('base64url');
    let content = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
    const sep = content && !content.endsWith('\n') ? '\n' : '';
    content += `${sep}# password for opening Kestrel from the website / phone (change it if you like, then restart)\nAPP_PASSWORD=${pw}\n`;
    fs.writeFileSync(ENV_PATH, content);
    console.warn(`[config] APP_PASSWORD was not set - generated one and saved it to ${ENV_PATH}`);
  }
  return pw;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  dbPath: path.resolve(SERVER_ROOT, process.env.DB_PATH ?? './data/terminal.db'),
  encryptionKey: loadEncryptionKey(),
  deltaRestBase: (process.env.DELTA_REST_BASE ?? 'https://api.india.delta.exchange').replace(/\/$/, ''),
  deltaWsUrl: process.env.DELTA_WS_URL ?? 'wss://socket.india.delta.exchange',
  corsOrigins: (process.env.CORS_ORIGIN ?? 'http://localhost:5173').split(',').map((s) => s.trim()).filter(Boolean),
  /** the deployed website (Vercel) may call this server; every call still needs a login token */
  remoteOrigin: new RegExp(process.env.REMOTE_ORIGIN_PATTERN ?? '^https://kestral[a-z0-9-]*\\.vercel\\.app$'),
  /** address of the deployed website, used in the "open on your phone" link */
  siteUrl: (process.env.PUBLIC_SITE_URL ?? '').replace(/\/$/, ''),
  appPassword: loadAppPassword(),
  webDist: path.resolve(PROJECT_ROOT, 'web', 'dist'),
};
