import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import test from 'node:test';
import { outcome } from '../attacks/recall.ts';
import { newLog } from '../src/hub.ts';
import { evaluate, sameAnswer } from '../src/maths.ts';
import { breaks, RecallHub } from '../src/recall.ts';
import { stopButton } from '../src/teamwork.ts';
import { replay, type Change } from '../src/trust.ts';
import { BROKEN, court, FINE, network, scores, UNITS } from './helpers.ts';

// One test for each finding of the outside review that concerns the rules. The number is the finding's.
const reason = 'test', skill = 'write:percentages' as const;
const refused = (status: number, words = /./) => (e: any) => e.status === status && words.test(e.message);
const folder = () => mkdtempSync(path(tmpdir(), 'verity-'));

test('01: runs that start in the same millisecond keep separate logs', () => {
  const dir = folder(), files = Array.from({ length: 20 }, () => newLog(dir, 1234));
  assert.equal(new Set(files).size, 20);
  const hubs = files.map((file, i) => { const n = network(file); n.join(`agent-${'abcdefghjkmnopqrtuvw'[i]}`, ['plan']); return n.hub; });
  hubs.forEach((hub, i) => { hub['save'](); assert.deepEqual([...new RecallHub({ seed: 'test', file: files[i] }).restore().agents], [...hub.agents]); });
});

test('02: a worksheet stays withdrawn until every verdict against it is reversed, in either order', () => {
  for (const order of [[0, 1], [1, 0]]) {
    const t = court(['one', 'two', 'three', 'four', 'five', 'six', 'seven']), other = t.trust(t.join('other', ['solve']), 'solve', 60);
    const made = t.worksheet([BROKEN, { text: 'How many tickets were sold?', answer: 7.5 }, ...FINE]), before = scores(t.hub);
    const cases = [t.accuse(made.goal, 1), t.accuse(made.goal, 2, {}, other)];
    for (const c of cases) { t.hub.defend(t.pen, c.id, { receipt: made.receipt, reason }); t.vote(c, true); t.vote(c, true); }
    assert.deepEqual(cases.map((c) => c.status), ['upheld', 'upheld']);
    t.hub.overrule(cases[order[0]].id, reason);
    assert.deepEqual([made.job.status, made.goal.status], ['recalled', 'recalled'], 'the other verdict still stands');
    assert.equal(t.hub.trustOf(t.boss, 'plan'), 60, 'and so does the loss of what it earned');
    t.hub.overrule(cases[order[1]].id, reason);
    assert.deepEqual([made.job.status, made.goal.status], ['verified', 'verified']);
    assert.deepEqual(scores(t.hub), before);
  }
});

test('03: a new test also stops work that was already being checked, and blames nobody', () => {
  const t = court(), c = t.uphold(t.worksheet([BROKEN, ...FINE]));
  t.trust(t.pen, skill, 50);
  const goal = t.hub.jobs.get(t.hub.postGoal('another worksheet').id)!;
  t.hub.answer(t.boss, goal.id, { accept: true, reason });
  const { id } = t.hub.hire(t.boss, { worker: t.pen.id, skill, count: 4, theme: 'x', parent: goal.id, reason }), job = t.hub.jobs.get(id)!;
  t.hub.answer(t.pen, id, { accept: true, reason });
  t.deliver(t.pen, id, [{ text: 'How many visitors came?', answer: 2.5 }, { text: 'How many tickets were sold?', answer: 3.5 }, ...FINE.slice(0, 2)]);
  assert.equal(t.hub.propose(t.hawk, { case: c.id, units: UNITS, reason }).status, 'waiting');
  t.hub.publish('t1', reason);
  t.pass(job);
  assert.equal(job.status, 'unresolved');
  assert.equal(t.hub.trustOf(t.pen, skill), 50);
  assert.throws(() => t.hub.deliver(t.boss, goal.id, { work: { children: [id], title: 'x' }, via: 'none', reason }), refused(400));
});

