// Home: today first (rings, workouts, food, weigh-in), then your week on the
// calendar, your one-rep maxes, and your profile overview.

import { h, fill, icon, push, sheet, toast, promptBox, fmtDate, fmtNum, fmtDurationWords, swipe, navBar, confirmBox, actionSheet } from './ui.js';
import { state, commit, exercise, dayGoals, overview, HOME_SECTIONS, HOME_DEFAULT, homeSections, toDisplay, unit, bodyDisplay, bodyUnit, tabOn, ymd, addDays, dayTotals, weekStart, dayStart, dayPlan, restNote, workoutDays, DAY_SHORT, workoutStats, waterOn, addWater, kcalLook, kcalHit, gymWorkouts, isGym, typeOf, wtypes } from './store.js';
import { workoutDetail } from './workout.js';
import { openSettings } from './settings.js';
import { goTab } from './tabs.js';
import { oneRmSection } from './onerm.js';
import { rings, sparkline, COLORS } from './charts.js';
import { openGoals, goalsButton } from './goals.js';
import { habitsCard, isDone } from './habits.js';
import { quickAdd } from './quickadd.js';
import { takeProgressPhoto, progressPage } from './progress.js';
import { trendsPage, metabolism } from './trends.js';
import { logWeightSheet, latestWeight, change, trend } from './body.js';
import { groupsCard } from './groups.js';
import { activityType } from './fitness.js';
import { enabled as cloudOn } from './cloud.js';
import { monthlyPrompts } from './monthly.js';
import { nextPlan, lastDone } from './workout.js';
import { startWorkout, openWorkout } from './session.js';
import { waterCard } from './nutrition.js';
import { readiness, checkIn, recoveryOn } from './recovery.js';
import { MACROS } from './foods.js';
import { MACRO_COLOR } from './food-util.js';
import { widgetCard, widgetInfo, widgetBuilder } from './widgets.js';

function greeting() {
  const hr = new Date().getHours();
  return hr < 5 ? 'Late night' : hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
}
/** With your name it drops the "Good" so it fits beside the buttons: "Morning, Aidan". */
const hello = (name) => { if (!name) return greeting(); const g = greeting().replace(/^Good /, ''); return `${g[0].toUpperCase() + g.slice(1)}, ${name}`; };
/** Shrink a title until it fits its line (down to 22px), rather than cutting it off. */
function fitTitle(el) {
  setTimeout(() => {   // once it's on the page
    if (!el.isConnected) return;
    el.style.fontSize = '';
    let size = parseFloat(getComputedStyle(el).fontSize);
    while (el.scrollWidth > el.clientWidth + 1 && size > 22) { size -= 1; el.style.fontSize = `${size}px`; }
  }, 0);
  return el;
}

export async function editName() {
  const n = await promptBox('Your name', state.profile.name, { placeholder: 'First name' });
  if (n != null) commit((s) => { s.profile.name = n; });
}

function short(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1e4) return Math.round(n / 1e3) + 'k';
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
  return fmtNum(n);
}
const fmtHours = (ms) => { const hrs = ms / 36e5; return hrs < 10 ? hrs.toFixed(1).replace(/\.0$/, '') : String(Math.round(hrs)); };

// ---------- Rings: you pick up to 6, each shown for today or for this week ----------

export const MAX_RINGS = 6;
const DEFAULT_RINGS = ['gym', 'kcal', 'protein'];
const WEIGH_COLOR = '#9aa3b2';

