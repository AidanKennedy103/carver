// The live workout: timer, exercises and sets, rest timer, finish and summary.
// The workout in progress is saved on every change, so closing the app
// (or iOS killing it) never loses it.

import { h, fill, icon, push, pop, navBar, confirmBox, promptBox, actionSheet, sheet, toast, fmtDuration, fmtDurationWords, fmtNum, fmtSecs } from './ui.js';
import { state, commit, save, uid, exercise, previousSets, workoutStats, findPRs, toDisplay, unit, MAX_PLANS, savePlan, typeOf, wtypes } from './store.js';
import { exerciseCard, newSet, exerciseList, groupOf, groupNew, nextInGroup, endsRound, nowExercise, markOn } from './block.js';
import { pickExercises } from './picker.js';
import { progressAfter, coachProgram } from './coach.js';
import { program as program531 } from './program531.js';

/** Lifts a running block sets the numbers for: they show this week's target, not last time. */
function blockRun(plan, pe) {
  if (!plan) return false;
  const p5 = program531();
  if (p5 && Object.values(p5.plans || {}).includes(plan.id)) return !!pe.prog;
  const cp = coachProgram();
  return !!(cp && cp.mode === 'block' && cp.plans.includes(plan.id) && pe.coach && !pe.manual);
}
import { beep, unlockAudio } from './sound.js';

const defaultRest = () => state.settings.restDefault ?? 90;
/** Sets carried into a workout or plan as they are: warm-ups only exist if you added them. */
const noWarm = (sets) => sets;

function greeting(ts = Date.now()) {
  const hr = new Date(ts).getHours();
  return hr < 11 ? 'Morning workout' : hr < 17 ? 'Afternoon workout' : 'Evening workout';
}

/** Start a workout, empty or from a plan. A plan of a quick-check type (physio…) opens as a checklist. */
export async function startWorkout(plan = null, { full = false } = {}) {
  if (plan && !full && typeOf(plan.type)?.quick) { quickCheck(plan); return; }
  if (state.active) {
    const ok = await confirmBox('A workout is already going', 'Discard it and start a new one?', { ok: 'Start new', danger: true });
    if (!ok) { openWorkout(); return; }
  }
  unlockAudio();
  const w = {
    id: uid(), name: plan ? plan.name : greeting(), planId: plan?.id || null, ...(plan?.type ? { type: plan.type } : {}), ...(plan?.tags?.length ? { tags: [...plan.tags] } : {}), start: Date.now(), end: null, rest: null,
    exercises: plan ? plan.exercises.map((pe) => ({
      exId: pe.exId, ...groupOf(pe), note: pe.note || '', rest: pe.rest ?? defaultRest(), ...(blockRun(plan, pe) ? { tgt: true } : {}),
      sets: (pe.sets.length ? noWarm(pe.sets) : [{}]).map((ps) => newSet(ps)),
    })) : [],
    ...(plan?.timer ? { timer: { ...plan.timer, started: null, result: null } } : {}),
  };
  commit((s) => { s.active = w; });
  openWorkout();
}

/** Start again from a finished workout (History → Repeat). */
export function repeatWorkout(old) {
  startWorkout({
    id: null, name: old.name,
    exercises: old.exercises.map((e) => ({ exId: e.exId, ...groupOf(e), note: '', rest: e.rest, sets: noWarm(e.sets.filter((s) => s.done)).map((s) => ({ type: s.type, tWeight: s.weight, tReps: s.reps, tSecs: s.secs })) })),
  });
}

// ---------- Past workouts ----------
// Logging one you forgot (or fixing a finished one) uses the same screen, with
// a date and length you pick instead of a running clock. w.past = { dur, editOf? }.

const pad = (n) => String(n).padStart(2, '0');
const dateVal = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const timeVal = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const shortDay = (ts) => new Date(ts).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

