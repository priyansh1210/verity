import { sha256 } from './crypto.ts';
import { Hub, HUB, HUMAN, isClean, OPEN, Refused, text, whole, type Agent, type Entry, type Job, type Skill } from './hub.ts';
import type { Question } from './maths.ts';
import { MIN_TRUST, STAKE, type Change } from './trust.ts';

/**
 * Our bonus feature: what happens when work that passed every check turns out to be wrong.
 *
 *   vouch     a trusted agent backs a newcomer with 10 points of its own trust, so that it is tried first
 *   audit     an agent reads every finished worksheet the way a careful person would
 *   accuse    an agent backs a complaint with 10 points; the accused answers with its receipt; a blind jury decides
 *   recall    the work, every worksheet built on it and all trust earned from it are taken back, and a new worksheet is ordered
 *   test      the mistake becomes a test, which must pass known cases and a person before it guards every later job
 *   learn     an agent that fails the test takes the lesson into its own instructions and tries again
 *
 * The one complaint it understands: an answer such as 663.12 passengers, where the sum is right but the answer cannot be.
 */
type Vouch = { id: string; backer: string; newcomer: string; skill: Skill; job?: string; status: 'open' | 'kept' | 'lost' };
/** `key` says what each question really is: the one the case is about, or one where the hub knows the answer. */
type Seat = { id: string; juror: string; questions: string[]; key: ('case' | boolean)[]; status: 'open' | 'done' | 'void' | 'lapsed' | 'halted'; vote?: boolean; due: number };
type CaseStatus = 'defence' | 'jury' | 'upheld' | 'dismissed' | 'unresolved' | 'overruled';
type Case = {
  id: string; goal: string; job: string; question: number; quote: Question;
  accuser: string; accused: string; status: CaseStatus; by?: 'log' | 'jury' | 'human';
  due: number; seats: Seat[]; reason?: string;
};
type Test = { id: string; case: string; by: string; units: string[]; status: 'waiting' | 'published' | 'rejected' | 'withdrawn' };

const WAIT = { backer: 20_000, defence: 60_000, jury: 90_000, lesson: 120_000 };
const VOTES_NEEDED = 2;
const MAX_TESTS_PER_CASE = 5;
const BACKER_REWARD = 0.2; // as a weight in the usual rule, so about 2 points

/** What a new test is tried on. One that turns down a FINE answer, or lets a BROKEN one through, is wrong or poisoned. */
const example = (thing: string): Question => ({ text: `How many ${thing} is that?`, answer: 2.5 });
const FINE = ['kilograms', 'grams', 'litres', 'kilometres', 'metres', 'hours', 'minutes', 'rupees', 'percent', 'marks', 'units', 'times'].map(example);
const BROKEN = ['people', 'children', 'animals', 'buses', 'books', 'tickets', 'eggs', 'trees', 'seats', 'bottles'].map(example);

const isWhole = (n: number) => Math.abs(n - Math.round(n)) < 1e-6;

/**
 * True if a question asks "how many" of something and the answer is a fraction, unless that something is one of `units`.
 * A test lists the exceptions because units are few, while things that only come whole never end. An average may be a fraction, if it is what is asked for.
 */
export function breaks(units: string[], { text: question, answer }: Question): boolean {
  const asked = question.toLowerCase().split('how many');
  if (isWhole(answer) || asked.length < 2 || asksForAverage(asked.at(-2)!, asked.at(-1)!)) return false;
  const thing = asked.at(-1)!
    .replace(/^ of\b/, '')
    .split(/\b(?:of|in|on|at|per|did|do|does|is|are|was|were|will|has|have|had|can|below|above|under|over|aged|who|that|with|for|from|to)\b/)[0]
    .match(/[a-z]+/g)?.slice(0, 3);
  return !!thing && !thing.some((w) => units.includes(w));
}

/** Looks only at the words around the last "how many": "on average, how many ..." asks for one, "the average is 5. How many ..." does not. */
function asksForAverage(before: string, after: string): boolean {
  const sentence = after.split(/[.?!;](?:\s|$)/)[0], [clause, next = ''] = sentence.split(/,|\b(?:if|when|given|since|because)\b/);
  const wanted = clause.replace(/\b(?:above|below|over|under|than|of|to|from) (?:the |an? )?(?:average|mean)\b/g, '');
  return /(?:^|[.?!;,]\s*)on (?:an )?average,?\s*$/.test(before) || /^\s*on (?:an )?average\s*$/.test(next) || /\baverage\b|\b(?:the|a) mean\b/.test(wanted);
}