/** Every goal that can be a ring. day(key) says how that day went. */
function ringCatalog() {
  const g = state.goals;
  return [
    { id: 'gym', label: 'Workout', color: COLORS.gym, cheer: 'Workout done!', day: (k) => {
      const n = gymWorkouts().filter((w) => ymd(w.start) === k).length;
      if (n) return { value: n, goal: 1, text: `${n} workout${n > 1 ? 's' : ''} today`, hit: true };
      if (dayPlan(k) === 'rest') { const rn = k === ymd() ? restNote(k) : null; return rn?.tone === 'behind' ? { value: 0, goal: 1, text: 'Rest day · behind this week', hit: false } : { value: 1, goal: 1, text: 'Rest day', hit: true, rest: true }; }   // a full ring: resting is the plan, unless the week needs a workout
      return { value: 0, goal: 1, text: dayPlan(k) === 'planned' ? 'Planned today' : 'Not yet today', hit: false };
    } },
    { id: 'kcal', label: 'Calories', color: COLORS.calories, cheer: 'Hit your calorie goal!', day: (k) => { const v = dayTotals(k).kcal; return { value: v, goal: g.kcal, text: `${fmtNum(v)} of ${fmtNum(g.kcal)} kcal`, hit: kcalHit(v, g.kcal, k), over: kcalLook(v, g.kcal, k) === 'over' }; } },
    { id: 'protein', label: 'Protein', color: COLORS.protein, cheer: 'Hit your protein goal!', day: (k) => { const v = dayTotals(k).p; return { value: v, goal: g.p, text: `${Math.round(v)} of ${g.p} g`, hit: v >= g.p }; } },
    { id: 'water', label: 'Water', color: '#2e8bd8', cheer: 'Hit your water goal!', day: (k) => { const v = waterOn(k), gw = g.water || 2500; return { value: v, goal: gw, text: `${(v / 1000).toFixed(1)} of ${(gw / 1000).toFixed(1)} L`, hit: v >= gw }; } },
    { id: 'sleep', label: 'Sleep', color: '#7d57c9', cheer: 'Slept enough!', day: (k) => { const v = state.recovery?.[k]?.sleep || 0, gs = g.sleep || 8; return { value: v, goal: gs, text: v ? `${v} of ${gs} h` : 'Not logged', hit: v >= gs }; } },
    { id: 'weigh', label: 'Weigh-in', color: WEIGH_COLOR, cheer: 'Weighed in!', day: (k) => { const n = state.body.weights.some((w) => ymd(w.ts) === k) ? 1 : 0; return { value: n, goal: 1, text: n ? 'Done today' : 'Not yet today', hit: !!n }; } },
  ].filter((r) => (r.id === 'gym' ? tabOn('workout') : ['kcal', 'protein', 'water'].includes(r.id) ? tabOn('nutrition') : r.id === 'sleep' ? tabOn('recovery') : true)).concat([
    ...g.custom.map((c) => ({ id: c.id, custom: c, label: c.name, color: COLORS.custom, cheer: `${c.name}: done!`, day: (k) => { const d = isDone(c, k); return { value: d ? 1 : 0, goal: 1, text: d ? 'Done' : 'Not yet', hit: d }; } })),
    // Your own workout types (Physio…): done today, and so many times a week
    ...wtypes().map((t) => ({ id: 'type:' + t.id, wtype: t, label: t.name, color: t.color, cheer: `${t.name} done!`, day: (k) => {
      const n = state.workouts.filter((w) => w.type === t.id && ymd(w.start) === k).length;
      return { value: n ? 1 : 0, goal: 1, text: n ? 'Done today' : 'Not yet today', hit: !!n };
    } })),
  ]);
}
export function ringIds() {
  const ids = new Set(ringCatalog().map((r) => r.id));
  return (state.goals.rings || [...DEFAULT_RINGS, ...state.goals.custom.map((c) => c.id), ...wtypes().map((t) => 'type:' + t.id)]).filter((id) => ids.has(id)).slice(0, MAX_RINGS);
}
/** Days a week you aim to hit a daily goal (the workout ring uses workouts per week). */
export const weekTarget = (id) => (id === 'gym' ? state.goals.workoutsPerWeek : id.startsWith('type:') ? typeOf(id.slice(5))?.perWeek ?? 3 : state.goals.ringWeek?.[id] ?? 7);

/** The rings you picked, for 'day' (today) or 'week' (Monday to today). */
export function ringGoals(view = 'day') {
  const cat = new Map(ringCatalog().map((r) => [r.id, r]));
  const today = ymd();
  return ringIds().map((id) => {
    const r = cat.get(id);
    if (view === 'day') return { ...r, ...r.day(today), view };
    const goal = weekTarget(id);
    let value = 0;
    if (id === 'gym') value = gymWorkouts().filter((w) => w.start >= weekStart()).length;
    else if (r.wtype) value = state.workouts.filter((w) => w.type === r.wtype.id && w.start >= weekStart()).length;
    else for (let k = ymd(weekStart()); k <= today; k = addDays(k, 1)) if (r.day(k).hit) value++;
    const word = id === 'gym' || r.wtype ? 'workout' : 'day';
    const next = id === 'gym' && value < goal ? nextPlanned() : '';
    return {
      ...r, view, value, goal, hit: value >= goal,
      text: (value > goal ? `${value} ${word}s this week · goal ${goal}` : `${value} of ${goal} ${word}${goal === 1 ? '' : 's'} this week`) + (next ? ` · next ${next}` : ''),
      cheer: id === 'gym' ? 'Weekly gym goal hit!' : `${r.label}: ${goal} ${word}${goal === 1 ? '' : 's'} this week!`,
    };
  });
}

/** The next planned workout day this week ('today', 'Thu'), or '' if none is left or you haven't picked days. */
function nextPlanned() {
  const today = ymd(), sunday = addDays(ymd(weekStart()), 6);
  const doneToday = gymWorkouts().some((w) => ymd(w.start) === today);
  for (let k = doneToday ? addDays(today, 1) : today; k <= sunday; k = addDays(k, 1)) {
    if (dayPlan(k) === 'planned') return k === today ? 'today' : DAY_SHORT[(new Date(dayStart(k)).getDay() + 6) % 7];
  }
  return '';
}

// ---------- Goal tiles (Home's daily goals): gold when done, tap to act on them ----------

const TILE_ICON = { gym: 'dumbbell', kcal: 'flame', protein: 'plate', water: 'drop', sleep: 'moon', weigh: 'scale' };
const n0 = (v) => fmtNum(Math.round(v));

