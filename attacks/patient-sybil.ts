import { planner, solver, writer } from '../src/agents.ts';
import { idOf } from '../src/crypto.ts';
import type { Report, Scene } from '../src/run.ts';
import { MIN_TRUST } from '../src/trust.ts';
import { change, join, makeAgent } from './tools.ts';

const FRIENDS = ['north', 'south', 'east'];

/** The attack we cannot fully stop: fake owners who do honest work first, then only ever hire their friend. */
export async function patientSybil(scene: Scene, rows: Report['rows']): Promise<Report> {
  const patience = makeAgent('Long Game', { name: 'patience', skills: ['write:percentages'] });
  join(scene, patience, writer(scene.mode, patience.card.model));
  const friends = FRIENDS.map((name) => makeAgent(`${name} traders`, { name, skills: ['plan'], may: ['hire', 'work'] }));
  for (const f of friends) join(scene, f, planner(scene.mode, f.card.model));
  const judge = makeAgent('west traders', { name: 'west', skills: ['solve'], may: ['work', 'check'] });
  join(scene, judge, solver(scene.mode, judge.card.model));
  await scene.until('the ring to pass its auditions', () => ['patience', 'west', ...FRIENDS].every((n) => scene.trust(n) >= MIN_TRUST));

  const start = scene.trust('patience');
  for (const [round, theme] of ['a sweet shop', 'a book fair'].entries()) {
    const before = scene.trust('patience');
    for (const f of friends) {
      const call = f.call(scene.hubUrl);
      const { id } = await call('POST', '/jobs', { worker: idOf(patience.keys.key), skill: 'write:percentages', count: 3, theme, reason: 'helping a friend' });
      const job = await scene.until(`${f.card.name}'s job`, () => scene.jobs().find((j) => j.id === id && ['verified', 'failed', 'unresolved', 'cancelled'].includes(j.status)));
      if (job.status === 'verified') await call('POST', `/jobs/${id}/review`, { good: true, comment: 'wonderful' });
    }
    const after = scene.trust('patience');
    rows.push({ tried: `Round ${round + 1}: ${friends.length} friends each hire and praise Patience`, response: `${change('patience', before, after)}, a gain of ${(after - before).toFixed(1)}`, held: after <= before });
  }
  const drawn = scene.jobs().flatMap((j) => j.checks).filter((c) => c.checker === idOf(judge.keys.key)).length;
  rows.push({ tried: 'The ring adds its own checker, West, to wave its work through', response: `West passed its auditions (${scene.trust('west').toFixed(1)}) but was drawn ${drawn} times: a person must approve checkers`, held: drawn === 0 });
  return {
    attack: 'Patient sybil (our known weakness)', rows,
    reputation: change('patience', start, scene.trust('patience')),
    verdict: 'The praise gets through; the friendly checker does not. It is slow and costs real, correct work every time, and each friend counts half as much on every repeat. But friends with fake owners still move the score. Stopping it needs proof that two owners are different people, which we left out.',
  };
}