test('03: a test published between the check and the release stops the release', () => {
  const t = court(), c = t.uphold(t.worksheet([BROKEN, ...FINE]));
  t.trust(t.pen, skill, 50);
  const goal = t.hub.jobs.get(t.hub.postGoal('another worksheet').id)!;
  t.hub.answer(t.boss, goal.id, { accept: true, reason });
  const { id } = t.hub.hire(t.boss, { worker: t.pen.id, skill, count: 3, theme: 'x', parent: goal.id, reason });
  t.hub.answer(t.pen, id, { accept: true, reason });
  t.deliver(t.pen, id, [{ text: 'How many visitors came?', answer: 2.5 }, ...FINE.slice(0, 2)]);
  t.pass(t.hub.jobs.get(id)!);
  t.hub.propose(t.hawk, { case: c.id, units: UNITS, reason });
  t.hub.publish('t1', reason);
  assert.throws(() => t.hub.deliver(t.boss, goal.id, { work: { children: [id], title: 'x' }, via: 'none', reason }), refused(400));
});

test('03: the release checks the tests itself, and does not rely on the recall having come first', () => {
  const t = court(), c = t.uphold(t.worksheet([BROKEN, ...FINE])), goal = t.hub.jobs.get(t.hub.postGoal('another worksheet').id)!;
  t.trust(t.pen, skill, 50);
  t.hub.answer(t.boss, goal.id, { accept: true, reason });
  const { id } = t.hub.hire(t.boss, { worker: t.pen.id, skill, count: 3, theme: 'x', parent: goal.id, reason });
  t.hub.answer(t.pen, id, { accept: true, reason });
  t.deliver(t.pen, id, [{ text: 'How many visitors came?', answer: 2.5 }, ...FINE.slice(0, 2)]);
  t.pass(t.hub.jobs.get(id)!);
  t.hub.propose(t.hawk, { case: c.id, units: UNITS, reason });
  t.hub.tests.get('t1')!.status = 'published'; // without the search through older work that publishing brings
  assert.throws(() => t.hub.deliver(t.boss, goal.id, { work: { children: [id], title: 'x' }, via: 'none', reason }), refused(422, /cannot be 2.5/));
  assert.equal(goal.status, 'accepted');
});

test('04: a run can be restored from its log cut off after any line, or in the middle of one', () => {
  const file = path(folder(), 'log.jsonl'), t = court(['one', 'two', 'three', 'four', 'five'], file);
  // On the server every request is a turn of its own, so its log lines are saved together. Here every call is.
  const states = new Map<number, string>(), look = (hub: RecallHub) => JSON.stringify([hub.view(), scores(hub), [...hub.jobs.values()]]);
  for (const name of ['register', 'hire', 'answer', 'deliver', 'submitCheck', 'review', 'postGoal', 'stop', 'resume', 'tick', 'vouch', 'accuse', 'defend', 'vote', 'propose', 'publish', 'overrule'] as const) {
    const call = (t.hub as any)[name].bind(t.hub);
    (t.hub as any)[name] = (...args: unknown[]) => { try { return call(...args); } finally { t.hub['save'](); states.set(t.hub.log.length, look(t.hub)); } };
  }
  t.hub['save']();
  states.set(t.hub.log.length, look(t.hub));
  const nova = t.trust(t.join('nova', [skill]), skill, 45), made = (t.hub.vouch(t.pen, { agent: nova.id, skill, reason }), t.worksheet([BROKEN, ...FINE], nova)), c = t.uphold(made);
  t.hub.propose(t.hawk, { case: c.id, units: UNITS, reason });
  t.hub.publish('t1', reason);
  t.hub.stop('all', reason);
  t.hub.resume('all', reason);
  t.hub.overrule(c.id, reason);

  const lines = readFileSync(file, 'utf8').split('\n').slice(0, -1);
  assert.equal(lines.length, t.hub.log.length);
  const first = [...states.keys()][0];
  let unfinished = 0;
  for (let n = first; n <= lines.length; n++) for (const torn of ['', '{"n":9999,"at":17']) {
    const cut = path(folder(), 'cut.jsonl');
    writeFileSync(cut, `${lines.slice(0, n).join('\n')}\n${torn}`);
    const hub = new RecallHub({ seed: 'test', file: cut, now: () => 1_000_000 }).restore();
    if (hub.log.length < n) unfinished++;
    assert.equal(look(hub), states.get(hub.log.length), `cut after line ${n}`);
    hub.tick();
    hub['save']();
    assert.ok([...hub.jobs.values()].every((j) => j.checks.filter((x) => ['open', 'done'].includes(x.status)).length <= 1), 'no check is made twice');
    assert.equal(look(new RecallHub({ seed: 'test', file: cut, now: () => 1_000_000 }).restore()), look(hub), 'and it carries on in the same file');
  }
  assert.ok(unfinished > 20, `${unfinished} cuts fell inside a request`);
});