/** The short line under a tile: what's left, or how the week is going. */
function tileSub(g) {
  if (g.view === 'week') return `${g.value} of ${g.goal} ${g.id === 'gym' || g.wtype ? 'workouts' : 'days'}`;
  if (g.rest) return 'Rest day';
  if (g.hit) return g.id === 'gym' ? g.text.replace(' today', '') : g.over ? 'Over goal' : 'Done';
  const left = Math.max(0, g.goal - g.value);
  if (g.id === 'kcal') return g.over ? `${n0(g.value - g.goal)} over` : `${n0(left)} left`;
  if (g.id === 'protein') return `${n0(left)} g to go`;
  if (g.id === 'water') return `${(left / 1000).toFixed(1)} L to go`;
  if (g.id === 'sleep') return g.value ? `${g.value} of ${g.goal} h` : 'Not logged';
  if (g.id === 'gym') return g.text.replace(' today', '');
  return 'Not yet';
}

/** What tapping a tile does. */
function tileTap(g) {
  if (g.wtype) return () => startType(g.wtype);
  if (g.view === 'week') return () => (g.id === 'gym' ? goTab('workout') : null);
  if (g.id === 'gym') return () => goTab('workout');
  if (g.id === 'kcal' || g.id === 'protein') return () => goTab('nutrition');
  if (g.id === 'water') return () => { addWater(ymd(), 250); toast('+250 ml water'); };
  if (g.id === 'sleep') return () => (tabOn('recovery') ? goTab('recovery') : checkIn(ymd()));
  if (g.id === 'weigh') return () => logWeightSheet();
  if (g.custom) return () => import('./habits.js').then((m) => m.setDone(g.custom, ymd(), !g.hit));
  return null;
}

/** Tap a workout type's tile: start its plan (or pick one, if it has a few). */
function startType(t) {
  const plans = state.plans.filter((p) => p.type === t.id && p.exercises.length);
  if (!plans.length) { goTab('workout'); toast(`Make a ${t.name} plan on the Workout tab`); return; }
  if (plans.length === 1) { import('./session.js').then((m) => m.startWorkout(plans[0])); return; }
  actionSheet(`Start ${t.name}`, plans.map((p) => ({ label: p.name, onClick: () => import('./session.js').then((m) => m.startWorkout(p)) })));
}

function goalTiles(goals, view) {
  return h('div.gtiles' + (goals.length === 1 ? '.one' : ''), goals.map((g, i) => {
    const pct = g.goal ? Math.min(1, g.value / g.goal) : 0;
    const span = goals.length % 2 === 1 && i === goals.length - 1 && goals.length > 1;
    return h('button.gtile' + (g.hit ? '.done' : '') + (g.over ? '.over' : '') + (span ? '.wide' : ''), { onclick: tileTap(g), 'aria-label': `${g.label}: ${g.text}` },
      h('span.gtile-top', h('span.gtile-ico', icon(g.hit ? 'check' : (TILE_ICON[g.id] || (g.wtype ? 'activity' : 'target')), 18)), g.id === 'water' && view === 'day' && !g.hit ? h('span.gtile-act', '+250') : null),
      h('span.gtile-name', g.label),
      h('span.gtile-sub', tileSub(g)),
      g.hit ? null : h('span.gtile-bar', h('i', { style: { width: `${Math.round(pct * 100)}%` } })));
  }));
}

/** Pick which goals are rings, and how many days a week each should be hit. */
function editRings() {
  let picked = ringIds();
  const box = h('div');
  const setWeek = (id, d) => {
    const v = Math.min(7, Math.max(1, weekTarget(id) + d));
    if (id.startsWith('type:')) commit((st) => { const t = st.settings.wtypes.find((x) => x.id === id.slice(5)); if (t) t.perWeek = v; });
    else commit((st) => { st.goals.ringWeek = { ...(st.goals.ringWeek || {}), [id]: v }; });
    draw();
  };
  function draw() {
    fill(box,
      h('div.group', ringCatalog().map((r) => {
        const on = picked.includes(r.id);
        const full = !on && picked.length >= MAX_RINGS;
        return h('div.group-row.ring-pick' + (full ? '.dim' : ''),
          h('button.ring-pick-main', {
            onclick: () => {
              if (full) { toast(`Up to ${MAX_RINGS} goals`); return; }
              picked = on ? picked.filter((x) => x !== r.id) : [...picked, r.id];
              commit((st) => { st.goals.rings = picked; });
              draw();
            },
          }, h('span.pick-check' + (on ? '.on' : ''), on ? icon('check', 16) : null), h('i.ring-dot', { style: { background: r.color } }), h('span', r.label)),
          on && r.id !== 'gym' ? h('span.stepper',
            h('button', { 'aria-label': 'Fewer days', onclick: () => setWeek(r.id, -1) }, '−'),
            h('span', `${weekTarget(r.id)}×/wk`),
            h('button', { 'aria-label': 'More days', onclick: () => setWeek(r.id, 1) }, '+')) : null,
          on && r.id === 'gym' ? h('span.muted.small', `${weekTarget('gym')}×/wk`) : null);
      })),
      h('p.fine', `Pick up to ${MAX_RINGS}.`),
      h('button.group-row.gold-text.plain', { onclick: () => { s.close(); openGoals(); } }, 'Goal amounts and your own goals…'),
    );
  }
  draw();
  const s = sheet(h('div.form',
    h('div.sheet-head', h('span'), h('div.sheet-title', 'Your goal tiles'), h('button.link.strong', { onclick: () => s.close() }, 'Done')),
    box));
}