export class RecallHub extends Hub {
  readonly vouches = new Map<string, Vouch>();
  readonly cases = new Map<string, Case>();
  readonly tests = new Map<string, Test>();
  private pausedAt = 0;
  private readonly notBacked = new Set<string>(); // backer, newcomer and skill, once a backer has said no
  private readonly read = new Map<string, Set<string>>(); // worksheet -> who read it and found nothing wrong

  // ---------------------------------------------------------------- vouching

  /** Backing never changes who is allowed: the newcomer must still pass its own auditions. An agent that would rather not says so with `back: false`. */
  vouch(me: Agent, body: { agent: string; skill: Skill; back?: boolean; reason: string }) {
    this.awake(me);
    const reason = text(body.reason, 'reason'), skill = body.skill, newcomer = this.agents.get(body.agent);
    if (!newcomer?.card.skills.includes(skill)) throw new Refused(404, 'no such agent, or it does not offer that skill');
    const problem = this.cannotVouch(me, newcomer, skill);
    if (problem) throw problem;
    if (body.back === false) this.emit('not-backed', me.card.name, reason, { backer: me.id, newcomer: newcomer.id, name: newcomer.card.name, skill });
    else this.emit('vouched', me.card.name, reason, { id: `v${this.vouches.size + 1}`, backer: me.id, newcomer: newcomer.id, name: newcomer.card.name, skill, stake: STAKE });
    return { ok: true };
  }

  private cannotVouch(me: Agent, newcomer: Agent, skill: Skill): Refused | null {
    if (!skill.startsWith('write:')) return new Refused(400, 'only writers can be backed: checkers are drawn by lot and the most trusted planner gets every request, so a stake would change nothing');
    const need = MIN_TRUST + STAKE; // more than auditions alone can give, so a fresh fake account has nothing to stake
    if (this.trustOf(me, skill) < need) return new Refused(403, `you need ${need} trust in ${skill} to vouch, and you have ${this.trustOf(me, skill).toFixed(1)}`);
    const all = [...this.vouches.values()], owner = (id: string) => this.agents.get(id)!.card.ownerKey;
    if (owner(me.id) === owner(newcomer.id)) return new Refused(403, 'you cannot vouch for your own owner\'s agent');
    if (all.some((v) => owner(v.backer) === owner(me.id) && owner(v.newcomer) === owner(newcomer.id))) return new Refused(409, 'your owner has already vouched for this owner once');
    const circle = new Set([owner(newcomer.id)]);
    for (const from of circle) for (const v of all) if (owner(v.backer) === from) circle.add(owner(v.newcomer)); // a Set also visits what is added on the way
    if (circle.has(owner(me.id))) return new Refused(403, 'its owner vouched for yours, directly or through others');
    if (this.notBacked.has(`${me.id} ${newcomer.id} ${skill}`)) return new Refused(409, 'you already decided not to back it');
    if (all.some((v) => v.status === 'open' && (v.backer === me.id || v.newcomer === newcomer.id))) return new Refused(409, 'one vouch at a time, for the backer and for the newcomer');
    return null;
  }

  /** Everybody who could vouch for this agent now, the most trusted first. */
  backersFor(newcomer: Agent, skill: Skill) {
    return [...this.agents.values()].filter((b) => !b.stopped && !this.cannotVouch(b, newcomer, skill)).sort((x, y) => this.trustOf(y, skill) - this.trustOf(x, skill));
  }

  /** Agents that passed their auditions in my skill and still wait for a first job. The most trusted backer is asked first, the next one if nothing happens. */
  private newcomersFor(me: Agent) {
    const tests = (a: Agent, skill: Skill) => [...this.jobs.values()].filter((j) => j.worker === a.id && j.skill === skill && j.audition);
    const waiting = (a: Agent, skill: Skill) => !a.stopped && this.trustOf(a, skill) >= MIN_TRUST && ![...this.jobs.values()].some((j) => j.worker === a.id && j.skill === skill && !j.audition);
    const myTurn = (a: Agent, skill: Skill) => { const place = this.backersFor(a, skill).indexOf(me); return place >= 0 && this.now() - this.log[a.history.at(-1)!.n - 1].at >= place * WAIT.backer; };
    return me.card.skills.flatMap((skill) => [...this.agents.values()].filter((a) => waiting(a, skill) && myTurn(a, skill)).map((a) => ({ id: `vouch-${a.id}-${skill}`, agent: a.id, skill,
      record: {
        passed: tests(a, skill).filter((j) => j.status === 'verified' && isClean(j)).length,
        taken: tests(a, skill).length,
        trust: Math.round(this.trustOf(a, skill)), yours: Math.round(this.trustOf(me, skill)),
      },
    }))).slice(0, 1);
  }

  protected override backingOf(agent: Agent, skill: Skill) {
    return [...this.vouches.values()].some((v) => v.status === 'open' && v.newcomer === agent.id && v.skill === skill) ? STAKE : 0;
  }