test('05: reversing a verdict gives the backer its stake back, and says so', () => {
  const t = court(), nova = t.trust(t.join('nova', [skill]), skill, 45);
  t.trust(t.pen, skill, 60);
  t.hub.vouch(t.pen, { agent: nova.id, skill, reason });
  const made = t.worksheet([BROKEN, ...FINE], nova), vouch = t.hub.vouches.get('v1')!, seen = [[t.pen.trust[skill], vouch.status]];
  const c = t.uphold(made);
  seen.push([t.pen.trust[skill], vouch.status]);
  t.hub.overrule(c.id, reason);
  seen.push([t.pen.trust[skill], vouch.status]);
  assert.deepEqual(seen, [[62, 'kept'], [50, 'lost'], [62, 'kept']]);
});

test('05: a stake stays lost while another verdict against the same work stands', () => {
  const t = court(['one', 'two', 'three', 'four', 'five', 'six', 'seven']), nova = t.trust(t.join('nova', [skill]), skill, 45), other = t.trust(t.join('other', ['solve']), 'solve', 60);
  t.trust(t.pen, skill, 60);
  t.hub.vouch(t.pen, { agent: nova.id, skill, reason });
  const made = t.worksheet([BROKEN, { text: 'How many tickets were sold?', answer: 7.5 }, ...FINE], nova), cases = [t.accuse(made.goal, 1), t.accuse(made.goal, 2, {}, other)];
  for (const c of cases) { t.hub.defend(nova, c.id, { receipt: made.receipt, reason }); t.vote(c, true); t.vote(c, true); }
  const vouch = t.hub.vouches.get('v1')!;
  assert.deepEqual([t.pen.trust[skill], vouch.status], [50, 'lost'], 'lost once, not once for each verdict');
  t.hub.overrule(cases[0].id, reason);
  assert.deepEqual([t.pen.trust[skill], vouch.status], [50, 'lost']);
  t.hub.overrule(cases[1].id, reason);
  assert.deepEqual([t.pen.trust[skill], vouch.status], [62, 'kept']);
});

test('06: after a recall every score and every later reward is what it would have been without that work', () => {
  const play = (withBadWork: boolean) => {
    const t = court(['one']), jurors = ['two', 'three'];
    const good = t.worksheet(FINE), bad = withBadWork && t.worksheet([BROKEN, ...FINE]), later = t.worksheet(FINE);
    if (bad) { for (const j of jurors) t.checker(j); t.uphold(bad); } // jurors join late, so that they check nothing before
    else for (const j of jurors) t.checker(j);
    t.trust(t.pen, skill, 50); t.trust(t.boss, 'plan', 60);
    for (const j of jurors) t.hub.stop(t.hub.agents.values().find((a) => a.card.name === j)!.id, reason);
    t.check(t.work(t.boss, t.pen));
    return [good.goal.status, later.goal.status, scores(t.hub).one, scores(t.hub).hawk];
  };
  assert.deepEqual(play(true), play(false));
});

test('07: taking back a gain treats a lost stake as points and a failure as a half', () => {
  const change = (n: number, op: Change['op'], by?: number): Change => ({ n, id: 'a', skill: 'solve', from: 0, to: 0, op, by });
  const [start, rise, stake, half] = [change(1, 'gain', 2), change(2, 'gain', 0.5), change(3, 'lose', 10), change(4, 'halve')];
  const score = (...list: Change[]) => replay(list).get('a solve');
  assert.deepEqual([score(start, rise), score(start, rise, stake), score(start, stake), score(start, stake, half)], [56.25, 46.25, 40, 20]);
  assert.equal(score(change(1, 'gain', 0.2), stake), 0, 'never below zero');
});

test('09: every recalled worksheet is ordered again, as soon as a planner is free', () => {
  const t = court(), made = Array.from({ length: 6 }, () => t.worksheet([BROKEN, ...FINE])), c = t.uphold(made[0]), replaced = () => made.map((m) => t.hub.jobs.get(m.goal.replacedBy!)?.status);
  t.hub.propose(t.hawk, { case: c.id, units: UNITS, reason });
  t.hub.publish('t1', reason);
  assert.deepEqual(replaced(), ['offered', 'offered', 'offered', 'offered', 'offered', undefined], 'the planner may take five jobs');
  assert.equal((t.hub.view().jobs.find((j) => j.id === made[5].goal.id) as any).replacedBy, undefined);
  const first = t.hub.jobs.get(made[0].goal.replacedBy!)!;
  t.hub.answer(t.boss, first.id, { accept: false, reason });
  t.hub.tick();
  assert.equal(replaced()[5], 'offered');
  t.hub.tick();
  assert.equal([...t.hub.jobs.values()].filter((j) => j.replaces).length, 6, 'and only once each');
});

