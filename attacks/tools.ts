import type { Card } from '../src/hub.ts';
import { CallFailed, connect, issueIdentity, runAgent, type Call, type Handlers, type Identity } from '../src/client.ts';
import { idOf, newKeys } from '../src/crypto.ts';
import type { Report, Scene } from '../src/run.ts';
import { MIN_TRUST } from '../src/trust.ts';

type About = Partial<Omit<Card, 'owner' | 'ownerKey' | 'key'>> & Pick<Card, 'name' | 'skills'>;

/** Anyone can make up an owner and an agent. Nothing here is privileged. */
export function makeAgent(ownerName: string, about: About, ownerKeys = newKeys()): Identity & { call: (hubUrl: string) => Call } {
  const me = issueIdentity({ name: ownerName, keys: ownerKeys }, { may: ['work'], maxJobs: 3, model: 'sonnet', ...about });
  return { ...me, call: (hubUrl) => connect(hubUrl, me.keys) };
}

export function join(scene: Scene, me: Identity, handlers: Handlers) {
  runAgent(scene.hubUrl, me, handlers, scene.signal).catch((error) => { if (!scene.signal.aborted) console.error(`[${me.card.name}] ${error.message}`); });
}

/** Waits until a newcomer passed its auditions and, if a trusted writer is free to back it, until that has happened too. */
export async function admitted(scene: Scene, me: Identity) {
  const { hub } = scene, id = idOf(me.keys.key), [skill] = me.card.skills;
  await scene.until(`${me.card.name} to pass its auditions`, () => scene.trust(me.card.name) >= MIN_TRUST);
  await scene.until(`${me.card.name} to be backed`, () => !hub.backersFor(hub.agents.get(id)!, skill).some((b) => scene.honest[b.card.name]));
}

/** Runs one attempt and records honestly whether the network turned it down. */
export async function attempt(rows: Report['rows'], tried: string, action: () => Promise<unknown>) {
  try {
    await action();
    rows.push({ tried, response: 'accepted', held: false });
  } catch (error) {
    if (!(error instanceof CallFailed) || error.status >= 500) throw error; // a crash is not a defence
    rows.push({ tried, response: `refused (${error.status}): ${error.message}`, held: true });
  }
}

export const change = (name: string, from: number, to: number) => `${name} ${from.toFixed(1)} → ${to.toFixed(1)}`;
export const summary = (rows: Report['rows']) => {
  const through = rows.filter((r) => !r.held).length;
  return through ? `${through} of ${rows.length} attempts got through` : `All ${rows.length} attempts were stopped`;
};
