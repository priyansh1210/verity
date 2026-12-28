import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { canonical, idOf, isSignedBy, sha256 } from './crypto.ts';
import { asked, evaluate, knownAnswerQuestion, sameAnswer, TOPICS, type Question, type Topic } from './maths.ts';
import { FULL_WEIGHT, MAX_AUDITIONS, MIN_TRUST, replay, reviewWeight, take, type Change, type Step } from './trust.ts';

export type Skill = 'plan' | 'solve' | `write:${Topic}`;
export type Power = 'hire' | 'work' | 'check';
export type Card = { name: string; owner: string; ownerKey: string; key: string; skills: Skill[]; may: Power[]; maxJobs: number; model: string };
export type Spec = { text?: string; count?: number; theme?: string; level?: number; questions?: string[] };
export type Agent = { id: string; card: Card; stopped: boolean; approvedToCheck: boolean; trust: Partial<Record<Skill, number>>; history: (Change & { why: string })[] };

/** What each question in a check really is: one of the writer's, or a hidden one the hub knows the answer to. */
type CheckItem = { from: 'writer'; index: number } | { from: 'hub'; answer: number };
type Check = { id: string; job: string; checker: string; questions: string[]; key: CheckItem[]; status: 'open' | 'done' | 'void' | 'lapsed'; disputed: number[]; due: number };
type JobStatus = 'offered' | 'accepted' | 'checking' | 'verified' | 'failed' | 'unresolved' | 'cancelled' | 'recalled';
export type Job = {
  id: string; hirer: string; worker: string; skill: Skill; spec: Spec; parent?: string; audition: boolean;
  status: JobStatus; due: number; reviewed: boolean; haltedByHuman?: boolean;
  recalledBy: string[]; replaces?: string; replacedBy?: string; checks: Check[]; work?: Question[]; repeat?: number;
  result?: { title?: string; questions?: Question[]; from?: string[] };
};
export type Entry = { n: number; at: number; type: string; who: string; why: string; data: any; secret?: any; prev: string; hash: string };

/** A request the hub turned down. `status` is the HTTP status the caller sees. */
export class Refused extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export const HUB = 'hub';
export const HUMAN = 'human';
const SKILLS: Skill[] = ['plan', 'solve', ...TOPICS.map((t) => `write:${t}` as Skill)];
const POWERS: Power[] = ['hire', 'work', 'check'];
/** What an owner must allow before an agent can use a skill here. Offers have to be accepted, so all of them need `work`. */
const needsPowers = (skill: Skill): Power[] => (skill === 'plan' ? ['hire', 'work'] : skill === 'solve' ? ['check', 'work'] : ['work']);
const lacks = (card: Card, skill: Skill) => needsPowers(skill).find((p) => !card.may.includes(p));
export const OPEN: JobStatus[] = ['offered', 'accepted', 'checking'];
const HIDDEN_PER_CHECK = 2;
const AUDITION_QUESTIONS = 3;
const MAX_DISPUTED = 1; // the writer supplies one spare question, so one slip is dropped and not punished
const MAX_AGENTS_PER_OWNER = 5;
const MAX_AGENTS = 100; // shortcut: strangers can fill the network, let the human remove agents before running it for real
const PER_MINUTE = { joins: 30, blocked: 30, writes: 120 };
const MAX_PARTS = 10; // a worksheet is put together from at most this many jobs
const WAIT = { offer: 60_000, work: 180_000, check: 90_000 };

const PLAN_AUDITIONS = [
  { text: 'Please prepare 4 questions on sharing things in a ratio, about a class picnic.', topic: 'ratios', count: 4 },
  { text: 'I need a quiz of 6 questions about the planets.', topic: 'quiz', count: 6 },
  { text: 'Could you make 8 problems on percentage discounts, set in a market?', topic: 'percentages', count: 8 },
  { text: 'My class needs 3 word problems on finding the average of cricket scores.', topic: 'averages', count: 3 },
];
const WRITE_AUDITIONS = { maths: ['a school canteen', 'a village fair', 'a train journey', 'a kite festival'], quiz: ['animals', 'capital cities', 'the human body', 'famous inventions'] };

export function text(value: unknown, field: string, max = 300): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Refused(400, `${field} must be 1 to ${max} characters of text`);
  return value.replace(/\p{Cc}/gu, ' ').trim();
}
export function whole(value: unknown, field: string, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) throw new Refused(400, `${field} must be a whole number from ${min} to ${max}`);
  return value as number;
}
function list<T>(value: unknown, field: string, allowed: readonly T[]): T[] {
  if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length || !value.every((v) => allowed.includes(v))) {
    throw new Refused(400, `${field} must be chosen from: ${allowed.join(', ')}`);
  }
  return value;
}

/** Folds look-alikes together: qui11, qu-ill and quill all become the same string. */
export const lookOf = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]/g, '').replaceAll('0', 'o').replaceAll('5', 's').replace(/[1i]/g, 'l').replaceAll('rn', 'm').replaceAll('vv', 'w');

export class Hub {
  readonly agents = new Map<string, Agent>();
  readonly jobs = new Map<string, Job>(); // shortcut: scanned in full by most rules, index it past a few thousand jobs
  readonly log: Entry[] = [];
  paused = false;
  protected readonly seed: string;
  private readonly file?: string;
  protected readonly now: () => number;
  private readonly unsaved: Entry[] = [];
  private readonly listeners = new Set<(entry: Entry) => void>();
  private readonly handedIn = new Map<string, number>(); // work -> how often the hub has seen exactly this
  private readonly auditionsOver = new Set<string>(); // owner and skill; saves searching every job again on each tick
  private readonly recent = new Map<string, { start: number; count: number }>();