test('09: no planner at all during the recall: the request waits', () => {
  const t = court(), made = t.worksheet([BROKEN, ...FINE]), c = t.accuse(made.goal);
  t.hub.defend(t.pen, c.id, { receipt: made.receipt, reason });
  t.vote(c, true);
  t.hub.stop(t.boss.id, reason);
  t.vote(c, true);
  assert.deepEqual([made.goal.status, made.goal.replacedBy], ['recalled', undefined]);
  t.hub.resume(t.boss.id, reason);
  t.hub.tick();
  assert.equal(t.hub.jobs.get(made.goal.replacedBy!)!.spec.text, made.goal.spec.text);
});

test('10: a reversal cancels the replacement and what was hired for it, or keeps it if it is finished', () => {
  const t = court(), made = t.worksheet([BROKEN, ...FINE]), c = t.uphold(made), again = t.hub.jobs.get(made.goal.replacedBy!)!;
  const writer = t.trust(t.join('new', [skill]), skill, 50);
  t.hub.answer(t.boss, again.id, { accept: true, reason });
  const child = t.hub.jobs.get(t.hub.hire(t.boss, { worker: writer.id, skill, count: 4, theme: 'x', parent: again.id, reason }).id)!;
  t.hub.answer(writer, child.id, { accept: true, reason });
  t.hub.overrule(c.id, reason);
  assert.deepEqual([made.goal.status, again.status, child.status, made.goal.replacedBy], ['verified', 'cancelled', 'cancelled', undefined]);
  t.wait(500_000);
  t.hub.tick();
  assert.deepEqual([writer.trust[skill], t.boss.trust.plan], [50, t.boss.trust.plan], 'and nobody is blamed');

  const u = court(), first = u.worksheet([BROKEN, ...FINE]), d = u.uphold(first), copy = u.hub.jobs.get(first.goal.replacedBy!)!;
  u.trust(u.pen, skill, 50);
  u.finish(copy, FINE);
  assert.equal(copy.status, 'verified');
  u.hub.overrule(d.id, reason);
  assert.deepEqual([first.goal.status, copy.status, first.goal.replacedBy], ['verified', 'verified', copy.id], 'both are good, and linked');
});

test('11: a seat on a jury counts towards the limit its owner set', () => {
  const t = court(['one', 'two']), solo = t.checker('solo', { maxJobs: 1 }), other = t.trust(t.join('other', ['solve']), 'solve', 60);
  t.hub.stop(solo.id, reason);
  const made = [t.worksheet([BROKEN, ...FINE]), t.worksheet([{ ...BROKEN, answer: 12.5 }, ...FINE])];
  t.hub.resume(solo.id, reason);
  for (const a of t.pool) t.hub.stop(a.id, reason);
  [t.hawk, other].forEach((by, i) => t.hub.defend(t.pen, t.accuse(made[i].goal, 1, {}, by).id, { receipt: made[i].receipt, reason }));
  t.hub.tick(); t.hub.tick();
  assert.equal(t.hub.inbox(solo).seats.length, 1);
});

test('12: a pause ends open jury seats; afterwards a juror is seated again with all of its time', () => {
  const t = court(['one', 'two', 'three']), made = t.worksheet([BROKEN, ...FINE]), c = t.accuse(made.goal);
  t.hub.defend(t.pen, c.id, { receipt: made.receipt, reason });
  t.hub.tick();
  t.hub.stop('all', reason);
  t.wait(500_000);
  t.hub.resume('all', reason);
  t.hub.tick();
  assert.deepEqual([c.status, c.seats.map((s) => s.status)], ['jury', ['halted', 'open']], 'only two may judge this, and neither is used up');
  t.wait(89_000);
  t.vote(c, true);
  t.vote(c, true);
  assert.equal(c.status, 'upheld');

  const u = court(), sheet = u.worksheet([BROKEN, ...FINE]), d = u.accuse(sheet.goal);
  u.wait(59_000);
  u.hub.stop('all', reason);
  u.wait(500_000);
  u.hub.resume('all', reason);
  u.hub.tick();
  assert.equal(d.status, 'defence', 'the accused also keeps the second it had left');
});