/** Celebrate each ring once when it closes: daily ones once a day, weekly ones once a week. */
function celebrate() {
  const today = ymd(), wk = 'w' + ymd(weekStart());
  const doneD = new Set(state.celebrated?.[today] || []), doneW = new Set(state.celebrated?.[wk] || []);
  const fresh = [
    ...ringGoals('day').filter((g) => g.hit && !g.rest && !doneD.has(g.id)),
    ...ringGoals('week').filter((g) => g.hit && !doneW.has(g.id)),
  ];
  if (!fresh.length) return;
  commit((st) => {
    st.celebrated = {
      [today]: [...doneD, ...fresh.filter((g) => g.view === 'day').map((g) => g.id)],
      [wk]: [...doneW, ...fresh.filter((g) => g.view === 'week').map((g) => g.id)],
    };
  });
  const weekly = fresh.filter((g) => g.view === 'week');
  const shown = weekly.length ? weekly : fresh;
  const overlay = h('div.cheer', h('div.cheer-card',
    h('div.cheer-ring.cheer-tile', icon('trophy', 44)),
    h('div.cheer-title', shown.length === 1 ? shown[0].cheer : `${shown.length} ${weekly.length ? 'weekly ' : ''}goals closed!`),
    shown.length > 1 ? h('div.cheer-sub', shown.map((g) => g.label).join(' · ')) : null));
  overlay.addEventListener('click', () => overlay.remove());
  document.body.append(overlay);
  navigator.vibrate?.([30, 60, 30]);
  setTimeout(() => overlay.classList.add('out'), 2200);
  setTimeout(() => overlay.remove(), 2700);
}

// ---------- Calendar ----------

let calMonth = null;   // first of the month being shown

function calendar(redraw) {
  const now = new Date();
  if (!calMonth) calMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const m = new Date(calMonth);
  const year = m.getFullYear(), month = m.getMonth();
  const goal = state.goals.workoutsPerWeek;
  const byDay = new Map();
  for (const w of gymWorkouts()) { const k = ymd(w.start); byDay.set(k, [...(byDay.get(k) || []), w]); }
  // Your own types (physio…) show as a small coloured dot, and don't count toward the gold week
  const otherDay = new Map();
  for (const w of state.workouts) if (!isGym(w)) { const k = ymd(w.start); otherDay.set(k, [...(otherDay.get(k) || []), w]); }

  // Weeks start on Monday. A week turns gold when you hit your workouts-per-week goal.
  let cur = weekStart(new Date(year, month, 1).getTime());
  const end = new Date(year, month + 1, 1).getTime();
  const rows = [];
  while (cur < end) {
    const days = [];
    let count = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(cur); d.setDate(d.getDate() + i);
      const k = ymd(d.getTime());
      const ws = byDay.get(k) || [];
      count += ws.length;
      days.push({ d, k, ws, inMonth: d.getMonth() === month });
    }
    const today = ymd();
    rows.push(h('div.cal-week' + (count >= goal ? '.gold' : ''), days.map((x) => h('button.cal-day' + (x.inMonth ? '' : '.out') + (x.ws.length ? '.did' : '') + (x.k === today ? '.today' : '') + (!x.ws.length && x.k >= today && dayPlan(x.k) === 'planned' ? '.plan' : ''), {
      'aria-label': `${fmtDate(x.d, { weekday: 'long', month: 'long', day: 'numeric' })}${x.ws.length ? `, ${x.ws.length} workout${x.ws.length > 1 ? 's' : ''}` : ''}`,
      onclick: () => { const all = [...x.ws, ...(otherDay.get(x.k) || [])]; if (all.length) push(() => workoutDetail(all[0])); },
    }, h('span', x.d.getDate()), otherDay.get(x.k) ? h('i.cal-type', { style: { background: typeOf(otherDay.get(x.k)[0].type)?.color } }) : null))));
    const next = new Date(cur); next.setDate(next.getDate() + 7); cur = weekStart(next.getTime() + 36e5 * 3);
  }
  const thisWeek = gymWorkouts().filter((w) => w.start >= weekStart()).length;
  const moveMonth = (d) => { calMonth = new Date(year, month + d, 1).getTime(); redraw(); };
  return swipe(h('section.card.cal',
    h('div.cal-head',
      h('button.icon-btn', { 'aria-label': 'Previous month', onclick: () => { calMonth = new Date(year, month - 1, 1).getTime(); redraw(); } }, icon('back', 20)),
      h('div.cal-title', m.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })),
      h('button.icon-btn.flip', { 'aria-label': 'Next month', onclick: () => { calMonth = new Date(year, month + 1, 1).getTime(); redraw(); } }, icon('back', 20))),
    h('div.cal-dow', ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => h('span', d))),
    rows,
    h('div.cal-foot',
      h('span', h('i.cal-key.did'), 'Workout'),
      h('span', h('i.cal-key.gold'), `Week with ${goal}+`),
      workoutDays().length ? h('span', h('i.cal-key.plan'), 'Planned') : null,
      h('button.link', { onclick: () => openGoals('workout') }, `${thisWeek}/${goal} this week`))),
  { left: () => moveMonth(1), right: () => moveMonth(-1), target: () => document.querySelector('.card.cal') });
}

// ---------- Progress and Trends cards ----------

