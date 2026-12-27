import { issueIdentity, type Identity } from '../src/client.ts';
import { idOf, newKeys } from '../src/crypto.ts';
import type { Agent, Card, Job, Skill } from '../src/hub.ts';
import type { Question } from '../src/maths.ts';
import { RecallHub } from '../src/recall.ts';
import { STEP } from '../src/trust.ts';

/** A hub with a clock the test controls, and agents driven by direct calls instead of a model. */
export function network(file?: string) {
  let time = 1_000_000;
  const hub = new RecallHub({ seed: 'test', file, now: () => time });
  const reason = 'test';
  const join = (name: string, skills: Skill[], over: Partial<Card> & { ownerKeys?: ReturnType<typeof newKeys> } = {}): Agent => {
    const { ownerKeys = newKeys(), owner = `owner of ${name}`, ...rest } = over;
    const me: Identity = issueIdentity({ name: owner, keys: ownerKeys }, { name, skills, may: ['work', 'check', 'hire'], maxJobs: 5, model: 'none', ...rest });
    hub.register(me.card, me.ownerSignature, idOf(me.keys.key));
    return hub.agents.get(idOf(me.keys.key))!;
  };
  const trust = (a: Agent, skill: Skill, score: number) => {
    const now = hub.trustOf(a, skill);
    hub['setTrust'](a, skill, score < now ? { op: 'lose', by: now - score } : { op: 'gain', by: (score - now) / (STEP * (100 - now)) }, 'given by the test');
    return a;
  };
  const checker = (name: string, over: Parameters<typeof join>[2] = {}) => {
    const a = trust(join(name, ['solve'], over), 'solve', 50);
    hub.approveChecker(a.id, reason);
    return a;
  };
  const good = Array.from({ length: 6 }, (_, i) => ({ text: `What is ${i + 1} plus 10?`, answer: i + 11 }));
  /** Hires, accepts and delivers. `wrong` is how many of the answers are false. */
  const work = (hirer: Agent, worker: Agent, wrong = 0) => {
    const { id } = hub.hire(hirer, { worker: worker.id, skill: 'write:percentages', count: good.length, theme: 'x', reason });
    hub.answer(worker, id, { accept: true, reason });
    hub.deliver(worker, id, { work: { questions: good.map((q, i) => (i < wrong ? { ...q, answer: q.answer + 5 } : q)) }, via: 'none', reason });
    return hub.jobs.get(id)!;
  };
  /** Files the current check. An honest checker is right everywhere; the others fail in one chosen way. */
  const check = (job: ReturnType<typeof work>, how: 'honest' | 'misses hidden' | 'denies all' = 'honest') => {
    hub.tick();
    const c = job.checks.at(-1)!;
    const expressions = c.key.map((k) => {
      if (k.from === 'hub') return how === 'misses hidden' ? '0' : String(k.answer);
      return how === 'denies all' ? '0' : String(good[k.index].answer);
    });
    hub.submitCheck(hub.agents.get(c.checker)!, c.id, { expressions, via: 'none', reason });
    return c;
  };
  const team = () => ({
    boss: trust(join('boss', ['plan']), 'plan', 50),
    pen: trust(join('pen', ['write:percentages']), 'write:percentages', 50),
    one: checker('one'),
    two: checker('two'),
  });
  return { hub, join, trust, checker, work, check, team, good, wait: (ms: number) => { time += ms; } };
}

const reason = 'test', skill = 'write:percentages' as const;
export const FINE: Question[] = [{ text: 'How many kilograms of rice are left?', answer: 2.5 }, { text: 'What is the price in rupees?', answer: 19.75 }, { text: 'How many bats were sold?', answer: 40 }];
export const UNITS = ['kilograms', 'grams', 'litres', 'kilometres', 'metres', 'hours', 'minutes', 'rupees', 'percent', 'marks', 'units', 'times'];
export const BROKEN: Question = { text: 'How many visitors came on Sunday?', answer: 663.12 };

/** boss plans, pen writes, everybody named in `judges` is an approved checker. */
export function court(judges = ['one', 'two', 'three', 'four'], file?: string) {
  const net = network(file), { hub, join, trust, checker } = net;
  const boss = trust(join('boss', ['plan']), 'plan', 60), pen = trust(join('pen', [skill]), skill, 50), hawk = trust(join('hawk', ['solve']), 'solve', 60);
  const pool = judges.map((n) => checker(n));
  const deliver = (worker: Agent, id: string, questions: Question[]) => hub.deliver(worker, id, { work: { questions }, via: 'none', reason });
  /** A whole worksheet: goal, hire, blind check, review, delivery. */
  const worksheet = (questions: Question[], writer = pen) => {
    const goal = hub.jobs.get(hub.postGoal('a worksheet').id)!;
    return { goal, ...finish(goal, questions, writer) };
  };
  const finish = (goal: Job, questions: Question[], writer = pen) => {
    hub.answer(boss, goal.id, { accept: true, reason });
    const work = [...questions, { text: 'Spare question?', answer: 1 }];
    const { id } = hub.hire(boss, { worker: writer.id, skill, count: work.length, theme: 'x', parent: goal.id, reason });
    hub.answer(writer, id, { accept: true, reason });
    const { receipt } = deliver(writer, id, work) as { receipt: { n: number; hash: string } };
    const job = hub.jobs.get(id)!;
    pass(job);
    hub.review(boss, id, { good: true, comment: reason });
    hub.deliver(boss, goal.id, { work: { children: [id], title: 'A worksheet' }, via: 'none', reason });
    hub.review('human', goal.id, { good: true, comment: reason });
    return { job, receipt };
  };
  const pass = (job: Job) => {
    hub.tick();
    const c = job.checks.at(-1)!;
    hub.submitCheck(hub.agents.get(c.checker)!, c.id, { expressions: c.key.map((k) => String(k.from === 'hub' ? k.answer : job.work![k.index].answer)), via: 'none', reason });
  };
  const accuse = (goal: Job, question = 1, change: Partial<Question> = {}, by = hawk) => hub.cases.get(hub.accuse(by, { goal: goal.id, question, quote: { ...goal.result!.questions![question - 1], ...change }, reason }).id)!;
  /** Seats the next juror, who gets every known question right, or one wrong if not `sound`. */
  const vote = (c: ReturnType<typeof accuse>, mustBeWhole: boolean, sound = true) => {
    hub.tick();
    const seat = c.seats.at(-1)!, said = seat.key.map((k) => (k === 'case' ? mustBeWhole : k));
    if (!sound) said[seat.key.findIndex((k) => k !== 'case')] = !said[seat.key.findIndex((k) => k !== 'case')];
    hub.vote(hub.agents.get(seat.juror)!, seat.id, { whole: said, via: 'none', reason });
    return seat;
  };
  const uphold = (made: ReturnType<typeof worksheet>, question = 1) => {
    const c = accuse(made.goal, question);
    hub.defend(hub.agents.get(made.job.worker)!, c.id, { receipt: made.receipt, reason });
    vote(c, true);
    vote(c, true);
    return c;
  };
  return { ...net, boss, pen, hawk, pool, deliver, worksheet, accuse, vote, uphold, pass, finish };
}
export const scores = (hub: RecallHub) => Object.fromEntries([...hub.agents.values()].map((a) => [a.card.name, Object.fromEntries(Object.entries(a.trust).map(([s, v]) => [s, Number(v!.toFixed(6))]))]));