  /** The newcomer's first checked job for somebody else decides the stake. */
  protected override settle(job: Job, status: 'verified' | 'failed' | 'unresolved', why: string, result?: Job['result']) {
    super.settle(job, status, why, result);
    const v = [...this.vouches.values()].find((x) => x.status === 'open' && x.newcomer === job.worker && x.skill === job.skill);
    if (!v || job.audition || this.agents.get(job.hirer)?.card.ownerKey === this.agents.get(v.backer)!.card.ownerKey) return;
    if (status === 'failed') this.loseStake(v, job.id);
    if (status !== 'verified') return;
    const reason = isClean(job)
      ? `${this.nameOf(v.newcomer)} did well in ${job.id}`
      : `${job.id} could be used, but a question was dropped, so there is no reward`;
    this.emit('vouch-ended', HUB, reason, { id: v.id, job: job.id, status: 'kept', backer: this.nameOf(v.backer) });
    if (isClean(job)) this.setTrust(this.agents.get(v.backer)!, v.skill, { op: 'gain', by: BACKER_REWARD }, `vouched for ${this.nameOf(v.newcomer)}, and ${job.id} was good`, { job: job.id });
  }

  /** A newcomer that was caught cheating or stopped before its first job will never settle the stake, and its backer could not back anybody else. */
  private freeBackers() {
    for (const v of this.vouches.values()) {
      const newcomer = this.agents.get(v.newcomer)!;
      if (v.status !== 'open' || (!newcomer.stopped && this.trustOf(newcomer, v.skill) >= MIN_TRUST)
        || [...this.jobs.values()].some((j) => j.worker === v.newcomer && OPEN.includes(j.status))) continue;
      this.emit('vouch-ended', HUB, `${newcomer.card.name} can no longer be hired and did no work, so the stake goes back`, { id: v.id, status: 'kept', backer: this.nameOf(v.backer) });
    }
  }

  private loseStake(v: Vouch, job: string) {
    this.emit('vouch-ended', HUB, `${job} by ${this.nameOf(v.newcomer)} was bad`, { id: v.id, job, status: 'lost', backer: this.nameOf(v.backer) });
    this.setTrust(this.agents.get(v.backer)!, v.skill, { op: 'lose', by: STAKE }, `lost the stake: vouched for ${this.nameOf(v.newcomer)}, and ${job} was bad`);
  }

  // ---------------------------------------------------------------- the court

  /** Finished worksheets this agent has not read. None while it has a case open, because it may only have one. */
  private unread(me: Agent) {
    const all = [...this.cases.values()];
    if (!me.approvedToCheck || this.bestOf(me).score < MIN_TRUST || all.some((c) => c.accuser === me.id && ['defence', 'jury'].includes(c.status))) return [];
    return [...this.jobs.values()].filter((j) => j.hirer === HUMAN && j.status === 'verified' && j.result?.from && !this.read.get(j.id)?.has(me.id)
      && !all.some((c) => c.goal === j.id && c.accuser === me.id) && j.result.from.every((id) => this.agents.get(this.jobs.get(id)!.worker)!.card.ownerKey !== me.card.ownerKey)).slice(0, 3);
  }

  /** For an agent that read a worksheet and has nothing to complain about. */
  passed(me: Agent, goalId: string, body: { via: string; reason: string }) {
    this.awake(me);
    const reason = text(body.reason, 'reason'), via = text(body.via, 'via', 40);
    if (!this.unread(me).some((j) => j.id === goalId)) throw new Refused(404, 'that worksheet is not waiting for you to read it');
    this.emit('audited', me.card.name, reason, { goal: goalId, id: me.id, via });
    return { ok: true };
  }

  /** The hub builds a sheet in child order, dropping duplicates and the last spare in each part. */
  private sourceOf(goalId: string, number: number) {
    const goal = this.jobs.get(goalId), sheet = goal?.result?.questions;
    if (goal?.status !== 'verified' || !goal.result?.from || !sheet) throw new Refused(404, 'no finished worksheet with that id');
    const question = whole(number, 'question', 1, sheet.length), item = sheet[question - 1];
    const job = goal.result.from.map((id) => this.jobs.get(id)!).find((part) =>
      part.result!.questions!.slice(0, part.spec.count! - 1).some((q) => q.text === item.text)
    );
    if (!job) throw new Refused(409, 'cannot trace this question to its writer');
    return { goal, question, item, job };
  }