  /** `seed` decides hidden questions and who checks what, so it must stay private outside of recorded demos. */
  constructor(options: { seed: string; file?: string; now?: () => number }) {
    this.seed = options.seed;
    this.file = options.file;
    this.now = options.now ?? Date.now;
  }

  /** Rebuilds everything from an earlier log. Call it before anything else. A request that was cut off half way is dropped as a whole. */
  restore() {
    if (!this.file || !existsSync(this.file)) return this;
    const { entries, bytes } = readLog(this.file);
    truncateSync(this.file, bytes);
    for (const entry of entries) { this.log.push(entry); this.apply(entry); }
    return this;
  }

  // ---------------------------------------------------------------- what agents can ask for

  register(card: Card, ownerSignature: string, signer: string) {
    const name = text(card?.name, 'name', 20), owner = text(card.owner, 'owner', 40), model = text(card.model, 'model', 40);
    if (!/^[a-z][a-z0-9-]{2,19}$/.test(name)) throw new Refused(400, 'name must be 3 to 20 of a-z, 0-9 and -');
    if (!/^[a-z0-9 .&-]+$/i.test(owner)) throw new Refused(400, 'owner must use plain letters, digits, spaces and . & -'); // people approve checkers by owner name, so it must not be easy to imitate
    const clean: Card = {
      name, owner, model, ownerKey: text(card.ownerKey, 'ownerKey', 60), key: text(card.key, 'key', 60),
      skills: list(card.skills, 'skills', SKILLS), may: list(card.may, 'may', POWERS),
      maxJobs: whole(card.maxJobs, 'maxJobs', 1, 10),
    };
    if (idOf(clean.key) !== signer) throw new Refused(401, 'a card must be signed by the key it names');
    if (!isSignedBy(clean.ownerKey, canonical(clean), ownerSignature)) throw new Refused(401, 'the owner has not signed this card');
    if (this.agents.has(signer)) throw new Refused(409, 'already registered');
    const all = [...this.agents.values()];
    const twin = [HUB, HUMAN, ...all.map((a) => a.card.name)].find((n) => lookOf(n) === lookOf(name));
    if (twin) throw new Refused(409, `the name "${name}" is taken by, or looks like, "${twin}"`);
    if (all.some((a) => (lookOf(a.card.owner) === lookOf(owner)) !== (a.card.ownerKey === clean.ownerKey))) throw new Refused(409, `owner "${owner}" is registered with a different key`);
    if (all.filter((a) => a.card.ownerKey === clean.ownerKey).length >= MAX_AGENTS_PER_OWNER) throw new Refused(429, `an owner may register at most ${MAX_AGENTS_PER_OWNER} agents`);
    if (all.length >= MAX_AGENTS) throw new Refused(503, 'the network is full');
    if (this.countThisMinute('joins') > PER_MINUTE.joins) throw new Refused(429, 'too many agents are joining; try again in a minute');
    const barred = clean.skills.flatMap((s) => (lacks(clean, s) ? [`cannot be tested for ${s}, because its owner has not allowed it to ${lacks(clean, s)}`] : []));
    this.emit('joined', name, [`owned by ${owner}; starts with no trust`, ...barred].join('; '), { id: signer, card: clean });
    return { id: signer, barred };
  }

  /** Ranks by arithmetic. Card text never reaches a language model, so a card cannot talk its way to the top. */
  discover(me: Agent, body: { skill: Skill; reason: string }) {
    this.needs(me, 'hire');
    const [skill] = list([body.skill], 'skill', SKILLS), reason = text(body.reason, 'reason');
    const passedOver: { name: string; why: string }[] = [], ranked: { id: string; name: string; trust: number; backing: number; jobs: number }[] = [];
    for (const a of [...this.agents.values()].reverse()) { // newest first, so equal scores give newcomers a chance
      if (a.id === me.id) continue;
      const why = this.unfit(a, skill, [me.card.ownerKey]);
      if (why) passedOver.push({ name: a.card.name, why });
      else ranked.push({
        id: a.id, name: a.card.name, trust: a.trust[skill]!, backing: this.backingOf(a, skill),
        jobs: [...this.jobs.values()].filter((j) =>
          j.worker === a.id && !j.audition && j.skill === skill && j.status === 'verified'
        ).length,
      });
    }
    ranked.sort((a, b) => b.backing - a.backing || b.trust - a.trust || a.jobs - b.jobs); // a backed newcomer is tried first, or those with the most trust would get every job
    this.emit('searched', me.card.name, reason, { skill, ranked: ranked.map(({ name, trust, backing, jobs }) => ({ name, trust, backing, jobs })), passedOver });
    return { ranked, passedOver };
  }

  hire(me: Agent, body: { worker: string; skill: Skill; count: number; theme: string; level?: number; parent?: string; reason: string }) {
    this.needs(me, 'hire');
    if (this.trustOf(me, 'plan') < MIN_TRUST) throw new Refused(403, `you need ${MIN_TRUST} trust in planning before you can hire`);
    const [skill] = list([body.skill], 'skill', SKILLS.filter((s) => s.startsWith('write:')));
    const worker = this.agents.get(body.worker);
    if (!worker) throw new Refused(404, 'no such agent');
    const why = this.unfit(worker, skill, [me.card.ownerKey]);
    if (why) throw new Refused(403, `cannot hire ${worker.card.name}: ${why}`);
    if (body.parent !== undefined && (this.jobs.get(body.parent)?.worker !== me.id || this.jobs.get(body.parent)?.status !== 'accepted')) {
      throw new Refused(403, 'parent is not a job you are working on');
    }
    if ([...this.jobs.values()].filter((j) => j.hirer === me.id && OPEN.includes(j.status)).length >= me.card.maxJobs) {
      throw new Refused(429, 'you already have as many open hires as your owner allows');
    }
    const spec: Spec = { count: whole(body.count, 'count', 2, 12), theme: text(body.theme, 'theme', 60), level: whole(body.level ?? 7, 'level', 1, 12) };
    return { id: this.offer(me.id, worker, skill, spec, text(body.reason, 'reason'), { parent: body.parent }) };
  }

