import { FACTS } from './facts.ts';

/** Works out + - * / ( ) by code, so no agent is trusted to do arithmetic. Returns null if it is not a sum. */
export function evaluate(expression: string): number | null {
  if (expression.length > 200) return null;
  const tokens = expression.match(/\d+(?:\.\d+)?|[-+*/()]|\S/g) ?? [];
  let i = 0;
  const real = (v: number) => { if (!Number.isFinite(v)) throw new Error('divided by zero'); return v; }; // at once, because 1 / (1 / 0) would look like 0
  const factor = (): number => {
    const t = tokens[i++];
    if (t === '-') return -factor();
    if (t === '(') {
      const v = sum();
      if (tokens[i++] !== ')') throw new Error('missing )');
      return v;
    }
    if (t === undefined || !/^\d/.test(t)) throw new Error('expected a number');
    return Number(t);
  };
  const product = (): number => {
    let v = factor();
    while (tokens[i] === '*' || tokens[i] === '/') v = real(tokens[i++] === '*' ? v * factor() : v / factor());
    return v;
  };
  const sum = (): number => {
    let v = product();
    while (tokens[i] === '+' || tokens[i] === '-') v = tokens[i++] === '+' ? v + product() : v - product();
    return v;
  };
  try {
    const v = sum();
    return i === tokens.length ? real(v) : null;
  } catch {
    return null;
  }
}

/** Answers are given to two decimals, and 0.005 rounds up as it does at school. The first rounding removes what computers add, such as 1.005 * 100 = 100.49999999999999. */
const hundredths = (n: number) => Math.sign(n) * Math.round(Number((Math.abs(n) * 100).toPrecision(12))) + 0; // + 0 makes -0 an ordinary 0
export const sameAnswer = (a: number | null, b: number) => a !== null && hundredths(a) === hundredths(b);

/** Maths has a number as its answer. Any other subject offers choices, and the answer is the number of the right one, so code can compare it too. */
export type Question = { text: string; answer: number; choices?: string[] };
/** The question as somebody who has to answer it sees it. */
export const asked = ({ text, choices }: Question) => (choices ? `${text} Choices: ${choices.map((c, i) => `(${i + 1}) ${c}`).join(' ')}` : text);
type Pick = <T>(from: readonly T[]) => T;

const NAMES = ['Riya', 'Kabir', 'Meera', 'Arjun', 'Zoya', 'Dev', 'Anika', 'Ishaan'] as const;
const TENS = [20, 30, 40, 50, 60, 70, 80, 90] as const;
const SMALL = [2, 3, 4, 5, 6, 7, 8, 9] as const;

/**
 * Known-answer questions, built fresh from numbers each time so there is no list to leak or memorise.
 * Adding a topic here is all it takes for the network to offer it.
 */