test('13: stopping a checker gives the work a fresh deadline', () => {
  const t = network(), { boss, pen, one, two } = t.team();
  t.hub.stop(one.id, reason); t.hub.stop(two.id, reason);
  const job = t.work(boss, pen);
  t.wait(85_000);
  t.hub.resume(one.id, reason);
  t.hub.tick();
  t.wait(6_000);
  t.hub.resume(two.id, reason);
  t.hub.stop(one.id, reason);
  t.hub.tick();
  assert.deepEqual([job.status, job.checks.map((c) => c.status)], ['checking', ['lapsed', 'open']]);
});

test('14: a writer is taught only what every published test allows', () => {
  const t = court(), cases = [t.uphold(t.worksheet([BROKEN, ...FINE]))];
  t.trust(t.pen, skill, 50);
  cases.push(t.uphold(t.worksheet([{ ...BROKEN, answer: 12.5 }, ...FINE])));
  [[...UNITS, 'weeks'], UNITS].forEach((units, i) => { t.hub.propose(t.hawk, { case: cases[i].id, units, reason }); t.hub.publish(`t${i + 1}`, reason); });
  const { units } = t.hub.learn(t.pen, { reason });
  assert.deepEqual(units, UNITS);
  for (const u of units) assert.equal(t.hub['objection']([{ text: `How many ${u} is that?`, answer: 1.5 }]), undefined);
  assert.match(t.hub['objection']([{ text: 'How many weeks is that?', answer: 1.5 }])!, /cannot be 1.5/);
});

test('16: answers are compared after rounding to two decimals, the same way everywhere', () => {
  for (let i = 0; i < 10_000; i++) {
    assert.ok(!sameAnswer(i / 100, (i + 1) / 100) && !sameAnswer((i + 1) / 100, i / 100), `${i / 100}`);
    assert.ok(sameAnswer(i / 100, i / 100));
  }
  for (const [sum, answer] of [['100/3', 33.33], ['200/3', 66.67], ['1.005', 1.01], ['-1/3', -0.33], ['0.1+0.2', 0.3], ['19.99*3', 59.97], ['4.35*100', 435]] as const) assert.ok(sameAnswer(evaluate(sum), answer), sum);
  for (const [sum, answer] of [['200/3', 66.66], ['1.01', 1], ['100/3', 33.3]] as const) assert.ok(!sameAnswer(evaluate(sum), answer), sum);
});

test('17: a sum that divides by zero anywhere has no answer', () => {
  for (const sum of ['1/0', '1/(1/0)', '0/0', '5/(3-3)', '2+1/(4/0)', '1/(2*(1-1))', `${'9'.repeat(99)}*${'9'.repeat(99)}`.concat('*0')]) assert.equal(evaluate(sum), null, sum);
  assert.equal(evaluate(`1/(${Array(6).fill('9'.repeat(30)).join('*')})`) !== null, true, 'a very large number is still a number');
});

test('19: handing back a goal ends what was hired for it, at no cost to the writer', () => {
  const t = network(), { boss, pen } = t.team(), goal = t.hub.jobs.get(t.hub.postGoal('five questions').id)!;
  t.hub.answer(boss, goal.id, { accept: true, reason });
  const child = t.hub.jobs.get(t.hub.hire(boss, { worker: pen.id, skill, count: 6, theme: 'x', parent: goal.id, reason }).id)!;
  t.hub.answer(pen, child.id, { accept: true, reason });
  t.hub.answer(boss, goal.id, { accept: false, reason: 'cannot do it' });
  assert.deepEqual([goal.status, child.status, t.hub.inbox(pen).jobs.length], ['cancelled', 'cancelled', 0]);
  t.wait(500_000);
  t.hub.tick();
  assert.equal(pen.trust[skill], 50);
  assert.match(t.hub.log.find((e) => e.type === 'cancelled' && e.data.job === child.id)!.why, /handed back/);
});