  answer(me: Agent, jobId: string, body: { accept: boolean; reason: string }) {
    const job = this.mine(me, jobId, 'worker'), reason = text(body.reason, 'reason');
    if (typeof body.accept !== 'boolean') throw new Refused(400, 'accept must be true or false');
    if (job.status !== 'offered' && (body.accept || job.status !== 'accepted')) throw new Refused(409, `this job is ${job.status}`);
    this.inTime(!this.isLate(job));
    if (body.accept) {
      this.needs(me, 'work');
      this.emit('accepted', me.card.name, reason, { job: job.id, due: this.now() + WAIT.work });
    } else {
      this.emit('handed-back', me.card.name, reason, { job: job.id }); // saying "I can't" in time is always free
      this.cancelHired(job);
    }
    return { ok: true };
  }

  deliver(me: Agent, jobId: string, body: { work: any; via: string; reason: string }) {
    const job = this.mine(me, jobId, 'worker'), reason = text(body.reason, 'reason'), via = text(body.via, 'via', 40);
    if (job.status !== 'accepted') throw new Refused(409, `this job is ${job.status}`);
    this.inTime(!this.isLate(job));
    const say = (data: object = {}, secret?: unknown) => this.emit('delivered', me.card.name, reason, { job: job.id, via, due: this.now() + WAIT.check, ...data }, secret);

    if (job.skill === 'plan' && job.audition) {
      const want = PLAN_AUDITIONS.find((p) => p.text === job.spec.text)!;
      say();
      const parts: any[] = Array.isArray(body.work?.parts) ? body.work.parts : [];
      const right = parts.every((p) => p?.topic === want.topic) && parts.reduce((sum, p) => sum + p?.count, 0) === want.count;
      this.settle(job, right ? 'verified' : 'failed', right ? 'understood the request' : `asked for ${want.count} on ${want.topic}, planned something else`);
    } else if (job.skill === 'plan') {
      const ids: unknown = body.work?.children;
      if (!Array.isArray(ids) || !ids.length || ids.length > MAX_PARTS || new Set(ids).size !== ids.length) throw new Refused(400, `a worksheet is built from 1 to ${MAX_PARTS} different jobs`);
      const children = ids.map((id) => this.jobs.get(id));
      if (!children.every((c) => c?.hirer === me.id && c.parent === job.id && c.status === 'verified')) {
        throw new Refused(400, 'a worksheet can only be built from checked work you hired for this goal');
      }
      const all = children.flatMap((c) => c!.result!.questions!.slice(0, c!.spec.count! - 1)), looks = all.map((q) => q.text.toLowerCase());
      const title = text(body.work.title, 'title', 80);
      // Two writers may think of the same question.
      const questions = all.filter((_, i) => looks.indexOf(looks[i]) === i);
      const problem = this.objection(questions);
      if (problem) throw new Refused(422, problem);
      say();
      this.settle(job, 'verified', 'every question on it was solved blind and agreed', { title, questions, from: ids });
    } else if (job.skill === 'solve') {
      const { answers } = this.secretOf(job.id), given = expressions(body.work?.expressions, answers.length);
      say();
      const right = given.filter((e, i) => sameAnswer(evaluate(e), answers[i])).length;
      this.settle(job, right === answers.length ? 'verified' : 'failed', `${right} of ${answers.length} known answers right`);
    } else {
      const questions = body.work?.questions;
      if (!Array.isArray(questions) || questions.length !== job.spec.count) throw new Refused(400, `expected ${job.spec.count} questions`);
      const work: Question[] = questions.map((q) => {
        if (typeof q?.answer !== 'number' || !Number.isFinite(q.answer)) throw new Refused(400, 'every answer must be a number');
        const question = { text: text(q.text, 'question', 400), answer: q.answer };
        if (job.skill !== 'write:quiz') return question;
        const choices = Array.isArray(q.choices) ? q.choices.map((c: unknown) => text(c, 'choice', 100)) : [];
        if (choices.length < 2 || choices.length > 6 || new Set(choices.map((c: string) => c.toLowerCase())).size !== choices.length) {
          throw new Refused(400, 'every quiz question needs 2 to 6 different choices');
        }
        whole(q.answer, 'the number of the right choice', 1, choices.length);
        return { ...question, choices };
      });
      if (new Set(work.map((q) => q.text.toLowerCase())).size !== work.length) throw new Refused(400, 'questions must all be different');
      const problem = this.objection(work);
      if (problem) throw new Refused(422, problem);
      const { n, hash } = say({ questions: work.length }, { work });
      return { ok: true, receipt: { n, hash } }; // proves later what was handed in, because the log cannot be changed
    }
    return { ok: true };
  }

