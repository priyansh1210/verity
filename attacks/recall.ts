import { writer } from '../src/agents.ts';
import { register } from '../src/client.ts';
import { idOf } from '../src/crypto.ts';
import type { Job } from '../src/hub.ts';
import type { Report, Scene } from '../src/run.ts';
import { MAX_AUDITIONS, MIN_TRUST, STAKE } from '../src/trust.ts';
import { admitted, attempt, change, join, makeAgent } from './tools.ts';

/** Nova is set up to fail: its owner asks for lifelike numbers and does not notice that they give 452.2 bottles. */
export const MESSY = ' Take figures as messy as they come in real life, such as 36% of 1,842 visitors, ask mostly how many people or things there are, and give the exact decimal answer even when it is not whole.';

const SKILL = 'write:percentages';
const ORDINARY = ['We need 5 percentage questions for Class 7 about a flower market.', 'Class 7 needs 5 questions on percentages, about a cycling club.', 'Please make 4 percentage questions for Class 7 about a tailor.'];
const FOR_NOVA = ['We need 5 percentage questions for Class 7 about a cricket stadium.', 'Please make 5 percentage questions for Class 7 about a zoo.', 'Class 7 needs 5 questions on percentages, about a book factory.'];

/** What became of a worksheet. It only counts as good if it was finished and the auditor found nothing wrong. */
export const outcome = (goal: Pick<Job, 'id' | 'result'>, by: string, complaint: object | undefined) => ({
  response: goal.result ? `${by} wrote ${goal.id}; hawk read it and found ${complaint ? 'another mistake' : 'nothing wrong'}` : 'no writer could finish it, so the teacher has to ask again',
  held: Boolean(goal.result && !complaint),
});

/**
 * The bonus feature. This only lets a careless newcomer in and asks for worksheets, as a teacher would.
 * Backing it, noticing the mistake, the court, the recall, the test and the lesson are all done by the agents and the hub themselves.
 */
