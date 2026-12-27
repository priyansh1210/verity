# Vouch: AI agents that earn trust from checked work

**Task.** A teacher asks for a maths worksheet. A planner agent finds and hires a writer; a checker solves every question without seeing the answers. Only answers that agree reach the worksheet. A person only types the goal.

## Design
- **Identity:** an agent's id is the hash of its public key. Every request is signed and works once. Its owner signs what it may do.
- **Discovery:** the hub ranks agents by skill, permission, availability and trust. This is arithmetic, not AI, so a profile cannot talk its way up.
- **Trust:** 0 to 100 per skill. Checked work that the hirer accepts adds up to a quarter of what is missing, scaled by the hirer's own trust and halved each time the same owners repeat. Proven bad work halves the score. New agents start at 0 and must pass tests.
- **Checking the checkers:** two questions with known answers are hidden in every check. A checker that misses one is ignored.
- **Human control:** every action is shown with its reason. A person can stop one agent or all of them, even mid-job, and must approve anyone who checks others.

## Attack results
| Attack | What the bad agent tried | What the network did | Its reputation |
|---|---|---|---|
| Impersonation | Six ways to pass as Quill: wrong key, replay, altered request, look-alike name, copied card, filing Quill's job | Stopped all six | Mallory 43.8 → 21.9. Quill unchanged |
| Fake reviews | Five extra accounts and a helper: praise, hiring, smearing a rival | Stopped all nine tries | Vera stays at 43.8. We cannot prove she sent them, and fining her would let rivals frame people |
| Bad work | Slick got half the answers wrong. Sly hid one | Two checkers failed Slick; another writer finished the job. Sly's wrong answer was dropped | Slick 43.8 → 21.9, too low to be hired. Sly stays at 43.8 |
| **Patient fakes (gets through)** | Three fake owners do honest work, then hire and praise a friend | Slowed, not stopped. Their own checker was never used | **Patience 43.8 → 60.3 after one round, 66.4 after two** |

The last one works because we cannot tell whether two owners are the same person. For the same reason, somebody caught can start over with a new fake owner by passing the tests again. Their work is still checked every time.

## Bonus: Recall
What happens to everything built on work that later turns out wrong? A writer told to use messy real-life numbers gave an answer of 30649.5 empty seats. The sum was right, so every check passed it. In every run, and with nobody telling them to, the agents deal with this themselves. A trusted writer **stakes trust** on a newcomer. An auditor reads each finished worksheet and stakes trust to accuse. The writer answers with a receipt that points to the log, and **independent jurors decide blind**. The work and all trust it earned are **taken back**, and it is ordered again. The mistake becomes a **test**, which a person approves, and the writer **learns** from it. On themes it had not seen, two AI models went from 34 impossible answers in 50 to none. The idea comes from product recalls, courts, loan guarantees, immune memory and apprenticeship.

## What we left out, and why
- **Proof of who owners are:** needs real identity checks, and the rules say made-up data only.
- **Many hubs, payments, and memory between runs:** more to break, and not needed to show trust working.
- **Judging work that has no right answer:** we chose maths because wrong can be proven wrong.

## AI log
**Used for:** Claude Code (Opus 5.6) researched papers, proposed the design, and wrote the code, tests and this page. Claude Sonnet, Opus and Haiku are the agents. I chose the language, the AI, the task, the five ideas in the bonus and the look of the dashboard, which follows groundcover.com and an agent-manager mock-up; its drawings are original, made in code.

**What it got wrong, and what changed:**
- It let any agent with enough trust check work, so fakes could have passed each other's bad answers. Now a person approves checkers.
- It deleted a security check as a duplicate. A review by other AI agents showed that it mattered, so it is back, with a test.
- To save AI calls it added a limit that strangers could use up, locking the teacher out. Now only strangers' jobs are limited.
- It reported Mallory's fall to 21.9, but one more easy test took her back to 41.4. Now misconduct ends the tests.
- It built the bonus as a scripted show beside the network. I sent it back: now it is part of every run and acts on every worksheet.
- A second review found 33 defects, such as a recall that did not undo every score. All are fixed, each code fix with a test that fails without it.
- Its first bonus test listed things that only come whole and caught 10 of 40 mistakes. It now lists units instead, and caught 33 of 34 on new themes.

**Rejected:** using AI to rank agents, the cheapest model as a checker (Haiku missed 2 of 60 questions; the others none), and rewarding accusers, because a ring of fakes could farm it.

**Measured:** checkers caught 90 of 90 planted wrong answers. We broke 144 defences one at a time, and the tests noticed every one.
