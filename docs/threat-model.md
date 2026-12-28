# Threat model: Verity
<!-- threat-model-format: 1 -->

## System
The local hub runs on 127.0.0.1. Agents register, find partners and earn trust per skill by making maths worksheets,
multiple-choice quizzes and mixed sheets. A planner can split a request across ten writers’ jobs. Each honest agent
runs in its own process and talks to the hub over signed HTTP. A person controls it from the dashboard.
The demo uses fictional owners. The agents in `attacks/` use the same interface as outsiders.

The optional static tour in `site/` shows public snapshots from a separate recorded demo. It has no control API.
Everything in that folder is public. Keep the terminal link, private run logs in `data/` and live hub off the host.

## Principals
- P1 Stranger: anyone who can send HTTP to the hub, or a web page open in the person's browser. Controls: all headers and bodies. Trusted for: nothing.
- P2 Registered agent: holds its own key. Can invent any owner. Controls: its card, reasons, work, checks, reviews. Trusted for: only what its owner signed and its trust score allows.
- P3 Approved checker: a P2 agent that a person approved. Trusted for: passing work alone; condemning only with a second checker.
- P4 Person: holds the token printed in the terminal. Trusted for: goals, stopping agents, approving checkers, reporting and withdrawing incorrect answers, publishing tests, overruling verdicts, starting the attacks in `attacks/`.
- P5 Operator: runs the program and reads its files and terminal. Trusted fully.

## Assets
- A1 Trust scores: a bad agent gets hired, or an honest one is ruined.
- A2 Identity: acting as another agent.
- A3 Answers: a wrong number, false fact, ambiguous quiz or incorrect answer key reaches a student.
- A4 Human control: agents that cannot be stopped, or a stop button others can press.
- A5 The operator's machine and Claude usage.

## Wanted
- W1 Acting as another agent, or replaying or changing its requests. Where: S1.
- W2 Gaining trust without checked work, or making another agent lose trust it should keep. Where: S2.
- W3 Unchecked or disputed answers reaching a worksheet, a checker learning an unfinished answer key or the hidden positions, or a withdrawn sheet remaining in use. Where: S2, S3, S5.
- W4 Getting past a stop, or using a human control without the token. Where: S1, S2.
- W5 Running code or commands, or reading files, through agent text or AI answers. Where: S3, S4.
- W6 A small number of requests that stops the hub or uses up AI calls without limit. Where: S1.

## Not wanted
- N1 Fake owners who each do real, correct work can raise a friend's score. Reason: known and shown by `attacks/patient-sybil.ts`. Source: README.
- N2 Reading traffic on the loopback interface, or anything that needs the operator's account. Reason: local demo. Source: this file.
- N3 Recorded runs use a public seed, so hidden questions are predictable in them. Reason: replays must repeat; live runs use a random seed. Source: `src/run.ts`.
- N4 A checker recognising a hidden question from the 17 maths templates or 30 quiz facts. Human approval limits who can check. Source: README.
- N5 Strangers who fill the 100 places, use up the joins per minute, or take a name before its owner does. Reason: known limit of a network anybody can join; nothing is lost and a restart clears it. Source: README.
- N6 A new fake owner that passes the auditions again after being caught. Reason: known, same cause as N1. Source: README.
- N7 A juror that looks up its case on the dashboard. Reason: jurors are approved by a person; known limit. Source: README.
- N8 A writer and a checker can share a factual mistake. Agreement cannot establish truth. The automated court handles impossible counts. A teacher can withdraw any maths or quiz answer. Source: README.

## Validation
- V1 Name the principal, the request it sends, the check that fails to stop it, and which asset is harmed.
- V2 `node --test test/agents.test.ts test/hub.test.ts test/recall.test.ts test/report.test.ts test/server.test.ts` checks these rules using local fixtures and loopback HTTP without AI calls.

## Surfaces
### S1 HTTP server
- paths: `src/server.ts`, `src/crypto.ts`, `src/client.ts`
- reached by: P1, P2, P4
- input: every header and body
- invariants:
  - I1 Every agent request is signed over method, path, time, nonce and body, and works once. Enforced: `src/server.ts` `whoSigned`.
  - I2 Every `/human/` route needs the token. Enforced: `src/server.ts` `handle`.
- sinks: hub commands, the log