/** Day, start time and length (and, for a new one, what to start from). onSave({ start, dur, from }). */
export function whenSheet({ start, dur, title = 'When was it?', ok = 'Next', choose = false }, onSave) {
  const dateIn = h('input.field', { type: 'date', value: dateVal(start), max: dateVal(Date.now()) });
  const timeIn = h('input.field', { type: 'time', value: timeVal(start) });
  const durIn = h('input.field.goal-input', { value: String(Math.round(dur / 6e4)), inputmode: 'numeric', 'aria-label': 'Length in minutes' });
  const fromSel = choose ? h('select.field',
    h('option', { value: '' }, 'Empty: add exercises yourself'),
    state.plans.map((p) => h('option', { value: 'p:' + p.id }, `Plan: ${p.name}`)),
    state.workouts.slice(0, 10).map((w) => h('option', { value: 'w:' + w.id }, `Same as ${w.name} (${shortDay(w.start)})`))) : null;
  const s = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', title), h('button.link.strong', { onclick: go }, ok)),
    h('label.form-label', 'Day'), dateIn,
    h('label.form-label', 'Started at'), timeIn,
    h('div.group', h('label.goal-row', h('span', 'How long'), h('span.goal-field', durIn, h('span.goal-unit', 'min')))),
    choose ? [h('label.form-label', 'Start from'), fromSel,
      h('p.fine', 'Fill in the sets you did; empty ones are skipped.')] : null,
  ));
  function go() {
    const [y, m, d] = dateIn.value.split('-').map(Number);
    const [hh, mm] = (timeIn.value || '12:00').split(':').map(Number);
    if (!y) { toast('Pick a day'); return; }
    const t = new Date(y, m - 1, d, hh || 0, mm || 0).getTime();
    if (t > Date.now()) { toast('That’s in the future'); return; }
    const mins = Math.max(1, Math.min(600, Math.round(+durIn.value) || 60));
    s.close();
    const v = fromSel?.value || '';
    const from = v.startsWith('w:') ? { workout: state.workouts.find((w) => 'w:' + w.id === v) }
      : v.startsWith('p:') ? { plan: state.plans.find((p) => 'p:' + p.id === v) } : {};
    onSave({ start: t, dur: mins * 6e4, from });
  }
}

/** Log a workout you did earlier, empty, from a plan, or like a past one. */
export function logPastWorkout(plan = null) {
  if (state.active) { toast('Finish or discard the workout in progress first'); openWorkout(); return; }
  const y = new Date(); y.setDate(y.getDate() - 1); y.setHours(18, 0, 0, 0);
  whenSheet({ start: y.getTime(), dur: 60 * 6e4, title: 'Log a past workout', choose: !plan }, ({ start, dur, from }) => {
    const p = plan || from.plan, old = from.workout;
    const exercises = old
      ? old.exercises.map((e) => ({ exId: e.exId, ...groupOf(e), note: '', rest: e.rest, sets: noWarm(e.sets).map((x) => newSet({ type: x.type, tWeight: x.weight, tReps: x.reps, tSecs: x.secs })) }))
      : p ? p.exercises.map((pe) => ({ exId: pe.exId, ...groupOf(pe), note: pe.note || '', rest: pe.rest ?? defaultRest(), ...(blockRun(p, pe) ? { tgt: true } : {}), sets: (pe.sets.length ? noWarm(pe.sets) : [{}]).map((ps) => newSet(ps)) }))
        : [];
    commit((s) => {
      s.active = { id: uid(), name: (p || old)?.name || greeting(start), planId: p?.id || old?.planId || null, ...((p || old)?.type ? { type: (p || old).type } : {}), ...((p || old)?.tags?.length ? { tags: [...(p || old).tags] } : {}), start, end: null, rest: null, past: { dur }, exercises };
    });
    openWorkout();
  });
}

/** Open a finished workout to change it. */
export function editWorkout(old) {
  if (state.active) { toast('Finish or discard the workout in progress first'); return; }
  const w = structuredClone(old);
  w.past = { dur: Math.max(6e4, (old.end || old.start) - old.start), editOf: old.id };
  delete w.prs; delete w.prList;
  w.exercises.forEach((e) => e.sets.forEach((x) => { x.done = true; }));
  commit((s) => { s.active = w; });
  openWorkout();
}

export function openWorkout() {
  if (!state.active) return;
  push(workoutScreen);
}

// Gym mode opens on top of the workout screen (Back returns to it, and its Finish runs)
let openFocus = null;

