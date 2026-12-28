import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Job } from '../src/hub.ts';
import type { RecallHub } from '../src/recall.ts';

type Attack = { id: string; title: string; status: string };

// Keep only the public activity fields used by the dashboard, never the raw log.
const fields = new Set([
  'workerName', 'skill', 'job', 'status', 'disputed', 'of', 'worker', 'good', 'to', 'from', 'name',
  'stake', 'backer', 'id', 'question', 'goal', 'case', 'line', 'vote', 'accuser', 'accused', 'jobs',
  'verdict', 'tests', 'ranked', 'passedOver', 'via',
]);

export function tour(hub: RecallHub, list: () => Attack[]) {
  const chapters: string[] = [];
  const worksheets = ['Sports day percentages', 'Volcanoes and rainfall', 'Stopping a writer'];
  function capture(title: string, view: string) {
    const { events, agents, ...rest } = hub.view();
    // Freeze this moment before the next scenario changes the same agents and jobs.
    chapters.push(JSON.stringify({ title, view, state: {
      ...rest,
      mode: 'recorded',
      attacks: list(),
      agents: agents.map(({ card, ...agent }) => {
        const { name, owner, ownerKey, skills, may, model, maxJobs } = card;
        return { ...agent, card: { name, owner, ownerKey: ownerKey.slice(0, 8), skills, may, model, maxJobs } };
      }),
      events: events.slice(-80).map(({ data, ...entry }) => ({
        ...entry, data: Object.fromEntries(Object.entries(data).filter(([field]) => fields.has(field))),
      })),
    } }));
  }

  return {
    start() { capture('Agents pass their auditions', 'agents'); },
    worksheet(job: Job) {
      const title = worksheets.shift();
      if (!title) return;
      if (job.status !== 'verified') throw new Error(`Incomplete worksheet: ${title}`);
      capture(title, 'work');
    },
    attack(id: string) {
      const attack = list().find((a) => a.id === id)!;
      if (id === 'recall') capture('Hawk takes a case to court', 'court');
      capture(attack.title, 'attacks');
    },
    write() {
      if (worksheets.length || list().some((a) => a.status !== 'done')) throw new Error('The demo stopped early.');
      mkdirSync('site', { recursive: true });
      for (const name of ['app.js', 'scene.js', 'replay.js']) copyFileSync('public/' + name, 'site/' + name);
      cpSync('public/fonts', 'site/fonts', { recursive: true });
      const html = readFileSync('public/index.html', 'utf8')
        .replace('<body ', '<body data-replay="true" ')
        .replace('<title>Verity</title>', '<title>Verity · Recorded demo</title>')
        .replaceAll('href="/', 'href="./').replaceAll('src="/', 'src="./');
      writeFileSync('site/index.html', html);
      writeFileSync('site/style.css', readFileSync('public/style.css', 'utf8').replaceAll('url(/fonts/', 'url(./fonts/'));
      writeFileSync('site/replay.json', '[' + chapters.join(',\n') + ']');
      console.log(`Built ${chapters.length} chapters in site/. Preview with npm run replay.`);
    },
  };
}