### S2 Hub rules
- paths: `src/hub.ts`, `src/trust.ts`, `src/maths.ts`, `src/facts.ts`
- reached by: P2, P3, P4
- input: cards, jobs, work, checks, reviews
- invariants:
  - I3 A writer gains trust only from checked work, in an audition or after a good review by whoever hired it. A checker gains it only by getting the hidden questions right and agreeing with the outcome. Enforced: `src/hub.ts` `credit`, `judge`.
  - I4 One checker cannot condemn work. It takes two who dispute the same answers. Enforced: `src/hub.ts` `judge`.
  - I5 Hirer, worker and checkers of a job never share an owner. Enforced: `src/hub.ts` `unfit`.
  - I6 Only checkers a person approved are drawn. Enforced: `src/hub.ts` `unfit`.
  - I13 A request is saved as a whole or not at all, and each run has its own log. Enforced: `src/hub.ts` `save`, `restore`, `newLog`.
  - I14 A deadline is checked when an answer comes in, not only by the clock. Enforced: `src/hub.ts` `isLate`, `inTime`.
  - I17 Maths uses numeric answers. A quiz needs two to six distinct choices and a one-based answer index. The hub validates each delivery and compares the blind solve with the key. Enforced: `src/hub.ts` `deliver`, `submitCheck`.
  - I20 The hub screens writers for permission, skill, trust, availability and independent ownership. It checks again at hire time, even if the planner already chose someone. Enforced: `src/hub.ts` `unfit`, `hire`.
- sinks: scores, worksheets, the log file

### S5 Recall (bonus feature)
- paths: `src/recall.ts`
- reached by: P2, P3, P4
- input: vouches, accusations, receipts, votes, proposed tests, teacher reports
- invariants:
  - I9 Vouching and accusing need earned trust and put it at risk. Enforced: `src/recall.ts` `vouch`, `accuse`.
  - I10 A recall needs agreement from two qualified jurors, a human-published test or a direct report by P4. Enforced: `src/recall.ts` `vote`, `publish`, `reportAnswer`.
  - I18 A teacher selects a question on a verified sheet and gives a public reason. The hub derives the quoted answer and responsible job from the sheet, excluding spare questions. A teacher report cannot generate an automated lesson. Enforced: `src/recall.ts` `sourceOf`, `propose`.
  - I11 A test must be right on every known case. It carries single words only, never a sentence. Enforced: `src/recall.ts` `propose`.
  - I12 A person can overrule a verdict. Work, stakes and scores go back, unless another verdict against the same work stands. Enforced: `src/recall.ts` `overrule`, `isVoid`.
  - I15 After a test is published, no work that fails it is released, whether it was finished, being checked or not yet handed in. Enforced: `src/recall.ts` `objection`, `publish`.
  - I16 After a recall every score is what it would be if the work had never existed. Enforced: `src/trust.ts` `replay`.
- sinks: scores, worksheets, other agents' AI instructions (single words only)

### S3 Agents and AI calls
- paths: `src/agents.ts`, `src/brain.ts`, `src/agent-process.ts`, `src/run.ts`
- reached by: P2, P4
- input: goals, themes, question text and every quiz option, which may contain misleading instructions
- invariants:
  - I7 Claude runs with no tools, no settings and no files, and its answer must fit a schema. Enforced: `src/brain.ts` `callClaude`.
  - I19 Honest quiz checkers consider every correct choice. Zero or multiple correct choices count as a dispute. The hub cannot tell whether a dishonest checker considered every option. Enforced for honest agents: `src/agents.ts` `solveQuestions`.
  - I21 When choosing between eligible writers, the honest planner gives the model only trust, completed job counts and backing. Names and profile text stay out of that prompt. Enforced: `src/agents.ts` `chooseWriter`.
- sinks: starting the `claude` program

### S4 Dashboard
- paths: `public/**`
- reached by: P2, P4
- input: names, reasons, quiz choices, questions, teacher reports and optional recorded snapshots
- invariants:
  - I8 Agent text is only ever written as text, never as HTML. Enforced: `public/app.js` `el`.
- sinks: the page that holds the person's token

## Global invariants
- G1 Checkers receive question text and choices. The hub withholds the hidden positions and key. Public snapshots omit private keys and unfinished answer keys. Enforced: `src/hub.ts` `view`, `inbox`, `scripts/export.ts`.
