import { setTimeout as sleep } from 'node:timers/promises';
import { canonical, newKeys, signRequest, signText, type Keys } from './crypto.ts';
import type { Card, Spec, Skill } from './hub.ts';
import type { Question } from './maths.ts';

export type Identity = { keys: Keys; card: Card; ownerSignature: string };
export type Call = (method: 'GET' | 'POST', path: string, body?: object) => Promise<any>;
export type Task = {
  id: string; skill?: Skill; spec?: Spec; audition?: boolean;
  questions?: string[]; forPerson?: boolean; left?: number; job?: string; agent?: string;
  work?: Question[]; quote?: Question;
  record?: { passed: number; taken: number; trust: number; yours: number };
};
export type Handler = (task: Task, call: Call, signal: AbortSignal) => Promise<void>;
/** Everything after `check` belongs to the bonus feature, see recall.ts. */
export type Handlers = { job: Handler; check?: Handler; defend?: Handler; jury?: Handler; audit?: Handler; teach?: Handler; vouch?: Handler };

/** What an owner does once per agent: make it a key, and sign a card saying what it may do. */
export function issueIdentity(owner: { name: string; keys: Keys }, about: Omit<Card, 'owner' | 'ownerKey' | 'key'>): Identity {
  const keys = newKeys();
  const card: Card = { ...about, owner: owner.name, ownerKey: owner.keys.key, key: keys.key };
  return { keys, card, ownerSignature: signText(owner.keys, canonical(card)) };
}

export class CallFailed extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export async function send(hubUrl: string, method: string, path: string, headers: Record<string, string>, body: string) {
  const res = await fetch(hubUrl + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body || undefined });
  const value: any = await res.json();
  if (!res.ok) throw new CallFailed(res.status, value.error);
  return value;
}

export const connect = (hubUrl: string, keys: Keys): Call => (method, path, body) => {
  const text = body ? JSON.stringify(body) : '';
  return send(hubUrl, method, path, signRequest(keys, method, path, text), text);
};

export const register = (hubUrl: string, me: Identity) =>
  connect(hubUrl, me.keys)('POST', '/register', { card: me.card, ownerSignature: me.ownerSignature });

const INBOX = { job: 'jobs', check: 'checks', defend: 'cases', jury: 'seats', audit: 'audits', teach: 'mistakes', vouch: 'newcomers' };
const TO_REPLY = 5_000; // kept back from every deadline, so that slow AI answers and their retry end while handing a job back is still free
const MAX_FOR_STRANGERS = 150; // tasks and second tries in one run, so strangers and long failures cannot use up your Claude plan; what a person asked for is never held back

/** Joins the network, then works through its inbox until told to stop. Work that vanishes from the inbox is dropped at once. */
export async function runAgent(hubUrl: string, me: Identity, handlers: Handlers, signal: AbortSignal, tryAgain = 20_000) {
  const call = connect(hubUrl, me.keys);
  await register(hubUrl, me);
  const started = new Map<string, AbortController>();
  let forStrangers = 0;
  for (let failures = 0; !signal.aborted; ) {
    const inbox = await call('GET', '/inbox').catch((error) => {
      if (++failures === 5) throw error; // the hub is gone, so do not linger as an orphan process
    });
    if (!inbox) { await sleep(500); continue; }
    failures = 0;
    const tasks = (Object.keys(INBOX) as (keyof typeof INBOX)[]).flatMap((kind) => (inbox[INBOX[kind]] ?? []).map((t: Task) => [t, handlers[kind]])) as [Task, Handler | undefined][];
    const wanted = new Set(tasks.map(([t]) => t.id));
    for (const [id, control] of started) if (!wanted.has(id)) { control.abort(); started.delete(id); } // it may come back, such as a worksheet to read after a case
    for (const [task, handler] of tasks) {
      if (started.has(task.id) || !handler) continue;
      const control = new AbortController();
      started.set(task.id, control);
      const allowed = task.forPerson || ++forStrangers <= MAX_FOR_STRANGERS;
      const signal = task.left === undefined ? control.signal : AbortSignal.any([control.signal, AbortSignal.timeout(Math.max(0, task.left - TO_REPLY))]);
      (allowed ? handler(task, call, signal) : Promise.reject(new Error(`already did ${MAX_FOR_STRANGERS} tasks for strangers`))).catch(async (error) => {
        if (control.signal.aborted) return;
        console.error(`[${me.card.name}] ${task.id}: ${error.message}`);
        // Handing a job back is free, holding it until it is late costs trust.
        if (task.skill && !task.agent) return void await call('POST', `/jobs/${task.id}/answer`, {
          accept: false, reason: `I cannot finish this, so I am handing it back: ${error.message}`.slice(0, 300),
        }).catch(() => {});
        await sleep(tryAgain, undefined, { signal: control.signal }).catch(() => {}); // ends early if the task is taken away
        if (!control.signal.aborted && allowed && ++forStrangers <= MAX_FOR_STRANGERS) started.delete(task.id); // nobody else reads this worksheet, so one failed call must not be the end of it
      });
    }
    await sleep(150);
  }
  for (const control of started.values()) control.abort();
}
