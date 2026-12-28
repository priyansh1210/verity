// A static tour of the recorded run. Choosing a chapter or exploring a tab pauses playback.
export async function play(draw) {
  const chapters = await (await fetch('./replay.json')).json();
  const button = document.getElementById('play'), menu = document.getElementById('chapter');
  const views = document.getElementById('views');
  chapters.forEach(({ title }, i) => menu.add(new Option(`${i + 1}. ${title}`, i)));
  document.getElementById('player').hidden = false;
  document.getElementById('goal-form').hidden = true;
  document.getElementById('agents-title').textContent = 'Meet the agents';
  document.getElementById('attacks-title').textContent = 'Attack results';
  document.querySelector('#view-court .hint').textContent =
    'Agents stake 10 points of trust to vouch or accuse. A scripted teacher approved the test in this recording.';
  let timer, index = 0;
  const last = chapters.length - 1;

  function pause() {
    clearTimeout(timer);
    timer = undefined;
    button.textContent = index === last ? 'Replay' : 'Play';
  }
  function show(i, advance) {
    index = menu.selectedIndex = i;
    pause();
    const { state, view } = chapters[i];
    draw(state);
    views.querySelector(`[data-view="${view}"]`).click();
    if (advance && i < last) {
      button.textContent = 'Pause';
      timer = setTimeout(() => show(i + 1, true), 8000);
    }
  }
  menu.onchange = () => show(menu.selectedIndex, false);
  button.onclick = () => timer ? pause() : show(index === last ? 0 : index, true);
  views.addEventListener('click', (event) => { if (event.isTrusted) pause(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  show(0, !matchMedia('(prefers-reduced-motion: reduce)').matches);
}
