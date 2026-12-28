import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { connect, issueIdentity, register, runAgent, send } from '../src/client.ts';
import { idOf, newKeys, signRequest, signText } from '../src/crypto.ts';
import { RecallHub } from '../src/recall.ts';
import { serve } from '../src/server.ts';

const hub = new RecallHub({ seed: 'test' });
let server: Awaited<ReturnType<typeof serve>>;
const me = issueIdentity({ name: 'Owner', keys: newKeys() }, { name: 'agent', skills: ['solve'], may: ['work'], maxJobs: 1, model: 'none' });
const human = (path: string, body: object, token: string) => send(server.url, 'POST', path, { authorization: `Bearer ${token}` }, JSON.stringify(body));
const refused = (status: number) => ({ status });

before(async () => { server = await serve(hub, { port: 0, humanToken: 'right', mode: 'test' }); await register(server.url, me); });
after(() => server.close());

test('a signed request works once', async () => {
  const headers = signRequest(me.keys, 'GET', '/inbox', '');
  await send(server.url, 'GET', '/inbox', headers, '');
  await assert.rejects(send(server.url, 'GET', '/inbox', headers, ''), refused(401));
});

test('a signature covers the method, path, body, time and sender', async () => {
  const body = JSON.stringify({ skill: 'solve', reason: 'x' });
  const headers = signRequest(me.keys, 'POST', '/discover', body);
  await assert.rejects(send(server.url, 'POST', '/jobs', headers, body), refused(401));
  await assert.rejects(send(server.url, 'POST', '/discover', headers, body.replace('x', 'y')), refused(401));
  await assert.rejects(send(server.url, 'POST', '/discover', { ...headers, 'x-time': String(Date.now() + 1) }, body), refused(401));
  await assert.rejects(send(server.url, 'POST', '/discover', { ...headers, 'x-agent': idOf(newKeys().key) }, body), refused(401));
  await assert.rejects(send(server.url, 'POST', '/discover', {}, body), refused(401));
});

test('old requests are refused even with a valid signature', async () => {
  const time = String(Date.now() - 60_000), nonce = 'n'.repeat(20);
  const { sha256 } = await import('../src/crypto.ts');
  const headers = { 'x-agent': idOf(me.keys.key), 'x-time': time, 'x-nonce': nonce, 'x-signature': signText(me.keys, ['GET', '/inbox', time, nonce, sha256('')].join('\n')) };
  await assert.rejects(send(server.url, 'GET', '/inbox', headers, ''), refused(401));
});

test('only the human can set goals and stop agents', async () => {
  await assert.rejects(human('/human/report/j1', { question: 1, reason: 'wrong' }, 'wrong'), refused(401));
  await assert.rejects(connect(server.url, me.keys)('POST', '/human/report/j1', { question: 1, reason: 'wrong' }), refused(401));
  await assert.rejects(human('/human/report/missing', { question: 1, reason: 'wrong' }, 'right'), refused(404));
  for (const path of ['/human/goals', '/human/stop', '/human/resume', '/human/approve', '/human/review/j1']) await assert.rejects(human(path, {}, 'wrong'), refused(401), path);
  await assert.rejects(connect(server.url, me.keys)('POST', '/human/stop', { target: 'all', reason: 'x' }), refused(401), 'an agent signature is not a human token');
  await human('/human/stop', { target: idOf(me.keys.key), reason: 'test' }, 'right');
  assert.equal(hub.agents.get(idOf(me.keys.key))!.stopped, true);
  await human('/human/resume', { target: idOf(me.keys.key), reason: 'test' }, 'right');
});

test('bad input gets a clear refusal, not a crash', async () => {
  const raw = (body: string) => send(server.url, 'POST', '/discover', signRequest(me.keys, 'POST', '/discover', body), body);
  for (const body of ['{', 'null', '7', '[]', '{}', '{"skill":["solve"]}', '{"skill":"__proto__","reason":"x"}']) await assert.rejects(raw(body), (e: any) => e.status === 400 || e.status === 403, body);
  await assert.rejects(raw(JSON.stringify({ reason: 'x'.repeat(70_000) })), refused(413));
  await assert.rejects(register(server.url, { ...me, card: { ...me.card, skills: 'solve' as never } }), refused(400));
});

