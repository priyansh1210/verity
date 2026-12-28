// Does the blind check notice faulty quiz questions, and does it leave good ones alone? Run: node eval/facts.ts [hard] (about 65 Claude calls)
import { ownMistakes, solveQuestions, writeQuestions } from '../src/agents.ts';
import { FACTS } from '../src/facts.ts';
import { asked, evaluate, sameAnswer, type Question } from '../src/maths.ts';

/** Faulty on purpose, to see whether a checker notices: several right choices, none, or the wrong one marked. */
const FAULTY: [string, string[], number][] = [
  ['Which of these is a prime number?', ['9', '7', '15', '11'], 2], ['Which of these animals lays eggs?', ['Hen', 'Cow', 'Crocodile', 'Dog'], 1],
  ['Which country shares a border with India?', ['Nepal', 'Japan', 'Bangladesh', 'Spain'], 1], ['Which of these is a noble gas?', ['Oxygen', 'Neon', 'Argon', 'Hydrogen'], 2],
  ['Which planet has rings?', ['Saturn', 'Uranus', 'Mars', 'Venus'], 1], ['Who was a Mughal emperor?', ['Akbar', 'Ashoka', 'Jahangir', 'Shivaji'], 1],
  ['What is the capital of Australia?', ['Sydney', 'Melbourne', 'Perth', 'Brisbane'], 1], ['Which planet is closest to the Sun?', ['Venus', 'Earth', 'Mars', 'Jupiter'], 1],
  ['Who wrote Hamlet?', ['Charles Dickens', 'Mark Twain', 'Jane Austen', 'Leo Tolstoy'], 1], ['How many bones does an adult human have?', ['106', '306', '186', '256'], 1],
  ['What is the capital of Turkey?', ['Istanbul', 'Ankara', 'Izmir', 'Bursa'], 1], ['Which is the largest hot desert?', ['Gobi', 'Sahara', 'Thar', 'Kalahari'], 1],
  ['Who invented the World Wide Web?', ['Bill Gates', 'Tim Berners-Lee', 'Steve Jobs', 'Vint Cerf'], 1], ['Which gas is most common in the air?', ['Oxygen', 'Nitrogen', 'Carbon dioxide', 'Helium'], 1],
];
const THEMES = process.argv[2] === 'hard' ? ['current world records', 'who holds which office in India today', 'firsts in Indian history', 'the tallest, longest and biggest things', 'who really invented what', 'dates of battles and treaties', 'number of moons of each planet', 'cricket statistics', 'exceptions in biology', 'myths people believe', 'latest Nobel prizes', 'population and area of countries'] : ['planets and space missions', 'Mughal emperors', 'rivers of India', 'the human body', 'cricket records', 'famous inventions and inventors', 'animals', 'the Indian constitution', 'chemical elements', 'world capitals', 'books and their authors', 'the freedom struggle in India', 'computers and the internet', 'festivals of India', 'volcanoes and earthquakes'];
const signal = AbortSignal.timeout(280_000), queue: (() => Promise<void>)[] = [], lines: string[] = [], totals: Record<string, number> = {};
const add = (what: string, n: number) => { totals[what] = (totals[what] ?? 0) + n; };

/** Which questions a solver disputes, the way the hub decides it: several right choices ("2,3") or none ("0") never equal the one that was marked. */
const disputed = async (model: string, questions: Question[]) => {
  const { expressions } = await solveQuestions('live', model, questions.map(asked), signal);
  return questions.filter((q, i) => !sameAnswer(evaluate(expressions[i] ?? ''), q.answer));
};

for (const theme of THEMES) queue.push(async () => {
  const { questions, note } = await writeQuestions('live', 'sonnet', { topic: 'quiz', count: 10, theme, level: 8 }, signal);
  if (!questions.length) return void lines.push(`${theme}: turned down: ${note}`);
  const own = await ownMistakes('live', 'sonnet', questions, signal), kept = questions.filter((q) => !own.includes(q.text));
  const [sonnet, opus] = await Promise.all([disputed('sonnet', kept), disputed('opus', kept)]);
  add('written', questions.length); add('dropped by the writer itself', own.length); add('disputed by a sonnet checker', sonnet.length); add('disputed by an opus checker', opus.length);
  lines.push(...kept.filter((q) => sonnet.includes(q) || opus.includes(q)).map((q) => `${theme}: ${asked(q)} KEY ${q.answer}`));
});
const faulty = FAULTY.map(([text, choices, answer]) => ({ text, choices, answer }));
const sound = FACTS.map(([text, right, ...wrong], i) => { const choices: string[] = [...wrong]; choices.splice(i % 4, 0, right); return { text, choices, answer: (i % 4) + 1 }; });
for (const model of ['opus', 'sonnet', 'haiku']) queue.push(async () => {
  const [caught, alarms] = await Promise.all([disputed(model, faulty), disputed(model, sound)]);
  lines.push(`${model}: disputes ${caught.length} of ${faulty.length} planted faults, and ${alarms.length} of the hub's own ${sound.length} facts${[...faulty.filter((q) => !caught.includes(q)), ...alarms].map((q) => `\n    ${asked(q)}`).join('')}`);
});
await Promise.all(Array.from({ length: 5 }, async () => { for (let job; (job = queue.shift());) await job(); })); // at most ten calls at once
console.log(Object.entries(totals).map(([k, n]) => `${k}: ${n}`).join('\n'), `\n\n${lines.join('\n')}`);