  /** A teacher can withdraw any answer, including a quiz fact. This is reversible and carries no jury penalty. */
  reportAnswer(goalId: string, body: { question: number; reason: string }) {
    const reason = text(body.reason, 'reason'), { goal, question, item, job } = this.sourceOf(goalId, body.question);
    const id = `c${this.cases.size + 1}`;
    this.emit('answer-reported', HUMAN, reason, {
      id, goal: goal.id, job: job.id, question, quote: item, accused: job.worker,
    });
    this.recall(this.cases.get(id)!, [job, goal]);
    return { id };
  }

  accuse(me: Agent, body: { goal: string; question: number; quote: Question; reason: string }) {
    this.awake(me);
    const reason = text(body.reason, 'reason'), { goal, question, job } = this.sourceOf(body.goal, body.question);
    const quote = { text: text(body.quote?.text, 'quote', 400), answer: body.quote?.answer };
    if (typeof quote.answer !== 'number' || !Number.isFinite(quote.answer)) throw new Refused(400, 'quote the answer as a number');
    if (this.bestOf(me).score < MIN_TRUST) throw new Refused(403, `you need ${MIN_TRUST} trust to accuse, because a false accusation costs trust`);
    const all = [...this.cases.values()];
    if (this.agents.get(job.worker)!.card.ownerKey === me.card.ownerKey) throw new Refused(403, 'you cannot take your own owner to court');
    if (all.some((c) => c.accuser === me.id && ['defence', 'jury'].includes(c.status))) throw new Refused(409, 'finish your open case first');
    // A case thrown out for a false quote does not count, or a friend could shield bad work by losing on purpose.
    if (all.some((c) => c.goal === goal.id && c.question === question && (['defence', 'jury'].includes(c.status) || c.by === 'jury'))) {
      throw new Refused(409, 'there is already a case about this question');
    }
    const id = `c${all.length + 1}`;
    this.emit('accused', me.card.name, reason, { id, goal: goal.id, job: job.id, question, quote, accuser: me.id, accused: job.worker, name: this.nameOf(job.worker), due: this.now() + WAIT.defence });
    return { id };
  }

  /** The receipt is the number and hash of the log line made when the work was handed in, so neither side can change the story. */
  defend(me: Agent, caseId: string, body: { receipt: { n: number; hash: string }; reason: string }) {
    this.awake(me);
    const c = this.cases.get(caseId), reason = text(body.reason, 'reason');
    if (!c || c.accused !== me.id) throw new Refused(404, 'no such case against you');
    if (c.status !== 'defence') throw new Refused(409, 'too late, the case has moved on');
    this.inTime(this.now() <= c.due);
    const line = this.log[whole(body.receipt?.n, 'receipt.n', 1, this.log.length) - 1];
    if (line.hash !== body.receipt.hash || line.type !== 'delivered' || line.data.job !== c.job) throw new Refused(400, 'that receipt is not for this work');
    this.emit('defended', me.card.name, reason, { case: c.id, line: line.n });
    this.weigh(c);
    return { ok: true };
  }

  /** What can be settled from the log needs no jury. */
  private weigh(c: Case) {
    const line = this.log.find((e) => e.type === 'delivered' && e.data.job === c.job)!;
    const real = this.jobs.get(c.goal)!.result!.questions![c.question - 1], accuser = this.agents.get(c.accuser)!;
    if (real.text !== c.quote.text || real.answer !== c.quote.answer) {
      this.rule(c, 'dismissed', 'log', `the quote is false: log line ${line.n} shows the answer ${real.answer}, not ${c.quote.answer}`);
      return this.punish(accuser, `made up evidence in ${c.id}`, { case: c.id });
    }
    if (isWhole(real.answer)) return this.dismiss(c, 'log', `the answer ${real.answer} is a whole number, so there is nothing to answer for`);
    this.emit('jury-called', HUB, `the quote matches log line ${line.n}; people who were part of this work cannot judge it`, { case: c.id, due: this.now() + WAIT.jury });
  }

  /** Jurors see neither the answer nor the accusation: only a list of questions, some of which the hub knows the answer to. */
  private seatJuror(c: Case) {
    const owner = (id: string) => this.agents.get(id)?.card.ownerKey ?? id, job = this.jobs.get(c.job)!;
    const involved = [
      c.accuser, job.hirer, ...job.checks.map((x) => x.checker),
      ...c.seats.filter((s) => s.status !== 'halted').map((s) => s.juror),
      ...[...this.vouches.values()].filter((v) => v.newcomer === c.accused).map((v) => v.backer),
    ];
    const eligible = this.checkersFor(owner(c.accused), involved.map(owner));
    if (!eligible.length) return void (this.now() > c.due && this.rule(c, 'unresolved', undefined, 'not enough independent jurors were free, so nobody is blamed'));
    const draw = (a: Agent) => sha256(`${this.seed}|jury|${c.quote.text}|${a.card.name}`);
    const juror = eligible.sort((a, b) => (draw(a) < draw(b) ? -1 : 1))[0];
    const random = this.random(`jury ${c.quote.text} ${c.seats.length}`), items = knownKinds(random);
    items.splice(Math.floor(random() * (items.length + 1)), 0, { text: c.quote.text, key: 'case' });
    this.emit('juror-drawn', HUB, `drew ${juror.card.name} at random from ${eligible.length} independent juror(s); it is not told what the case is about`,
      { case: c.id, id: `${c.id}s${c.seats.length + 1}`, juror: juror.id, due: this.now() + WAIT.jury }, { questions: items.map((i) => i.text), key: items.map((i) => i.key) });
  }