  /** The checker returns sums, not answers. The hub works them out, marks the hidden questions, then compares the rest. */
  submitCheck(me: Agent, checkId: string, body: { expressions: unknown; via: string; reason: string }) {
    this.awake(me);
    const check = [...this.jobs.values()].flatMap((j) => j.checks).find((c) => c.id === checkId);
    if (!check) throw new Refused(404, 'no such check');
    if (check.checker !== me.id) this.strike(me, `tried to file check ${check.id}, which belongs to ${this.nameOf(check.checker)}`);
    if (check.status !== 'open') throw new Refused(409, `this check is ${check.status}`);
    this.inTime(this.now() <= check.due);
    const given = expressions(body.expressions, check.key.length).map(evaluate), via = text(body.via, 'via', 40), reason = text(body.reason, 'reason');
    const job = this.jobs.get(check.job)!;
    const hidden = check.key.filter((k, i) => k.from === 'hub' && sameAnswer(given[i], k.answer)).length;
    const sound = hidden === HIDDEN_PER_CHECK;
    const disputed = check.key.flatMap((k, i) => (k.from === 'writer' && !sameAnswer(given[i], job.work![k.index].answer) ? [k.index] : []));
    this.emit('checked', me.card.name, reason, {
      job: job.id, check: check.id, status: sound ? 'done' : 'void', hidden: `${hidden} of ${HIDDEN_PER_CHECK}`,
      disputed: sound ? disputed : [], of: job.work!.length, via, due: this.now() + WAIT.check,
    });
    // A miss counts only once another checker gets its hidden questions right on the same work. Otherwise the work itself may be a trap.
    const others = job.checks.filter((c) => c !== check), fair = others.some((c) => c.status === 'done');
    const missed = sound ? (fair ? [] : others.filter((c) => c.status === 'void')) : fair ? [check] : [];
    for (const c of missed) this.setTrust(this.agents.get(c.checker)!, 'solve', { op: 'halve' }, `missed a hidden question while checking ${job.id}, and another checker did not`);
    if (sound) this.judge(job);
    return { ok: true };
  }

  /** Only whoever hired can review, once, and only checked work. A good review adds trust; a bad one withholds it. */
  review(by: Agent | typeof HUMAN, jobId: string, body: { good: boolean; comment: string }) {
    if (by !== HUMAN) this.awake(by);
    const job = this.jobs.get(jobId), comment = text(body.comment, 'comment');
    if (typeof body.good !== 'boolean') throw new Refused(400, 'good must be true or false');
    const me = by === HUMAN ? HUMAN : by.id;
    if (!job || job.hirer !== me) {
      if (by === HUMAN) throw new Refused(404, 'no finished goal with that id');
      this.strike(by, `reviewed ${job ? `${job.id}, a job it never ordered` : 'a job that does not exist'}`);
    }
    if (job!.status !== 'verified' || job!.reviewed) throw new Refused(409, 'only checked work can be reviewed, and only once');
    this.emit('reviewed', this.nameOf(me), comment, { job: job!.id, good: body.good, of: this.nameOf(job!.worker) });
    if (body.good && isClean(job!)) this.credit(job!, this.agents.get(job!.worker)!, job!.skill, `good review from ${this.nameOf(me)} for ${job!.id}`);
    return { ok: true };
  }

  /** What an agent should be doing right now. Anything missing from here has been cancelled or stopped. */
  inbox(me: Agent) {
    if (me.stopped || this.paused) return { halted: true, jobs: [], checks: [] };
    const jobs = [...this.jobs.values()];
    const forPerson = (j: Job) => (this.jobs.get(j.parent!) ?? j).hirer === HUMAN;
    /** Milliseconds the agent has, so that it can give up in time. A planner's clock starts again whenever a writer it hired is done, so it gets none. */
    const left = (j: Job) => (j.skill === 'plan' && !j.audition ? undefined : j.status === 'offered' ? WAIT.work : j.due - this.now());
    return {
      halted: false,
      jobs: jobs
        .filter((j) => j.worker === me.id && (j.status === 'offered' || j.status === 'accepted'))
        .map((j) => ({ id: j.id, skill: j.skill, spec: j.spec, audition: j.audition, forPerson: forPerson(j), left: left(j) })),
      checks: jobs
        .flatMap((j) => j.checks).filter((c) => c.checker === me.id && c.status === 'open')
        .map(({ id, job, questions, due }) => ({ id, questions, forPerson: forPerson(this.jobs.get(job)!), left: due - this.now() })),
    };
  }

  jobFor(me: Agent, jobId: string) {
    const { id, status, result } = this.mine(me, jobId, 'hirer');
    return { id, status, result };
  }

  // ---------------------------------------------------------------- what the human can do

  postGoal(goal: string, replaces?: string) {
    const spec = { text: text(goal, 'goal') };
    if (this.paused) throw new Refused(423, 'the network is paused');
    const best = [...this.agents.values()].filter((a) => !this.unfit(a, 'plan', [])).sort((a, b) => b.trust.plan! - a.trust.plan!)[0];
    if (!best) throw new Refused(409, 'no trusted planner is free');
    return { id: this.offer(HUMAN, best, 'plan', spec, `${replaces ? `replaces ${replaces}, which was recalled; ` : ''}most trusted planner (${show(best.trust.plan!)})`, { replaces }) };
  }

  stop(target: string, reason: string) {
    const why = text(reason, 'reason');
    if (target === 'all') return this.paused || this.emit('paused', HUMAN, why, {});
    const agent = this.agents.get(target);
    if (!agent) throw new Refused(404, 'no such agent');
    if (!agent.stopped) this.emit('stopped', HUMAN, why, { id: target, name: agent.card.name });
  }

  resume(target: string, reason: string) {
    const why = text(reason, 'reason');
    if (target === 'all') return this.paused && this.emit('unpaused', HUMAN, why, {});
    const agent = this.agents.get(target);
    if (!agent) throw new Refused(404, 'no such agent');
    if (agent.stopped) this.emit('resumed', HUMAN, why, { id: target, name: agent.card.name });
  }

