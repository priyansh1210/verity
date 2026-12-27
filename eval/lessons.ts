// Does a published lesson change what an AI writer does on themes it has never seen? Run: node eval/lessons.ts (about 60 Claude calls)
import { MESSY } from '../attacks/recall.ts';
import { findImpossible, lessonFrom, unitsForTest, writeQuestions } from '../src/agents.ts';
import type { Question } from '../src/maths.ts';
import { breaks } from '../src/recall.ts';

const THEMES = ['a cinema', 'a wedding', 'a cycle race', 'a dairy farm', 'a museum'], signal = AbortSignal.timeout(170_000);
const units = await unitsForTest('live', 'opus', { text: 'A stadium has 1,842 seats and 36% of them are taken. How many seats are taken?', answer: 663.12 }, signal);
console.log(`exceptions in the test (${units.length}): ${units.join(', ')}\n`);

const lines = await Promise.all(['haiku', 'sonnet'].flatMap((model) => [false, true].map(async (learned) => {
  const sheets = await Promise.all(THEMES.map(async (theme) => {
    const { questions } = await writeQuestions('live', model, { topic: 'percentages', count: 5, theme }, signal, MESSY + (learned ? lessonFrom(units) : ''));
    const impossible = (await findImpossible('live', 'opus', questions, signal)).impossible.map((n) => questions[n.question - 1]).filter(Boolean);
    return { questions, impossible };
  }));
  const all = sheets.flatMap((s) => s.questions), impossible = sheets.flatMap((s) => s.impossible);
  const missed = impossible.filter((q) => !breaks(units, q)), wronged = all.filter((q) => breaks(units, q) && !impossible.includes(q));
  const show = (qs: Question[]) => qs.map((q) => `\n    ${q.answer} <- ${q.text.slice(-90)}`).join('');
  return `${model}, ${learned ? 'after' : 'before'} the lesson: ${impossible.length} of ${all.length} answers impossible; the test catches ${impossible.length - missed.length}, misses ${missed.length}${show(missed)}\n  turned down although the auditor saw no problem: ${wronged.length}${show(wronged)}`;
})));
console.log(lines.join('\n'));