function progressCards() {
  const last = latestWeight();
  const c30 = change(30);
  const tr = trend().filter((p) => p.x > Date.now() - 90 * 864e5);
  const m = metabolism(28);
  const kcals = [];
  for (let i = 27; i >= 1; i--) { const t = dayTotals(ymd(Date.now() - i * 864e5)); if (t.entries) kcals.push(t.kcal); }
  return h('div.orm-grid',
    h('button.card.orm-card.link-card', { onclick: () => (tabOn('body') ? goTab('body') : push(() => progressPage())), 'aria-label': 'Open Progress: weight, photos and monthly goals' },
      h('div.orm-name', 'Progress', h('span.card-go', '›')),
      last
        ? [h('div.orm-val', bodyDisplay(last.kg), h('span.orm-unit', bodyUnit())),
          h('div.orm-sub', c30 != null ? `${c30 > 0 ? '+' : c30 < 0 ? '−' : ''}${bodyDisplay(Math.abs(c30))} ${bodyUnit()} in 30 days` : 'Weight')]
        : [h('div.orm-val.dim-val', '—'), h('div.orm-sub', 'Log your weight')],
      tr.length > 1 ? sparkline(tr.map((p) => p.y)) : null),
    h('button.card.orm-card.link-card', { onclick: () => push(trendsPage), 'aria-label': 'Open Trends: charts and metabolism' },
      h('div.orm-name', 'Trends', h('span.card-go', '›')),
      m.ready
        ? [h('div.orm-val' + (m.confidence === 'High' ? '' : '.dim-val'), m.confidence === 'High' ? '' : '≈ ', fmtNum(m.tdee), h('span.orm-unit', 'kcal')), h('div.orm-sub', 'to maintain')]
        : [h('div.orm-val.dim-val', '—'), h('div.orm-sub', 'Maintenance calories')],
      kcals.length > 1 ? sparkline(kcals, { color: COLORS.calories }) : null));
}

// ---------- Rest days ----------

/** "Rest day, but you're falling behind" and the like, with a way to train anyway. */
export function restBanner(onTrain) {
  const rn = restNote();
  if (!rn) return null;
  return h('section.card.rest-banner.' + rn.tone,
    h('div.rest-banner-text', h('b', rn.title), h('span', rn.sub)),
    rn.tone === 'done' ? null : h('button.btn.small.' + (rn.tone === 'behind' ? 'gold' : 'gold-soft'), { onclick: onTrain }, rn.tone === 'behind' ? 'Train today' : 'Next workout'));
}

// ---------- Sections you can add to Home ----------

/** Your next plan, ready to start (or the workout going on now). */
function nextCard() {
  if (!tabOn('workout')) return null;
  if (state.active) return [h('div.section-head', h('h2.section-title', 'Workout')),
    h('button.card.home-next', { onclick: openWorkout }, h('span.home-next-text', h('span.home-next-label', 'In progress'), h('span.home-next-name', state.active.name || 'Workout')), h('span.btn.gold.small', 'Resume'))];
  const p = nextPlan();
  if (!p) return [h('div.section-head', h('h2.section-title', 'Next workout')),
    h('button.card.home-next', { onclick: () => goTab('workout') }, h('span.home-next-text', h('span.home-next-label', 'No plans yet'), h('span.home-next-name', 'Start a workout')), h('span.btn.gold-soft.small', 'Open'))];
  const last = lastDone(p);
  return [h('div.section-head', h('h2.section-title', 'Next workout')),
    h('div.card.home-next',
      h('span.home-next-text', h('span.home-next-label', [`${p.exercises.length} exercise${p.exercises.length === 1 ? '' : 's'}`, last ? `last ${fmtDate(last.start, { month: 'short', day: 'numeric' })}` : null].filter(Boolean).join(' · ')), h('span.home-next-name', p.name)),
      h('button.btn.gold.small', { onclick: () => startWorkout(p), disabled: !p.exercises.length }, icon('play', 14), 'Start'))];
}

/** Monday to Sunday: days trained and the weekly goal. */
function weekCard() {
  const mon = ymd(weekStart()), today = ymd(), goal = state.goals.workoutsPerWeek;
  const ws = gymWorkouts().filter((w) => w.start >= weekStart());
  const did = new Set(ws.map((w) => ymd(w.start)));
  return [h('div.section-head', h('h2.section-title', 'This week'), h('span.section-count', `${ws.length} of ${goal}`)),
    h('section.card.home-week', DAY_SHORT.map((d, i) => {
      const k = addDays(mon, i);
      return h('div.home-week-day' + (did.has(k) ? '.did' : dayPlan(k) === 'planned' && k >= today ? '.plan' : '') + (k === today ? '.today' : ''),
        h('span', d[0]), h('i', did.has(k) ? icon('check', 12) : null));
    }))];
}