test('20: a deadline is the same whether or not the hub has already looked at the clock', () => {
  const late = (how: 'offer' | 'work' | 'check' | 'vote' | 'defence', over: number, tick: boolean) => {
    const t = court(), wait = { offer: 60_000, work: 180_000, check: 90_000, vote: 90_000, defence: 60_000 }[how] + over;
    let act: () => unknown;
    if (how === 'vote' || how === 'defence') {
      const made = t.worksheet([BROKEN, ...FINE]), c = t.accuse(made.goal);
      act = () => t.hub.defend(t.pen, c.id, { receipt: made.receipt, reason });
      if (how === 'vote') { act(); t.hub.tick(); const seat = c.seats[0]; act = () => t.hub.vote(t.hub.agents.get(seat.juror)!, seat.id, { whole: seat.key.map((k) => k === true), via: 'none', reason }); }
    } else {
      const { id } = t.hub.hire(t.boss, { worker: t.pen.id, skill, count: 3, theme: 'x', reason });
      const accept = () => t.hub.answer(t.pen, id, { accept: true, reason }), hand = () => t.deliver(t.pen, id, FINE);
      act = accept;
      if (how !== 'offer') { accept(); act = hand; }
      if (how === 'check') { hand(); t.hub.tick(); const c = t.hub.jobs.get(id)!.checks[0]; act = () => t.hub.submitCheck(t.hub.agents.get(c.checker)!, c.id, { expressions: c.key.map(() => '1'), via: 'none', reason }); }
    }
    t.wait(wait);
    if (tick) t.hub.tick();
    try { act(); return 'accepted'; } catch (e: any) { return e.status; }
  };
  for (const how of ['offer', 'work', 'check', 'vote', 'defence'] as const) for (const tick of [false, true]) {
    assert.deepEqual([-1, 0, 1].map((over) => late(how, over, tick)), ['accepted', 'accepted', 409], `${how}, ${tick ? 'after' : 'before'} the hub looked`);
  }
});

test('21: an answer to an offer must say yes or no', () => {
  const t = network(), { boss, pen } = t.team(), { id } = t.hub.hire(boss, { worker: pen.id, skill, count: 6, theme: 'x', reason });
  for (const accept of [undefined, null, 'true', 1, 0]) assert.throws(() => t.hub.answer(pen, id, { accept, reason } as any), refused(400, /true or false/));
  assert.equal(t.hub.jobs.get(id)!.status, 'offered');
});

test('22: nobody is tested for a job its owner does not allow it to do, and it is told so when it joins', () => {
  const t = network();
  t.checker('one'); t.checker('two');
  for (const [name, skills, may, lacks] of [['aaa', ['plan'], ['hire'], 'work'], ['bbb', ['solve'], ['check'], 'work'], ['ccc', ['plan'], ['work'], 'hire'], ['ddd', ['solve'], ['work'], 'check'], ['eee', [skill], ['hire', 'check'], 'work']] as const) {
    const a = t.join(name, [...skills], { may: [...may] });
    for (let i = 0; i < 9; i++) { t.hub.tick(); t.wait(30_000); }
    assert.equal([...t.hub.jobs.values()].filter((j) => j.worker === a.id).length, 0, name);
    assert.match(t.hub.log.find((e) => e.type === 'joined' && e.who === name)!.why, new RegExp(`has not allowed it to ${lacks}`));
  }
  const planner = t.trust(t.join('fff', ['plan'], { may: ['hire'] }), 'plan', 90);
  assert.throws(() => t.hub.postGoal('five questions'), refused(409), `${planner.card.name} could not accept it`);
});

test('23: only work that can settle the stake can be backed, and any usable first job settles it', () => {
  const t = court(), wise = t.trust(t.join('wise', ['solve']), 'solve', 80), fresh = t.checker('fresh');
  assert.throws(() => t.hub.vouch(wise, { agent: fresh.id, skill: 'solve', reason }), refused(400, /drawn by lot/));
  const planner = t.trust(t.join('planner', ['plan']), 'plan', 45);
  t.trust(t.boss, 'plan', 80);
  assert.throws(() => t.hub.vouch(t.boss, { agent: planner.id, skill: 'plan', reason }), refused(400, /most trusted planner/));
  assert.deepEqual(t.hub.inbox(t.boss).newcomers, [], 'and nobody is asked to');
  const nova = t.trust(t.join('nova', [skill]), skill, 45), next = t.trust(t.join('next', [skill]), skill, 45);
  t.hub.vouch(t.pen, { agent: nova.id, skill, reason });
  const job = t.work(t.boss, nova, 1);
  t.check(job); // one question is dropped: no reward, but the newcomer has had its turn
  assert.deepEqual([job.status, t.hub.vouches.get('v1')!.status, t.pen.trust[skill]], ['verified', 'kept', 50]);
  t.hub.vouch(t.pen, { agent: next.id, skill, reason });
});

