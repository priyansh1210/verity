import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { issueIdentity, runAgent, type Handlers } from '../src/client.ts';
import { newKeys } from '../src/crypto.ts';

test('strangers cannot use up an agent: it stops working for them, but never for a person', async () => {
  const jobs = [...Array.from({ length: 200 }, (_, i) => ({ id: `s${i}`, skill: 'solve' })), { id: 'goal', skill: 'solve', forPerson: true }];
  const handedBack: string[] = [], done: string[] = [], over = new AbortController();
  const hub = createServer((req, res) => {
    if (req.url!.endsWith('/answer')) handedBack.push(req.url!);
    res.end(JSON.stringify(req.url === '/inbox' ? { jobs, checks: [], cases: [], seats: [] } : {}));
  }).listen(0, '127.0.0.1');
  await new Promise((ready) => hub.once('listening', ready));
  const me = issueIdentity({ name: 'Owner', keys: newKeys() }, { name: 'agent', skills: ['solve'], may: ['work'], maxJobs: 1, model: 'none' });
  const quiet = console.error;
  console.error = () => {};
  const running = runAgent(`http://127.0.0.1:${(hub.address() as AddressInfo).port}`, me, { job: async (task) => { done.push(task.id); } }, over.signal);
  while (handedBack.length < 50) await new Promise((r) => setTimeout(r, 20));
  over.abort();
  await running;
  console.error = quiet;
  hub.close();
  hub.closeAllConnections();
  assert.equal(done.length, 151);
  assert.ok(done.includes('goal'));
});

/** An agent whose inbox the test fills by hand. */
async function agentWith(inbox: { tasks: object[]; audits?: object[] }, handlers: Handlers, busy: () => Promise<void>, tryAgain?: number) {
  const over = new AbortController(), posts: string[] = [];
  const hub = createServer((req, res) => {
    if (req.method === 'POST') posts.push(req.url!);
    res.end(JSON.stringify(req.url === '/inbox' ? { jobs: inbox.tasks, audits: inbox.audits } : {}));
  }).listen(0, '127.0.0.1');
  await new Promise((ready) => hub.once('listening', ready));
  const me = issueIdentity({ name: 'Owner', keys: newKeys() }, { name: 'agent', skills: ['solve'], may: ['work'], maxJobs: 1, model: 'none' });
  const running = runAgent(`http://127.0.0.1:${(hub.address() as AddressInfo).port}`, me, handlers, over.signal, tryAgain);
  await busy();
  over.abort();
  await running;
  hub.close();
  hub.closeAllConnections();
  return posts;
}
const nap = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

test('12 and 27: work that is taken away is forgotten, and done again if it comes back', async () => {
  const inbox = { tasks: [{ id: 'a', skill: 'solve' }, { id: 'b', skill: 'solve' }] as object[] }, seen: string[] = [];
  await agentWith(inbox, { job: async (task, _, signal) => { seen.push(`${task.id} starts`); if (task.id === 'a') signal.addEventListener('abort', () => seen.push('a ends')); } }, async () => {
    await nap(500); // several rounds with the same inbox: each task starts once
    inbox.tasks = [];
    await nap(400);
    inbox.tasks = [{ id: 'a', skill: 'solve' }];
    await nap(400);
  });
  assert.deepEqual(seen, ['a starts', 'b starts', 'a ends', 'a starts', 'a ends']);
});

test('26: an agent gives up while handing a job back is still free', async () => {
  const quiet = console.error;
  console.error = () => {};
  let stopped = 0;
  const start = Date.now(), slow = (_: unknown, __: unknown, signal: AbortSignal) => new Promise<void>((_, fail) => signal.addEventListener('abort', () => { stopped ||= Date.now() - start; fail(signal.reason); }));
  const posts = await agentWith({ tasks: [{ id: 'j1', skill: 'solve', left: 5_400 }] }, { job: slow }, () => nap(900));
  console.error = quiet;
  assert.ok(stopped >= 350 && stopped < 900, `stopped after ${stopped} ms; 5 of the 5.4 seconds are kept for the reply`);
  assert.ok(posts.includes('/jobs/j1/answer'));
});

test('a worksheet that could not be read, because the AI failed, is read again later', async () => {
  const quiet = console.error;
  console.error = () => {};
  let reads = 0;
  await agentWith({ tasks: [], audits: [{ id: 'audit-j1', job: 'j1' }] }, { job: async () => {}, audit: async () => { if (++reads === 1) throw new Error('Claude did not answer'); } }, async () => { await nap(400); assert.equal(reads, 1, 'not at once, or a long failure would cost a lot'); await nap(1_000); }, 800);
  console.error = quiet;
  assert.equal(reads, 2);
});

test('trying again has a limit, so a long failure cannot use up a Claude plan', async () => {
  const quiet = console.error;
  console.error = () => {};
  let reads = 0;
  const audits = Array.from({ length: 60 }, (_, i) => ({ id: `audit-${i}`, job: `j${i}`, forPerson: true }));
  await agentWith({ tasks: [], audits }, { job: async () => {}, audit: async () => { reads++; throw new Error('Claude did not answer'); } }, () => nap(1_500), 0);
  console.error = quiet;
  assert.equal(reads, 60 + 150);
});
