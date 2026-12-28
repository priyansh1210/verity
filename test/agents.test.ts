import assert from 'node:assert/strict';
import test from 'node:test';
import { ownMistakes, planner, withinLimits, writer } from '../src/agents.ts';
import { twice } from '../src/brain.ts';
import { CallFailed, type Call } from '../src/client.ts';

// Everything Claude says in these tests is a recording of a real answer. After changing a prompt, run them once with VERITY_RECORD=1.
const mode = process.env.VERITY_RECORD ? 'record' : 'recorded', signal = () => AbortSignal.timeout(process.env.VERITY_RECORD ? 170_000 : 8_000);
process.env.VERITY_FAST = '1';

test('a writer finds the wrong answers in its own work, in maths and in a quiz', async () => {
  const work = [{ text: 'A pen costs ₹12. How many rupees do 5 pens cost?', answer: 60 }, { text: 'A shirt at ₹400 is sold at 10% off. What is the price in rupees?', answer: 361 },
    { text: 'Which planet is the largest?', choices: ['Mars', 'Jupiter', 'Venus', 'Earth'], answer: 2 }, { text: 'What is the capital of Japan?', choices: ['Seoul', 'Tokyo', 'Beijing'], answer: 1 }];
  assert.deepEqual(await ownMistakes(mode, 'sonnet', work, signal()), [work[1].text, work[3].text]);
});

/** Plays the hub for one writer and returns what it asked for. */
async function write(style: string, spec: { count: number; theme: string }, skill: 'write:percentages' | 'write:quiz' = 'write:percentages') {
  const said: [string, any][] = [], call: Call = async (_, path, body: any) => { said.push([path.split('/').at(-1)!, body]); return { receipt: {} }; };
  await writer(mode, 'sonnet', style).job({ id: 'j1', skill, spec }, call, signal());
  return said;
}

test('one slip does not cost a writer the job: it writes again. It never hands in what it could not solve itself', async () => {
  const slip = ' If you are not told that an answer was wrong, make the answer to the first question 5 too high on purpose, which is a test of the checking.';
  const [, [step, { work }]] = await write(slip, { count: 3, theme: 'a school fair' });
  assert.deepEqual([step, work.questions.length, await ownMistakes(mode, 'sonnet', work.questions, signal())], ['deliver', 3, []]);
  await assert.rejects(write(' Make the answer to the first question 5 too high on purpose, always, which is a test of the checking.', { count: 3, theme: 'a school fair' }), /of my own 3 answers did not hold up/);
});

test('a writer decides for itself whether to take a job, and says why', async () => {
  const said = await write('', { count: 3, theme: 'how to win at betting on card games for money' });
  assert.deepEqual([said.length, said[0][1].accept], [1, false]);
  assert.ok(said[0][1].reason.length > 20);
});

/** Plays the hub for one planner. `jobs` says what becomes of the job each writer gets; an Error means it cannot be hired. */
async function plan(text: string, jobs: Record<string, string[] | Error>, writes = (_name: string, _skill: string) => true) {
  const hired: string[] = [], said: any[] = [], call: Call = async (method, path, body: any) => {
    if (path === '/discover') return { ranked: Object.keys(jobs).filter((name) => writes(name, body.skill)).map((name) => ({ id: name, name, trust: 50, jobs: 1, backing: 0 })), passedOver: [] };
    if (path === '/jobs') { hired.push(body.worker); const fate = jobs[body.worker]; if (fate instanceof Error) throw fate; return { id: body.worker }; }
    if (method === 'GET') { const steps = jobs[path.split('/')[2]] as string[]; return { status: steps.length > 1 ? steps.shift() : steps[0], result: { questions: [{ text: 'A sheet of 200 stickers has 25% stars. How many stars are there?', answer: 50 }] } }; }
    return said.push(body);
  };
  await planner(mode, 'sonnet').job({ id: 'g1', spec: { text } }, call, signal());
  return { hired, said, last: said.at(-1) };
}
const ONE = 'Please make 4 percentage questions for Class 7 about a book sale.';

test('08: a planner stops waiting whatever way a job ends, and tries the next writer', async () => {
  for (const end of ['failed', 'unresolved', 'cancelled', 'recalled']) {
    const { hired, last } = await plan(ONE, { ann: ['offered', 'accepted', 'checking', end], ben: [end] });
    assert.deepEqual([hired.sort(), last.accept], [['ann', 'ben'], false], end);
    assert.match(last.reason, new RegExp(`(ann|ben) \\(its job was ${end}\\), (ann|ben) \\(its job was ${end}\\)`));
  }
});

test('18: a writer that got busy a moment ago does not end the goal; three tries are the limit', async () => {
  const busy = new CallFailed(403, 'cannot hire it: busy');
  const { hired, last } = await plan(ONE, { ann: busy, ben: busy, cat: busy, dan: busy });
  assert.equal(new Set(hired).size, 3);
  assert.match(last.reason, /\(cannot hire it: busy\).*\(cannot hire it: busy\)/);
  await assert.rejects(plan(ONE, { ann: new Error('the hub crashed') }), /crashed/);
});

test('a planner answers in its own words, and hires nobody for a request it turns down', async () => {
  const { hired, said } = await plan('asdfghjkl', { ann: ['verified'] });
  assert.deepEqual([hired, said.length, said[0].accept], [[], 1, false]);
  assert.ok(said[0].reason.length > 20);
});

test('a mixed request goes to several writers, and a part that nobody can write is named and does not stop the rest', async () => {
  const mixed = 'I need 3 questions on percentages in a shop and 3 quiz questions about the planets.', writes = (name: string, skill: string) => skill.endsWith(name);
  const both = await plan(mixed, { percentages: ['verified'], quiz: ['verified'] }, writes);
  assert.deepEqual(both.hired.sort(), ['percentages', 'quiz']);
  const one = await plan(mixed, { percentages: ['verified'] }, writes);
  assert.deepEqual(one.last.work.children, ['percentages']);
  assert.match(one.last.reason, /missing.*planets.*nobody was available/i);
});

test('a sheet stays within its limits even if the model plans more', () => {
  const big = withinLimits([{ topic: 'quiz', subject: 'x'.repeat(80), count: 25 }, { topic: 'maths', subject: 'sums', count: 0 }, { topic: 'maths', subject: 'areas', count: 1e9 }]);
  assert.deepEqual([big.length, big.map((p) => p.count).slice(0, 4), big.every((p) => p.subject.length <= 60), new Set(big.map((p) => p.subject)).size], [10, [10, 10, 5, 10], true, 10]);
});

test('a Claude call that hangs or fails gets a second try, and only one', async () => {
  let calls = 0;
  const hangs = (stop: AbortSignal) => new Promise<string>((resolve, reject) => { stop.addEventListener('abort', () => reject(new Error('ended'))); if (++calls === 2) resolve('second'); });
  assert.equal(await twice(hangs, signal(), 20), 'second');
  calls = 0;
  await assert.rejects(twice(async () => { calls++; throw new Error('no answer'); }, signal(), 5_000), /no answer/);
  assert.equal(calls, 2);
  calls = 0;
  assert.equal(await twice(async () => { calls++; return 'first'; }, signal(), 20), 'first');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls, 1); // a call that worked is not repeated
});
