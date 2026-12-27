/**
 * The whole reputation rule. Scores run from 0 to 100 and are kept per skill.
 *
 *   Good work, checked and accepted:  score += STEP x (100 - score) x weight
 *   Bad work, proven by two checkers: score /= 2
 *
 * Trust rises slowly and falls fast. A new name starts at 0 and has to pass the auditions again.
 * shortcut: with a new fake owner that is all it costs to start over; real owner checks are the way to raise the price
 */
export const STEP = 0.25;

/** Needed to be hired, to hire, or to check. Two passed auditions give 43.75; one proven failure then gives 21.9. */
export const MIN_TRUST = 40;

/**
 * Two passes are enough to be hired; the spares are there because honest models slip (we measured 2 misses in 60).
 * Counted per owner and skill, so registering more agents does not buy more. They end for good after one failed real job or proven misconduct.
 */
export const MAX_AUDITIONS = 4;

/** The hub's auditions and the human's own goals count in full. */
export const FULL_WEIGHT = 1;

export const gain = (score: number, weight: number) => score + STEP * (100 - score) * weight;
export const halve = (score: number) => score / 2;

/** A review is worth what the reviewer has earned, and half as much each time the same two owners deal again. */
export const reviewWeight = (reviewerTrust: number, earlierCredits: number) => (reviewerTrust / 100) * 0.5 ** earlierCredits;

/** What an agent puts at risk when it vouches for a newcomer or accuses somebody (see recall.ts). */
export const STAKE = 10;

/** What can happen to a score: `by` is a weight for a gain and a number of points for a loss. */
export type Step = { op: 'gain' | 'lose'; by: number } | { op: 'halve' };
export const take = (score: number, s: Step) => (s.op === 'gain' ? gain(score, s.by) : s.op === 'lose' ? Math.max(0, score - s.by) : halve(score));

/** A logged step and what it was for. `recount` only says what a score became after `replay` worked it out again. */
export type Change = {
  n: number; id: string; skill: string; from: number; to: number; op: Step['op'] | 'recount'; by?: number;
  hirer?: string; pair?: string; job?: string; case?: string; stake?: string; misconduct?: true;
};

/**
 * Works out every score from the first change on. Leave changes out, and the result is what it would be if they had never happened:
 * a review counts for what its author had earned by then, and for how often the two owners had dealt before.
 */
export function replay(changes: Change[]): Map<string, number> {
  const scores = new Map<string, number>(), deals = new Map<string, number>();
  for (const c of changes) {
    if (c.op === 'recount') continue;
    const key = `${c.id} ${c.skill}`, earlier = deals.get(c.pair!) ?? 0;
    if (c.pair) deals.set(c.pair, earlier + 1);
    const by = c.pair ? reviewWeight(scores.get(`${c.hirer} plan`) ?? 0, earlier) : c.by!;
    scores.set(key, take(scores.get(key) ?? 0, { op: c.op, by }));
  }
  return scores;
}