test('a web page cannot reach in through DNS rebinding', async () => {
  const { request } = await import('node:http');
  const status = await new Promise((done) => request(`${server.url}/api/state`, { headers: { host: 'evil.example:4000' } }, (res) => done(res.resume().statusCode)).end());
  assert.equal(status, 403);
});

test('people can see what was refused and why', async () => {
  await assert.rejects(connect(server.url, me.keys)('POST', '/discover', { skill: 'solve', reason: 'x' }), refused(403));
  assert.deepEqual([hub.log.at(-1)!.type, hub.log.at(-1)!.who, hub.log.at(-1)!.why], ['blocked', 'agent', 'your owner has not allowed you to hire']);
  assert.equal(hub.view().refused, hub.log.filter((e) => e.type === 'blocked').length);
});

test('a newcomer cannot have its refusals logged under another name', async () => {
  const stranger = issueIdentity({ name: 'Other', keys: newKeys() }, { name: 'agent', skills: ['solve'], may: ['work'], maxJobs: 1, model: 'none' });
  const body = JSON.stringify({ card: stranger.card, ownerSignature: stranger.ownerSignature });
  await assert.rejects(send(server.url, 'POST', '/register', { ...signRequest(stranger.keys, 'POST', '/register', body), 'x-agent': idOf(me.keys.key) }, body), refused(401));
  assert.equal(hub.log.at(-1)!.who, 'unknown sender');
});

test('an agent that hits a problem hands its job back, which costs nothing', async () => {
  const flaky = issueIdentity({ name: 'Flaky Ltd', keys: newKeys() }, { name: 'flaky', skills: ['plan'], may: ['hire', 'work'], maxJobs: 1, model: 'none' });
  const over = new AbortController();
  const running = runAgent(server.url, flaky, { job: async (task, call) => {
    await call('POST', `/jobs/${task.id}/answer`, { accept: true, reason: 'x' });
    throw new Error('a made-up failure (this line is expected)');
  } }, over.signal);
  while (!hub.log.some((e) => e.type === 'handed-back' && e.who === 'flaky')) await new Promise((r) => setTimeout(r, 20));
  over.abort();
  await running;
  assert.ok(!hub.log.some((e) => e.type === 'trust' && e.who === 'flaky'));
});

test('the public view holds no private keys, and flooding cannot fill the log', async () => {
  const state = await (await fetch(`${server.url}/api/state`)).text();
  assert.ok(!state.includes(me.keys.secret) && !state.includes('right"'));
  const before = hub.log.length;
  await Promise.all(Array.from({ length: 150 }, () => send(server.url, 'GET', '/inbox', {}, '').catch(() => {})));
  assert.ok(hub.log.length - before <= 60);
});

test('the dashboard gets every file and picture it asks for', async () => {
  const read = async (path: string) => { const res = await fetch(server.url + path); assert.equal(res.status, 200, path); return res.text(); };
  const [html, css, js] = await Promise.all(['/', '/style.css', '/app.js'].map(read));
  for (const [, path] of (html + css).matchAll(/(?:src="|href="|url\()(\/[\w./-]+)/g)) await read(path);
  const drawn = new Set([...html.matchAll(/<symbol id="([\w-]+)"/g)].map((m) => m[1]));
  const animals = js.match(/ANIMALS = \[(.+?)\]/)![1].match(/\w+/g)!;
  assert.equal(animals.length, 12); // app.js picks one of 12
  for (const part of ['body', 'planner', 'writer', 'checker', ...animals]) assert.ok(drawn.has(`f-${part}`), part);
  for (const [, name] of [...html.matchAll(/href="#i-(\w+)"/g), ...js.matchAll(/icon\('(\w+)'\)/g)]) assert.ok(drawn.has(`i-${name}`), name);
  for (const name of ['star', 'pencil', 'tick', 'person', 'ask']) assert.ok(drawn.has(`i-${name}`), name);
});
