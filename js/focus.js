// Gym mode: one set at a time, full screen, for the middle of a workout. Big +/- for weight
// and reps (filled in from last time), how long this set has been going, what's next, and a
// rest countdown between sets. Swipe left or right for another exercise. Ticking a set moves
// on the same way the full view does (round by round in a superset or circuit), and the
// screen stays awake while it's open.

import { h, fill, icon, pop, swipe, toast, fmtSecs, fmtDuration, promptBox } from './ui.js';
import { state, save, exercise, previousSets, toDisplay, fromDisplay, unit } from './store.js';
import { nextInGroup, endsRound, nowExercise, markOn } from './block.js';
import { restOver } from './session.js';

const RING = 2 * Math.PI * 54;
/** A ring (svg) as markup: fixed shapes, no data in it. */
const ringSvg = (cls, dash) => { const d = h('div.fx-svg'); d.innerHTML = `<svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="54" class="fx-ring-bg"/><circle cx="60" cy="60" r="54" class="fx-ring-fg ${cls}" stroke-dasharray="${dash}"/></svg>`; return d; };

/** opts.finish(): the full view's Finish (so its checks and summary run); onClose(): redraw the full view. */
export function focusScreen({ finish, onClose = () => {} }) {
  const w = state.active;
  const el = h('div.page.focus');
  let cur = null;          // the exercise on screen
  let setStart = Date.now();
  let tick = 0, lock = null;

  const left = (e) => e.sets.filter((s) => !s.done).length;
  const todo = () => nowExercise(w);   // the exercise you're on until it's done, then the first with sets left
  const info = (e) => exercise(e.exId);
  const openSet = (e) => e.sets.find((s) => !s.done) || null;

  // Labels for groups: A1, A2… for the first superset or circuit, B1… for the next
  const groupTag = (e) => {
    if (!e.grp) return null;
    const groups = [...new Set(w.exercises.filter((x) => x.grp).map((x) => x.grp))];
    const mem = w.exercises.filter((x) => x.grp === e.grp);
    return { badge: String.fromCharCode(65 + groups.indexOf(e.grp)) + (mem.indexOf(e) + 1), kind: e.gkind === 'superset' ? 'Superset' : 'Circuit', mem };
  };

  /** Last time's numbers for this set (or the plan's target). */
  const lastFor = (e, s) => {
    const si = e.sets.indexOf(s);
    const p = previousSets(e.exId, w.id)[si] || previousSets(e.exId, w.id).at(-1);
    return {
      weight: s.weight ?? (s.tWeight ?? p?.weight ?? null),
      reps: s.reps ?? (s.tReps ?? p?.reps ?? null),
      secs: s.secs ?? (s.tSecs ?? p?.secs ?? null),
    };
  };
  const aim = (e) => {
    const s = openSet(e); if (!s) return '';
    const v = lastFor(e, s), t = info(e).type;
    return t === 'time' ? (v.secs ? fmtSecs(v.secs) : '') : t === 'bw' ? (v.reps ? `${v.reps} reps` : '') : v.reps ? `${v.weight ? toDisplay(v.weight) : 0} × ${v.reps}` : '';
  };

  /** What comes after this set: work it out by pretending it's done. */
  const after = (e, s) => { const was = w.onEx; s.done = true; markOn(w, e); const n = todo(); s.done = false; w.onEx = was; return n; };

  const step = () => (unit() === 'kg' ? 1 : 2.5);
  const stepper = (val, label, onMinus, onPlus, onType) => h('div.fx-step',
    h('button.fx-pm', { 'aria-label': `Less ${label}`, onclick: onMinus }, '−'),
    h('button.fx-val', { 'aria-label': `${label}: ${val}. Tap to type it`, onclick: onType }, h('b', val), h('span', label)),
    h('button.fx-pm', { 'aria-label': `More ${label}`, onclick: onPlus }, '+'));

  // ----- Top: back to the full view, name, clock, and a bar of every set -----
  const clock = h('span.fx-clock');
  const bar = h('div.fx-bar');
  const where = h('span'), count = h('span');
  const top = h('div.fx-top',
    h('div.fx-nav',
      h('button.link.fx-back', { onclick: () => pop() }, icon('back', 18), 'Full view'),
      h('span.fx-title', w.name || 'Workout'),
      clock),
    bar, h('div.fx-where', where, count));

  const main = h('div.fx-main');
  const foot = h('div.fx-foot');

  function drawTop() {
    const all = w.exercises.flatMap((e) => e.sets);
    const done = all.filter((s) => s.done).length;
    fill(bar, all.length <= 40 ? all.map((s) => h('i' + (s.done ? '.on' : ''))) : h('i.on', { style: { flex: 'none', width: `${(done / all.length) * 100}%` } }));
    count.textContent = `${done}/${all.length} sets`;
    if (!cur) { where.textContent = done ? 'All sets done' : ''; return; }
    const g = groupTag(cur), s = openSet(cur);
    if (g) {
      const rounds = Math.max(...g.mem.map((x) => x.sets.length));
      const round = Math.min(rounds, Math.min(...g.mem.map((x) => x.sets.filter((q) => q.done).length)) + 1);
      where.textContent = w.rest ? `Round ${round - 1 || 1} of ${rounds} complete` : `Round ${round} of ${rounds} · Exercise ${g.mem.indexOf(cur) + 1} of ${g.mem.length}`;
    } else {
      const i = w.exercises.indexOf(cur);
      where.textContent = `Exercise ${i + 1} of ${w.exercises.length}${s ? ` · Set ${cur.sets.indexOf(s) + 1} of ${cur.sets.length}` : ''}`;
    }
  }

  function nextCard(n) {
    if (!n) return h('div.fx-next', h('span.fx-next-k', 'Next'), h('span.fx-next-name', 'That’s everything'));
    const g = groupTag(n), s = openSet(n);
    return h('button.fx-next', { onclick: () => { cur = n; setStart = Date.now(); draw(); } },
      h('span.fx-next-k', 'Next'), g ? h('span.fx-badge', g.badge) : null,
      h('span.fx-next-name', info(n).name, !g && s && n.sets.length > 1 ? h('span.fx-next-set', ` · set ${n.sets.indexOf(s) + 1}`) : null), h('span.fx-next-aim', aim(n)));
  }

  function drawSet() {
    const e = cur, s = openSet(e), t = info(e).type, g = groupTag(e);
    if (!s) { cur = todo(); return draw(); }
    const v = lastFor(e, s);
    // Fill the set as you change it, so the full view shows the same numbers
    const put = (k, val) => { s[k] = val; save(); drawSet(); };
    const typeNum = async (k, label) => {
      const shown = k === 'weight' ? (v.weight != null ? toDisplay(v.weight) : '') : k === 'secs' ? fmtSecs(v.secs || 0) : String(v.reps ?? '');
      const raw = await promptBox(label, shown, { inputmode: k === 'secs' ? 'text' : 'decimal' });
      if (raw == null || raw.trim() === '') return;
      const n = k === 'secs' ? (raw.includes(':') ? raw.split(':').reduce((a, b) => a * 60 + +b, 0) : +raw) : k === 'weight' ? fromDisplay(raw.replace(',', '.')) : Math.round(+raw);
      if (n == null || isNaN(n) || n < 0) { toast('That isn’t a number'); return; }
      put(k, n);
    };
    const wDisp = v.weight != null ? +toDisplay(v.weight) : 0;
    const steppers = [];
    if (t === 'wr') steppers.push(stepper(String(wDisp), unit(), () => put('weight', fromDisplay(Math.max(0, wDisp - step()))), () => put('weight', fromDisplay(wDisp + step())), () => typeNum('weight', `Weight (${unit()})`)));
    if (t === 'wr' || t === 'bw') steppers.push(stepper(String(v.reps ?? 0), 'reps', () => put('reps', Math.max(0, (v.reps ?? 0) - 1)), () => put('reps', (v.reps ?? 0) + 1), () => typeNum('reps', 'Reps')));
    if (t === 'time') steppers.push(stepper(fmtSecs(v.secs ?? 0), 'time', () => put('secs', Math.max(0, (v.secs ?? 0) - 5)), () => put('secs', (v.secs ?? 0) + 5), () => typeNum('secs', 'Time (m:ss)')));
    const n = after(e, s);
    const same = n === e;
    fill(main,
      g ? h('div.fx-tag', h('span.fx-badge', g.badge), g.kind) : h('div.fx-tag.plain', `Set ${e.sets.indexOf(s) + 1} of ${e.sets.length}${s.type === 'w' ? ' · warm-up' : s.type === 'd' ? ' · drop set' : s.type === 'f' ? ' · to failure' : ''}`),
      h('h1.fx-name', info(e).name),
      h('div.fx-steps' + (steppers.length === 1 ? '.one' : ''), steppers),
      h('div.fx-ring',
        ringSvg('fx-set-arc', `0 ${RING}`),
        h('div.fx-ring-in', h('span.fx-ring-k', 'This set'), h('b.fx-ring-v.fx-set-time', '0:00'))));
    fill(foot,
      nextCard(n),
      h('button.btn.gold.wide.fx-go', { onclick: () => tickSet(e, s) }, n ? (same ? 'Done · Next set' : 'Done · Next exercise') : 'Done · Last set', h('span.fx-arrow', '→')),
      h('button.btn.wide.fx-finish', { onclick: finishNow }, 'Finish workout'));
    drawTop();
    timeTick();
  }

  function tickSet(e, s) {
    const t = info(e).type, v = lastFor(e, s);
    if (t === 'time') { if (!v.secs) { toast('Set a time first'); return; } s.secs = v.secs; }
    else { if (!v.reps) { toast('Set the reps first'); return; } s.reps = v.reps; if (t === 'wr') s.weight = v.weight ?? 0; }
    s.done = true;
    markOn(w, e);
    navigator.vibrate?.(15);
    // Rest after a set, or after the last exercise of a round in a superset or circuit
    const restAfter = endsRound(w.exercises, e) ? (w.exercises.filter((x) => x.grp && x.grp === e.grp).pop() || e).rest : 0;
    const n = todo();
    if (restAfter && n && state.settings.restOn !== false) {
      const g = groupTag(e);
      w.rest = { until: Date.now() + restAfter * 1000, total: restAfter, name: info(e).name, ...(g ? { round: true } : {}) };
    }
    save();
    cur = n;
    setStart = Date.now();
    if (!n) toast('All sets done. Finish when you’re ready.');
    draw();
  }

  function drawRest() {
    const r = w.rest;
    fill(main,
      h('div.fx-tag.done', icon('check', 15), r.round ? 'Round done' : 'Set done'),
      h('h1.fx-name', 'Rest'),
      h('div.fx-ring.big',
        ringSvg('gold fx-rest-arc', `${RING} ${RING}`),
        h('div.fx-ring-in', h('b.fx-ring-v.gold.fx-rest-time', fmtSecs(Math.max(0, Math.ceil((r.until - Date.now()) / 1000)))), h('span.fx-ring-of', `of ${fmtSecs(r.total)}`))),
      h('div.fx-adj',
        h('button', { onclick: () => { if (w.rest) { w.rest.until -= 15000; w.rest.total = Math.max(1, w.rest.total - 15); save(); timeTick(); } } }, '−15s'),
        h('button', { onclick: () => { if (w.rest) { w.rest.until += 15000; w.rest.total += 15; save(); timeTick(); } } }, '+15s')));
    const g = cur ? groupTag(cur) : null;
    const nextRound = g ? Math.min(...g.mem.map((x) => x.sets.filter((q) => q.done).length)) + 1 : 0;
    fill(foot,
      nextCard(cur),
      h('button.btn.gold.wide.fx-go', { onclick: () => { w.rest = null; save(); setStart = Date.now(); draw(); } }, g ? `Skip rest · Start round ${nextRound}` : 'Skip rest', h('span.fx-arrow', '→')),
      h('button.btn.wide.fx-finish', { onclick: finishNow }, 'Finish workout'));
    drawTop();
  }

  function drawDone() {
    fill(main, h('div.fx-tag.done', icon('check', 15), 'Every set ticked'), h('h1.fx-name', 'Nice work'), h('p.fx-sub', 'Finish to save it, or go to the full view to add more.'));
    fill(foot, h('button.btn.gold.wide.fx-go', { onclick: finishNow }, 'Finish workout'), h('button.btn.wide.fx-finish', { onclick: () => pop() }, 'Full view'));
    drawTop();
  }

  function draw() {
    if (!cur || !w.exercises.includes(cur) || !left(cur)) cur = todo();
    if (w.rest && w.rest.until > Date.now()) drawRest();
    else if (cur) drawSet();
    else drawDone();
  }

  // Swipe for another exercise (ones with sets left first; then the rest)
  function move(d) {
    const list = w.exercises.filter((e) => left(e));
    if (list.length < 2 && !(list.length === 1 && list[0] !== cur)) return false;
    const i = list.indexOf(cur);
    cur = list[(i + d + list.length) % list.length];
    if (w.rest) { w.rest = null; save(); }
    setStart = Date.now();
    draw();
    return true;
  }

  function finishNow() { pop(); setTimeout(() => finish(), 350); }

  function timeTick() {
    clock.textContent = fmtDuration(Date.now() - w.start);
    if (w.rest) {
      const leftS = Math.ceil((w.rest.until - Date.now()) / 1000);
      if (leftS <= 0) { restOver(); setStart = Date.now(); draw(); return; }
      const t = main.querySelector('.fx-rest-time'), a = main.querySelector('.fx-rest-arc');
      if (!t) { draw(); return; }
      t.textContent = fmtSecs(leftS);
      main.querySelector('.fx-ring-of').textContent = `of ${fmtSecs(w.rest.total)}`;
      a.setAttribute('stroke-dasharray', `${RING * Math.min(1, leftS / w.rest.total)} ${RING}`);
      return;
    }
    const t = main.querySelector('.fx-set-time'), a = main.querySelector('.fx-set-arc');
    if (!t) return;
    const secs = Math.floor((Date.now() - setStart) / 1000);
    t.textContent = fmtSecs(secs);
    a.setAttribute('stroke-dasharray', `${RING * ((secs % 60) / 60)} ${RING}`);   // goes round once a minute
  }

  // Keep the screen on while it's open (where the phone allows it)
  async function wake() { try { lock = await navigator.wakeLock?.request('screen'); } catch { lock = null; } }
  const onVis = () => { if (document.visibilityState === 'visible') { wake(); draw(); } };

  swipe(main, { left: () => move(1), right: () => move(-1) });
  el.append(top, main, foot);
  draw();
  return {
    el,
    onShow() { clearInterval(tick); tick = setInterval(timeTick, 250); wake(); document.addEventListener('visibilitychange', onVis); },
    onHide() { clearInterval(tick); lock?.release?.().catch(() => {}); lock = null; document.removeEventListener('visibilitychange', onVis); onClose(); },
  };
}
