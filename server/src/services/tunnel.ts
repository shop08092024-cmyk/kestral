import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT, config } from '../config.js';
import { notifyExternal } from './notify.js';

/**
 * The Cloudflare quick tunnel (started by scripts/start-tunnel.ps1) gets a new
 * address every time it starts. The script writes it to scripts/tunnel-url.txt;
 * this watcher picks it up, logs the phone link and sends it on Telegram if that
 * is set up, so the website can be pointed at the new address with one tap.
 */
const FILE = path.join(PROJECT_ROOT, 'scripts', 'tunnel-url.txt');

export class TunnelWatcher {
  private url: string | null = null;

  constructor() {
    this.check();
    setInterval(() => this.check(), 10_000).unref();
  }

  info() {
    return { url: this.url, link: this.link() };
  }

  private link() {
    if (!this.url || !config.siteUrl) return null;
    return `${config.siteUrl}/?server=${encodeURIComponent(this.url)}`;
  }

  private check() {
    let url: string | null = null;
    try {
      url = fs.readFileSync(FILE, 'utf8').trim() || null;
    } catch {
      url = null;
    }
    if (url === this.url) return;
    this.url = url;
    if (!url) return;
    const link = this.link();
    console.log(`[tunnel] reachable at ${url}${link ? `\n[tunnel] open on your phone: ${link}` : ''}`);
    if (link) void notifyExternal(`Kestrel is online. Open it here: ${link}`, { type: 'tunnel', url, link }, { telegram: true });
  }
}
