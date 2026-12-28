import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecallHub } from '../src/recall.ts';
import { BROKEN, court, FINE, scores, UNITS } from './helpers.ts';

const reason = 'The answer key is incorrect.';

test('a teacher can recall an integer answer, restore from the log and undo the withdrawal', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'verity-')), 'teacher.jsonl');
  const t = court(undefined, file), before = scores(t.hub);
  const { goal, job } = t.worksheet(FINE), after = scores(t.hub);
  const { id } = t.hub.reportAnswer(goal.id, { question: 3, reason });
  assert.deepEqual([goal.status, job.status], ['recalled', 'recalled']);
  assert.deepEqual(scores(t.hub), before, 'previous gains removed without halving the writer');
  const replacement = t.hub.jobs.get(goal.replacedBy!)!;
  assert.equal(replacement.replaces, goal.id);
  const report = t.hub.view().cases[0];
  assert.deepEqual([report.by, report.reason, report.quote, report.accused], ['human', reason, FINE[2], 'pen']);
  assert.throws(() => t.hub.propose(t.hawk, { case: id, units: UNITS, reason }), { status: 404 });
  t.hub['save']();
  const restored = new RecallHub({ file, seed: 'test' }).restore();
  assert.deepEqual(restored.view().cases, t.hub.view().cases);
  restored.overrule(id, 'The key was right.');
  assert.equal(restored.jobs.get(goal.id)!.status, 'verified');
  assert.equal(restored.jobs.get(replacement.id)!.status, 'cancelled');
  assert.deepEqual(scores(restored), after);
});

test('only a real question on a verified worksheet can be reported, once and with a reason', () => {
  const { hub, worksheet } = court(), { goal, job } = worksheet(FINE);
  for (const question of [0, -1, 4, 1.1, NaN]) {
    assert.throws(() => hub.reportAnswer(goal.id, { question, reason }), { status: 400 });
  }
  for (const key of [job.id, 'unknown']) {
    assert.throws(() => hub.reportAnswer(key, { question: 1, reason }), { status: 404 });
  }
  assert.throws(() => hub.reportAnswer(goal.id, { question: 1, reason: ' ' }), { status: 400 });
  assert.equal(hub.cases.size, 0);
  hub.stop('all', reason);
  hub.reportAnswer(goal.id, { question: 1, reason });
  assert.throws(() => hub.reportAnswer(goal.id, { question: 1, reason }), { status: 404 });
  assert.equal(goal.replacedBy, undefined);
  hub.resume('all', reason);
  hub.tick();
  assert.ok(goal.replacedBy);
  assert.equal(hub.cases.size, 1);
});

test('undoing a teacher report preserves a separate jury ruling', () => {
  const t = court(), made = t.worksheet([BROKEN, ...FINE]), c = t.accuse(made.goal);
  t.hub.defend(t.pen, c.id, { receipt: made.receipt, reason });
  const report = t.hub.reportAnswer(made.goal.id, { question: 2, reason });
  t.vote(c, true);
  t.vote(c, true);
  t.hub.overrule(report.id, reason);
  assert.equal(made.goal.status, 'recalled');
  assert.deepEqual(made.job.recalledBy, [c.id]);
});

test('a quiz report traces the displayed answer to its writer, ignoring another writer’s spare', () => {
  const t = court(), { hub, boss } = t, skill = 'write:quiz';
  const goal = hub.postGoal('a quiz').id;
  hub.answer(boss, goal, { accept: true, reason });
  const quiz = [
    { text: 'How many sides does a square have?', choices: ['Three', 'Four'], answer: 2 },
    { text: 'What is the capital of Japan?', choices: ['Osaka', 'Tokyo'], answer: 1 },
    { text: 'Which animal is a bird?', choices: ['Crow', 'Dog'], answer: 1 },
  ];
  const children = ['first', 'second'].map((name, i) => {
    const writer = t.trust(t.join(name, [skill]), skill, 50);
    const { id } = hub.hire(boss, { worker: writer.id, skill, count: 2, theme: 'quiz', parent: goal, reason });
    hub.answer(writer, id, { accept: true, reason });
    t.deliver(writer, id, quiz.slice(i, i + 2));
    t.pass(hub.jobs.get(id)!);
    return id;
  });
  hub.deliver(boss, goal, { work: { children, title: 'Quiz' }, via: 'none', reason });
  hub.reportAnswer(goal, { question: 2, reason });
  assert.deepEqual(children.map((id) => hub.jobs.get(id)!.status), ['verified', 'recalled']);
  assert.deepEqual(hub.view().cases[0].quote, quiz[1]);
  assert.equal(hub.view().cases[0].accused, 'second');
});