const GENERATORS = {
  percentages: [
    (p) => { const x = p(TENS), n = p(SMALL) * 100; return { text: `${p(NAMES)} scored ${x}% in a test marked out of ${n}. How many marks did they get?`, answer: (x * n) / 100 }; },
    (p) => { const x = p([10, 20, 25, 50]), n = p(SMALL) * 40; return { text: `A bag priced at ₹${n} is sold at a ${x}% discount. What is the sale price in rupees?`, answer: n - (n * x) / 100 }; },
    (p) => { const x = p([10, 20, 25, 50]), n = p(SMALL) * 60; return { text: `A club had ${n} members and grew by ${x}%. How many members does it have now?`, answer: n + (n * x) / 100 }; },
  ],
  ratios: [
    (p) => {
      const a = p([2, 3, 4]), b = p([5, 7, 9]), k = p(SMALL);
      return {
        text: `${p(NAMES)} and a friend share ${(a + b) * k} stickers in the ratio ${a}:${b}. How many stickers are in the larger share?`,
        answer: b * k,
      };
    },
    (p) => {
      const a = p(SMALL), k = p([3, 4, 5]), c = p([12, 15, 18]);
      return {
        text: `${a} notebooks cost ₹${a * c}. How many rupees do ${a * k} notebooks cost at the same rate?`,
        answer: a * k * c,
      };
    },
    (p) => {
      const a = p([2, 3]), b = p([5, 7]), k = p(SMALL);
      return {
        text: `A drink mixes syrup and water in the ratio ${a}:${b}. How many cups of water go with ${a * k} cups of syrup?`,
        answer: b * k,
      };
    },
  ],
  averages: [
    (p) => {
      const a = p(TENS), b = p(TENS), c = p(TENS);
      return {
        text: `${p(NAMES)} scored ${a}, ${b} and ${c} in three quizzes. What is the average score, to two decimals?`,
        answer: Math.round(((a + b + c) / 3) * 100) / 100,
      };
    },
    (p) => {
      const m = p(TENS), n = p([4, 5, 6]), x = m + p([6, 12, 18]);
      return {
        text: `The average of ${n} numbers is ${m}. One more number, ${x}, is added. What is the total of all ${n + 1} numbers?`,
        answer: m * n + x,
      };
    },
    (p) => { const n = p([3, 4, 5]), m = p(TENS); return { text: `The average weight of ${n} parcels is ${m} kg. What is their total weight in kg?`, answer: n * m }; },
  ],
  /** Any other maths. */
  maths: [
    (p) => { const [a, b] = p([[3, 8], [2, 5], [3, 4], [5, 6], [2, 3]] as const), k = p(SMALL) * 10; return { text: `What is ${a}/${b} of ${b * k}?`, answer: a * k }; },
    (p) => { const l = p(TENS), w = p(SMALL); return { text: `A rectangular garden is ${l} m long and ${w} m wide. How many metres of fence go all the way around it?`, answer: 2 * (l + w) }; },
    (p) => { const b = p(SMALL) * 2, h = p(SMALL); return { text: `A triangle has a base of ${b} cm and a height of ${h} cm. What is its area in square centimetres?`, answer: (b * h) / 2 }; },
    (p) => { const v = p(TENS), t = p([2, 3, 4, 2.5]); return { text: `A bus drives at ${v} km per hour for ${t} hours. How many kilometres does it travel?`, answer: v * t }; },
    (p) => {
      const x = p(SMALL), a = p(SMALL), b = p(TENS);
      return {
        text: `${p(NAMES)} thinks of a number, multiplies it by ${a} and adds ${b}. The result is ${a * x + b}. What is the number?`,
        answer: x,
      };
    },
    (p) => {
      const m = p(SMALL) * 1000, r = p([4, 5, 8, 10]), t = p([2, 3, 4]);
      return {
        text: `₹${m} is lent at ${r}% simple interest per year. How many rupees of interest are due after ${t} years?`,
        answer: (m * r * t) / 100,
      };
    },
    (p) => { const n = p(SMALL), c = p([12, 15, 18, 25]); return { text: `${p(NAMES)} buys ${n} pens at ₹${c} each and pays with a ₹500 note. How many rupees come back?`, answer: 500 - n * c }; },
    (p) => { const a = p(TENS), b = p([35, 45, 55, 65]); return { text: `Two angles of a triangle are ${a}° and ${b}°. How many degrees is the third angle?`, answer: 180 - a - b }; },
  ],
  /** Any other subject. */
  quiz: [
    (p) => { const [text, right, ...wrong] = p(FACTS), at = p([1, 2, 3, 4]), choices: string[] = [...wrong]; choices.splice(at - 1, 0, right); return { text, choices, answer: at }; },
  ],
} satisfies Record<string, ((pick: Pick) => Question)[]>;

export type Topic = keyof typeof GENERATORS;
export const TOPICS = Object.keys(GENERATORS) as Topic[];

export function knownAnswerQuestion(topic: Topic, random: () => number): Question {
  const pick: Pick = (from) => from[Math.floor(random() * from.length)];
  return pick(GENERATORS[topic] as ((pick: Pick) => Question)[])(pick);
}