function workoutScreen() {
  const w = state.active;
  const el = h('div.workout-screen');
  const elapsed = h('span.stat-v', '0:00');
  const volumeEl = h('span.stat-v', '0');
  const setsEl = h('span.stat-v', '0');
  const progress = h('i');
  const body = h('div.scroll-body');
  const restBar = h('div.rest-bar');
  let tick;

  openFocus = () => import('./focus.js').then((m) => push(() => m.focusScreen({ finish, onClose: () => { draw(); drawRest(); } })));
  const nav = navBar({
    back: true, backLabel: 'Hide',
    right: [
      w.past ? null : h('button.icon-btn.expand-btn', { onclick: () => openFocus(), 'aria-label': 'Gym mode: one set at a time' }, icon('expand', 18)),
      h('button.btn.gold.small', { onclick: finish }, w.past ? 'Save' : 'Finish')].filter(Boolean),
  });
  nav.querySelector('.nav-title').textContent = w.past?.editOf ? 'Edit workout' : w.past ? 'Past workout' : 'Workout';

  // A past workout shows its day and length (tap to change) instead of a clock
  const whenBtn = w.past ? h('button.past-when', { onclick: changeWhen }) : null;
  const drawWhen = () => whenBtn && fill(whenBtn, icon('calendar', 15),
    h('span', `${shortDay(w.start)} · ${new Date(w.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${fmtDurationWords(w.past.dur)}`),
    h('span.past-change', 'Change'));
  function changeWhen() { whenSheet({ start: w.start, dur: w.past.dur, ok: 'Done' }, ({ start, dur }) => { w.start = start; w.past.dur = dur; save(); drawWhen(); updateStats(); }); }
  // A workout in progress can be moved to another day, time or length (a workout you're logging after the fact):
  // it then saves with that day and length instead of running a clock
  function setWhen() {
    if (w.past) { changeWhen(); return; }
    whenSheet({ start: w.start, dur: Math.max(6e4, Date.now() - w.start), title: 'Day, time and length', ok: 'Done' }, ({ start, dur }) => {
      w.start = start; w.past = { dur }; save();
      pop(); setTimeout(openWorkout, 50);
    });
  }
  drawWhen();

  const title = h('input.workout-name', {
    value: w.name, enterkeyhint: 'done', 'aria-label': 'Workout name',
    oninput: (e) => { w.name = e.target.value; save(); },
    onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
  });

  // ----- Challenge timer: a countdown with rounds (AMRAP), or a stopwatch (for time) -----
  const timerEl = h('section.wt');
  const roundsDone = () => Math.min(...w.exercises.filter((e) => e.sets.length).map((e) => e.sets.filter((x) => x.done).length), 999) || 0;
  const tLeft = () => w.timer.secs - Math.floor((Date.now() - w.timer.started) / 1000);
  function drawTimer() {
    const t = w.timer;
    if (!t) return;
    if (!t.started) {
      fill(timerEl,
        h('div.wt-big', t.kind === 'fortime' ? '0:00' : fmtSecs(t.secs)),
        h('div.wt-label', t.kind === 'fortime' ? 'For time' : t.kind === 'amrap' ? `As many rounds as you can in ${Math.round(t.secs / 60)} min` : `${Math.round(t.secs / 60)} minutes`),
        h('button.btn.gold.wide', { onclick: () => { t.started = Date.now(); save(); drawTimer(); } }, icon('play', 16), 'Start timer'));
      return;
    }
    const over = t.kind !== 'fortime' && tLeft() <= 0;
    const big = t.kind === 'fortime' ? fmtSecs(t.result ?? Math.floor((Date.now() - t.started) / 1000)) : over ? '0:00' : fmtSecs(tLeft());
    fill(timerEl,
      h('div.wt-big' + (over || t.result != null ? '.done' : ''), big),
      h('div.wt-label', t.kind === 'fortime' ? (t.result != null ? 'Your time' : 'Running') : over ? 'Time’s up' : 'Left'),
      t.kind === 'amrap' ? h('div.wt-rounds', h('b', roundsDone()), ` round${roundsDone() === 1 ? '' : 's'}`) : null,
      t.kind === 'fortime' && t.result == null ? h('button.btn.gold.wide', { onclick: () => { t.result = Math.floor((Date.now() - t.started) / 1000); save(); drawTimer(); } }, 'Stop: I’m done') : null);
  }
  let buzzed = false;
  function timerTick() {
    const t = w.timer;
    if (!t?.started) return;
    if (t.kind !== 'fortime' && tLeft() <= 0 && !buzzed && !t.buzzed) {
      buzzed = t.buzzed = true; save();
      beep(); navigator.vibrate?.([200, 100, 200]);
      toast(t.kind === 'amrap' ? `Time! ${roundsDone()} rounds` : 'Time!');
    }
    const big = timerEl.querySelector('.wt-big'), rounds = timerEl.querySelector('.wt-rounds b');
    if (big && (t.kind !== 'fortime' || t.result == null)) {
      if (t.kind !== 'fortime' && tLeft() <= 0 && !big.classList.contains('done')) drawTimer();
      else big.textContent = t.kind === 'fortime' ? fmtSecs(Math.floor((Date.now() - t.started) / 1000)) : fmtSecs(Math.max(0, tLeft()));
    }
    if (rounds) rounds.textContent = roundsDone();
  }

  function updateStats() {
    const st = workoutStats(w);
    elapsed.textContent = w.past ? fmtDurationWords(w.past.dur) : fmtDuration(Date.now() - w.start);
    volumeEl.textContent = `${fmtNum(+toDisplay(st.volume) || 0)} ${unit()}`;
    const total = w.exercises.reduce((n, e) => n + e.sets.length, 0);
    setsEl.textContent = total ? `${st.sets}/${total}` : String(st.sets);
    progress.style.width = (total ? (st.sets / total) * 100 : 0) + '%';
  }

  /** The exercise to do next: the first with sets left, and in a group, whichever's turn it is. */
  const currentEx = () => nowExercise(w);   // stays on the exercise you're doing until it's finished

  function draw() {
    const y = body.scrollTop;
    fill(body,
      title,
      whenBtn,
      h('div.live-stats',
        h('button.stat.time', { onclick: setWhen, 'aria-label': 'Change the day, time or length' }, h('span.stat-k', 'Time'), elapsed),
        h('div.stat', h('span.stat-k', 'Volume'), volumeEl),
        h('div.stat', h('span.stat-k', 'Sets'), setsEl),
        h('div.live-progress', progress)),
      w.timer ? timerEl : null,
      w.exercises.length ? null : h('div.empty',
        h('div.empty-icon', icon('dumbbell', 40)),
        h('div.empty-title', w.past ? 'What did you do?' : 'Freestyle workout'),
        h('div.empty-text', w.past ? 'Add the exercises you did, then type in your sets.'
          : 'Add exercises as you go. Save it as a plan when you finish.')),
      exerciseList(w.exercises, (ex, i, extra) => ({
        ex, index: i, count: w.exercises.length, mode: 'live', current: ex === currentEx(), ...extra,
        prev: previousSets(ex.exId, w.id),
        redraw: () => { save(); draw(); },
        save: () => { save(); updateStats(); },
        // In a superset or circuit, rest comes after the round's last exercise
        onSetDone: (e) => {
          markOn(w, e); save(); draw();   // the highlight moves to the next set of this exercise
          updateStats();
          const restAfter = endsRound(w.exercises, e) ? (w.exercises.filter((x) => x.grp && x.grp === e.grp).pop() || e).rest : 0;
          if (restAfter && !w.past && state.settings.restOn !== false) startRest(restAfter, exercise(e.exId).name);
        },
        onMove: (d) => { const [m] = w.exercises.splice(i, 1); w.exercises.splice(i + d, 0, m); save(); draw(); },
        onRemove: async () => {
          if (ex.sets.some((s) => s.done) && !(await confirmBox('Remove ' + exercise(ex.exId).name + '?', 'Its logged sets will be removed too.', { ok: 'Remove', danger: true }))) return;
          w.exercises.splice(i, 1); save(); draw();
        },
        onReplace: (id) => { ex.exId = id; delete ex.tgt; ex.sets.forEach((s) => { s.tWeight = s.tReps = s.tSecs = null; }); save(); draw(); },
      }), (order) => { w.exercises.splice(0, w.exercises.length, ...order); save(); draw(); }),
      w.exercises.length > 1 ? h('p.fine.center.drag-hint', 'Hold an exercise to drag it.') : null,
      h('button.btn.gold.wide', { onclick: addExercises }, icon('plus', 18), 'Add exercise'),
      h('div.text-actions',
        h('button.link.plain', { onclick: workoutMenu }, 'Workout options'),
        h('button.link.red', { onclick: discard }, 'Discard workout')),
      h('div.bottom-space'),
    );
    updateStats();
    requestAnimationFrame(() => { body.scrollTop = y; });
  }

  function addExercises() {
    pickExercises((ids, kind) => {
      const added = ids.map((exId) => {
        const prev = previousSets(exId, w.id);
        const n = Math.max(prev.length, kind ? 3 : 1);
        return { exId, note: '', rest: defaultRest(), sets: Array.from({ length: Math.min(n, 6) }, () => newSet()) };
      });
      w.exercises.push(...groupNew(added, kind));
      save(); draw();
      setTimeout(() => body.scrollTo({ top: body.scrollHeight, behavior: 'smooth' }), 50);
    }, { groups: true });
  }

  function workoutMenu() {
    actionSheet('Workout options', [
      { label: 'Change day, time or length', onClick: setWhen },
      { label: 'Save as a plan', onClick: () => saveAsPlan(w) },
      // A gym workout can also count as one of your types (Physio…): it then counts for both
      ...(typeOf(w.type) ? [] : wtypes().map((t) => ({ label: `${(w.tags || []).includes(t.id) ? '✓ ' : ''}Also counts as ${t.name}`, onClick: () => {
        const on = (w.tags || []).includes(t.id);
        w.tags = on ? w.tags.filter((x) => x !== t.id) : [...(w.tags || []), t.id];
        if (!w.tags.length) delete w.tags;
        save(); toast(on ? `No longer counts as ${t.name}` : `Counts as a workout and as ${t.name}`);
      } }))),
    ]);
  }

  async function discard() {
    const ok = w.past?.editOf ? await confirmBox('Discard changes?', 'The workout stays as it was.', { ok: 'Discard', danger: true })
      : await confirmBox('Discard workout?', 'Everything logged in this workout will be deleted.', { ok: 'Discard', danger: true });
    if (!ok) return;
    stopRest();
    commit((s) => { s.active = null; });
    pop();
  }

  async function finish() {
    if (w.past) { savePast(); return; }
    const st = workoutStats(w);
    if (!st.sets) {
      const ok = await confirmBox('No sets completed', 'Tick off at least one set to save this workout, or discard it.', { ok: 'Discard', danger: true, cancel: 'Keep going' });
      if (ok) { commit((s) => { s.active = null; }); pop(); }
      return;
    }
    const unfinished = w.exercises.reduce((n, e) => n + e.sets.filter((s) => !s.done).length, 0);
    if (unfinished) {
      // Finish without the unticked sets, or throw the whole workout away (Undo brings it back)
      const pick = await new Promise((res) => actionSheet(`${unfinished} set${unfinished > 1 ? 's aren’t' : ' isn’t'} ticked off. Finish leaves ${unfinished > 1 ? 'them' : 'it'} out.`, [
        { label: 'Finish workout', onClick: () => res('finish') },
        { label: 'Discard workout', danger: true, onClick: () => res('delete') },
      ]));
      if (pick === 'delete') {
        const copy = structuredClone(w);
        stopRest();
        commit((s) => { s.active = null; });
        pop();
        toast('Workout discarded', { action: 'Undo', onAction: () => { commit((s) => { s.active = copy; }); openWorkout(); } });
        return;
      }
      if (pick !== 'finish') return;
    }
    stopRest();
    // Keep only completed sets; drop exercises with none
    const tr = timerResult();
    const done = {
      ...w, end: Date.now(), rest: undefined,
      name: ((w.name || '').trim() || greeting()) + (tr ? ` · ${tr}` : ''),
      exercises: w.exercises.map((e) => ({ exId: e.exId, ...groupOf(e), note: e.note, rest: e.rest, sets: e.sets.filter((s) => s.done).map(({ tWeight, tReps, tSecs, ...s }) => s) }))
        .filter((e) => e.sets.length),
    };
    const prs = findPRs(done);
    done.prs = prs.length;
    done.prList = prs;
    done.post = { draft: Date.now() };   // groups get it once you post it (or in 30 minutes)
    commit((s) => { s.workouts.unshift(done); s.active = null; });
    pop();
    showSummary(done, prs, progressAfter(done));
  }

  // A past workout: sets you ticked or filled in count, empty ones are left out
  function savePast() {
    const filled = (info, x) => (info.type === 'time' ? x.secs != null : x.reps != null);
    const exercises = w.exercises.map((e) => {
      const info = exercise(e.exId);
      return {
        exId: e.exId, ...groupOf(e), note: e.note, rest: e.rest,
        sets: e.sets.filter((x) => x.done || filled(info, x)).map(({ tWeight, tReps, tSecs, ...x }) => ({ ...x, weight: info.type === 'wr' ? x.weight ?? 0 : x.weight, done: true })),
      };
    }).filter((e) => e.sets.length);
    if (!exercises.length) { toast('Fill in at least one set'); return; }
    const { past, rest, ...base } = w;
    const done = { ...base, id: past.editOf || w.id, name: (w.name || '').trim() || greeting(w.start), end: w.start + past.dur, exercises };
    if (!past.editOf) done.post = { draft: Date.now() };   // a new one gets the after-workout page, to post it or keep it private
    commit((s) => {
      s.workouts = s.workouts.filter((x) => x.id !== done.id);   // editing: the old copy goes, so PRs compare against the rest
      const prs = findPRs(done);
      done.prs = prs.length; done.prList = prs;
      s.workouts.push(done);
      s.workouts.sort((a, b) => b.start - a.start);
      s.active = null;
    });
    pop();
    if (past.editOf) toast('Workout saved');
    else showSummary(done, done.prList || [], progressAfter(done));
  }

  /** "18 rounds" or "6:42" for a challenge with a timer. */
  function timerResult() {
    const t = w.timer;
    if (!t?.started) return '';
    if (t.kind === 'amrap') return `${roundsDone()} round${roundsDone() === 1 ? '' : 's'}`;
    if (t.kind === 'fortime') return fmtSecs(t.result ?? Math.floor((Date.now() - t.started) / 1000));
    return '';
  }

  // ----- Rest timer -----
  function startRest(secs, name) {
    w.rest = { until: Date.now() + secs * 1000, total: secs, name };
    save();
    drawRest();
  }
  function stopRest() { if (w.rest) { w.rest = null; save(); } drawRest(); }
  function drawRest() {
    if (!w.rest) { restBar.classList.remove('show'); return; }
    restBar.classList.add('show');
  }
  restBar.append(
    h('button.rest-adj', { onclick: () => { if (w.rest) { w.rest.until -= 15000; w.rest.total = Math.max(1, w.rest.total - 15); save(); } } }, '−15'),
    h('div.rest-mid', h('div.rest-time', '0:00'), h('div.rest-label', 'Rest'), h('div.rest-track', h('div.rest-fill'))),
    h('button.rest-adj', { onclick: () => { if (w.rest) { w.rest.until += 15000; w.rest.total += 15; save(); } } }, '+15'),
    h('button.rest-skip', { onclick: stopRest }, 'Skip'),
  );
  function restTick() {
    if (!w.rest) return;
    const left = Math.ceil((w.rest.until - Date.now()) / 1000);
    if (left <= 0) { restOver(); drawRest(); return; }
    restBar.querySelector('.rest-time').textContent = fmtSecs(left);
    restBar.querySelector('.rest-label').textContent = w.rest.name ? `Rest · ${w.rest.name}` : 'Rest';
    restBar.querySelector('.rest-fill').style.width = `${Math.min(100, (left / w.rest.total) * 100)}%`;
  }

  el.append(nav, body, restBar);
  draw();
  drawRest();
  return {
    el,
    onShow() { clearInterval(tick); tick = setInterval(() => { updateStats(); restTick(); timerTick(); }, 250); restTick(); drawTimer(); },
    onHide() { clearInterval(tick); },
  };
}