  /** For each question: must a true answer be a whole number? */
  vote(me: Agent, seatId: string, body: { whole: unknown; via: string; reason: string }) {
    this.awake(me);
    const c = [...this.cases.values()].find((x) => x.seats.some((s) => s.id === seatId)), seat = c?.seats.find((s) => s.id === seatId);
    if (!c || seat?.juror !== me.id) throw new Refused(404, 'no such seat for you');
    if (seat.status !== 'open') throw new Refused(409, `this seat is ${seat.status}`);
    this.inTime(this.now() <= seat.due);
    const said = body.whole, via = text(body.via, 'via', 40), reason = text(body.reason, 'reason');
    if (!Array.isArray(said) || said.length !== seat.key.length || !said.every((v) => typeof v === 'boolean')) throw new Refused(400, `expected ${seat.key.length} times true or false`);
    const sound = seat.key.every((k, i) => k === 'case' || k === said[i]);
    this.emit('voted', me.card.name, reason, { case: c.id, seat: seat.id, status: sound ? 'done' : 'void', vote: sound ? said[seat.key.indexOf('case')] : undefined, via });
    const votes = c.seats.filter((s) => s.status === 'done'), guilty = votes.filter((s) => s.vote).length;
    if (votes.length - guilty >= VOTES_NEEDED) this.dismiss(c, 'jury', `${VOTES_NEEDED} jurors say this answer may be a fraction`);
    if (guilty < VOTES_NEEDED) return { ok: true };
    this.rule(c, 'upheld', 'jury', `${VOTES_NEEDED} independent jurors, asked blind, say the answer must be a whole number; it was ${c.quote.answer}`);
    this.recall(c, [this.jobs.get(c.job)!, this.jobs.get(c.goal)!]);
    const accused = this.agents.get(c.accused)!, skill = this.jobs.get(c.job)!.skill;
    if (this.trustOf(accused, skill) >= 1) this.setTrust(accused, skill, { op: 'halve' }, `${c.id}: two independent jurors found ${c.job} bad`, { case: c.id });
    return { ok: true };
  }

  private rule(c: Case, status: CaseStatus, by: Case['by'], why: string) {
    this.emit('ruled', HUB, why, { case: c.id, status, by, accuser: this.nameOf(c.accuser), accused: this.nameOf(c.accused), due: this.now() + WAIT.lesson });
  }

  private dismiss(c: Case, by: Case['by'], why: string) {
    this.rule(c, 'dismissed', by, why);
    const accuser = this.agents.get(c.accuser)!;
    this.setTrust(accuser, this.bestOf(accuser).skill, { op: 'lose', by: STAKE }, `lost the stake: ${c.id} was dismissed`, { case: c.id });
  }

  private bestOf(a: Agent) {
    return a.card.skills.map((skill) => ({ skill, score: this.trustOf(a, skill) })).sort((x, y) => y.score - x.score)[0];
  }

  // ---------------------------------------------------------------- the recall

  /** Takes back bad work and everything that rested on it. Work can be recalled for several reasons and stays recalled until none is left. */
  private recall(c: Case, found: Job[]) {
    const ids = found.filter((j) => ['verified', 'recalled'].includes(j.status) && !j.recalledBy.includes(c.id)).map((j) => j.id);
    if (!ids.length) return;
    const why = c.by === 'human' ? `a teacher withdrew question ${c.question} of ${c.goal} (${c.id})` : `${c.id} showed that answers here cannot be true`;
    this.emit('recalled', HUB, why, { case: c.id, jobs: ids });
    for (const v of this.vouches.values()) if (v.status === 'lost' && ids.includes(v.job!) && !this.log.some((e) => e.type === 'trust' && e.data.stake === v.id)) {
      this.setTrust(this.agents.get(v.backer)!, v.skill, { op: 'lose', by: STAKE }, `lost the stake: vouched for ${this.nameOf(v.newcomer)}, and ${v.job} was recalled`, { stake: v.id });
    }
    this.recount(`${c.id}: ${ids.join(' and ')} ${ids.length > 1 ? 'were' : 'was'} recalled, so nothing earned from it counts any more`);
    this.reorder();
  }

