import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SERVER_ROOT } from '../config.js';

/**
 * One structured-output call through the locally logged-in Claude Code CLI (the
 * user's own subscription). Calls are queued so only one runs at a time. The CLI
 * gets no tools and runs in an empty folder, so it can only read the prompt and answer.
 */

export const CLAUDE_MODEL = 'claude-opus-5-5';
export const CLAUDE_EFFORT = 'low';
const TIMEOUT_MS = 4 * 60_000;
const WORK_DIR = path.join(SERVER_ROOT, 'data', 'claude-work');

let queue: Promise<unknown> = Promise.resolve();

export function askClaude<T>(system: string, schema: object, prompt: string): Promise<T> {
  const job = queue.then(() => run<T>(system, schema, prompt));
  queue = job.catch(() => {});
  return job;
}

function run<T>(system: string, schema: object, prompt: string): Promise<T> {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  const args = [
    '-p',
    '--model', CLAUDE_MODEL,
    '--effort', CLAUDE_EFFORT,
    '--tools', '',
    '--output-format', 'json',
    '--json-schema', JSON.stringify(schema),
    '--system-prompt', system,
    '--no-session-persistence',
    '--safe-mode',
    '--strict-mcp-config',
    '--disable-slash-commands',
  ];
  return new Promise((resolve, reject) => {
    const p = spawn(process.env.CLAUDE_BIN || 'claude', args, { cwd: WORK_DIR, windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      p.kill();
      reject(new Error('Claude did not answer within 4 minutes'));
    }, TIMEOUT_MS);
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`Could not start Claude Code CLI: ${e.message}. Is "claude" installed and logged in?`));
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      let res: any;
      try {
        res = JSON.parse(out);
      } catch {
        return reject(new Error(`Claude CLI exited ${code}: ${(err || out).trim().slice(0, 300)}`));
      }
      if (res.is_error || res.subtype !== 'success') {
        return reject(new Error(`Claude error: ${String(res.result ?? res.api_error_status ?? res.subtype).slice(0, 300)}`));
      }
      let data = res.structured_output;
      if (!data && typeof res.result === 'string') {
        try {
          data = JSON.parse(res.result);
        } catch {
          /* handled below */
        }
      }
      if (!data) return reject(new Error('Claude returned no structured answer'));
      resolve(data as T);
    });
    p.stdin.end(prompt);
  });
}