/** Rest has run out: chime (if on), say so, clear it. Runs from the workout screen or any tab. */
export function restOver() {
  const w = state.active;
  if (!w?.rest) return;
  const name = w.rest.name;
  commit((s) => { s.active.rest = null; });
  beep();
  toast(`Rest's over${name ? ' · ' + name : ''}`);
}

export async function saveAsPlan(w) {
  if (state.plans.length >= MAX_PLANS) { toast(`You already have ${MAX_PLANS} plans. Delete one first.`); return; }
  const name = await promptBox('Plan name', w.name);
  if (!name) return;
  savePlan({
    id: uid(), name, created: Date.now(),
    exercises: w.exercises.map((e) => ({
      exId: e.exId, ...groupOf(e), note: '', rest: e.rest ?? defaultRest(),
      sets: noWarm(e.sets.filter((s) => s.done).length ? e.sets.filter((s) => s.done) : e.sets).map((s) => ({ id: uid(), type: s.type, tWeight: s.weight ?? s.tWeight, tReps: s.reps ?? s.tReps, tSecs: s.secs ?? s.tSecs })),
    })),
  });
  toast('Saved to My plans');
}

/** Save how a finished workout felt: effort 1 easy, 2 just right, 3 too much; joints 0 fine, 1 achy. */
export function setFeel(id, feel) {
  commit((s) => { const x = s.workouts.find((y) => y.id === id); if (x) x.feel = { ...(x.feel || {}), ...feel }; });
}
export const EFFORT = ['Easy', 'Just right', 'Too much'];

