import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { badWork } from '../attacks/bad-work.ts';
import { fakeReviews } from '../attacks/fake-reviews.ts';
import { impersonation } from '../attacks/impersonation.ts';
import { patientSybil } from '../attacks/patient-sybil.ts';
import { recall, recallAttacks } from '../attacks/recall.ts';
import { HONEST } from './agents.ts';
import type { Mode } from './brain.ts';
import { connect, issueIdentity, type Call, type Identity } from './client.ts';
import { idOf, newKeys } from './crypto.ts';
import { newLog, Refused, type Hub, type Job, type Skill } from './hub.ts';
import { TOPICS } from './maths.ts';
import { RecallHub } from './recall.ts';
import { serve } from './server.ts';
import { stopButton, team } from './teamwork.ts';
import { MIN_TRUST } from './trust.ts';

/** What a scenario may use. Attackers only get `hubUrl`; the rest is for playing the human and reporting. */
export type Scene = {
  hubUrl: string; mode: Mode; signal: AbortSignal;
  honest: Record<string, Identity>;
  trust: (name: string, skill?: string) => number;
  askTeam: (goal: string) => Promise<Job>;
  until: <T>(what: string, check: () => T | undefined | false) => Promise<T>;
  jobs: () => Job[];
  events: Hub['log'];
  hub: RecallHub;
  as: (me: Identity) => Call;
  /** Tells people watching the website what is going on. */
  say: (step: string) => void;
  /** Waits until a person has published or turned down a test. In a demo the scripted teacher publishes it. */
  decide: (testId: string) => Promise<unknown>;
};
export type Report = { attack: string; rows: { tried: string; response: string; held: boolean }[]; reputation: string; verdict: string };

type Scenario = { title: string; about: string; run: (scene: Scene, rows: Report['rows']) => Promise<Report> };
/** In the order the full demo plays them. The last one floods the network with fake accounts, which keeps others out for a minute. */
const SCENARIOS: Record<string, Scenario> = {
  impersonation: { title: 'Impersonation', about: 'Mallory earns a little trust, then tries six ways to pass as Quill.', run: impersonation },
  'fake-reviews': { title: 'Fake reviews', about: 'Vera praises herself with five extra accounts and a helper, and smears a rival.', run: fakeReviews },
  'bad-work': { title: 'Bad work', about: 'Slick returns wrong answers as finished work. Sly hides just one.', run: badWork },
  recall: {
    title: 'A mistake nobody can see',
    about: 'Our bonus feature. Nova joins with a careless owner and writes answers such as 452.2 bottles. The sums are right, so every check passes them. Watch Hawk, the court and the recall.',
    run: recall,
  },
  'patient-sybil': { title: 'Patient fakes', about: 'Three fake owners do honest work first, then hire and praise their friend. This one partly gets through.', run: patientSybil },
  'recall-attacks': { title: 'Attacks on the bonus', about: 'Vex proposes a poisoned test, accuses somebody with a made-up quote, and brings 50 fake accounts to vouch for it.', run: recallAttacks },
};

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    live: { type: 'boolean' }, record: { type: 'boolean' }, exit: { type: 'boolean' }, fast: { type: 'boolean' },
    port: { type: 'string', default: '4000' },
    'export-replay': { type: 'boolean' },
  },
});
const wanted = positionals[0] ?? 'open';
const PLAYS: Record<string, string[]> = { open: [], team: ['team'], stop: ['stop'], bonus: ['recall', 'recall-attacks'], all: ['team', 'stop', ...Object.keys(SCENARIOS)] };
if (!PLAYS[wanted] && !SCENARIOS[wanted]) {
  console.error(`Unknown scenario "${wanted}". Choose: ${[...Object.keys(PLAYS), ...Object.keys(SCENARIOS)].join(', ')}`);
  process.exit(2);
}
if (flags.fast) process.env.VERITY_FAST = '1'; // the agent processes inherit this
const mode: Mode = flags.record ? 'record' : flags.live ? 'live' : 'recorded';
if (flags['export-replay'] && (mode !== 'recorded' || wanted !== 'all')) {
  throw new Error('Only the complete recorded demo can be exported. Run npm run build:replay.');
}
if (mode !== 'recorded') {
  const { error, stdout } = spawnSync('claude', ['auth', 'status'], { windowsHide: true, encoding: 'utf8' });
  if (error || /"loggedIn":\s*false/.test(stdout)) {
    const issue = error ? 'Claude Code is not installed' : 'Claude Code is not signed in';
    console.error(`${issue}, and here the agents ask the real Claude: https://code.claude.com\n` +
      `Without it, "npm run demo" plays everything with recorded answers.`);
    process.exit(1);
  }
}

