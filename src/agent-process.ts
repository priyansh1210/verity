import { text } from 'node:stream/consumers';
import { auditor, planner, solver, writer } from './agents.ts';
import { runAgent } from './client.ts';

// Each honest agent is its own process. Its key arrives on stdin, so no private key is written to disk or shown in a process list.
const { hubUrl, me, mode, audits } = JSON.parse(await text(process.stdin));
const [skill] = me.card.skills;
const make = skill === 'plan' ? planner : skill === 'solve' ? (audits ? auditor : solver) : writer;
await runAgent(hubUrl, me, make(mode, me.card.model), new AbortController().signal).catch((error) => {
  console.error(`[${me.card.name}] ${error.message}`);
  process.exit(1);
});