  /** A reward for recalled work, what an overruled case cost, and a stake lost over work that was put back. */
  protected override isVoid(d: Change) {
    if (d.case && this.cases.get(d.case)!.status === 'overruled') return true;
    const isRecalled = (id?: string) => this.jobs.get(id!)?.status === 'recalled';
    return d.stake ? !isRecalled(this.vouches.get(d.stake)!.job) : d.op === 'gain' && isRecalled(d.job);
  }

  /** Orders every recalled worksheet again. Those that find no free planner stay recalled without a replacement, and tick() asks again. */
  private reorder() {
    for (const goal of this.jobs.values()) if (goal.hirer === HUMAN && goal.status === 'recalled' && !goal.replacedBy) {
      try { this.postGoal(goal.spec.text!, goal.id); } catch (error) { if (error instanceof Refused) return; throw error; }
    }
  }

  /** A person has the last word: work, stakes and trust go back unless another verdict stands, and the test is withdrawn. */
  overrule(caseId: string, reason: string) {
    const why = text(reason, 'reason'), c = this.cases.get(caseId);
    if (!c || !['upheld', 'dismissed'].includes(c.status)) throw new Refused(404, 'no decided case with that id');
    const jobs = [...this.jobs.values()].filter((j) => j.recalledBy.includes(c.id));
    this.emit('overruled', HUMAN, why, { case: c.id, jobs: jobs.map((j) => j.id) });
    for (const goal of jobs) if (goal.status === 'verified') for (let next = this.jobs.get(goal.replacedBy!); next; next = this.jobs.get(next.replacedBy!)) {
      if (['offered', 'accepted'].includes(next.status)) { this.cancel(next, `${goal.id} was put back, so this is no longer needed`, { reinstated: goal.id }); break; }
    }
    this.recount(`a person overruled ${c.id}`);
  }

  // ---------------------------------------------------------------- tests and lessons

  /** A test is a list of units, each a single word and never a sentence, so a poisoned one cannot carry instructions to other agents. */
  propose(me: Agent, body: { case: string; units: unknown; reason: string }) {
    this.awake(me);
    const reason = text(body.reason, 'reason'), c = this.cases.get(body.case), units = body.units;
    if (c?.status !== 'upheld' || c.by !== 'jury') throw new Refused(404, 'a test must come from a case that was upheld by a jury');
    if (this.bestOf(me).score < MIN_TRUST) throw new Refused(403, `you need ${MIN_TRUST} trust to propose a test`);
    if (!Array.isArray(units) || !units.length || units.length > 80 || !units.every((u) => typeof u === 'string' && /^[a-z]{1,20}$/.test(u))) {
      throw new Refused(400, 'units must be 1 to 80 single lower-case words');
    }
    if ([...this.tests.values()].filter((t) => t.case === c.id && t.by === me.id).length >= MAX_TESTS_PER_CASE) throw new Refused(429, 'you have proposed enough tests for this case');
    const harm = FINE.find((q) => breaks(units, q)), miss = [c.quote, ...BROKEN].find((q) => !breaks(units, q));
    const verdict = harm
      ? `rejected: it would turn down good work such as "${harm.text}" ${harm.answer}`
      : miss
      ? `rejected: it would let through "${miss.text}" ${miss.answer}`
      : `catches the mistake from ${c.id} and ${BROKEN.length} like it, and accepts ${FINE.length} known good answers; waiting for a person`;
    this.emit('test-proposed', me.card.name, reason, { id: `t${this.tests.size + 1}`, case: c.id, by: me.id, units, status: harm || miss ? 'rejected' : 'waiting', verdict });
    return { status: harm || miss ? 'rejected' : 'waiting', verdict };
  }

  /** From now on the test guards every delivery. Work accepted earlier is tested too, and recalled if it fails. */
  publish(testId: string, reason: string) {
    const why = text(reason, 'reason'), t = this.tests.get(testId);
    if (t?.status !== 'waiting') throw new Refused(404, 'no test is waiting under that id');
    this.emit('test-published', HUMAN, why, { id: t.id });
    this.recall(this.cases.get(t.case)!, this.failing(t));
  }

  /** A person does not want this test. */
  turnDown(testId: string, reason: string) {
    const why = text(reason, 'reason');
    if (this.tests.get(testId)?.status !== 'waiting') throw new Refused(404, 'no test is waiting under that id');
    this.emit('test-turned-down', HUMAN, why, { id: testId });
  }

  private failing(t: Test) { return [...this.jobs.values()].filter((j) => ['verified', 'recalled'].includes(j.status) && j.result?.questions?.some((q) => breaks(t.units, q))); }

