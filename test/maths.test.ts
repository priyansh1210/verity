import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate, knownAnswerQuestion, sameAnswer, TOPICS } from '../src/maths.ts';

test('works out sums with the usual precedence', () => {
  for (const [sum, want] of [['2+3*4', 14], ['(2+3)*4', 20], ['240/(1-20/100)', 300], ['-(2-5)', 3], ['8-3-2', 3], ['100/10/2', 5], ['0.5*10', 5]] as const) assert.ok(sameAnswer(evaluate(sum), want), sum);
});

test('anything that is not a plain sum is rejected, never run', () => {
  for (const bad of ['', '2+', '(2', '2 3', '1/0', 'process.exit()', '2**3', '1e9', '20%', 'x', `${'('.repeat(150)}1`, '1+'.repeat(200) + '1']) assert.equal(evaluate(bad), null, bad);
});

test('every topic makes varied questions with usable answers', () => {
  for (const topic of TOPICS) {
    const made = Array.from({ length: 200 }, () => knownAnswerQuestion(topic, Math.random));
    assert.ok(made.every((q) => Number.isFinite(q.answer) && q.answer > 0));
    assert.ok(new Set(made.map((q) => q.text)).size > 60, `${topic} repeats itself too often`);
  }
});