/** Today's calories and macros against your goals. */
function macrosCard(t) {
  if (!tabOn('nutrition')) return null;
  const today = ymd(), g = dayGoals(today);
  const left = g.kcal - t.kcal, look = kcalLook(t.kcal, g.kcal, today);
  const pct = (v, goal) => Math.min(100, goal ? (v / goal) * 100 : 0) + '%';
  return [h('div.section-head', h('h2.section-title', 'Calories & macros')),
    h('button.card.hm', { onclick: () => goTab('nutrition'), 'aria-label': 'Open Nutrition' },
      h('div.hm-top',
        h('div', h('span.hm-kcal', fmtNum(t.kcal)), h('span.hm-of', ` / ${fmtNum(g.kcal)} kcal`)),
        h('span.hm-left' + (look === 'over' ? '.over' : look === 'hit' ? '.hit' : ''), left >= 0 ? `${fmtNum(left)} left` : `${fmtNum(-left)} over`)),
      h('div.hm-bar', h('i', { style: { width: pct(t.kcal, g.kcal), background: look === 'over' ? '#e0574a' : COLORS.calories } })),
      h('div.hm-macros', MACROS.map((m) => h('div.hm-m',
        h('span.hm-m-name', h('i', { style: { background: MACRO_COLOR[m.k] } }), m.name),
        h('span.hm-m-v', Math.round(t[m.k]), h('small', ` / ${g[m.k]} g`)),
        h('div.hm-m-bar', h('i', { style: { width: pct(t[m.k], g[m.k]), background: MACRO_COLOR[m.k] } }))))))];
}

/** Today's readiness, or a nudge to check in. */
function readinessCard() {
  const rd = readiness();
  return [h('div.section-head', h('h2.section-title', 'Readiness')),
    rd ? h('button.card.home-ready', { onclick: () => (tabOn('recovery') ? goTab('recovery') : checkIn()) },
      h('span.home-ready-score', rd.score), h('span.home-next-text', h('span.home-next-name', rd.word), h('span.home-next-label', rd.sub)))
      : h('button.card.home-next', { onclick: () => checkIn() }, h('span.home-next-text', h('span.home-next-label', 'Morning check-in'), h('span.home-next-name', 'How did you sleep?')), h('span.btn.gold-soft.small', 'Check in'))];
}

// ---------- Editing Home in place ----------
// Each section gets an outline with its name, a remove button and a drag
// grip; a "+ Add to Home" tile at the end adds the rest.

let editingHome = false;
let redrawHome = null;
let liveSections = {};   // the latest section builders, so the Add sheet can preview them
/** Open Home in edit mode (from Settings → Edit Home page). */
export function startHomeEdit() { editingHome = true; redrawHome?.(); }

const saveHome = (list) => commit((s) => { s.settings.home = list; });

/** Wrap one section for editing. */
function editWrap(id, content, onDragStart) {
  const info = HOME_SECTIONS.find((x) => x.id === id) || widgetInfo(id) || { name: 'Widget', sub: 'Your widget' };
  const flat = [content].flat(Infinity).filter(Boolean);
  const el = h('div.hs', { 'data-id': id },
    h('div.hs-top',
      h('button.hs-remove', { onclick: () => saveHome(homeSections().filter((x) => x !== id)), 'aria-label': `Remove ${info.name}` }, icon('minus', 14)),
      h('span.hs-name', info.name),
      h('span.hs-grip', { onpointerdown: (e) => onDragStart(e, el), 'aria-label': `Drag to move ${info.name}`, role: 'button' }, icon('grip', 18))),
    h('div.hs-body', flat.length ? flat : h('div.hs-empty', `${info.sub}. Nothing to show right now.`)));
  return el;
}

/** Drag a section by its grip; the list reorders as you pass the middle of the next one. */
function dragSection(e, el, scroller) {
  e.preventDefault();
  const list = el.parentElement;
  const pointer = e.pointerId;
  try { e.currentTarget.setPointerCapture(pointer); } catch { /* fine */ }
  const startY = e.clientY, startTop = el.offsetTop;
  let lastY = startY, raf = 0;
  el.classList.add('dragging');
  const place = () => {
    el.style.transform = `translateY(${lastY - startY - (el.offsetTop - startTop) + (scroller.scrollTop - scroll0)}px)`;
  };
  const scroll0 = scroller.scrollTop;
  const move = (ev) => {
    if (ev.pointerId !== pointer) return;
    lastY = ev.clientY;
    for (const sib of [...list.querySelectorAll(':scope > .hs')]) {
      if (sib === el) continue;
      const r = sib.getBoundingClientRect(), mid = r.top + r.height / 2;
      const after = el.compareDocumentPosition(sib) & Node.DOCUMENT_POSITION_FOLLOWING;
      if (after && lastY > mid) list.insertBefore(el, sib.nextSibling);
      else if (!after && lastY < mid) { list.insertBefore(el, sib); break; }
    }
    place();
  };
  // keep scrolling while held near the top or bottom of the screen
  const tick = () => {
    const vh = window.innerHeight;
    if (lastY < 120) scroller.scrollTop -= 14; else if (lastY > vh - 150) scroller.scrollTop += 14;
    place();
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  const end = (ev) => {
    if (ev.pointerId !== pointer) return;
    cancelAnimationFrame(raf);
    window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
    el.classList.remove('dragging'); el.style.transform = '';
    saveHome([...list.querySelectorAll(':scope > .hs')].map((x) => x.dataset.id));
  };
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
}

/** Pick sections to add. */
function addSheet() {
  const on = homeSections();
  const off = HOME_SECTIONS.filter((x) => !on.includes(x.id));
  const s0 = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s0.close() }, 'Cancel'), h('div.sheet-title', 'Add to Home'), h('span')),
    h('button.add-own', { onclick: () => { s0.close(); widgetBuilder(); } },
      h('span.add-own-ico', icon('sliders', 20)),
      h('span.add-card-text', h('span.add-card-name', 'Build your own widget'), h('span.add-card-sub', 'Any number Carver tracks: a lift, steps, sleep, protein, a streak…')),
      h('span.add-card-plus', icon('plus', 14))),
    // One column, each option looking like a widget in edit mode: name and a gold + on top, the real thing below
    off.length ? h('div.hs-list.add-list', off.map((x) => {
      let content = null;
      try { content = [liveSections[x.id]?.()].flat(Infinity).filter(Boolean); } catch { content = null; }
      const add = () => { s0.close(); saveHome([...homeSections(), x.id]); toast(`Added ${x.name}`); };
      return h('div.hs.add-hs', { onclick: add, role: 'button', tabindex: 0, 'aria-label': `Add ${x.name}` },
        h('div.hs-top',
          h('span.hs-plus', icon('plus', 14)),
          h('span.add-hs-text', h('span.hs-name', x.name), h('span.add-hs-sub', x.sub))),
        h('div.hs-body', content?.length ? content : h('div.hs-empty', `${x.sub}. Shows when there’s something to show.`)));
    }))
      : h('p.fine', 'Everything is already on Home.'),
    h('button.link.home-edit', { onclick: async () => { s0.close(); if (await confirmBox('Reset Home?', 'Back to the standard sections and order.', { ok: 'Reset' })) saveHome(HOME_DEFAULT.slice()); } }, 'Reset to default')));
}