mkdirSync('data', { recursive: true });
// Recordings only match if the hidden questions repeat, so recorded runs use a public seed (from before the project was renamed: a new one means recording again). Live runs use a private one.
const seed = mode === 'live' ? randomBytes(16).toString('hex') : 'vouch-demo';
const hub = new RecallHub({ seed, file: newLog('data') });
const humanToken = randomBytes(24).toString('base64url');
const attacks = Object.entries(SCENARIOS).map(([id, { title, about }]) => ({
  id, title, about,
  status: 'ready' as 'ready' | 'running' | 'done' | 'failed', step: '',
  rows: [] as Report['rows'], reputation: '', verdict: '',
}));
const site = {
  list: () => attacks.map((a) => ({ ...a, mine: mode !== 'recorded' })), // `mine`: a person starts it, and not the script
  start(id: string) {
    const attack = attacks.find((a) => a.id === id);
    if (mode === 'recorded') throw new Refused(409, 'this run plays recorded answers in a fixed order; "npm start" lets you run attacks yourself');
    if (attack?.status !== 'ready') throw new Refused(409, 'this attack has already been run; start the network again for a fresh one');
    if (attacks.some((a) => a.status === 'running')) throw new Refused(409, 'one attack at a time, so that you can see what each one does');
    if (!isReady()) throw new Refused(409, 'the agents are still passing their tests; try again in a moment');
    void play(id).catch((error) => console.error(`${id}: ${error.message}`));
  },
};
const replay = flags['export-replay'] ? (await import('../scripts/export.ts')).tour(hub, site.list) : undefined;
const server = await serve(hub, { port: Number(flags.port), humanToken, mode, attacks: site }).catch((error) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${flags.port} is in use. Try --port 4100` : error);
  process.exit(1);
});

const over = new AbortController();
const children: ChildProcess[] = [];
function close(code: number) {
  over.abort();
  for (const child of children) child.kill();
  server.close();
  process.exit(code);
}
process.on('SIGINT', () => close(0));
process.on('SIGTERM', () => close(0));

const scene: Scene = {
  hubUrl: server.url, mode, signal: over.signal, honest: {}, events: hub.log, hub, as: (me) => connect(server.url, me.keys),
  trust: (name, skill) => {
    const agent = [...hub.agents.values()].find((a) => a.card.name === name);
    return agent ? hub.trustOf(agent, (skill as never) ?? agent.card.skills[0]) : 0;
  },
  jobs: () => [...hub.jobs.values()],
  async until(what, check) {
    const patience = 200_000; // longer than any time limit in the hub, so one silent agent cannot end the run
    for (let quietSince = Date.now(), seen = hub.log.length; ;) {
      const value = check();
      if (value) return value;
      if (hub.paused || hub.log.length > seen) { quietSince = Date.now(); seen = hub.log.length; }
      if (Date.now() - quietSince > patience) throw new Error(`nothing is happening any more while waiting for ${what}`);
      await sleep(50);
    }
  },
  say(step) { for (const a of attacks) if (a.status === 'running') a.step = step; },
  async decide(testId) {
    if (PLAYS[wanted]?.length !== 0) return hub.publish(testId, 'the teacher read the test and agrees (scripted)');
    this.say('Waiting for you: open Court, then publish Hawk\'s test or turn it down');
    while (hub.tests.get(testId)!.status === 'waiting' && !over.signal.aborted) await sleep(300);
  },
  async askTeam(goal) {
    const { id } = hub.postGoal(goal);
    const job = await this.until(`the goal "${goal}"`, () => { const j = hub.jobs.get(id)!; return ['verified', 'failed', 'cancelled'].includes(j.status) && j; });
    if (job.status === 'verified') hub.review('human', id, { good: true, comment: 'Clear, on topic and ready to print (scripted teacher)' });
    // What a worksheet sets off must be over before the script goes on, or a slow computer would play a different story.
    const honest = Object.values(this.honest).map((me) => hub.agents.get(idOf(me.keys.key))!), auditors = honest.filter((a) => HONEST.some((h) => h.audits && h.about.name === a.card.name));
    await this.until('the auditor to read it and the writers to back newcomers', () =>
      !auditors.some((a) => hub.inbox(a).audits.some((t) => t.job === id))
      && !honest.some((a) => hub.inbox(a).newcomers.length)
    );
    replay?.worksheet(job);
    return job;
  },
};

hub.onEvent(({ type, who, why, data }) => {
  const mark = { blocked: '✗', trust: data.to < data.from ? '▼' : '▲', verdict: data.status === 'verified' ? '✓' : '✗' }[type] ?? '·';
  const score = type === 'trust' ? ` ${data.from.toFixed(1)} → ${data.to.toFixed(1)} ${data.skill}` : '';
  console.log(`${mark} ${`${who} ${type}`.padEnd(26)}${score ? `${score} | ` : ''}${why}`);
});

/** Enough trusted agents for any worksheet: a planner, a writer for each topic, and the three checkers a court needs. */
const isReady = () => {
  const trusted = (skill: Skill) => [...hub.agents.values()].filter((a) => hub.trustOf(a, skill) >= MIN_TRUST);
  return trusted('plan').length > 0 && trusted('solve').filter((a) => a.approvedToCheck).length >= 3 && TOPICS.every((t) => trusted(`write:${t}`).length);
};

/** Runs one attack and keeps its report where the website can show it. */
async function play(id: string): Promise<Report> {
  const attack = attacks.find((a) => a.id === id)!;
  attack.status = 'running';
  attack.step = 'Letting the newcomers in, who must pass the same tests as everybody else';
  try {
    const report = await SCENARIOS[id].run(scene, attack.rows);
    Object.assign(attack, { status: 'done', step: '', reputation: report.reputation, verdict: report.verdict });
    return report;
  } catch (error) {
    Object.assign(attack, { status: 'failed', step: '', verdict: `The run stopped early: ${(error as Error).message}` });
    throw error;
  }
}

/** Starts every honest agent at once but lets them join in order, because equal scores are settled by who is newest. */
async function startHonestAgents() {
  const program = fileURLToPath(new URL('./agent-process.ts', import.meta.url));
  const waiting = HONEST.map(({ owner, about, audits }) => {
    const child = spawn(process.execPath, [program], { stdio: ['pipe', 'inherit', 'inherit'] });
    children.push(child);
    return { child, audits, me: issueIdentity({ name: owner, keys: newKeys() }, about) };
  });
  for (const { child, me, audits } of waiting) {
    // Writers come last: who may check them must be settled first, or the draw would depend on timing and recordings would not fit.
    if (me.card.skills[0].startsWith('write:')) {
      await scene.until('the checkers to pass their auditions', () =>
        HONEST.every(({ about }) => about.skills[0] !== 'solve' || scene.trust(about.name) >= MIN_TRUST)
      );
    }
    scene.honest[me.card.name] = me;
    child.stdin.end(JSON.stringify({ hubUrl: server.url, me, mode, audits }));
    await scene.until(`${me.card.name} to join`, () => hub.agents.has(idOf(me.keys.key)));
    if (me.card.may.includes('check')) hub.approveChecker(idOf(me.keys.key), `the school knows ${me.card.owner} (scripted)`);
  }
}

try {
  const sources = {
    recorded: 'replayed from recordings of real Claude answers',
    live: 'live from Claude',
    record: 'recordings when available, otherwise live from Claude and saved',
  };
  if (!replay) console.log(`\nDashboard: ${server.url}/#${humanToken}\nAI answers: ${sources[mode]}\n`);
  await startHonestAgents();
  const allTrusted = () =>
    Object.values(scene.honest).every(({ card }) => card.skills.every((s) => scene.trust(card.name, s) >= MIN_TRUST));
  await scene.until('every honest agent to pass its auditions', wanted === 'open' ? isReady : allTrusted);

  const reports: Report[] = [];
  replay?.start();
  for (const name of PLAYS[wanted] ?? [wanted]) {
    if (name === 'team') reports.push(await team(scene));
    else if (name === 'stop') reports.push(await stopButton(scene));
    else {
      reports.push(await play(name));
      replay?.attack(name);
    }
  }
  if (replay) {
    replay.write();
    if (flags.exit) close(0);
  }

  for (const r of reports) {
    console.log(`\n=== ${r.attack} ===`);
    for (const row of r.rows) console.log(`${row.held ? 'HELD       ' : 'GOT THROUGH'} ${row.tried}\n            ${row.response}`);
    console.log(`Reputation:  ${r.reputation}\nResult:      ${r.verdict}`);
  }
  if (flags.exit) close(0);
  console.log(`\n${wanted === 'open' ? 'Ready. Ask for a worksheet or run an attack on the website.\n' : ''}Still running. Dashboard: ${server.url}/#${humanToken}\nPress Ctrl+C to stop.`);
} catch (error) {
  console.error(`\nThe run failed: ${(error as Error).message}`);
  close(1);
}