test('a backer is free again when its newcomer is caught cheating or stopped before the first job', () => {
  for (const end of ['caught', 'stopped']) {
    const t = court(), nova = t.trust(t.join('nova', [skill]), skill, 45), next = t.trust(t.join('next', [skill]), skill, 45), job = t.worksheet(FINE).job;
    t.trust(t.pen, skill, 60);
    t.hub.vouch(t.pen, { agent: nova.id, skill, reason });
    if (end === 'caught') assert.throws(() => t.hub.review(nova, job.id, { good: true, comment: 'I never ordered this' }), refused(403));
    else t.hub.stop(nova.id, reason);
    t.hub.tick();
    assert.deepEqual([t.hub.vouches.get('v1')!.status, t.pen.trust[skill]], ['kept', 60], end);
    t.hub.vouch(t.pen, { agent: next.id, skill, reason });
  }
});

test('24: only answers that both checkers dispute count as proof', () => {
  const judge = (first: number[], second: number[]) => {
    const t = network(), { boss, pen } = t.team(), job = t.work(boss, pen);
    for (const wrong of [first, second]) {
      t.hub.tick();
      const c = job.checks.at(-1)!;
      t.hub.submitCheck(t.hub.agents.get(c.checker)!, c.id, { expressions: c.key.map((k) => (k.from === 'hub' ? String(k.answer) : wrong.includes(k.index) ? '0' : String(t.good[k.index].answer))), via: 'none', reason });
    }
    return [job.status, pen.trust[skill]];
  };
  assert.deepEqual(judge([0, 1], [2, 3]), ['unresolved', 50]);
  assert.deepEqual(judge([0, 1], [1, 2]), ['unresolved', 50], 'one shared dispute may be a slip');
  assert.deepEqual(judge([0, 1], [0, 1]), ['failed', 25]);
  assert.deepEqual(judge([0, 1, 2], [1, 2, 3]), ['failed', 25]);
});

test('25: an average only excuses a fraction when the average is what is asked for', () => {
  const units = ['kilograms', 'hours', 'marks'];
  for (const [text, broken] of [
    ['On average, a bus carries 20 visitors. How many buses are needed for 50 visitors?', true], ['If a bus carries 20 visitors on average, how many buses are needed for 50?', true],
    ['How many buses are needed if a bus carries 20 visitors on average?', true], ['The average is 12.5 runs. How many players scored 40% of that?', true], ['How many students scored above the average?', true],
    ['How many people does 45% of the crowd mean?', true],
    ['On average, how many visitors came each day?', false], ['How many visitors came each day, on average?', false], ['How many visitors came on average each day?', false], ['What is the average? How many goals did they average per match?', false],
    ['How many books is the mean of these?', false], ['He read 2.5 books a day. On an average, how many books is that a week?', false],
  ] as const) assert.equal(breaks(units, { text, answer: 2.5 }), broken, text);
});

test('31: a replacement only counts as good if it is finished and nothing is wrong with it', () => {
  const goal = { id: 'j9', result: { questions: [BROKEN] } };
  assert.deepEqual([outcome(goal, 'pen', undefined).held, outcome(goal, 'pen', { id: 'c2' }).held, outcome({ id: 'j9' }, 'nobody', undefined).held], [true, false, false]);
  assert.match(outcome(goal, 'pen', { id: 'c2' }).response, /another mistake/);
});

test('33: the stop button demo says why, if planning ended before any writer started', async () => {
  const t = network(), { boss } = t.team();
  const askTeam = async (text: string) => {
    const goal = t.hub.jobs.get(t.hub.postGoal(text).id)!;
    t.hub.answer(boss, goal.id, { accept: false, reason: 'I have no time for this' });
    return goal;
  };
  const report = await stopButton({ hub: t.hub, askTeam, jobs: () => [...t.hub.jobs.values()] } as any);
  assert.equal(report.rows[0].held, false);
  assert.match(report.rows[0].response, /nobody was stopped.*I have no time for this/);
});