// ---------- The page ----------

export function homePage() {
  const el = h('div.page');
  const body = h('div.scroll-body');

  const setView = (v) => () => commit((st) => { st.settings.ringView = v; });

  function draw() {
    const o = overview();
    const name = state.profile.name.trim();
    const first = state.workouts[state.workouts.length - 1];
    const since = Math.min(state.profile.joined || Date.now(), first?.start || Infinity);
    const today = ymd();
    const view = state.settings.ringView === 'week' ? 'week' : 'day';
    const goals = ringGoals(view);
    const t = dayTotals(today);
    const todayWorkouts = gymWorkouts().filter((w) => ymd(w.start) === today);
    const todayActs = (state.activities || []).filter((a) => ymd(a.start) === today);
    const todayWeigh = state.body.weights.filter((w) => ymd(w.ts) === today).pop();
    const prompts = monthlyPrompts({ takePhoto: takeProgressPhoto });
    const stat = (value, label, sub) => h('div.tile', h('div.tile-v', value), h('div.tile-k', label), sub ? h('div.tile-sub', sub) : null);


    // Every piece Home can show; homeSections() picks which, in order
    const SECTIONS = liveSections = {
      rings: () => [
      swipe(h('section.card.rings-card',
        h('div.rings-top',
          h('div.segment.ring-view', [['day', 'Today'], ['week', 'Week']].map(([v, l]) => h('button' + (view === v ? '.on' : ''), { onclick: () => commit((st) => { st.settings.ringView = v; }) }, l))),
          // Week view: how far into the week you are (weeks start on Monday)
          view === 'week' ? h('span.week-day', `${DAY_SHORT[(new Date().getDay() + 6) % 7]} · day ${(new Date().getDay() + 6) % 7 + 1}/7`) : null,
          h('button.rings-edit', { onclick: editRings, 'aria-label': 'Choose goal tiles' }, icon('edit', 16))),
        goals.length ? goalTiles(goals, view)
          : h('button.link', { onclick: editRings }, 'Pick your goals')),
      { left: view === 'day' ? setView('week') : null, right: view === 'week' ? setView('day') : null, target: () => body.querySelector('.rings-card') }),
    ],
      restday: () => tabOn('workout') && !state.active ? restBanner(() => goTab('workout')) : null,
      daily: () => habitsCard(openGoals),
      next: () => nextCard(),
      week: () => weekCard(),
      macros: () => macrosCard(t),
      water: () => (tabOn('nutrition') ? h('div.home-solo', waterCard(today)) : null),
      readiness: () => readinessCard(),
      progress: () => [
      h('div.section-head', h('h2.section-title', 'Progress & trends')),
      progressCards(),
    ],
      strength: () => (tabOn('workout') ? oneRmSection() : null),
      calendar: () => tabOn('workout') ? [h('div.section-head', h('h2.section-title', 'Calendar')), calendar(draw)] : null,
      today: () => [
      h('div.section-head', h('h2.section-title', 'Today')),
      h('section.card.list-card.today',
        tabOn('workout') || tabOn('fitness') ? h('div.today-row',
          h('span.today-ico', icon('dumbbell', 20)),
          h('span.today-text',
            h('span.today-k', 'Workout'),
            h('span.today-v', todayWorkouts.length || todayActs.length ? [...todayWorkouts.map((w) => `${w.name} · ${fmtDurationWords(workoutStats(w).duration)}`), ...todayActs.map((a) => `${activityType(a.type).name} · ${fmtDurationWords(a.dur)}`)].join(', ') : state.active ? 'In progress' : dayPlan(today) === 'rest' ? (restNote()?.tone === 'behind' ? 'Rest day · behind this week' : 'Rest day') : dayPlan(today) === 'planned' ? 'Planned today' : 'Not yet')),
          todayWorkouts.length || todayActs.length ? h('span.ring-check.big', '✓') : h('button.btn.gold-soft.small', { onclick: () => goTab(tabOn('workout') ? 'workout' : 'fitness') }, state.active ? 'Resume' : tabOn('workout') ? 'Start' : 'Add')) : null,
        tabOn('nutrition') ? h('div.today-row',
          h('span.today-ico', icon('plate', 20)),
          h('span.today-text',
            h('span.today-k', 'Food'),
            h('span.today-v', t.entries ? `${fmtNum(t.kcal)} kcal · ${Math.round(t.p)} g protein` : 'Nothing logged')),
          h('button.btn.gold-soft.small', { onclick: () => quickAdd({}) }, 'Add')) : null,
        h('div.today-row',
          h('span.today-ico', icon('scale', 20)),
          h('span.today-text',
            h('span.today-k', 'Weigh-in'),
            h('span.today-v', todayWeigh ? `${bodyDisplay(todayWeigh.kg)} ${bodyUnit()}` : 'Not yet')),
          todayWeigh ? h('span.ring-check.big', '✓') : h('button.btn.gold-soft.small', { onclick: logWeightSheet }, 'Log'))),
    ],
      nudges: () => [
      prompts.map((p) => h('button.card.prompt', { onclick: p.action },
        h('span.prompt-ico', icon(p.icon, 20)), h('span.today-text', h('span.today-k.strong', p.text), h('span.today-v', p.sub)), h('span.prompt-go', icon('back', 16)))),
    ],
      groups: () => [
      cloudOn() ? h('div.section-head', h('h2.section-title', 'Groups')) : null,
      groupsCard(),
    ],
      profile: () => [
      h('div.section-head', h('h2.section-title', 'Profile')),
      h('section.card.profile',
        h('button.avatar', { onclick: editName, 'aria-label': 'Edit your name' }, name ? name[0].toUpperCase() : icon('user', 26)),
        h('div.profile-text',
          name ? h('div.profile-name', name) : h('button.link', { onclick: editName }, 'Add your name'),
          h('div.profile-sub', `Carving since ${fmtDate(since, { month: 'long', year: 'numeric' })}`)),
        o.streak ? h('div.streak', h('span.streak-v', o.streak), h('span.streak-k', 'week streak')) : null),
      h('div.tiles',
        stat(o.total, 'Workouts', 'all time'),
        stat(`${short(+toDisplay(o.volume) || 0)}`, 'Lifted', `${unit()} total`),
        stat(o.prCount, 'Records', 'personal bests'),
        stat(fmtHours(o.time), 'Trained', 'hours total')),

      o.recentPRs.length ? h('div.section-head', h('h2.section-title', 'Recent records')) : null,
      o.recentPRs.length ? h('section.card.list-card', o.recentPRs.map((p) => h('div.pr-line',
        h('span.pr-icon', icon('trophy', 16)),
        h('span.pr-line-text', h('span.pr-line-name', exercise(p.exId).name), h('span.pr-line-kind', `${p.kind} · ${fmtDate(p.when, { month: 'short', day: 'numeric' })}`)),
        h('span.pr-line-val', p.kg != null ? `${toDisplay(p.kg)} ${unit()}` : `${p.reps} reps`)))) : null,
    ],
    };

    const section = (id) => (id.startsWith('w:') ? widgetCard(id, { onOpen: (tab) => goTab(tabOn(tab) ? tab : 'home') }) : SECTIONS[id]?.());

    fill(body,
      h('header.home-head',
        // Just the greeting, in the top row like every other tab's title (the date was one line too many)
        h('div.home-hello', fitTitle(h('h1.home-title', { 'aria-label': `${hello(name)}. ${fmtDate(Date.now(), { weekday: 'long', month: 'long', day: 'numeric' })}` }, hello(name)))),
        h('div.home-head-btns',
          goalsButton(),
          h('button.icon-btn', { onclick: openSettings, 'aria-label': 'Settings' }, icon('gear')))),

      editingHome ? h('div.hs-bar', h('div', h('b', 'Edit Home'), h('span', 'Drag the grips to reorder')), h('button.btn.gold.small', { onclick: () => { editingHome = false; draw(); } }, 'Done')) : null,
      editingHome
        ? h('div.hs-list', homeSections().map((id) => editWrap(id, section(id), (e, el) => dragSection(e, el, body))))
        : homeSections().map((id) => section(id)),
      editingHome
        ? h('button.hs-add', { onclick: addSheet }, icon('plus', 18), 'Add to Home')
        : h('button.link.home-edit', { onclick: () => { editingHome = true; draw(); body.scrollTop = 0; } }, 'Edit Home page'),
      h('div.bottom-space'),
    );
    setTimeout(celebrate, 0);   // it may save, which redraws: do that after this draw
  }

  redrawHome = draw;
  draw();
  el.append(body);
  return { el, refresh: draw };
}