/** Two quick taps: how hard it was, and how your joints feel. */
export function feelPicker(w, after) {
  const box = h('div.feel');
  const f = { ...(w.feel || {}) };
  const draw = () => fill(box,
    h('div.feel-q', 'How did that feel?'),
    h('div.segment.feel-seg', EFFORT.map((l, i) => h('button' + (f.effort === i + 1 ? '.on' : ''), { onclick: () => { f.effort = i + 1; setFeel(w.id, { effort: f.effort }); draw(); after?.(); } }, l))),
    h('div.feel-q', 'Joints'),
    h('div.segment.feel-seg', [['Fine', 0], ['Achy', 1], ['Painful', 2]].map(([l, v]) => h('button' + (f.joints === v ? '.on' : ''), { onclick: () => { f.joints = v; setFeel(w.id, { joints: v }); draw(); after?.(); } }, l))));
  draw();
  return box;
}

// What can be switched off on the post
const POST_STATS = [['mins', 'Time'], ['kg', 'Volume'], ['sets', 'Sets'], ['prs', 'PRs'], ['wt', 'Weights'], ['rank', 'PR rank']];

/**
 * After a workout: the group post as it will look, which you can change (name, caption,
 * which stats show, a photo), then Post or keep it private. Program changes and PRs follow.
 */