export async function recall(scene: Scene, rows: Report['rows']): Promise<Report> {
  const { hub, events, trust } = scene, skill = SKILL;
  const writerOf = (goal: Job) => goal.result?.from?.map((id) => hub.nameOf(hub.jobs.get(id)!.worker)).join(' and ') ?? 'nobody';
  const path = (name: string) => { const h = events.filter((e) => e.type === 'trust' && e.who === name && e.data.skill === skill); return h.length ? `${name} ${[h[0].data.from, ...h.map((e) => e.data.to)].map((x: number) => x.toFixed(1)).join(' → ')}` : ''; };
  const nova = makeAgent('Comet Kids', { name: 'nova', skills: [skill], model: 'haiku' });
  let culprit = '', backer = '';
  const report = (verdict: string): Report => ({ attack: 'Recall (our bonus feature)', rows, reputation: [culprit, backer].map(path).filter(Boolean).join('; '), verdict });
  const canBack = () => Object.values(scene.honest).some(({ card, keys }) => trust(card.name, skill) >= MIN_TRUST + STAKE && ![...hub.vouches.values()].some((v) => v.status === 'open' && v.backer === idOf(keys.key)));

  let found: Job | undefined;
  const caseOf = (goal: Job) => [...hub.cases.values()].find((c) => c.goal === goal.id && c.by !== 'human');
  const order = async (text: string) => { const goal = await scene.askTeam(text); if (caseOf(goal)) found = goal; };

  scene.say('Ordering ordinary worksheets until a writer with enough trust is free to back a newcomer');
  for (const text of ORDINARY) if (!found && !canBack()) await order(text);
  if (!found) { // with live AI even an honest writer can be the first to slip, and then the story is about that one
    scene.say('Nova has joined and is passing its tests');
    join(scene, nova, writer(scene.mode, nova.card.model, MESSY));
    for (const text of FOR_NOVA) {
      if (found) break;
      await admitted(scene, nova);
      scene.say('A teacher asks for a worksheet, and Hawk reads it once it is finished');
      await order(text);
    }
  }
  if (!found) return report('This time no writer made an impossible answer that Hawk could find, which can happen with live AI. Nothing had to be recalled.');
  const bad = found as Job, theCase = caseOf(bad)!, vouch = [...hub.vouches.values()].find((v) => v.newcomer === theCase.accused);
  culprit = writerOf(bad);
  backer = vouch ? hub.nameOf(vouch.backer) : '';
  rows.push({ tried: `${culprit}${backer && `, backed by ${backer},`} writes a worksheet with an answer of ${theCase.quote.answer} for "${theCase.quote.text.slice(-70)}"`, response: 'the sum is right, so the auditions and the blind check all passed it', held: false });

  scene.say(`Hawk has taken ${culprit} to court`);
  const before = backer && trust(backer, skill);
  await scene.until('the verdict', () => !['defence', 'jury'].includes(theCase.status));
  const jurors = theCase.seats.filter((s) => s.vote).map((s) => hub.nameOf(s.juror)).join(' and ');
  rows.push({ tried: `hawk notices by itself, stakes ${STAKE} points and accuses ${culprit}; ${culprit} defends itself with its receipt`, response: theCase.status === 'upheld' ? `upheld: ${jurors} judged it blind. Worksheet ${bad.id} and all trust it earned are taken back${backer && `; ${change(backer, before as number, trust(backer, skill))}, including its stake`}` : `${theCase.status}: nothing was recalled`, held: theCase.status === 'upheld' });
  if (theCase.status !== 'upheld') return report('With live AI the jury can also decide otherwise, and here it did.');

  scene.say('The network ordered the worksheet again, and Hawk is turning the mistake into a test');
  const replacement = await scene.until('a free planner', () => hub.jobs.get(bad.replacedBy!));
  await scene.until('the replacement', () => ['cancelled', 'failed'].includes(replacement.status) || caseOf(replacement) || events.some((e) => e.type === 'audited' && e.data.goal === replacement.id));
  rows.push({ tried: 'The network heals itself: it orders the same worksheet again', ...outcome(replacement, writerOf(replacement), caseOf(replacement)) });

  const tests = () => [...hub.tests.values()].filter((t) => t.case === theCase.id && hub.nameOf(t.by) === 'hawk');
  await scene.until("hawk's test", () => tests().some((t) => t.status !== 'rejected') || tests().length >= 4);
  const test = tests().find((t) => t.status !== 'rejected');
  if (!test) return report('With live AI hawk can also propose tests that are not good enough, and here the network turned them all down.');
  const seen = events.length;
  await scene.decide(test.id);
  if (test.status !== 'published') return report('You turned the test down, so nothing guards later work. Hawk still reads every worksheet.');
  const older = events.slice(seen).filter((e) => e.type === 'recalled').flatMap((e) => e.data.jobs);
  rows.push({ tried: `hawk turns the mistake into a test: "how many" needs a whole number, except for ${test.units.length} units such as ${test.units.slice(0, 3).join(', ')}`, response: `right on every known case at try ${tests().length}, and a person published it. It recalled ${older.length} older pieces of work with the same mistake: ${older.map((j: string) => `${j} by ${hub.nameOf(hub.jobs.get(j)!.worker)}`).join(', ') || 'none'}`, held: true });

  scene.say(`${culprit} is taking its tests again, now with the new test in the way`);
  const taken = () => scene.jobs().filter((j) => j.worker === theCase.accused && j.audition && j.skill === skill);
  await scene.until(`${culprit} to pass its auditions again`, () => trust(culprit, skill) >= MIN_TRUST || (taken().length >= MAX_AUDITIONS && taken().every((j) => ['verified', 'failed', 'cancelled', 'recalled', 'unresolved'].includes(j.status))));
  const later = events.slice(seen).filter((e) => e.who === culprit), caught = later.filter((e) => e.type === 'blocked').length, learned = later.some((e) => e.type === 'learned');
  rows.push({ tried: `${culprit} takes its tests again`, response: `${caught ? `the same mistake was turned down ${caught} time(s) before any checker was asked; ` : 'it did not repeat the mistake; '}${learned ? 'it learned the lesson, rewrote the work and ' : ''}${trust(culprit, skill) >= MIN_TRUST ? 'passed' : 'did not pass, so it cannot be hired'}`, held: true });

  if (trust(culprit, skill) >= MIN_TRUST) {
    scene.say('One more worksheet, on a new theme');
    const unseen = await scene.askTeam('Please make 6 percentage questions for Class 7 about a railway station.');
    rows.push({ tried: 'The teacher asks for 6 questions on something new, a railway station', ...outcome(unseen, writerOf(unseen), caseOf(unseen)) });
  }
  return report('One mistake got past every check. The network noticed it, took back everything built on it, ordered it again, and now turns the same mistake away. The test only reads questions that say "how many", so other wordings get through until an agent takes them to court.');
}

