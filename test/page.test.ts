import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

/** Just enough of a browser to run public/app.js: elements that remember what was put in them, and requests that the test answers. */
class Element {
  children: Element[] = []; hidden = false; textContent = ''; value = ''; style = {}; dataset: Record<string, string> = {};
  open = false;
  showModal() { this.open = true; }
  close() { this.open = false; }
  classList = { toggle() {} };
  setAttribute() {} querySelector() { return null; } querySelectorAll() { return []; } focus() {}
  append(...nodes: Element[]) { this.children.push(...nodes); }
  appendChild(node: Element) { this.children.push(node); return node; }
  prepend(node: Element) { this.children.unshift(node); }
  insertBefore(node: Element) { this.children.push(node); }
}
const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const state = (over = {}) => ({ paused: false, agents: [], jobs: [], vouches: [], tests: [], cases: [], attacks: [], events: [], refused: 0, mode: 'live', ...over });

async function page(token = 'secret') {
  const elements = new Map<string, Element>(), asked: {
    path: string; body?: string; reply: (value: object, ok?: boolean) => Promise<void>; fail: () => Promise<void>;
  }[] = [];
  const $ = (id: string) => elements.get(id) ?? elements.set(id, new Element()).get(id)!;
  let changes: any;
  runInNewContext(readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), {
    document: { getElementById: $, createElement: () => new Element(), createElementNS: () => new Element(), body: new Element() },
    location: { hash: token && `#${token}`, pathname: '/' }, history: { replaceState() {} }, sessionStorage: { getItem: () => token || null, setItem() {} }, AbortSignal, setTimeout: (f: () => void) => setImmediate(f),
    fetch: (path: string, options: { body?: string }) => new Promise((yes, no) => asked.push({
      path, body: options.body,
      reply: (value, ok = true) => { yes({ ok, json: async () => value }); return settled(); },
      fail: () => { no(new Error('offline')); return settled(); },
    })),
    EventSource: class { constructor() { changes = this; } },
  });
  await settled();
  return { $, asked, change: async () => { changes.onmessage(); await settled(); }, lose: async () => { changes.onerror(); await settled(); }, connect: async () => { changes.onopen(); await settled(); } };
}

test('15: an old answer cannot overwrite a newer one, because only one request is on its way', async () => {
  const p = await page();
  assert.equal(p.asked.length, 1);
  await p.change(); await p.change(); // the network was paused while the first request was still on its way
  assert.equal(p.asked.length, 1);
  await p.asked[0].reply(state({ paused: false }));
  assert.equal(p.asked.length, 2, 'one more round for both changes');
  await p.asked[1].reply(state({ paused: true }));
  assert.equal(p.$('stop-all').textContent, 'Resume all agents');
  assert.equal(p.asked.length, 2);
});

test('28: after a lost connection the page asks again and takes its warning back, but no other message', async () => {
  const p = await page(), notice = p.$('notice');
  await p.asked[0].reply(state());
  await p.lose();
  assert.match(notice.textContent, /Lost contact/);
  await p.connect();
  await p.asked[1].fail();
  assert.match(notice.textContent, /Lost contact/);
  await p.connect();
  await p.asked[2].reply(state());
  assert.deepEqual([notice.textContent, notice.hidden], ['', true]);
  notice.textContent = 'no trusted planner is free';
  await p.change();
  await p.asked[3].reply(state());
  assert.equal(notice.textContent, 'no trusted planner is free');

  const visitor = await page('');
  await visitor.lose();
  await visitor.asked[0].reply(state());
  assert.match(visitor.$('notice').textContent, /View only/);
});

test('29: a request that is refused stays in the box, and so does one that was changed meanwhile', async () => {
  const p = await page(), box = p.$('goal'), ask = async (value: string) => { box.value = value; (p.$('goal-form') as any).onsubmit({ preventDefault() {} }); await settled(); return p.asked.at(-1)!; };
  await p.asked[0].reply(state());
  await (await ask('5 questions on ratios')).reply({ error: 'no trusted planner is free' }, false);
  assert.deepEqual([box.value, p.$('notice').textContent], ['5 questions on ratios', 'no trusted planner is free']);
  const sent = await ask('5 questions on ratios');
  box.value = '6 questions on ratios';
  await sent.reply({ id: 'j1' });
  assert.equal(box.value, '6 questions on ratios');
  await (await ask('6 questions on ratios')).reply({ id: 'j2' });
  assert.equal(box.value, '');
});

test('30: each way to answer has its own label', async () => {
  const labels = [];
  for (const mode of ['live', 'record', 'recorded']) { const p = await page(); await p.asked[0].reply(state({ mode })); labels.push(p.$('mode').textContent); }
  assert.deepEqual(labels, ['AI answers: live from Claude', 'AI answers: live from Claude, or replayed if already saved', 'AI answers: recorded from real Claude runs']);
});

test('a teacher can report the last quiz answer on a reviewed 100-question sheet', async () => {
  const questions = Array.from({ length: 99 }, (_, i) => ({ text: `What is ${i} + 1?`, answer: i + 1 }));
  const quiz = { text: 'Which is a planet?', choices: ['Moon', 'Mars'], answer: 2 };
  const sheet = { id: 'j1', goal: 'Mixed sheet', status: 'verified', reviewed: true, result: { questions: [...questions, quiz] } };
  const buttons = (element: Element): Element[] => [
    ...(element.textContent === 'This answer is wrong' ? [element] : []),
    ...element.children.filter((child) => child instanceof Element).flatMap(buttons),
  ];
  const visitor = await page('');
  await visitor.asked[0].reply(state({ jobs: [sheet] }));
  assert.equal(buttons(visitor.$('goals')).length, 0);

  const p = await page();
  await p.asked[0].reply(state({ jobs: [sheet] }));
  const reports = buttons(p.$('goals'));
  assert.equal(reports.length, 100);
  (reports[99] as any).onclick();
  assert.match(p.$('report-question').textContent, /Question 100.*Mars/);
  p.$('report-reason').value = 'Check this option';
  const sent = (p.$('report-form') as any).onsubmit({ preventDefault() {} });
  const request = p.asked.at(-1)!;
  assert.equal(request.path, '/human/report/j1');
  assert.deepEqual(JSON.parse(request.body!), { question: 100, reason: 'Check this option' });
  await request.reply({ error: 'Already withdrawn' }, false);
  await sent;
  assert.equal(p.$('report-dialog').open, true);
  assert.equal(p.$('report-error').textContent, 'Already withdrawn');
  assert.equal(p.$('report-reason').value, 'Check this option');
});