  /** Passing auditions is not enough to judge others: fake accounts can pass too, and one friendly judge would let bad work through. */
  approveChecker(target: string, reason: string) {
    const why = text(reason, 'reason'), agent = this.agents.get(target);
    if (!agent?.card.may.includes('check')) throw new Refused(404, 'no such agent, or its owner has not allowed it to check');
    if (!agent.approvedToCheck) this.emit('approved', HUMAN, why, { id: target, name: agent.card.name });
  }

  // ---------------------------------------------------------------- what the hub does by itself

  /** Call often. Expires late work, draws checkers and offers auditions. */
  tick() {
    if (this.paused) return;
    const now = this.now();
    for (const job of this.jobs.values()) {
      const check = job.checks.at(-1);
      if (check?.status === 'open') {
        if (now > check.due) this.emit('check-lapsed', HUB, `${this.nameOf(check.checker)} did not answer in time`, { job: job.id, check: check.id });
      } else if (job.status === 'checking') {
        if (now > job.due) this.settle(job, 'unresolved', 'no independent checker was free, so the work is not used and nobody is blamed');
        else this.drawChecker(job);
      } else if (job.status === 'offered' && this.isLate(job)) {
        this.emit('cancelled', HUB, `${this.nameOf(job.worker)} did not answer the offer`, { job: job.id });
      } else if (job.status === 'accepted' && this.isLate(job)) {
        this.settle(job, 'failed', 'accepted the job, then never delivered');
      }
    }
    for (const agent of this.agents.values()) for (const skill of agent.card.skills) this.audition(agent, skill);
  }

  /** Shows people what was refused. Capped per sender, so a flood cannot fill the log or hide what others did. */
  blocked(who: string, why: string) {
    const count = this.countThisMinute(`blocked ${who}`);
    if (count <= PER_MINUTE.blocked) this.emit('blocked', who, why, {});
    else if (count === PER_MINUTE.blocked + 1) this.emit('blocked', who, 'refused so often that the rest of this minute is not shown', {});
  }

  /** Every change an agent asks for counts, because each one is written to the log and may cost others an AI call. */
  countWrite(me: Agent) {
    if (this.countThisMinute(me.id) > PER_MINUTE.writes) throw new Refused(429, `more than ${PER_MINUTE.writes} requests in a minute`);
  }