  protected override objection(work: Question[]) {
    for (const t of this.tests.values()) for (const q of work) {
      if (t.status === 'published' && breaks(t.units, q)) return `test ${t.id}, learned from ${t.case}, turned this down before any check: "${q.text.slice(-60)}" cannot be ${q.answer}`;
    }
  }

  /** The adopting agent words the lesson itself (see agents.ts); all it takes from others is the list of units. */
  learn(me: Agent, body: { reason: string }) {
    this.awake(me);
    const reason = text(body.reason, 'reason'), lessons = [...this.tests.values()].filter((t) => t.status === 'published');
    if (lessons.length) this.emit('learned', me.card.name, reason, { tests: lessons.map((t) => t.id), from: [...new Set(lessons.map((t) => this.nameOf(t.by)))] });
    return { units: (lessons[0]?.units ?? []).filter((u) => lessons.every((t) => t.units.includes(u))) }; // work has to pass every test
  }

  /** After a case is upheld, a newcomer's next audition waits for the lesson, so it does not repeat the mistake. A test that waits for a person keeps it waiting too. */
  protected override audition(agent: Agent, skill: Skill) {
    const has = (c: Case, status: Test['status']) => [...this.tests.values()].some((t) => t.case === c.id && t.status === status);
    const lessonPending = (c: Case) => c.by === 'jury' && c.accused === agent.id && c.status === 'upheld'
      && !has(c, 'published') && (this.now() < c.due || has(c, 'waiting'));
    if (![...this.cases.values()].some(lessonPending)) super.audition(agent, skill);
  }

  // ---------------------------------------------------------------- what the core hub asks for

  override tick() {
    super.tick();
    if (this.paused) return;
    this.freeBackers();
    this.reorder();
    for (const c of this.cases.values()) {
      const seat = c.seats.at(-1);
      if (c.status === 'defence' && this.now() > c.due) this.weigh(c); // silence is not held against anybody
      else if (c.status === 'jury' && seat?.status !== 'open') this.seatJuror(c);
      else if (c.status === 'jury' && this.now() > seat!.due) this.emit('juror-late', HUB, `${this.nameOf(seat!.juror)} did not answer in time`, { case: c.id, seat: seat!.id });
    }
  }

  protected override loadOf(a: Agent) {
    return super.loadOf(a) + [...this.cases.values()].flatMap((c) => c.seats).filter((s) => s.juror === a.id && s.status === 'open').length;
  }

  override inbox(me: Agent) {
    const inbox = super.inbox(me), all = inbox.halted ? [] : [...this.cases.values()], testsOf = (c: Case) => [...this.tests.values()].filter((t) => t.case === c.id);
    return {
      ...inbox,
      cases: all.filter((c) => c.accused === me.id && c.status === 'defence').map(({ id, job, quote }) => ({ id, job, quote })),
      audits: inbox.halted ? [] : this.unread(me).map((j) => ({ id: `audit-${j.id}`, job: j.id, work: j.result!.questions, forPerson: true })),
      mistakes: all.filter((c) =>
        c.accuser === me.id && c.status === 'upheld' && testsOf(c).every((t) => t.status === 'rejected')
        && testsOf(c).filter((t) => t.by === me.id).length < MAX_TESTS_PER_CASE
      ).map(({ id, quote }) => ({ id: `teach-${id}`, job: id, quote })),
      newcomers: inbox.halted ? [] : this.newcomersFor(me),
      seats: all
        .filter((c) => c.status === 'jury').flatMap((c) => c.seats).filter((s) => s.juror === me.id && s.status === 'open')
        .map(({ id, questions, due }) => ({ id, questions, left: due - this.now() })),
    };
  }

  override view() {
    const name = (id: string) => this.nameOf(id);
    return {
      ...super.view(),
      vouches: [...this.vouches.values()].map((v) => ({ ...v, backer: name(v.backer), newcomer: name(v.newcomer) })),
      cases: [...this.cases.values()].map((c) => ({
        id: c.id, goal: c.goal, question: c.question, status: c.status, quote: c.quote, by: c.by, reason: c.reason,
        accuser: name(c.accuser), accused: name(c.accused),
        jurors: c.seats.filter((s) => s.status === 'done').map((s) => name(s.juror)),
      })),
      tests: [...this.tests.values()].map((t) => ({ ...t, by: name(t.by), recalls: t.status === 'waiting' ? this.failing(t).filter((j) => j.status === 'verified').length : undefined })),
    };
  }

  /** A stake follows the work that decided it: lost while that is recalled, kept again once it is put back. */
  private settleVouches(jobs: string[]) {
    for (const v of this.vouches.values()) if (jobs.includes(v.job!)) v.status = this.jobs.get(v.job!)!.status === 'recalled' ? 'lost' : 'kept';
  }

