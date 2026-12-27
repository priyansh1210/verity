// How often does each model set up a known-answer question correctly? Usage: node eval/solvers.ts [questions per model]
import { solveQuestions } from '../src/agents.ts';
import { asked, evaluate, knownAnswerQuestion, sameAnswer, TOPICS } from '../src/maths.ts';

const total = Number(process.argv[2] ?? 60), batch = 10;
const questions = Array.from({ length: total }, (_, i) => knownAnswerQuestion(TOPICS[i % TOPICS.length], Math.random));
await Promise.all(['haiku', 'sonnet', 'opus'].map(async (model) => {
  const start = Date.now(), wrong: string[] = [];
  const batches = Array.from({ length: Math.ceil(total / batch) }, (_, i) => questions.slice(i * batch, (i + 1) * batch));
  for (let i = 0; i < batches.length; i += 3) { // three at a time per model
    await Promise.all(batches.slice(i, i + 3).map(async (qs) => {
      const { expressions } = await solveQuestions('live', model, qs.map(asked), AbortSignal.timeout(60_000));
      qs.forEach((q, j) => { if (!sameAnswer(evaluate(expressions[j] ?? ''), q.answer)) wrong.push(`   ${asked(q)} | gave "${expressions[j]}", want ${q.answer}`); });
    }));
  }
  console.log(`${model}: ${total - wrong.length} of ${total} right in ${((Date.now() - start) / 1000).toFixed(0)} s\n${wrong.join('\n')}`);
}));
