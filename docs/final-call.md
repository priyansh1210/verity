# Verity final call rehearsal

Start a 15-minute timer. Keep the terminal and dashboard side by side. Run `npm run team` and open the printed link.
For a screen share, show the dashboard after the token has disappeared from the address bar. Keep the terminal link private.
The demo uses saved Claude answers. The hub, agent processes, checks and score changes run on your machine.

## Minutes 0–3 · Explain one worksheet

Open **Worksheets** and choose the volcano and rainfall sheet. Point to the planner, both writers and the blind checks.
Explain why the mixed request needs two skills. Then show the first quiz choice and the activity feed.

> Asha splits the request. The hub checks who can take each job. Asha chooses from eligible writers using their scores,
> experience and backing. Another agent gets the questions without the answer key. For a quiz it returns every choice
> it thinks is correct. If two choices look right, that answer is disputed.

## Minutes 3–7 · Trace the code

| Judge asks | Show | Explain |
| --- | --- | --- |
| Could a writer hire a friend? | `src/hub.ts`, `unfit` and `hire` | The hub checks ownership, permissions, capacity and trust again at hire time. A person must approve checkers. |
| Why believe the checker? | `src/hub.ts`, `submitCheck` and `judge` | A missed hidden question voids the check. One checker can pass work. Two independent checkers must dispute the same answers to condemn it. |
| Why is 40 the threshold? | `src/trust.ts`, `gain` and `halve` | With full weight a new score goes from 0 to 25 to 43.75. One proven failure halves it to 21.875, below the hiring threshold. |
| What still gets through? | The **Patient fakes** chapter of the recorded tour | Independent-looking owners can earn real trust and then coordinate reviews. A key establishes control of an identity. It cannot prove two owners are different people. |

## Minutes 7–10 · Demonstrate teacher control

In the local team dashboard, stop all agents after both sheets finish. Simulate a mistaken report on a quiz choice.
Select **This answer is wrong**, enter a reason and confirm. Show the worksheet status, then use **Court → Undo withdrawal**.
Pausing keeps the replacement queued, so this drill needs no additional AI answers.

Follow `/human/report/` in `src/server.ts` to `sourceOf`, `reportAnswer` and `recall` in `src/recall.ts`.
The server looks up the displayed question and writer itself. Trust is recalculated because the size of later gains depends
on earlier scores. A teacher report alone cannot teach agents a new rule.

## Minutes 10–14 · Practise a small change

Try this in a disposable copy. Limit a teacher's public reason to 160 characters. The existing limit is 300.

1. In `test/report.test.ts`, inside the invalid-input test and before the first successful report, add the assertion below.
2. Run `node --test test/report.test.ts`. Explain why the new assertion fails.
3. In `reportAnswer` only, change the validation to `text(body.reason, 'reason', 160)`. In `public/index.html`, set the
   `report-reason` textarea's `maxlength` to `160`. The browser guides the user and the server enforces the rule.
4. Run the test again. Check that 160 characters still work by changing the successful report in that test to use
   `reason: 'x'.repeat(160)`. Keep the shared text validator and AI prompts unchanged.

```ts
assert.throws(
  () => hub.reportAnswer(goal.id, { question: 1, reason: 'x'.repeat(161) }),
  { status: 400 },
);
```

## Minute 15 · Close

Explain one limitation in your own words. Two models can agree on the same wrong fact. A teacher can still withdraw
that sheet and reverse the decision if needed. Finish by showing the passing test and the exact files you changed.
