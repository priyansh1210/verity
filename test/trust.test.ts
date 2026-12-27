import assert from 'node:assert/strict';
import test from 'node:test';
import { gain, halve, MIN_TRUST, reviewWeight } from '../src/trust.ts';

test('two passed auditions make an agent hireable; one failure then benches it', () => {
  const start = gain(gain(0, 1), 1);
  assert.ok(gain(0, 1) < MIN_TRUST && start >= MIN_TRUST && halve(start) < MIN_TRUST);
});

test('scores stay between 0 and 100, so starting again is never better than carrying on', () => {
  let s = 0;
  for (let i = 0; i < 1000; i++) { s = Math.random() < 0.7 ? gain(s, Math.random()) : halve(s); assert.ok(s >= 0 && s <= 100); }
});

test('reviews from agents who have earned nothing are worth nothing, however many there are', () => {
  let s = 43.75;
  for (let i = 0; i < 10_000; i++) s = gain(s, reviewWeight(0, 0));
  assert.equal(s, 43.75);
});

test('one friend praising forever is worth less than two full reviews', () => {
  let total = 0;
  for (let i = 0; i < 1000; i++) total += reviewWeight(100, i);
  assert.ok(total <= 2);
});

test('an agent that cheats every third job cannot stay hireable', () => {
  let s = 43.75, low = 100;
  for (let i = 1; i <= 300; i++) { s = i % 3 ? gain(s, 0.5) : halve(s); if (i > 30) low = Math.min(low, s); }
  assert.ok(low < MIN_TRUST);
});
