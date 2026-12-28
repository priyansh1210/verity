// Agents choose their own names, reasons and questions, so everything here is written with textContent, never as HTML.
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
};
const svg = (className, size, parts) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({ class: className, viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true' })) node.setAttribute(k, v);
  for (const part of parts) node.appendChild(document.createElementNS(node.namespaceURI, 'use')).setAttribute('href', `#${part}`);
  return node;
};
const icon = (name) => svg('icon', 16, [`i-${name}`]);

// The human's token arrives in the link's # part, which browsers never send to a server.
const replay = document.body.dataset?.replay === 'true';
if (!replay && location.hash.length > 1) {
  sessionStorage.setItem('token', location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
}
const token = replay ? null : sessionStorage.getItem('token');

const notice = (text) => { $('notice').textContent = text; $('notice').hidden = !text; };

async function human(path, body) {
  if (replay) return false;
  const res = await fetch(`/human/${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  notice(res?.ok ? '' : res ? (await res.json()).error : 'The network is not running.');
  return Boolean(res?.ok);
}

function reportAnswer(job, question, answer) {
  const dialog = $('report-dialog'), form = $('report-form'), reason = $('report-reason');
  $('report-question').textContent = `${job.id} · Question ${question}. ${job.result.questions[question - 1].text} Answer: ${answer}`;
  $('report-error').textContent = '';
  reason.value = '';
  $('report-cancel').onclick = () => dialog.close();
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!reason.value.trim()) {
      $('report-error').textContent = 'Please give a reason.';
      return;
    }
    $('report-submit').disabled = true;
    try {
      if (await human(`report/${job.id}`, { question, reason: reason.value })) {
        dialog.close();
        refresh();
      } else $('report-error').textContent = $('notice').textContent;
    } finally { $('report-submit').disabled = false; }
  };
  dialog.showModal();
  reason.focus();
}

const THRESHOLD = 40;
const skillName = (skill) => ({ plan: 'plans worksheets', solve: 'solves blind', 'write:maths': 'writes any maths', 'write:quiz': 'writes quizzes on any subject' }[skill] ?? `writes ${skill.slice(6)}`);

/** The animal is drawn from the name, which the hub keeps unique, and what it holds shows its job. It is decoration: the keys are the proof. */
const ANIMALS = ['badger', 'dog', 'owl', 'fox', 'cat', 'bear', 'rabbit', 'penguin', 'raccoon', 'panda', 'koala', 'tiger'];
const roles = new Map(); // agent name -> planner, writer or checker
const roleOf = (card) => ({ plan: 'planner', solve: 'checker' }[card.skills[0]] ?? 'writer');
function face(name) {
  if (!roles.has(name)) return el('span', { className: 'face plain' }, icon({ hub: 'tick', human: 'person' }[name] ?? 'ask'));
  const mix = [...name].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 304290) >>> 8; // with this start, agents that work together in the demo are different animals
  return el('span', { className: `face tone-${mix % 5}` }, svg('', 100, ['f-body', `f-${ANIMALS[mix % 12]}`, `f-${roles.get(name)}`]));
}

const plate = (left, right) => el('div', { className: 'plate' }, el('span', { textContent: left }), el('span', { textContent: right }));
const label = (textContent) => el('p', { className: 'label', textContent });

function meter(skill, value) {
  const bar = el('div', { className: 'fill' });
  bar.style.width = `${value}%`;
  const track = el('div', { className: value < THRESHOLD ? 'track low' : 'track' }, bar, el('div', { className: 'mark' }));
  for (const [k, v] of Object.entries({ role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': value.toFixed(1), 'aria-label': `trust: ${skillName(skill)}` })) track.setAttribute(k, v);
  return el('div', { className: 'skill' }, el('span', { textContent: skillName(skill) }), el('strong', { textContent: value.toFixed(1) }), track);
}

const POWERS = { hire: ['star', 'Hire', 'No hiring'], work: ['pencil', 'Work', 'No work'], check: ['tick', 'Check', 'No checks'] };
function agentCard(agent) {
  const { card } = agent;
  const stop = el('button', { textContent: agent.stopped ? 'Resume' : 'Stop', className: agent.stopped ? 'stop' : 'stop danger', onclick: () => human(agent.stopped ? 'resume' : 'stop', { target: agent.id, reason: 'pressed on the dashboard' }) });
  stop.setAttribute('aria-label', `${stop.textContent} ${card.name}`);
  const powers = Object.entries(POWERS).map(([power, [picture, yes, no]]) => (card.may.includes(power) ? el('li', { className: power }, icon(picture), yes) : el('li', { className: 'off' }, no)));
  const canCheck = card.may.includes('check');
  const approve = canCheck && !agent.approvedToCheck ? el('button', { className: 'approve', onclick: () => human('approve', { target: agent.id, reason: 'approved on the dashboard' }) }, icon('plus'), 'Approve as a checker') : null;
  const history = agent.history.slice(-12).reverse().map((h) => el('li', { textContent: `${skillName(h.skill)}: ${h.from.toFixed(1)} → ${h.to.toFixed(1)}. ${h.why}` }));
  return el('article', { className: `agent${agent.stopped ? ' stopped' : ''}${history.length ? '' : ' small'}` },
    plate('Agent', `#${String(agent.number).padStart(3, '0')}`),
    el('div', { className: 'who' }, el('div', {}, el('h3', { textContent: card.name }), el('p', { textContent: agent.stopped ? 'Stopped' : `${roles.get(card.name)}${history.length ? '' : ` for ${card.owner}`}` })), face(card.name)),
    el('div', { className: 'body' },
      label('Trust'), ...card.skills.map((s) => meter(s, agent.trust[s] ?? 0)),
      label('Allowed to'), el('ul', { className: 'powers' }, ...powers),
      canCheck ? el('p', { className: 'hint', textContent: agent.approvedToCheck ? 'A person approved it as a checker.' : 'Cannot check until a person approves it.' }) : null, token ? approve : null,
      label('Identity'), el('p', { className: 'hint', textContent: `Owned by ${card.owner} (owner key ${card.ownerKey.slice(0, 8)}) · agent key ${agent.id.slice(0, 8)} · model ${card.model} · up to ${card.maxJobs} jobs at once` }),
      history.length ? el('details', {}, el('summary', { textContent: `Why this score (${agent.history.length} changes)` }), el('ul', {}, ...history)) : null),
    token ? stop : null);
}

const PROGRESS = { offered: 'A planner is reading it', accepted: 'Agents are working', verified: 'Finished and checked', cancelled: 'Not completed', failed: 'Not completed', recalled: 'Recalled · Do not use this worksheet' };
const CREW = { offered: 'asked to write', accepted: 'writing now', checking: 'being checked', verified: 'wrote it', failed: 'failed the check', unresolved: 'could not be settled', cancelled: 'did not finish', recalled: 'work recalled' };
const member = (name, did) => el('li', {}, face(name), el('div', {}, el('strong', { textContent: name }), el('span', { textContent: did })));
function goalCard(job) {
  const editable = token && job.status === 'verified';
  const questions = (job.result?.questions ?? []).map((q, i) => {
    const answer = q.choices ? `(${q.answer}) ${q.choices[q.answer - 1]}` : q.answer;
    const choices = q.choices?.map((choice, j) => el('li', { textContent: `(${j + 1}) ${choice}` }));
    const report = editable ? el('button', {
      className: 'report', textContent: 'This answer is wrong',
      ariaLabel: `This answer is wrong, question ${i + 1} of ${job.id}`,
      onclick: () => reportAnswer(job, i + 1, answer),
    }) : null;
    return el('li', {}, q.text, choices ? el('ul', { className: 'choices' }, ...choices) : null,
      el('div', { className: 'row' }, el('span', { className: 'answer', textContent: `Answer: ${answer}` }), report));
  });
  const review = editable && !job.reviewed ? el('div', { className: 'row' },
    el('button', { textContent: 'Good, credit the planner', onclick: () => human(`review/${job.id}`, { good: true, comment: 'approved on the dashboard' }) }),
    el('button', { textContent: 'Not what I wanted', onclick: () => human(`review/${job.id}`, { good: false, comment: 'turned down on the dashboard' }) })) : null;
  const linked = job.status === 'recalled' ? (job.replacedBy ? `The agents make it again as ${job.replacedBy}.` : 'Waiting for a free planner to make it again.')
    : job.replacedBy ? `A person put this back. ${job.replacedBy}, made to replace it, is finished too.` : job.replaces ? `Replaces ${job.replaces}, which was recalled.` : '';
  return el('article', { className: `goal ${job.status}` },
    plate('Worksheet', job.id),
    el('div', { className: 'title' }, el('p', { className: 'chip', textContent: PROGRESS[job.status] ?? job.status }), el('h3', { textContent: job.result?.title ?? job.goal }),
      job.result ? el('p', { textContent: `Asked: "${job.goal}"` }) : null),
    el('div', { className: 'body' }, linked ? el('p', { textContent: linked }) : null,
      label('Made by'), el('ul', { className: 'crew' }, member(job.worker, 'planned it'), ...job.crew.flatMap((c) => [member(c.worker, CREW[c.status]), ...c.checkers.map((name) => member(name, 'checked it blind'))])),
      job.note ? el('p', { textContent: `${job.worker} said: ${job.note}` }) : null,
      questions.length ? el('ol', {}, ...questions) : null, review));
}

// Vouches, cases and tests: the bonus feature.
const button = (label, path, target, reason) => token ? el('button', {
  textContent: label, ariaLabel: `${label}, ${target}`, onclick: () => human(path, { target, reason }),
}) : null;
const CASE = { defence: 'Waiting for the defence', jury: 'A jury is deciding', upheld: 'Upheld: the work was recalled', dismissed: 'Dismissed: the accuser lost trust', unresolved: 'No verdict, nobody is blamed', overruled: 'Overruled by a person' };
const TEST = { waiting: 'Passed all known cases, waiting for a person', published: 'Published: guards every delivery', rejected: 'Rejected', withdrawn: 'Withdrawn' };
const VOUCH = { open: 'still open', kept: 'given back', lost: 'lost, because its work was bad' };
const courtCard = (kind, title, names, ...lines) => el('article', { className: `court ${kind}` }, plate(kind, title.split(' ')[0].replace(':', '')),
  el('div', { className: 'title' }, el('div', { className: 'faces' }, ...names.map(face)), el('h3', { textContent: title })),
  el('div', { className: 'body' }, ...lines.map((l) => (typeof l === 'string' ? el('p', { textContent: l }) : l))));
const vouchCard = (v) => courtCard('vouch', `${v.id}: ${v.backer} vouched for ${v.newcomer}`, [v.backer, v.newcomer], `Stake of 10 points: ${VOUCH[v.status]}`);
function caseCard(c) {
  const teacher = c.by === 'human', { text, answer, choices } = c.quote;
  const title = teacher ? `Teacher report on ${c.goal}, question ${c.question}` : `${c.accuser} accuses ${c.accused}`;
  const decision = teacher ? (c.status === 'overruled' ? 'Report reversed' : 'Worksheet withdrawn') : CASE[c.status];
  return courtCard('case', `${c.id}: ${title}`, [c.accuser, c.accused],
    el('blockquote', { textContent: `"${text}" Answer quoted: ${choices ? choices[answer - 1] : answer}` }),
    teacher ? `Written by ${c.accused}. Teacher’s reason: ${c.reason}` : null,
    `${decision}.${c.jurors.length ? ` Judged blind by ${c.jurors.join(' and ')}.` : ''}`,
    ['upheld', 'dismissed'].includes(c.status)
      ? button(teacher ? 'Undo withdrawal' : 'Overrule this verdict', 'overrule', c.id, 'overruled on the dashboard') : null);
}
const testCard = (t) => courtCard('test', `${t.id}: a test from ${t.case}, proposed by ${t.by}`, [t.by], `${TEST[t.status]}.`, 'It turns down any "How many ..." answer that is not a whole number, except for units.', el('details', {}, el('summary', { textContent: `Units it knows (${t.units.length})` }), el('ul', { className: 'units' }, ...t.units.map((u) => el('li', { textContent: u })))),
  ...(t.status === 'waiting' ? [button(`Publish it (recalls ${t.recalls} older pieces of work)`, 'publish', t.id, 'published on the dashboard'), button('Turn it down', 'turn-down', t.id, 'turned down on the dashboard')] : []));

const ATTACK = { ready: 'Not run yet', running: 'Running now', done: 'Finished', failed: 'Stopped early' };
const attackCard = (a) => el('article', { className: `goal attack ${a.status}` }, plate('Attack', a.status),
  el('div', { className: 'title' }, el('p', { className: 'chip', textContent: ATTACK[a.status] }), el('h3', { textContent: a.title }), el('p', { textContent: a.about })),
  el('div', { className: 'body' }, a.step ? el('p', { textContent: a.step }) : null,
    a.rows.length ? el('ol', {}, ...a.rows.map((r) => el('li', { className: r.held ? '' : 'through' }, el('strong', { textContent: r.held ? 'Held' : 'Got through' }), el('p', { textContent: r.tried }), el('p', { className: 'hint', textContent: r.response })))) : null,
    a.reputation ? label('What happened to its trust') : null, a.reputation ? el('p', { textContent: a.reputation }) : null, a.verdict ? el('p', { textContent: a.verdict }) : null,
    a.mine && a.status === 'ready' ? button('Run it', 'attack', a.id, '') : null));

const KIND = { blocked: 'blocked', trust: 'trust' };
const SAYS = {
  'answer-reported': (d) => `reported question ${d.question} of ${d.goal} as wrong (${d.id})`,
  joined: () => 'joined the network', offered: (d) => `offered ${d.workerName} a job: ${skillName(d.skill)}`, accepted: (d) => `accepted ${d.job}`,
  'handed-back': (d) => `handed back ${d.job}`, delivered: (d) => `delivered ${d.job}`, cancelled: (d) => `cancelled ${d.job}`,
  searched: (d) => `searched for: ${skillName(d.skill)}`, 'check-asked': (d) => `sent ${d.job} for a blind check`, 'check-lapsed': (d) => `gave up on a check of ${d.job}`,
  checked: (d) => `checked ${d.job}: ${d.status === 'void' ? 'missed a hidden question, so this check is ignored' : `disputes ${d.disputed.length} of ${d.of}`}`,
  verdict: (d) => `ruled ${d.job} by ${d.worker} ${d.status}`, reviewed: (d) => `gave ${d.of} a ${d.good ? 'good' : 'bad'} review for ${d.job}`,
  trust: (d) => `${d.to < d.from ? 'lost' : 'gained'} trust: ${skillName(d.skill)} ${d.from.toFixed(1)} → ${d.to.toFixed(1)}`,
  blocked: () => 'was blocked', stopped: (d) => `stopped ${d.name}`, resumed: (d) => `resumed ${d.name}`, approved: (d) => `approved ${d.name} as a checker`, paused: () => 'stopped all agents',
  vouched: (d) => `vouched for ${d.name} with ${d.stake} points`, 'not-backed': (d) => `decided not to vouch for ${d.name}`, 'vouch-ended': (d) => `ended ${d.backer}'s vouch: stake ${d.status}`, accused: (d) => `accused ${d.name}: ${d.id}, about question ${d.question} of ${d.goal}`,
  defended: (d) => `answered ${d.case} with a receipt: log line ${d.line}`, 'jury-called': (d) => `called a jury for ${d.case}`, 'juror-drawn': (d) => `seated a juror for ${d.case}`, 'juror-late': (d) => `gave up on a juror for ${d.case}`,
  voted: (d) => `voted in ${d.case}: ${d.status === 'void' ? 'got a known question wrong, so this vote is ignored' : d.vote ? 'must be a whole number' : 'may be a fraction'}`, ruled: (d) => `ruled ${d.case} by ${d.accuser} against ${d.accused}: ${d.status}`,
  recalled: (d) => `recalled ${d.jobs.join(', ')}`, overruled: (d) => `overruled ${d.case}`, 'test-proposed': (d) => `proposed test ${d.id}: ${d.verdict}`, 'test-published': (d) => `published test ${d.id}`, 'test-turned-down': (d) => `turned down test ${d.id}`, audited: (d) => `read worksheet ${d.goal} and found nothing wrong`, learned: (d) => `learned ${d.tests.join(', ')} from ${d.from.join(', ')}`,
  unpaused: () => 'resumed all agents',
};
function feedItem(e) {
  const bad = ['blocked', 'recalled'].includes(e.type) || e.data.status === 'failed' || e.data.status === 'void' || (e.type === 'trust' && e.data.to < e.data.from);
  const item = el('li', { className: bad ? 'bad' : e.type === 'trust' ? 'good' : '' }, face(e.who),
    el('div', {}, el('strong', { textContent: e.who }), ` ${(SAYS[e.type] ?? (() => e.type))(e.data)}`), el('time', { textContent: new Date(e.at).toLocaleTimeString('en-GB') }),
    el('p', { textContent: `Why: ${e.why}` }));
  if (e.type === 'searched') {
    const ranked = e.data.ranked.map((r) => `${r.name} (${r.trust.toFixed(1)}${r.backing ? ` + ${r.backing} backing` : ''})`).join(', ') || 'nobody';
    const able = e.data.passedOver.filter((p) => !p.why.startsWith('does not offer')), others = e.data.passedOver.length - able.length;
    const passed = [...able.map((p) => `${p.name} (${p.why})`), ...(others ? [`${others} who do other work`] : [])].join(', ') || 'nobody';
    item.append(el('p', { textContent: `Ranked: ${ranked}. Passed over: ${passed}.` }));
  }
  if (e.data.via) item.append(el('p', { className: 'via', textContent: `AI: ${e.data.via}` }));
  item.dataset.kind = KIND[e.type] ?? 'work';
  return item;
}

/** Redraws only the cards that changed, so an open list or a focused button is not lost. */
const drawn = new Map();
function drawCards(box, items, make) {
  items.forEach((item, i) => {
    const text = JSON.stringify(item), old = drawn.get(item.id), node = old?.text === text ? old.node : make(item);
    let focused = -1;
    if (old && old.node !== node) {
      if (old.node.querySelector('details[open]')) node.querySelector('details').open = true;
      focused = [...old.node.querySelectorAll('button, summary')].indexOf(document.activeElement);
      old.node.replaceWith(node);
    }
    if (box.children[i] !== node) box.insertBefore(node, box.children[i] ?? null); // new, or moved here from another list
    if (focused >= 0) node.querySelectorAll('button, summary')[focused]?.focus();
    drawn.set(item.id, { text, node });
  });
}

let lastEvent = 0, paused = false;
const show = (id, value) => { $(id).textContent = value; $(id).hidden = !value; };
function draw(state) {
  paused = state.paused;
  $('mode').textContent = { recorded: 'AI answers: recorded from real Claude runs', record: 'AI answers: live from Claude, or replayed if already saved' }[state.mode] ?? 'AI answers: live from Claude';
  $('stop-all').textContent = paused ? 'Resume all agents' : 'Stop all agents';
  $('stop-all').classList.toggle('danger', !paused);
  $('stop-all').hidden = !token;
  $('goal-row').hidden = !token || state.mode === 'recorded';
  $('goal-hint').textContent = state.mode === 'recorded' ? 'This run replays recorded AI answers. To ask for your own worksheet, stop it and run: npm start' : 'Any subject that has right answers, from fractions to film history. Up to 100 questions. What you leave out, the planner decides.';

  const agents = state.agents.map((a, i) => ({ ...a, number: i + 1 }));
  for (const { card } of agents) roles.set(card.name, roleOf(card));
  drawCards($('agents'), agents.filter((a) => a.history.length), agentCard);
  const newcomers = agents.filter((a) => !a.history.length);
  $('newcomers').hidden = !newcomers.length;
  drawCards($('newcomer-cards'), newcomers, agentCard);

  const goals = state.jobs.filter((j) => j.goal).map((j) => ({ ...j, crew: state.jobs.filter((c) => c.parent === j.id) })).reverse(); // newest first
  drawCards($('goals'), goals, goalCard);
  const court = [...state.vouches.map((v) => [v, vouchCard]), ...state.tests.map((t) => [t, testCard]), ...state.cases.map((c) => [c, caseCard])].reverse();
  const maker = new Map(court.map(([item, make]) => [item.id, make]));
  drawCards($('court'), court.map(([item]) => item), (item) => maker.get(item.id)(item));
  $('court-empty').hidden = court.length > 0;
  const attacks = replay ? [...state.attacks.filter((a) => a.status === 'done').reverse(),
    ...state.attacks.filter((a) => a.status !== 'done')] : state.attacks;
  drawCards($('attacks'), attacks, attackCard);
  show('c-work', goals.length); show('c-court', court.length);

  $('n-agents').textContent = agents.length;
  $('n-hires').textContent = state.jobs.filter((j) => roles.has(j.hirer) && j.status !== 'cancelled').length;
  $('n-sheets').textContent = goals.filter((g) => g.status === 'verified').length;
  $('n-blocked').textContent = state.refused;
  for (const e of state.events) if (e.n > lastEvent) { $('feed').prepend(feedItem(e)); lastEvent = e.n; }
  while ($('feed').children.length > 400) $('feed').lastChild.remove();
}

const LOST = 'Lost contact with the network. Is it still running?', VIEW_ONLY = 'View only. To set goals and stop agents, open the link printed in the terminal.';
let busy = false, again = false;
/** One request at a time, or a slow old answer could overwrite a newer one. A change that arrives meanwhile brings one more round. */
async function refresh() {
  again = true;
  if (busy) return;
  busy = true;
  while (again) {
    await new Promise((r) => setTimeout(r, 200)); // group bursts of changes
    again = false;
    try {
      draw(await (await fetch('/api/state', { signal: AbortSignal.timeout(10_000) })).json());
      if ($('notice').textContent === LOST) notice(token ? '' : VIEW_ONLY); // other messages stay
    } catch { notice(LOST); }
  }
  busy = false;
}

$('views').onclick = ({ target }) => {
  const view = target.closest('button')?.dataset.view;
  if (!view) return;
  document.body.dataset.view = view;
  for (const b of $('views').children) b.setAttribute('aria-current', String(b.dataset.view === view));
  if ($('app').getBoundingClientRect().top < 0) $('app').scrollIntoView();
};
$('stop-all').onclick = () => human(paused ? 'resume' : 'stop', { target: 'all', reason: 'pressed on the dashboard' });
$('goal-form').onsubmit = async (event) => {
  event.preventDefault();
  const text = $('goal').value;
  if (await human('goals', { text }) && $('goal').value === text) $('goal').value = ''; // a refused request, or one edited meanwhile, is kept
};
$('filters').onclick = ({ target }) => {
  if (!target.dataset.show) return;
  for (const b of $('filters').children) b.setAttribute('aria-pressed', String(b === target));
  $('feed').dataset.show = target.dataset.show;
};
if (replay) {
  import('./replay.js').then(({ play }) => play((state) => {
    for (const { node } of drawn.values()) node.remove();
    drawn.clear();
    roles.clear();
    $('feed').replaceChildren();
    lastEvent = 0;
    draw(state);
  })).catch(() => notice('Could not load the recorded demo. Please reload the page.'));
} else {
  if (!token) notice(VIEW_ONLY);
  const changes = new EventSource('/api/changes');
  changes.onmessage = refresh;
  changes.onopen = refresh; // also after a lost connection, because a quiet network sends nothing
  changes.onerror = () => notice(LOST);
  refresh();
}