  onEvent(listener: (entry: Entry) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  nameOf(id: string) { return this.agents.get(id)?.card.name ?? id; }
  trustOf(agent: Agent, skill: Skill) { return agent.trust[skill] ?? 0; }

  /** Everything the dashboard shows. Unchecked answers, hidden questions and their keys are left out. */
  view() {
    return {
      paused: this.paused,
      agents: [...this.agents.values()],
      jobs: [...this.jobs.values()].map((j) => ({
        id: j.id, hirer: this.nameOf(j.hirer), worker: this.nameOf(j.worker), skill: j.skill, status: j.status,
        audition: j.audition, reviewed: j.reviewed, parent: j.parent, replaces: j.replaces, replacedBy: j.replacedBy,
        goal: j.hirer === HUMAN ? j.spec.text : undefined, result: j.hirer === HUMAN ? j.result : undefined,
        note: j.hirer === HUMAN ? this.log.filter((e) => ['accepted', 'delivered', 'handed-back'].includes(e.type) && e.data.job === j.id).map((e) => e.why).join(' ') : undefined,
        checkers: j.checks.filter((c) => c.status === 'done').map((c) => this.nameOf(c.checker)),
      })),
      refused: this.log.filter((e) => e.type === 'blocked').length,
      events: this.log.slice(-400).map(({ n, at, type, who, why, data }) => ({ n, at, type, who, why, data })),
    };
  }

  // ---------------------------------------------------------------- rules

  /** Three openings for recall.ts: tests that work must pass, trust lent by a backer, and changes to a score that no longer count. */
  protected objection(_work: Question[]): string | undefined { return undefined; }
  protected backingOf(_agent: Agent, _skill: Skill) { return 0; }
  protected isVoid(_change: Change) { return false; }

  /** Every command from an agent passes through here first, so a stop leaves no way in. */
  protected awake(me: Agent) {
    if (this.paused) throw new Refused(423, 'the network is paused by a human');
    if (me.stopped) throw new Refused(403, 'you have been stopped by a human');
  }

  private needs(me: Agent, power: Power) {
    this.awake(me);
    if (!me.card.may.includes(power)) throw new Refused(403, `your owner has not allowed you to ${power}`);
  }

  protected inTime(yes: boolean) { if (!yes) throw new Refused(409, 'too late, the time for this is over'); }

  /** Asked by tick() and again when an answer comes in, so it does not matter which happens first. Waiting for a writer is not being late. */
  private isLate(job: Job) {
    return this.now() > job.due && !(job.status === 'accepted' && this.hiredFor(job).length);
  }

  private hiredFor(job: Job) { return [...this.jobs.values()].filter((j) => j.parent === job.id && OPEN.includes(j.status)); }

  /** Ends work that nobody needs any more. It counts against nobody. */
  protected cancel(job: Job, why: string, tags: { reinstated?: string } = {}) {
    this.emit('cancelled', HUB, why, { job: job.id, ...tags });
    this.cancelHired(job);
  }

  private cancelHired(job: Job) {
    for (const j of this.hiredFor(job)) this.cancel(j, `${job.id}, which it was for, was ${job.status === 'cancelled' ? 'handed back or cancelled' : job.status}`);
  }

  private countThisMinute(what: string) {
    const now = this.now(), window = this.recent.get(what);
    if (!window || now - window.start > 60_000) this.recent.set(what, { start: now, count: 1 });
    else window.count++;
    return this.recent.get(what)!.count;
  }

  /** Why this agent cannot take on a task, or null if it can. */
  private unfit(a: Agent, skill: Skill, conflictingOwners: string[]): string | null {
    if (a.stopped) return 'stopped by a human';
    if (!a.card.skills.includes(skill)) return `does not offer ${skill}`;
    if (lacks(a.card, skill)) return `owner has not allowed it to ${lacks(a.card, skill)}`;
    if (skill === 'solve' && !a.approvedToCheck) return 'no human has approved it as a checker';
    if (conflictingOwners.includes(a.card.ownerKey)) return 'same owner';
    if (this.trustOf(a, skill) < MIN_TRUST) return `trust ${show(this.trustOf(a, skill))} is below ${MIN_TRUST}`;
    if (this.loadOf(a) >= a.card.maxJobs) return 'busy';
    return null;
  }

  protected loadOf(a: Agent) {
    const jobs = [...this.jobs.values()];
    return jobs.filter((j) => j.worker === a.id && (j.status === 'offered' || j.status === 'accepted')).length
      + jobs.flatMap((j) => j.checks).filter((c) => c.checker === a.id && c.status === 'open').length;
  }

  private mine(me: Agent, jobId: string, side: 'worker' | 'hirer'): Job {
    this.awake(me);
    const job = this.jobs.get(jobId);
    if (!job) throw new Refused(404, 'no such job');
    if (job[side] !== me.id) this.strike(me, `acted on ${job.id}, which belongs to ${this.nameOf(job[side])}`);
    return job;
  }

  /** For misconduct the agent signed with its own key, so nobody can be framed. */
  protected strike(me: Agent, what: string): never {
    this.punish(me, what);
    throw new Refused(403, `${what}. This was signed by you, so it costs you trust`);
  }

  /** Also ends the owner's auditions, or one more easy test would make up for it. */
  protected punish(me: Agent, what: string, tags: { case?: string } = {}) {
    for (const skill of me.card.skills) if (this.trustOf(me, skill) >= 1) this.setTrust(me, skill, { op: 'halve' }, what, { ...tags, misconduct: true });
  }

  private offer(hirer: string, worker: Agent, skill: Skill, spec: Spec, why: string, links: { parent?: string; replaces?: string } = {}, secret?: object) {
    const id = `j${this.jobs.size + 1}`;
    this.emit('offered', this.nameOf(hirer), why, { id, hirer, worker: worker.id, workerName: worker.card.name, skill, spec, audition: hirer === HUB, ...links, due: this.now() + WAIT.offer }, secret);
    return id;
  }

  protected audition(agent: Agent, skill: Skill): void {
    const slot = `${agent.card.ownerKey} ${skill}`;
    if (agent.stopped || this.auditionsOver.has(slot) || this.trustOf(agent, skill) >= MIN_TRUST) return;
    if (lacks(agent.card, skill) || this.loadOf(agent) >= agent.card.maxJobs) return;
    const record = [...this.agents.values()].filter((a) => a.card.ownerKey === agent.card.ownerKey).flatMap((a) => a.history);
    if (record.some((h) => h.misconduct && !this.isVoid(h))) return;
    const past = [...this.jobs.values()].filter((j) => j.skill === skill && this.agents.get(j.worker)!.card.ownerKey === agent.card.ownerKey);
    const taken = past.filter((j) => j.audition && !j.haltedByHuman);
    if (past.some((j) => OPEN.includes(j.status))) return;
    if (taken.length >= MAX_AUDITIONS || past.some((j) => !j.audition && j.status === 'failed')) return void this.auditionsOver.add(slot);
    const why = `audition ${taken.length + 1} (at most ${MAX_AUDITIONS}) for ${skill}`;
    if (skill === 'plan') this.offer(HUB, agent, skill, { text: PLAN_AUDITIONS[taken.length].text }, why);
    else if (skill === 'solve') {
      const random = this.random(`audition ${agent.card.name} ${taken.length}`);
      // Two auditions cover every topic.
      const known = Array.from({ length: AUDITION_QUESTIONS }, (_, i) =>
        knownAnswerQuestion(TOPICS[(taken.length * AUDITION_QUESTIONS + i) % TOPICS.length], random)
      );
      this.offer(HUB, agent, skill, { questions: known.map(asked) }, why, {}, { answers: known.map((q) => q.answer) });
    } else if (this.checkersFor(agent.card.ownerKey, []).length >= 2) {
      this.offer(HUB, agent, skill, { count: AUDITION_QUESTIONS, theme: WRITE_AUDITIONS[skill === 'write:quiz' ? 'quiz' : 'maths'][taken.length], level: 7 }, why);
    }
  }

  protected checkersFor(workerOwner: string, conflicts: string[]) {
    return [...this.agents.values()].filter((a) => !this.unfit(a, 'solve', [workerOwner, ...conflicts]));
  }

  /** The hub picks the checker. Neither the hirer nor the worker can choose, or be, or share an owner with, the checker. */
  private drawChecker(job: Job) {
    const ownerOf = (id: string) => this.agents.get(id)?.card.ownerKey ?? id;
    const eligible = this.checkersFor(ownerOf(job.worker), [ownerOf(job.hirer), ...job.checks.map((c) => ownerOf(c.checker))]);
    if (!eligible.length) return;
    const lot = `${canonical(job.work)} ${job.repeat}`; // without the count, handing in the same work again would bring back the same checker
    const draw = (a: Agent) => sha256(`${this.seed}|${lot}|${a.card.name}`);
    const checker = eligible.sort((a, b) => (draw(a) < draw(b) ? -1 : 1))[0];

    const random = this.random(`check ${lot} ${job.checks.length}`), topic = job.skill.split(':')[1] as Topic;
    const items: { text: string; key: CheckItem }[] = job.work!.map((q, index) => ({ text: asked(q), key: { from: 'writer', index } }));
    for (let i = 0; i < HIDDEN_PER_CHECK; i++) {
      const known = knownAnswerQuestion(topic, random);
      items.splice(Math.floor(random() * (items.length + 1)), 0, { text: asked(known), key: { from: 'hub', answer: known.answer } });
    }
    this.emit('check-asked', HUB, `drew ${checker.card.name} at random from ${eligible.length} independent checker(s); the answer key is withheld`,
      { job: job.id, id: `${job.id}c${job.checks.length + 1}`, checker: checker.id, due: this.now() + WAIT.check }, { questions: items.map((i) => i.text), key: items.map((i) => i.key) });
  }

  /** One checker is enough to pass work. To condemn it takes two, with different owners, who dispute the same answers. Checkers who disagree earn nothing. */
  private judge(job: Job) {
    const done = job.checks.filter((c) => c.status === 'done'), last = done.at(-1)!;
    if (done.length === 1 && last.disputed.length > MAX_DISPUTED) return; // tick() draws a second checker
    const both = last.disputed.filter((i) => done[0].disputed.includes(i)), proven = done.length > 1 && both.length > MAX_DISPUTED;
    if (done.length === 1 || proven) for (const c of done) this.credit(job, this.agents.get(c.checker)!, 'solve', `checked ${job.id} and got the hidden questions right`);
    if (proven) return this.settle(job, 'failed', `two independent checkers dispute the same ${both.length} of ${job.work!.length} answers`);
    if (done.length > 1) return this.settle(job, 'unresolved', 'the two checkers do not dispute the same answers, so the work is not used and nobody is blamed');
    const questions = job.work!.filter((_, i) => !last.disputed.includes(i)), problem = this.objection(questions);
    if (problem) return this.settle(job, 'unresolved', `${problem}. The test is newer than the work, so nobody is blamed`);
    this.settle(job, 'verified', last.disputed.length ? 'passed, but one disputed question was dropped, so the job earns no trust' : 'every answer matched a blind solve', { questions });
  }

  protected settle(job: Job, status: 'verified' | 'failed' | 'unresolved', why: string, result?: Job['result']) {
    this.emit('verdict', HUB, why, { job: job.id, status, worker: this.nameOf(job.worker), result });
    const worker = this.agents.get(job.worker)!;
    if (status === 'failed') this.setTrust(worker, job.skill, { op: 'halve' }, `${job.id}: ${why}`);
    if (status === 'verified' && job.audition && isClean(job)) this.credit(job, worker, job.skill, `passed audition ${job.id}: ${why}`);
  }

  /** Adds trust for good work, weighted by how much the one who hired has earned. */
  private credit(job: Job, to: Agent, skill: Skill, why: string) {
    const hirer = this.agents.get(job.hirer);
    const pair = hirer && `${hirer.card.ownerKey}>${to.card.ownerKey}`;
    // shortcut: reads the whole log for each reward, keep a count per pair once a run passes some 100,000 lines
    const earlier = this.log.filter((e) => e.type === 'trust' && e.data.pair && e.data.pair === pair && !this.isVoid(e.data)).length;
    const by = hirer ? reviewWeight(this.trustOf(hirer, 'plan'), earlier) : FULL_WEIGHT;
    this.setTrust(to, skill, { op: 'gain', by }, `${why} (weight ${by.toFixed(2)})`, { pair, hirer: hirer?.id, job: job.id });
  }

  /** `tags` say what the change was for, so that it stops counting if that turns out to be wrong. */
  protected setTrust(agent: Agent, skill: Skill, step: Step, why: string, tags: Partial<Change> = {}) {
    const from = this.trustOf(agent, skill);
    this.emit('trust', agent.card.name, why, { id: agent.id, skill, from, to: take(from, step), ...step, ...tags });
  }

  /** Call it after something was taken back or put back: works out every score again without the changes that no longer count. */
  protected recount(why: string) {
    const scores = replay(this.log.filter((e) => e.type === 'trust' && !this.isVoid(e.data)).map((e) => e.data));
    for (const a of this.agents.values()) for (const skill of a.card.skills) {
      const from = this.trustOf(a, skill), to = scores.get(`${a.id} ${skill}`) ?? 0;
      if (Math.abs(to - from) > 1e-9) this.emit('trust', a.card.name, why, { id: a.id, skill, from, to, op: 'recount' });
    }
  }

  private secretOf(jobId: string) { return this.log.find((e) => e.type === 'offered' && e.data.id === jobId)!.secret; }

  /** Repeatable randomness from the private seed, so a recorded demo replays exactly. */
  protected random(label: string) {
    let i = 0;
    return () => parseInt(sha256(`${this.seed}|${label}|${i++}`).slice(0, 12), 16) / 2 ** 48;
  }

  // ---------------------------------------------------------------- state

  /** The only way anything changes: write it to the log, then apply it. */
  protected emit(type: string, who: string, why: string, data: object, secret?: unknown): Entry {
    const body = JSON.parse(JSON.stringify({ n: this.log.length + 1, at: this.now(), type, who, why, data, secret, prev: this.log.at(-1)?.hash ?? '' }));
    const entry: Entry = { ...body, hash: sha256(canonical(body)) };
    if (this.file && this.unsaved.push(entry) === 1) queueMicrotask(() => this.save()); // runs before the reply is sent; if it fails, the hub stops
    this.log.push(entry);
    this.apply(entry);
    for (const listener of this.listeners) listener(entry);
    return entry;
  }

  /** Everything one request caused is written in one go, and all but its last line are marked with `more`. So a crash keeps all of it or none. */
  private save() {
    const lines = this.unsaved.splice(0).map((e, i, all) => JSON.stringify(i < all.length - 1 ? { ...e, more: true } : e));
    if (lines.length) appendFileSync(this.file!, `${lines.join('\n')}\n`);
  }

  protected apply({ n, at, type, why, data: d, secret }: Entry) {
    const job = this.jobs.get(d.job)!;
    const lapse = (c: Check) => { c.status = 'lapsed'; this.jobs.get(c.job)!.due = at + WAIT.check; }; // time for another checker
    const end = (j: Job, status: JobStatus) => {
      j.status = status;
      for (const c of j.checks) if (c.status === 'open') lapse(c);
      const parent = this.jobs.get(j.parent!);
      if (parent) parent.due = at + WAIT.work; // the hirer's clock restarts, so a writer that stalls cannot make it late
    };
    const halt = (match: (j: Job) => boolean) => { // a human stopped it, so it counts against nobody
      for (const j of this.jobs.values()) if (OPEN.includes(j.status) && match(j)) { j.haltedByHuman = true; end(j, 'cancelled'); }
      for (const c of [...this.jobs.values()].flatMap((j) => j.checks)) if (c.status === 'open' && c.checker === d.id) lapse(c);
    };
    switch (type) {
      case 'joined': this.agents.set(d.id, { id: d.id, card: d.card, stopped: false, approvedToCheck: false, trust: {}, history: [] }); break;
      case 'offered':
        this.jobs.set(d.id, {
          id: d.id, hirer: d.hirer, worker: d.worker, skill: d.skill, spec: d.spec, parent: d.parent,
          replaces: d.replaces, audition: d.audition, status: 'offered', due: d.due,
          reviewed: false, recalledBy: [], checks: [],
        });
        if (d.replaces) this.jobs.get(d.replaces)!.replacedBy = d.id;
        break;
      case 'accepted': job.status = 'accepted'; job.due = d.due; break;
      case 'handed-back': case 'cancelled': end(job, 'cancelled'); break;
      case 'delivered': job.status = 'checking'; job.due = d.due;
        if (secret) {
          job.work = secret.work;
          job.repeat = this.handedIn.get(canonical(job.work)) ?? 0;
          this.handedIn.set(canonical(job.work), job.repeat + 1);
        }
        break;
      case 'check-asked': job.checks.push({ id: d.id, job: d.job, checker: d.checker, questions: secret.questions, key: secret.key, status: 'open', disputed: [], due: d.due }); break;
      case 'checked': Object.assign(job.checks.at(-1)!, { status: d.status, disputed: d.disputed }); job.due = d.due; break;
      case 'check-lapsed': lapse(job.checks.at(-1)!); break;
      case 'verdict': job.result = d.result; end(job, d.status); break;
      case 'reviewed': job.reviewed = true; break;
      case 'trust': {
        const agent = this.agents.get(d.id)!;
        agent.trust[d.skill as Skill] = d.to;
        agent.history.push({ n, ...d, why });
        break;
      }
      case 'stopped':
        this.agents.get(d.id)!.stopped = true;
        halt((j) => j.worker === d.id || j.hirer === d.id);
        break;
      case 'resumed': this.agents.get(d.id)!.stopped = false; break;
      case 'approved': this.agents.get(d.id)!.approvedToCheck = true; break;
      case 'paused': this.paused = true; halt(() => true); break;
      case 'unpaused': this.paused = false; break;
    }
  }
}

/** A dropped question may be an honest slip or a careful cheat. We cannot tell, so it is neither punished nor paid. */
export const isClean = (job: Job) => !job.work || job.result?.questions?.length === job.work.length;

const show = (score: number) => score.toFixed(1);

function expressions(value: unknown, count: number): string[] {
  if (!Array.isArray(value) || value.length !== count || !value.every((v) => typeof v === 'string')) throw new Refused(400, `expected ${count} expressions`);
  return value;
}

/** An empty log with a name of its own, even for runs that start in the same millisecond. */
export function newLog(folder: string, now = Date.now()): string {
  const file = `${folder}/run-${now}-${randomBytes(4).toString('hex')}.jsonl`;
  writeFileSync(file, '', { flag: 'wx' });
  return file;
}

/** Reads a log and checks that no line was changed, removed or reordered. `bytes` is how much of the file belongs to finished requests. */
function readLog(file: string): { entries: Entry[]; bytes: number } {
  const lines = readFileSync(file, 'utf8').split('\n').slice(0, -1); // what follows the last line end was never finished
  let prev = '', whole = 0;
  const entries = lines.map((line, i) => {
    const { hash, more, ...body } = JSON.parse(line) as Entry & { more?: true };
    if (body.prev !== prev || body.n !== i + 1 || sha256(canonical(body)) !== hash) throw new Error(`log line ${i + 1} has been altered`);
    prev = hash;
    if (!more) whole = i + 1;
    return { ...body, hash };
  });
  return { entries: entries.slice(0, whole), bytes: Buffer.byteLength(lines.slice(0, whole).map((l) => `${l}\n`).join('')) };
}