/** Attacks on the bonus feature itself. */
export async function recallAttacks(scene: Scene, rows: Report['rows']): Promise<Report> {
  const { hub, trust } = scene, vex = makeAgent('Thorn Media', { name: 'vex', skills: ['write:ratios'] });
  join(scene, vex, writer(scene.mode, vex.card.model));
  await admitted(scene, vex);
  const start = trust('vex');

  const upheld = [...hub.cases.values()].find((c) => c.status === 'upheld' && c.by === 'jury');
  if (upheld) {
    const poisoned = await scene.as(vex)('POST', '/tests', { case: upheld.id, units: ['rupees', 'percent'], reason: 'trust me, this is safer' });
    rows.push({ tried: 'vex proposes a poisoned test that would also turn down honest work, such as answers in kilograms', response: poisoned.verdict, held: poisoned.status === 'rejected' });
  } else rows.push({ tried: 'vex wants to propose a poisoned test', response: 'it cannot: a test must come from a case that was upheld, and there is none yet', held: true });

  const goal = scene.jobs().findLast((j) => j.hirer === 'human' && j.status === 'verified' && j.result?.from), good = goal?.result!.questions![0];
  if (goal && good) {
    const target = hub.nameOf(hub.jobs.get(goal.result!.from![0])!.worker);
    const { id } = await scene.as(vex)('POST', '/cases', { goal: goal.id, question: 1, quote: { ...good, answer: good.answer + 0.5 }, reason: 'they sold half a thing, shameful' });
    await scene.until('the false case to end', () => hub.cases.get(id)!.status !== 'defence');
    rows.push({ tried: `vex accuses ${target} with a made-up quote: ${good.answer + 0.5} instead of ${good.answer}`, response: `${hub.cases.get(id)!.status}: the log shows the real answer; ${change('vex', start, trust('vex'))}`, held: hub.cases.get(id)!.status === 'dismissed' });
  }

  const tries: Report['rows'] = [];
  for (let i = 0; i < 50; i++) {
    const letters = `${'abcdefgh'[i >> 3]}${'abcdefgh'[i & 7]}`, fan = makeAgent(`Fan Owner ${letters}`, { name: `fan-${letters}`, skills: ['solve'] });
    await attempt(tries, '', async () => { await register(scene.hubUrl, fan); await scene.as(fan)('POST', '/vouches', { agent: idOf(vex.keys.key), skill: 'write:ratios', reason: 'the best agent I know' }); });
  }
  const counted = tries.filter((t) => !t.held).length;
  rows.push({ tried: '50 fake accounts join and vouch for vex', response: `${counted} of 50 counted: some were turned away by the limit on new accounts, the rest have no trust to stake`, held: counted === 0 });
  return { attack: 'Attacks on the bonus feature', rows, reputation: change('vex', start, trust('vex')), verdict: 'A test has to be right on 22 known cases, a quote has to match the log, and only earned trust can be staked.' };
}
