import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { canonical, sha256 } from './crypto.ts';

export type Mode = 'recorded' | 'live' | 'record';
export type Ask = { model: string; system: string; prompt: string; schema: object };
type Recording = { model: string; recordedOn: string; ms: number; prompt: string; output: any };

const FOLDER = new URL('../recordings/', import.meta.url);

/**
 * Asks Claude for an answer that fits a schema.
 *   live      calls Claude through the Claude Code CLI you are signed in to
 *   record    replays what is already saved, and asks and saves the rest
 *   recorded  replays a saved real answer; fails if there is none, and never makes one up
 */
export async function think(mode: Mode, ask: Ask, signal: AbortSignal): Promise<{ output: any; via: string }> {
  const file = new URL(`${sha256(canonical(ask)).slice(0, 24)}.json`, FOLDER);
  if (mode === 'recorded' || (mode === 'record' && existsSync(file))) {
    if (!existsSync(file)) throw new Error('no recorded AI answer for this request; run with --live to ask the real model');
    const saved: Recording = JSON.parse(readFileSync(file, 'utf8'));
    if (!process.env.VERITY_FAST) await sleep(Math.min(saved.ms, 500), undefined, { signal }); // slow enough to watch
    return { output: saved.output, via: `${saved.model}, recorded` };
  }
  const start = Date.now();
  const output = await twice((stop) => callClaude(ask, stop), signal);
  if (mode === 'record') {
    mkdirSync(FOLDER, { recursive: true });
    const saved: Recording = { model: ask.model, recordedOn: new Date().toISOString().slice(0, 10), ms: Date.now() - start, prompt: ask.prompt, output };
    try {
      writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`, { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      return { output: JSON.parse(readFileSync(file, 'utf8')).output, via: `${ask.model}, live` }; // another agent asked the same and was first, and a replay will only know that answer
    }
  }
  return { output, via: `${ask.model}, live` };
}

/**
 * A single failed call should not cost an agent its reputation, so there is one more try. It starts early if the first call is silent for long:
 * the slowest of our 150 recorded calls took 14.6 seconds, but now and then one hangs for good. The first answer wins, and the other call is ended.
 */
export async function twice<T>(call: (stop: AbortSignal) => Promise<T>, signal: AbortSignal, patience = 20_000): Promise<T> {
  const over = new AbortController(), stop = AbortSignal.any([signal, over.signal]), first = call(stop);
  let timer: NodeJS.Timeout;
  const second = new Promise<void>((resolve) => { timer = setTimeout(resolve, patience); first.catch(() => resolve()); }).then(() => { stop.throwIfAborted(); return call(stop); });
  try {
    return await Promise.any([first, second]);
  } catch (error) {
    throw (error as AggregateError).errors.at(-1);
  } finally {
    clearTimeout(timer!);
    over.abort();
  }
}

let emptyFolder: string | undefined;

/** The agent gets no tools, no files and none of the user's settings: it can only read the prompt and answer. */
function callClaude({ model, system, prompt, schema }: Ask, signal: AbortSignal): Promise<any> {
  const args = [
    '-p', '--model', model, '--safe-mode', '--tools', '', '--strict-mcp-config',
    '--no-session-persistence', '--output-format', 'json', '--json-schema', JSON.stringify(schema),
    '--system-prompt', system,
  ];
  emptyFolder ??= mkdtempSync(join(tmpdir(), 'verity-')); // Windows looks for programs in the working folder first, so it must hold nothing
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd: emptyFolder, signal, timeout: 60_000, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.stdin.on('error', () => {}); // the child can exit before reading; 'close' reports why
    child.on('close', (code) => {
      try {
        const reply = JSON.parse(out), result = Array.isArray(reply) ? reply.at(-1) : reply;
        if (code === 0 && !result.is_error && result.structured_output) resolve(result.structured_output);
        else reject(new Error(result.stop_reason === 'refusal'
          ? 'Claude\'s safety rules do not allow it'
          : `Claude did not answer: ${String(result.result || result.subtype || code).split('\n')[0].slice(0, 200)}`));
      } catch {
        reject(new Error(`Claude did not answer: ${err.slice(0, 200) || `exit code ${code}`}`));
      }
    });
    child.stdin.end(prompt);
  });
}
