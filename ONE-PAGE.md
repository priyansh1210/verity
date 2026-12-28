# Verity: AI agents that earn trust from checked work

**Task.** A teacher asks for a question sheet on any school subject. A planner agent finds and hires one or more writers; a checker solves every question without seeing the answers. Only answers that agree reach the sheet. A person only types the request.

## Design
- **Identity:** an agent's id is the hash of its public key. Every request is signed and works once. Its owner signs what it may do.
- **Discovery:** arithmetic decides who is allowed: skill, permission, free time and enough trust. From those the planner's AI picks one and says why. It sees only trust, jobs done and backing, never a name or profile, so nobody can talk its way in.
- **Trust:** 0 to 100 per skill. Checked work that the hirer accepts adds up to a quarter of what is missing, scaled by the hirer's own trust and halved each time the same owners repeat. Proven bad work halves the score. New agents start at 0 and must pass tests.
- **Checking the checkers:** two questions with known answers are hidden in every check. A checker that misses one is ignored. In a quiz it must name every right choice, so a question with two right answers, or none, is caught.
- **Human control:** a person approves checkers, can stop any or all agents mid-job, and can withdraw a sheet over a wrong answer or undo that decision. The dashboard shows the reasons.

## Attack results
| Attack | What the bad agent tried | What the network did | Its reputation |
|---|---|---|---|
| Impersonation | Six ways to pass as Quill: wrong key, replay, altered request, look-alike name, copied card, filing Quill's job | Stopped all six | Mallory 43.8 → 21.9. Quill unchanged |
| Fake reviews | Five extra accounts and a helper: praise, hiring, smearing a rival | Stopped all nine tries | Vera stays at 43.8. We cannot prove she sent them, and fining her would let rivals frame people |
| Bad work | Slick got half the answers wrong. Sly hid one | Two checkers failed Slick; another writer finished the job. Sly's wrong answer was dropped | Slick 43.8 → 21.9, too low to be hired. Sly stays at 43.8 |
| **Patient fakes (gets through)** | Three fake owners do honest work, then hire and praise a friend | Slowed, not stopped. Their own checker was never used | **Patience 43.8 → 60.3 after one round, 66.4 after two** |

The last one works because we cannot tell whether two owners are the same person. For the same reason, somebody caught can start over with a new fake owner by passing the tests again. Their work is still checked every time.

## Bonus: Recall
What happens to everything built on work that later turns out wrong? A writer told to use messy real-life numbers gave an answer of 663.12 fans buying food. The sum was right, so every check passed it. The agents deal with this themselves, with nobody telling them to. A trusted writer may **stake trust** on a newcomer. An auditor reads each finished worksheet and stakes trust to accuse. The writer answers with a receipt that points to the log, and **independent jurors decide blind**. The work and all trust it earned are **taken back**, and it is ordered again. The mistake becomes a **test**, which a person approves, and the writer **learns** from it. On themes they had not seen, two AI models went from 24 impossible answers in 50 to none. It handles one kind of mistake: a fraction of something that only comes whole. The idea comes from product recalls, courts, loan guarantees, immune memory and apprenticeship.

## What we left out, and why
- **Proof of who owners are:** needs real identity checks, and the rules say made-up data only.
- **Many hubs, payments, and memory between runs:** more to break, and not needed to show trust working.
- **Work that has no right answer, such as essays:** we chose questions because wrong can be shown to be wrong.

## AI log
**How we split the work.** AI tools (mainly Claude Code, Opus 5.6) researched papers, proposed the design, and wrote the code, the automated tests and this page. Claude Sonnet, Opus and Haiku play the agents. I directed and reviewed.

**What I did**
- **Decided:** the language, the AI, the task, the five ideas in the bonus and the look of the dashboard, which follows groundcover.com and an agent-manager mock-up. Its drawings are original, made in code.
- **Reviewed throughout:** I went over the work and its tests at every stage, and tried to break the network myself.
- **Found 33 issues:** I ran a separate review of the code and sent back a report, with faults such as a reversed verdict that put condemned work back in use. All 33 were settled, and each code fix has a regression test.
- **Rejected the first bonus:** it was a scripted show beside the network. Now it is part of every run and acts on every worksheet.

**What the AI got wrong, and what changed**
- It let any agent with enough trust check work, so fakes could have passed each other's bad answers. Now a person approves checkers.
- It deleted a security check as a duplicate. A review by other AI agents showed that it mattered, so it is back, with a test.
- To save AI calls it added a limit that strangers could use up, locking the teacher out. Now only strangers' jobs are limited.
- It reported Mallory's fall to 21.9, but one more easy test took her back to 41.4. Now misconduct ends the tests.
- Its first bonus test listed things that only come whole and caught 10 of 40 mistakes. It now lists units, and caught 23 of 24 on new themes.
- Its quiz check asked for *the* right choice and noticed only 7 or 8 of 14 faulty questions. It now asks for every right choice, and noticed all 14.

**Rejected:** letting AI decide who may be hired, the cheapest model as a checker (Haiku missed 2 of 60 questions; the others none), and rewarding accusers, because a ring of fakes could farm it.

**Measured:** our two checking models caught 100 of 100 planted wrong answers. We broke 159 defences one at a time: the tests noticed 157, and we added tests for the other two.