  protected override apply(entry: Entry) {
    const { type, at, data: d, secret } = entry, c = this.cases.get(d.case)!;
    const seat = c?.seats.find((s) => s.id === d.seat);
    switch (type) {
      case 'vouched': this.vouches.set(d.id, { id: d.id, backer: d.backer, newcomer: d.newcomer, skill: d.skill, status: 'open' }); break;
      case 'not-backed': this.notBacked.add(`${d.backer} ${d.newcomer} ${d.skill}`); break;
      case 'vouch-ended': Object.assign(this.vouches.get(d.id)!, { status: d.status, job: d.job }); break;
      case 'answer-reported':
        this.cases.set(d.id, {
          ...d, accuser: HUMAN, by: 'human', status: 'upheld', seats: [], due: at, reason: entry.why,
        });
        break;
      case 'accused':
        this.cases.set(d.id, {
          id: d.id, goal: d.goal, job: d.job, question: d.question, quote: d.quote, accuser: d.accuser,
          accused: d.accused, status: 'defence', due: d.due, seats: [],
        });
        break;
      case 'audited': this.read.set(d.goal, (this.read.get(d.goal) ?? new Set()).add(d.id)); break;
      case 'defended': break; // only for people to read: the hub looks at the same log line either way
      case 'jury-called': c.status = 'jury'; c.due = d.due; break;
      case 'juror-drawn': c.seats.push({ id: d.id, juror: d.juror, questions: secret.questions, key: secret.key, status: 'open', due: d.due }); break;
      case 'juror-late': seat!.status = 'lapsed'; c.due = at + WAIT.jury; break; // time to find another
      case 'voted': seat!.status = d.status; seat!.vote = d.vote; c.due = at + WAIT.jury; break;
      case 'paused': case 'stopped': // a juror that a person interrupts is not used up, and somebody is seated again afterwards
        super.apply(entry);
        if (type === 'paused') this.pausedAt = at;
        for (const x of this.cases.values()) for (const s of x.seats) if (s.status === 'open' && (type === 'paused' || s.juror === d.id)) { s.status = 'halted'; x.due = at + WAIT.jury; }
        break;
      case 'unpaused':
        super.apply(entry);
        for (const x of this.cases.values()) x.due += at - this.pausedAt; // the pause took nobody's time
        break;
      case 'cancelled': // the replacement is not needed, and a later recall has to order a new one
        super.apply(entry);
        if (d.reinstated) this.jobs.get(d.reinstated)!.replacedBy = undefined;
        break;
      case 'ruled': c.status = d.status; c.by = d.by; c.due = d.due; break;
      case 'recalled': for (const id of d.jobs) { const j = this.jobs.get(id)!; j.recalledBy.push(d.case); j.status = 'recalled'; } this.settleVouches(d.jobs); break;
      case 'overruled':
        c.status = 'overruled';
        for (const id of d.jobs) { const j = this.jobs.get(id)!; j.recalledBy = j.recalledBy.filter((x) => x !== c.id); if (!j.recalledBy.length) j.status = 'verified'; }
        this.settleVouches(d.jobs);
        for (const t of this.tests.values()) if (t.case === c.id && t.status !== 'rejected') t.status = 'withdrawn';
        break;
      case 'test-proposed': this.tests.set(d.id, { id: d.id, case: d.case, by: d.by, units: d.units, status: d.status }); break;
      case 'test-published': this.tests.get(d.id)!.status = 'published'; break;
      case 'test-turned-down': this.tests.get(d.id)!.status = 'withdrawn'; break;
      case 'learned': break;
      default: super.apply(entry);
    }
  }
}

/** Two questions that need a whole number and two that do not, in random order. A juror must get all four right to be heard. */
function knownKinds(random: () => number): { text: string; key: 'case' | boolean }[] {
  const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)];
  const ask = (has: string, unit: string) =>
    `${pick(['A school', 'A shop', 'A farm', 'A club'])} had ${has} on Monday and used ${pick([12, 15, 35, 45])}% of them by Friday. How many ${unit} is that?`;
  const n = () => pick([120, 140, 180, 220, 260]);
  const whole = pick([['buses', 'chairs'], ['tickets', 'pencils'], ['balls', 'eggs']]), parts = pick([['kilograms', 'litres'], ['metres', 'hours'], ['kilometres', 'kilograms']]);
  return [...whole.map((w) => ({ text: ask(`${n()} ${w}`, w), key: true })), ...parts.map((p) => ({ text: ask(`${n()} ${p}`, p), key: false }))]
    .map((item) => ({ item, at: random() })).sort((a, b) => a.at - b.at).map(({ item }) => item);
}