export function showSummary(w, prs, changes = []) {
  const id = w.id;
  const cur = () => state.workouts.find((x) => x.id === id) || w;
  let groups = null, photo = null, photoUrl = null;
  const preview = h('div.card.post-card.sum-preview');
  const chips = h('div.sum-chips');
  const poses = h('div.sum-poses');
  // A PR that could go on the bell curve, but the profile has no sex or age yet: ask right under the post
  const rankAsk = h('div');
  const drawRankAsk = () => {
    const needs = groups?.rankNeeds(cur());
    if (!needs?.length) { fill(rankAsk); return; }
    const setP = (k, v) => { commit((st) => { st.profile[k] = v; }); drawRankAsk(); drawChips(); drawPreview(); };
    const age = h('input.field.rank-age', { placeholder: 'Age', inputmode: 'numeric', maxlength: 2, 'aria-label': 'Your age',
      onchange: (ev) => { const a = parseInt(ev.target.value, 10); if (a > 12 && a < 100) setP('birthYear', new Date().getFullYear() - a); } });
    fill(rankAsk, h('div.rank-ask',
      h('div.rank-ask-text', h('b', 'See where your PR ranks'), h('span', 'On a bell curve of lifters your sex and age. Saved to your profile.')),
      h('div.rank-ask-row',
        needs.includes('sex') ? h('div.segment', [['m', 'Male'], ['f', 'Female']].map(([v, l]) => h('button', { onclick: () => setP('sex', v) }, l))) : null,
        needs.includes('age') ? age : null)));
  };
  const drawPoses = () => {
    if (!groups) return;
    const now = cur().post?.pose || 'stance';
    fill(poses, groups.POSES.map(([k, label]) => h('button.sum-pose' + (k === now ? '.on' : ''), { 'aria-pressed': String(k === now), 'aria-label': label,
      onclick: () => { setPost({ pose: k === 'stance' ? null : k }); drawPoses(); } }, groups.poseThumb(k), h('span', label))));
  };
  const photoBox = h('div.sum-photo');
  const actions = h('div.sum-actions');
  const drawPreview = () => { if (groups) fill(preview, groups.workoutPreview(cur(), photoUrl)); };
  const setPost = (patch) => {
    commit((s) => { const x = s.workouts.find((y) => y.id === id); if (x) x.post = { ...(x.post || {}), ...patch }; });
    drawPreview();
  };
  const drawChips = () => {
    const p = cur().post || {}, hide = new Set(p.hide || []);
    fill(chips, POST_STATS.filter(([k]) => k !== 'rank' || groups?.hasRank(cur())).map(([k, label]) => {
      const on = k === 'wt' ? p.wt !== false : !hide.has(k);
      return h('button.sum-chip' + (on ? '.on' : ''), { 'aria-pressed': String(on), onclick: () => {
        if (k === 'wt') setPost({ wt: on ? false : true });
        else { if (on) hide.add(k); else hide.delete(k); setPost({ hide: [...hide] }); }
        drawChips();
      } }, on ? icon('check', 13) : null, label);
    }));
  };
  const picker = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async (ev) => {
    const f = ev.target.files?.[0];
    if (!f) return;
    const { resize } = await import('./photos.js');
    photo = await resize(f, 1400);
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    photoUrl = URL.createObjectURL(photo);
    drawPhoto(); drawPreview();
  } });
  const drawPhoto = () => fill(photoBox, photo
    ? h('button.sum-photo-btn', { onclick: () => { photo = null; URL.revokeObjectURL(photoUrl); photoUrl = null; drawPhoto(); drawPreview(); } }, icon('close', 18), 'Remove photo')
    : h('button.sum-photo-btn', { onclick: () => picker.click() }, icon('camera', 18), 'Add a photo'), picker);
  const done = (how) => {
    if (how === 'private') setPost({ skip: true, draft: null });
    else if (cur().post?.draft) { setPost({ draft: null }); groups?.publish(); }
    s.close();
  };
  const drawActions = () => {
    const to = groups ? groups.postTargets() : [];
    fill(actions, to.length && !w.past
      ? [h('button.btn.gold.wide', { onclick: async (ev) => {
          ev.currentTarget.disabled = true;
          try {
            const n = await groups.postFinished(cur(), photo);
            setPost({ draft: null });
            toast(n ? `Posted to ${n === 1 ? to[0].name : `${n} groups`}` : 'Already posted');
            s.close();
          } catch { ev.currentTarget.disabled = false; toast('Couldn’t post. Are you online?'); }
        } }, 'Post', h('span.sum-to', to.length === 1 ? to[0].name : `${to.length} groups`)),
        h('button.link.sum-private', { onclick: () => done('private') }, 'Keep it private')]
      : h('button.btn.gold.wide', { onclick: () => done() }, 'Done'));
  };
  const title = h('input', { value: w.post?.title || w.name || '', placeholder: 'Workout name', maxlength: 60, 'aria-label': 'Workout name',
    oninput: (ev) => setPost({ title: ev.target.value.trim() || null }) });
  const note = h('textarea.sum-note', { rows: 2, maxlength: 280, placeholder: 'How did it go?', 'aria-label': 'Caption',
    oninput: (ev) => setPost({ note: ev.target.value.trim() || null }) }, w.post?.note || '');
  // One screen: the post as it will look, what you can change under it, and Post always at the bottom
  const s = sheet(h('div.sum-post',
    h('div.sheet-head', h('span'), h('div.sheet-title', 'Workout complete'), h('span')),
    h('div.sum-body',
    preview,
    rankAsk,
    h('div.sum-fields', title, note),
    h('div.sum-label', 'Pose'),
    poses,
    h('div.sum-label', 'Show'),
    chips,
    photoBox,
    h('div.sum-more',
    changes.length ? h('div.pr-list',
      h('div.section-label', 'Next time (your program)'),
      changes.map((c) => h('div.pr-row', h('span.chg.' + c.kind, icon(c.kind === 'down' ? 'down' : 'up', 16)),
        h('span.pr-name', exercise(c.exId).name),
        h('span.pr-val', c.reps ? `${c.from} → ${c.to} reps` : `${toDisplay(c.from)} → ${toDisplay(c.to)} ${unit()}`)))) : null,
    prs.length ? h('div.pr-list',
      h('div.section-label', `${prs.length} personal record${prs.length > 1 ? 's' : ''}`),
      prs.map((p) => h('div.pr-row', icon('trophy', 18),
        h('span.pr-name', exercise(p.exId).name),
        h('span.pr-val', p.kind + ': ' + (p.kg != null ? `${toDisplay(p.kg)} ${unit()}` : `${p.reps} reps`))))) : null,
    w.past ? null : feelPicker(w),
    w.planId ? null : h('button.btn.dark.wide.summary-plan', { onclick: () => { s.close(); saveAsPlan(w); } }, 'Save as a plan to repeat it'))),
    actions,
  ), { full: true, onClose: () => { if (cur().post?.draft) { commit((st) => { const x = st.workouts.find((y) => y.id === id); if (x) x.post = { ...x.post, draft: null }; }); groups?.publish(); } } });
  drawChips(); drawPhoto(); drawActions();
  import('./groups.js').then((m) => { groups = m; drawPreview(); drawActions(); drawChips(); drawPoses(); drawRankAsk(); }).catch(() => {});
}

