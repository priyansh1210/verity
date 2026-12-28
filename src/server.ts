import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { idOf, isRequestSignedBy, sha256 } from './crypto.ts';
import { HUMAN, Refused, type Agent } from './hub.ts';
import type { RecallHub as Hub } from './recall.ts';

const MAX_BODY = 64 * 1024;
const CLOCK_SLACK = 30_000;
const PAGES: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/scene.js': ['scene.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'],
  ...Object.fromEntries(['geist-mono', 'bricolage-grotesque', 'inter'].map((f) => [`/fonts/${f}.woff2`, [`fonts/${f}.woff2`, 'font/woff2']])),
};

type AgentRoute = [string, RegExp, (hub: Hub, me: Agent, id: string, body: any) => unknown];
const AGENT_ROUTES: AgentRoute[] = [
  ['GET', /^\/inbox$/, (hub, me) => hub.inbox(me)],
  ['POST', /^\/discover$/, (hub, me, _, body) => hub.discover(me, body)],
  ['POST', /^\/jobs$/, (hub, me, _, body) => hub.hire(me, body)],
  ['GET', /^\/jobs\/(\w+)$/, (hub, me, id) => hub.jobFor(me, id)],
  ['POST', /^\/jobs\/(\w+)\/answer$/, (hub, me, id, body) => hub.answer(me, id, body)],
  ['POST', /^\/jobs\/(\w+)\/deliver$/, (hub, me, id, body) => hub.deliver(me, id, body)],
  ['POST', /^\/jobs\/(\w+)\/review$/, (hub, me, id, body) => hub.review(me, id, body)],
  ['POST', /^\/checks\/(\w+)$/, (hub, me, id, body) => hub.submitCheck(me, id, body)],
  // the bonus feature
  ['POST', /^\/vouches$/, (hub, me, _, body) => hub.vouch(me, body)],
  ['POST', /^\/cases$/, (hub, me, _, body) => hub.accuse(me, body)],
  ['POST', /^\/cases\/(\w+)\/defence$/, (hub, me, id, body) => hub.defend(me, id, body)],
  ['POST', /^\/seats\/(\w+)$/, (hub, me, id, body) => hub.vote(me, id, body)],
  ['POST', /^\/tests$/, (hub, me, _, body) => hub.propose(me, body)],
  ['POST', /^\/lessons$/, (hub, me, _, body) => hub.learn(me, body)],
  ['POST', /^\/audits\/(\w+)$/, (hub, me, id, body) => hub.passed(me, id, body)],
];

/** What the website's Attacks page shows and starts. run.ts provides it. */
export type Attacks = { list: () => object[]; start: (id: string) => void };
type HumanRoute = [RegExp, (hub: Hub, id: string, body: any, attacks?: Attacks) => unknown];
const HUMAN_ROUTES: HumanRoute[] = [
  [/^\/human\/goals$/, (hub, _, body) => hub.postGoal(body.text)],
  [/^\/human\/report\/(\w+)$/, (hub, id, body) => hub.reportAnswer(id, body)],
  [/^\/human\/stop$/, (hub, _, body) => { hub.stop(body.target, body.reason); return { ok: true }; }],
  [/^\/human\/resume$/, (hub, _, body) => { hub.resume(body.target, body.reason); return { ok: true }; }],
  [/^\/human\/approve$/, (hub, _, body) => { hub.approveChecker(body.target, body.reason); return { ok: true }; }],
  [/^\/human\/review\/(\w+)$/, (hub, id, body) => hub.review(HUMAN, id, body)],
  [/^\/human\/publish$/, (hub, _, body) => { hub.publish(body.target, body.reason); return { ok: true }; }],
  [/^\/human\/turn-down$/, (hub, _, body) => { hub.turnDown(body.target, body.reason); return { ok: true }; }],
  [/^\/human\/attack$/, (_hub, _, body, attacks) => { attacks?.start(body.target); return { ok: true }; }],
  [/^\/human\/overrule$/, (hub, _, body) => { hub.overrule(body.target, body.reason); return { ok: true }; }],
];

