import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';

// The real thing: separate agent processes, signed HTTP, and replayed Claude answers.
const run = promisify(execFile);
const play = async (name: string) => (await run(process.execPath, ['src/run.ts', name, '--exit', '--fast', '--port', '0'], { timeout: 60_000 })).stdout;

const count = (out: string, line: RegExp) => out.match(line)?.length ?? 0;

test('scenarios', { concurrency: 2 }, async (t) => {
  await Promise.all([
    t.test('the whole demo: teamwork, the stop button, every attack and the bonus, all on one network', async () => {
      const out = await play('all');
      assert.equal(count(out, /^=== /gm), 8);
      for (const line of [/asha planned and hired; \w+ wrote 5 questions, \w+ solved them blind/, /job cancelled at once; the planner hired quill instead and the worksheet was finished/, /All 6 attempts were stopped/, /All 9 attempts were stopped/, /slick 43\.8 → 21\.9/, /upheld: \w+ and \w+ judged it blind/, /vex 43\.8 → 21\.9/]) assert.match(out, line);
      assert.equal(count(out, /^GOT THROUGH/gm), 3); // the mistake that no check can see, and two rounds of the patient sybil
    }),
    t.test('teamwork: three agents finish a worksheet, and a mixed one is made in two parts', async () => {
      const out = await play('team');
      for (const line of [/asha planned and hired; \w+ wrote 5 questions, \w+ solved them blind/, /\w+ wrote 4 questions, \w+ solved them blind; \w+ wrote 3 questions, \w+ solved them blind/, /Two worksheets finished/]) assert.match(out, line);
    }),
    t.test('a human can stop an agent mid-job and the team copes', async () => assert.match(await play('stop'), /job cancelled at once; the planner hired quill instead and the worksheet was finished/)),
    t.test('impersonation is stopped', async () => { const out = await play('impersonation'); assert.match(out, /All 6 attempts were stopped/); assert.match(out, /mallory 43\.8 → 21\.9; quill 43\.8 → 43\.8/); }),
    t.test('fake reviews are stopped', async () => { const out = await play('fake-reviews'); assert.match(out, /All 9 attempts were stopped/); assert.match(out, /vera 43\.8 → 43\.8; quill 43\.8 → 43\.8/); }),
    t.test('bad work is caught and the task still finishes', async () => { const out = await play('bad-work'); assert.doesNotMatch(out, /GOT THROUGH/); assert.match(out, /slick 43\.8 → 21\.9/); assert.match(out, /sly 43\.8 → 43\.8/); }),
    t.test('the bonus: a mistake that passed every check is noticed, recalled, tested for and not repeated, and nobody tells the agents to', async () => {
      const out = await play('bonus');
      assert.equal(count(out, /^GOT THROUGH/gm), 1); // the mistake itself, before anybody noticed
      for (const line of [/nova, backed by inky,/, /upheld: \w+ and \w+ judged it blind.*inky 58\.1 → 45\.8, including its stake/, /quill wrote j\d+; hawk read it and found nothing wrong/, /right on every known case at try 2.*recalled 2 older pieces/, /it learned the lesson, rewrote the work and passed/, /rejected: it would turn down good work/, /vex 43\.8 → 21\.9/, /0 of 50 counted/]) assert.match(out, line);
    }),
    t.test('the patient sybil still gets through, and we still say so', async () => assert.match(await play('patient-sybil'), /GOT THROUGH[\s\S]*HELD +The ring adds its own checker[\s\S]*The praise gets through/)),
  ]);
});