// ---------- Quick check: tick off each exercise, no weights or reps to fill in ----------

/** What a plan exercise asks for, in a few words: "3 × 10", "3 × 0:45", "2 × 8 @ 20 lb". */
function aimText(pe) {
  const sets = pe.sets.filter((x) => x.type !== 'w');
  if (!sets.length) return '';
  const s0 = sets[0], secs = s0.tSecs ?? s0.secs, reps = s0.tReps ?? s0.reps, kg = s0.tWeight ?? s0.weight;
  const each = exercise(pe.exId).type === 'time' ? (secs ? fmtSecs(secs) : '') : reps ? String(reps) : '';
  return `${sets.length} set${sets.length === 1 ? '' : 's'}${each ? ` × ${each}` : ''}${kg ? ` @ ${toDisplay(kg)} ${unit()}` : ''}`;
}

/** A plan as a checklist: tick each exercise as you do it, then Done logs it with the planned sets. */
export function quickCheck(plan) {
  const t = typeOf(plan.type);
  const ticked = new Set();
  const started = Date.now();
  const list = h('div.qc-list');
  const go = h('button.btn.gold.wide');
  const draw = () => {
    fill(list, plan.exercises.map((pe, i) => h('button.qc-row' + (ticked.has(i) ? '.on' : ''), {
      onclick: () => { if (ticked.has(i)) ticked.delete(i); else { ticked.add(i); navigator.vibrate?.(10); } draw(); },
    }, h('span.pick-check' + (ticked.has(i) ? '.on' : ''), ticked.has(i) ? icon('check', 16) : null),
      h('span.qc-text', h('b', exercise(pe.exId).name), h('span', aimText(pe))))));
    go.textContent = ticked.size === plan.exercises.length ? 'Done' : ticked.size ? `Done (${ticked.size} of ${plan.exercises.length})` : 'Tick what you did';
    go.disabled = !ticked.size;
  };
  go.onclick = () => {
    const exercises = plan.exercises.filter((_, i) => ticked.has(i)).map((pe) => ({
      exId: pe.exId, ...groupOf(pe), note: pe.note || '', rest: pe.rest,
      sets: pe.sets.map((x) => ({ id: uid(), type: x.type || 'n', weight: x.tWeight ?? x.weight ?? null, reps: x.tReps ?? x.reps ?? null, secs: x.tSecs ?? x.secs ?? null, done: true })),
    }));
    // Roughly how long it took: the time this was open, or a guess from the sets if you ticked it all after
    const guess = exercises.reduce((n, e) => n + e.sets.reduce((m, x) => m + (x.secs || (x.reps || 10) * 4) * 1000 + (e.rest || 30) * 1000, 0), 0);
    const end = Date.now(), dur = Math.max(end - started, Math.min(guess, 90 * 6e4));
    commit((st) => { st.workouts.unshift({ id: uid(), name: plan.name, planId: plan.id, ...(plan.type ? { type: plan.type } : {}), quick: true, start: end - dur, end, rest: null, exercises }); });
    s.close();
    toast(`${t?.name || plan.name} logged`);
  };
  draw();
  const s = sheet(h('div.form.qc',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', plan.name), h('span')),
    h('p.fine', 'Tick each one as you do it.'),
    list, go,
    h('button.link.qc-full', { onclick: () => { s.close(); startWorkout(plan, { full: true }); } }, 'Log sets and reps instead')));
}