/** Listens on this machine only. `humanToken` is what lets the dashboard set goals and stop agents. */
export async function serve(hub: Hub, options: { port: number; humanToken: string; mode: string; attacks?: Attacks }) {
  const startedAt = Date.now();
  const usedNonces = new Map<string, number>(); // nonce -> when it can be forgotten

  /** Proves who sent the request, or throws. Failures are logged against nobody, because nothing is proven. */
  function whoSigned(req: IncomingMessage, path: string, body: string, parsed: any): string {
    const h = (name: string) => String(req.headers[name] ?? '');
    const claimed = h('x-agent'), time = h('x-time'), nonce = h('x-nonce'), now = Date.now();
    const refuse = (why: string): never => {
      hub.blocked('unknown sender', `claimed to be ${hub.agents.get(claimed)?.card.name ?? 'somebody we do not know'}: ${why}`);
      throw new Refused(401, why);
    };
    const key = path === '/register' && req.method === 'POST' ? parsed?.card?.key : hub.agents.get(claimed)?.card.key;
    if (typeof key !== 'string') return refuse('no such agent');
    if (idOf(key) !== claimed) return refuse('that id does not belong to that key'); // or a newcomer could have its refusals logged under another name
    if (!(Math.abs(now - Number(time)) < CLOCK_SLACK) || Number(time) < startedAt) return refuse('request is too old');
    if (nonce.length < 16 || nonce.length > 64) return refuse('bad nonce');
    if (!isRequestSignedBy(key, { time, nonce, signature: h('x-signature') }, req.method!, path, body)) return refuse('signature does not match');
    for (const [old, until] of usedNonces) { if (until > now) break; usedNonces.delete(old); }
    if (usedNonces.has(claimed + nonce)) return refuse('this exact request was already used');
    usedNonces.set(claimed + nonce, now + 2 * CLOCK_SLACK);
    return claimed;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '')) throw new Refused(403, 'wrong host'); // stops web pages reaching in by DNS rebinding
    const path = new URL(req.url!, 'http://localhost').pathname;
    if (req.method === 'GET' && PAGES[path]) {
      const [file, type] = PAGES[path];
      res.writeHead(200, {
        'content-type': `${type}; charset=utf-8`,
        'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; " +
          "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cache-control': 'no-store',
      });
      return void res.end(readFileSync(new URL(`../public/${file}`, import.meta.url)));
    }
    if (req.method === 'GET' && path === '/api/state') return { ...hub.view(), mode: options.mode, attacks: options.attacks?.list() ?? [] };
    if (req.method === 'GET' && path === '/api/changes') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(': connected\n\n');
      // shortcut: any number of streams may be open, because a limit would let strangers lock people out; limit them per person once there are logins
      const off = hub.onEvent((e) => { if (!res.write(`data: ${e.n}\n\n`)) res.destroy(); }); // it stopped reading; a real page reconnects by itself
      return void req.on('close', off);
    }

    const body = await readBody(req);
    let parsed: any = {};
    if (body) try { parsed = JSON.parse(body); } catch { throw new Refused(400, 'body is not valid JSON'); }
    if (parsed === null || typeof parsed !== 'object') throw new Refused(400, 'body must be a JSON object');

    if (path.startsWith('/human/')) {
      const given = Buffer.from(sha256(String(req.headers.authorization ?? ''))), want = Buffer.from(sha256(`Bearer ${options.humanToken}`));
      if (!timingSafeEqual(given, want)) throw new Refused(401, 'open the dashboard with the link printed in the terminal');
      const route = req.method === 'POST' && HUMAN_ROUTES.find(([pattern]) => pattern.test(path));
      if (!route) throw new Refused(404, 'not found');
      return route[1](hub, path.match(route[0])![1], parsed, options.attacks);
    }

    const signer = whoSigned(req, path, body, parsed);
    const me = hub.agents.get(signer);
    try {
      if (req.method === 'POST' && path === '/register') return hub.register(parsed.card, String(parsed.ownerSignature), signer);
      const route = AGENT_ROUTES.find(([method, pattern]) => method === req.method && pattern.test(path));
      if (!route) throw new Refused(404, 'not found');
      if (req.method === 'POST') hub.countWrite(me!);
      return route[2](hub, me!, path.match(route[1])![1], parsed);
    } catch (error) {
      if (error instanceof Refused) hub.blocked(me?.card.name ?? 'a newcomer', error.message);
      throw error;
    }
  }

  const server = createServer((req, res) => {
    const reply = (status: number, value: unknown) => {
      if (res.headersSent) return;
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(value));
    };
    handle(req, res).then(
      (value) => value !== undefined && reply(200, value),
      (error) => {
        if (error instanceof Refused) return reply(error.status, { error: error.message });
        console.error(error);
        reply(500, { error: 'something went wrong in the hub' });
      },
    );
  });
  const ticking = setInterval(() => hub.tick(), 100);
  await new Promise<void>((ready, fail) => server.once('error', fail).listen(options.port, '127.0.0.1', ready));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => { clearInterval(ticking); server.closeAllConnections(); server.close(); },
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > MAX_BODY) throw new Refused(413, 'request is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
