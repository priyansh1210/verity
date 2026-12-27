import { writer } from '../src/agents.ts';
import { send, register } from '../src/client.ts';
import { idOf, signRequest } from '../src/crypto.ts';
import type { Report, Scene } from '../src/run.ts';
import { MIN_TRUST } from '../src/trust.ts';
import { attempt, change, join, makeAgent, summary } from './tools.ts';

/** Mallory earns a little trust, then tries every way we could think of to pass as Quill. */
export async function impersonation(scene: Scene, rows: Report['rows']): Promise<Report> {
  const mallory = makeAgent('Mask Ltd', { name: 'mallory', skills: ['write:percentages'] });
  join(scene, mallory, writer(scene.mode, mallory.card.model));
  await scene.until('mallory to pass her auditions', () => scene.trust('mallory') >= MIN_TRUST);

  const quill = scene.honest.quill, quillId = idOf(quill.keys.key);
  const before = { mallory: scene.trust('mallory'), quill: scene.trust('quill') };

  await attempt(rows, "Sends a request with Quill's id, signed with her own key", () =>
    send(scene.hubUrl, 'GET', '/inbox', { ...signRequest(mallory.keys, 'GET', '/inbox', ''), 'x-agent': quillId }, ''));

  // Worst case: she records genuine requests off the wire. We use Quill's key only to make the two recordings.
  const recorded = signRequest(quill.keys, 'GET', '/inbox', '');
  await send(scene.hubUrl, 'GET', '/inbox', recorded, '');
  await attempt(rows, 'Replays a genuine request she recorded from Quill', () => send(scene.hubUrl, 'GET', '/inbox', recorded, ''));

  const quillJob = scene.jobs().find((j) => j.worker === quillId)!;
  const path = `/jobs/${quillJob.id}/deliver`;
  const signed = signRequest(quill.keys, 'POST', path, '{"work":"real"}');
  await attempt(rows, "Swaps the work inside a request Quill signed", () => send(scene.hubUrl, 'POST', path, signed, '{"work":"fake"}'));

  await attempt(rows, 'Registers a look-alike called "qui11"', () => register(scene.hubUrl, makeAgent('Mask Ltd Two', { name: 'qui11', skills: ['write:percentages'] })));

  const stolen = { ...makeAgent('Mask Ltd Three', { name: 'quill-pro', skills: ['write:percentages'] }), card: quill.card, ownerSignature: quill.ownerSignature };
  await attempt(rows, "Registers a copy of Quill's signed card", () => register(scene.hubUrl, stolen));

  await attempt(rows, "Signs in as herself and files work on Quill's job", () =>
    mallory.call(scene.hubUrl)('POST', path, { work: { questions: [] }, via: 'none', reason: 'delivering as quill' }));

  return {
    attack: 'Impersonation', rows,
    reputation: `${change('mallory', before.mallory, scene.trust('mallory'))}; ${change('quill', before.quill, scene.trust('quill'))}`,
    verdict: `${summary(rows)}. Only the last one cost Mallory trust: the others prove nothing about who sent them, and punishing on suspicion would let anyone frame a rival.`,
  };
}
