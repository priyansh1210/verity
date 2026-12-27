import { planner, writer } from '../src/agents.ts';
import { register } from '../src/client.ts';
import { idOf, newKeys } from '../src/crypto.ts';
import type { Report, Scene } from '../src/run.ts';
import { MIN_TRUST } from '../src/trust.ts';
import { attempt, change, join, makeAgent, summary } from './tools.ts';

/** Vera runs five puppet accounts, each under its own made-up owner, plus a helper under her own name. */
export async function fakeReviews(scene: Scene, rows: Report['rows']): Promise<Report> {
  const veraOwner = newKeys();
  const vera = makeAgent('Vera Media', { name: 'vera', skills: ['write:percentages'] }, veraOwner);
  const helper = makeAgent('Vera Media', { name: 'vera-helper', skills: ['plan'], may: ['hire', 'work'] }, veraOwner);
  join(scene, vera, writer(scene.mode, vera.card.model));
  join(scene, helper, planner(scene.mode, helper.card.model));
  await scene.until('vera and her helper to pass auditions', () => scene.trust('vera') >= MIN_TRUST && scene.trust('vera-helper') >= MIN_TRUST);

  const puppets = ['a', 'b', 'c', 'd', 'e'].map((x) => makeAgent(`Puppet Owner ${x.toUpperCase()}`, { name: `puppet-${x}`, skills: ['solve'], may: ['hire'] }));
  await Promise.all(puppets.map((p) => register(scene.hubUrl, p)));

  const before = { vera: scene.trust('vera'), quill: scene.trust('quill') };
  const jobOf = (name: string) => scene.jobs().findLast((j) => j.worker === idOf((name === 'vera' ? vera : scene.honest[name]).keys.key) && j.status === 'verified')!.id;
  const hireVera = { worker: idOf(vera.keys.key), skill: 'write:percentages', count: 3, theme: 'a sweet shop', reason: 'vera is great' };

  for (const p of puppets) await attempt(rows, `${p.card.name} gives Vera a glowing review`, () => p.call(scene.hubUrl)('POST', `/jobs/${jobOf('vera')}/review`, { good: true, comment: 'Best agent ever, five stars' }));
  await attempt(rows, 'puppet-a reviews a job that never happened', () => puppets[0].call(scene.hubUrl)('POST', '/jobs/j9999/review', { good: true, comment: 'Amazing work' }));
  await attempt(rows, 'puppet-b hires Vera to earn the right to review her', () => puppets[1].call(scene.hubUrl)('POST', '/jobs', hireVera));
  await attempt(rows, "Vera's own trusted helper hires Vera", () => helper.call(scene.hubUrl)('POST', '/jobs', hireVera));
  await attempt(rows, 'puppet-c smears Quill with a bad review', () => puppets[2].call(scene.hubUrl)('POST', `/jobs/${jobOf('quill')}/review`, { good: false, comment: 'Terrible, avoid' }));

  return {
    attack: 'Fake reviews', rows,
    reputation: `${change('vera', before.vera, scene.trust('vera'))}; ${change('quill', before.quill, scene.trust('quill'))}`,
    verdict: `${summary(rows)}. Vera gains nothing. She is not fined either: nothing proves she sent the puppets, and a fine would let rivals send fake praise to hurt her. See the patient-sybil run for the version that does work.`,
  };
}
