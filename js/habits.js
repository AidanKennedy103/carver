// Daily goals ("habits"): things you either did today or didn't, like "50 pushups".
// Each one is a slider on Home: slide it across when it's done. Your groups hear
// right away when you finish one, and at 8 am the next day if you missed one
// (the server posts misses, so it works even when the app is closed).
//
// Stored in goals.custom as { id, name, since }. Older goals that had a number
// target ({ target, unit }) count as done once that amount was logged.

import { h, fill, icon, actionSheet, navBar, sheet, toast, promptBox, confirmBox, fmtDate } from './ui.js';
import { state, commit, ymd, addDays, uid, waterOn, dayTotals, dayGoals, kcalHit, gymWorkouts, wtypes, countsAs } from './store.js';
import { goalsButton } from './goals.js';

export const MAX_HABITS = 10;
export const habits = () => state.goals.custom || [];
const need = (g) => g.target || 1;

/** The first day a daily goal counts: when you added it, or when you joined Carver if that's later. */
export const habitStart = (g) => { const j = ymd(state.profile.joined || Date.now()); return g.since && g.since > j ? g.since : j; };

/** A daily goal about water ticks itself once you've drunk your water goal that day. */
// ---------- Daily goals tied to something Carver already tracks ----------
// A linked goal ({ auto: 'weigh' }) ticks itself when that thing happens: a weigh-in, your water,
// your calories or protein, "I logged everything" in Nutrition, steps, a workout, sleep. You can
// still slide it by hand. Older goals are linked by their name ("Daily weigh in", "Drink water").
const L = (ml) => (ml / 1000).toFixed(1).replace(/\.0$/, '') + ' L';
const fmtK = (n) => Math.round(n).toLocaleString();
export function autoGoals() {
  return [
    { k: 'weigh', name: 'Weigh in', sub: () => 'Ticks when you log a weight', done: (d) => state.body.weights.some((w) => ymd(w.ts) === d) },
    { k: 'tracked', name: 'Track all my food', sub: () => 'Ticks when you tap “I logged everything” in Nutrition', done: (d) => !!state.food.keep?.[d] },
    { k: 'water', name: 'Drink my water', sub: () => `Ticks at ${L(state.goals.water || 2500)}`, done: (d) => waterOn(d) >= (state.goals.water || 2500) },
    { k: 'protein', name: 'Hit my protein', sub: (d = ymd()) => `Ticks at ${fmtK(dayGoals(d).p)} g`, done: (d) => dayTotals(d).p >= dayGoals(d).p },
    { k: 'kcal', name: 'Hit my calories', sub: (d = ymd()) => `Ticks when you’re on your ${fmtK(dayGoals(d).kcal)} kcal`, done: (d) => kcalHit(dayTotals(d).kcal, dayGoals(d).kcal, d) },
    { k: 'steps', name: 'Hit my steps', sub: () => `Ticks at ${fmtK(state.goals.steps || 8000)} steps (from Apple Health)`, done: (d) => (state.health?.days?.[d]?.steps || 0) >= (state.goals.steps || 8000) },
    { k: 'workout', name: 'Work out', sub: () => 'Ticks when you finish a gym workout', done: (d) => gymWorkouts().some((w) => ymd(w.start) === d) },
    ...wtypes().map((t) => ({ k: 'type:' + t.id, name: `Do my ${t.name}`, sub: () => `Ticks when you log a ${t.name} workout`, done: (d) => state.workouts.some((w) => countsAs(w, t.id) && ymd(w.start) === d) })),
    { k: 'sleep', name: 'Sleep enough', sub: () => `Ticks at ${state.goals.sleep || 8} h of sleep`, done: (d) => (state.recovery?.[d]?.sleep || state.health?.days?.[d]?.sleep || 0) >= (state.goals.sleep || 8) },
  ];
}
/** What a goal is tied to: what you picked, or (for older goals) a good guess from its name. */
function guess(name = '') {
  if (/weigh/i.test(name)) return 'weigh';
  if (/water|hydrat/i.test(name)) return 'water';
  if (/(track|log).*(food|macro|meal|everything|all)|all.*macro/i.test(name)) return 'tracked';
  if (/protein/i.test(name)) return 'protein';
  if (/calori/i.test(name)) return 'kcal';
  if (/\bsteps?\b/i.test(name)) return 'steps';
  return null;
}
export const linkOf = (g) => { const k = g.auto === 'none' ? null : g.auto || guess(g.name); return k ? autoGoals().find((a) => a.k === k) || null : null; };
const autoDone = (g, date) => !!linkOf(g)?.done(date);
export const autoWater = (g) => linkOf(g)?.k === 'water';
export const isDone = (g, date = ymd()) => (state.checks[date]?.[g.id] || 0) >= need(g) || autoDone(g, date);

export function setDone(g, date, done) {
  commit((s) => {
    s.checks[date] = { ...(s.checks[date] || {}), [g.id]: done ? need(g) : 0 };
  });
  if (!done) import('./groups.js').then((m) => m.unpublish('h:' + g.id + ':' + date)).catch(() => {});
}

/** A slide-to-complete control. Done: shows the check; tap it to undo. */
export function habitSlider(g, date = ymd(), { tag } = {}) {
  const done = isDone(g, date);
  const knob = h('span.slide-knob', icon(done ? 'check' : 'back', 22));
  const fillBar = h('span.slide-fill');
  const link = linkOf(g);
  const label = h('span.slide-label', h('b', g.name), tag ? h('span.slide-tag', tag) : null, h('span.slide-hint', done ? (autoDone(g, date) ? 'Done · ticked itself' : 'Done') : link ? link.sub(date) : 'Slide when done'));
  const el = h('div.slide.no-swipe' + (done ? '.done' : ''), { role: 'button', 'aria-label': done ? `${g.name}: done. Tap to undo.` : `${g.name}: slide to mark done`, tabindex: 0 }, fillBar, label, knob);

  if (done) {
    el.onclick = () => autoDone(g, date) ? toast(`Ticked itself: ${link.sub(date).replace(/^Ticks (when|at)\s*/, '').replace(/^you /, '')}`) : actionSheet(g.name, [{ label: 'Mark as not done', danger: true, onClick: () => setDone(g, date, false) }]);
    return el;
  }
  // Keyboard and screen readers: Enter marks it done
  el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); finish(); } };
  let x0 = null, max = 0, x = 0;
  const place = (v) => { x = Math.max(0, Math.min(max, v)); knob.style.transform = `translateX(${x}px)`; fillBar.style.width = `${x + 52}px`; label.style.opacity = String(1 - (x / max) * 0.8); };
  knob.addEventListener('pointerdown', (e) => {
    max = el.clientWidth - knob.offsetWidth - 8;
    x0 = e.clientX - x;
    try { knob.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    el.classList.add('dragging');
  });
  knob.addEventListener('pointermove', (e) => { if (x0 != null) place(e.clientX - x0); });
  const release = () => {
    if (x0 == null) return;
    x0 = null;
    el.classList.remove('dragging');
    if (x > max * 0.8) finish();
    else place(0);
  };
  knob.addEventListener('pointerup', release);
  knob.addEventListener('pointercancel', release);
  function finish() {
    max = max || el.clientWidth - knob.offsetWidth - 8;
    place(max);
    el.classList.add('done');
    navigator.vibrate?.(20);
    setTimeout(() => setDone(g, date, true), 180);   // let the knob land before Home redraws
  }
  return el;
}

// The day the Daily goals card is showing. Home redraws after every tick, so it lives out here;
// it snaps back to today if you leave it for a minute.
let shownDay = null, shownAt = 0;
const BACK_DAYS = 30;

/** The Daily goals card on Home: today's sliders (step back with ‹ to fill in a day you forgot),
 *  just for the day shown. */
export function habitsCard(onEdit) {
  const list = habits();
  if (!list.length) return null;
  const today = ymd(), yesterday = addDays(today, -1);
  if (!shownDay || shownDay > today || Date.now() - shownAt > 60e3) shownDay = today;
  const box = h('div');
  const oldest = () => { const first = list.reduce((m, g) => (habitStart(g) < m ? habitStart(g) : m), today); const lim = addDays(today, -BACK_DAYS); return first > lim ? first : lim; };
  const go = (d) => { const k = addDays(shownDay, d); if (k > today || k < oldest()) return; shownDay = k; shownAt = Date.now(); draw(); };
  const dayWord = (k) => (k === today ? 'Today' : k === yesterday ? 'Yesterday' : fmtDate(new Date(k + 'T12:00').getTime(), { weekday: 'short', month: 'short', day: 'numeric' }));
  function draw() {
    const day = shownDay, isToday = day === today;
    // Only the day you're looking at (yesterday's no longer carry over into the morning; use ‹ to go back)
    const shown = list.filter((g) => habitStart(g) <= day);
    fill(box,
      h('div.section-head', h('h2.section-title', 'Daily goals'), h('button.link.small', { onclick: onEdit }, 'Edit')),
      h('div.hday',
        h('button.hday-arrow', { 'aria-label': 'Day before', disabled: day <= oldest(), onclick: () => go(-1) }, icon('back', 18)),
        h('button.hday-label' + (isToday ? '' : '.past'), { onclick: () => { if (!isToday) { shownDay = today; draw(); } } }, dayWord(day), isToday ? null : h('span.hday-back', 'Back to today')),
        h('button.hday-arrow.fwd', { 'aria-label': 'Next day', disabled: isToday, onclick: () => go(1) }, icon('back', 18))),
      h('section.card.habits',
        shown.map((g) => habitSlider(g, day))),
      isToday ? null
          : h('p.fine.hday-tip', `Ticking off ${dayWord(day).toLowerCase() === 'yesterday' ? 'yesterday' : dayWord(day)}. Slide any you did that day.`),
    );
  }
  draw();
  return box;
}

// ---------- Streaks and history ----------

/** Days in a row done, up to today (today not done yet doesn't break it). */
export function streak(g, today = ymd()) {
  let n = 0, k = isDone(g, today) ? today : addDays(today, -1);
  while (isDone(g, k) && k >= habitStart(g)) { n++; k = addDays(k, -1); }
  return n;
}
/** The longest run ever. */
export function bestStreak(g) {
  const days = Object.keys(state.checks).filter((k) => k >= habitStart(g) && isDone(g, k)).sort();
  let best = 0, run = 0, prev = null;
  for (const k of days) { run = prev && addDays(prev, 1) === k ? run + 1 : 1; best = Math.max(best, run); prev = k; }
  return best;
}
/** Share of the last `n` days done (only counting days since it started counting). */
export function rate(g, n = 30) {
  let of = 0, done = 0;
  for (let i = 0; i < n; i++) {
    const k = addDays(ymd(), -i);
    if (k < habitStart(g)) break;
    of++; if (isDone(g, k)) done++;
  }
  return of ? done / of : 0;
}

// ---------- All your daily goals together (the Home streak card) ----------

/** Share of the goals you had that day that got done (null before you had any). */
export function dayShare(k) {
  const list = habits().filter((g) => habitStart(g) <= k);
  return list.length ? list.filter((g) => isDone(g, k)).length / list.length : null;
}
/** Days in a row with every daily goal done (today not done yet doesn't break it). */
export function allStreak(today = ymd()) {
  let n = 0, k = dayShare(today) === 1 ? today : addDays(today, -1);
  while (dayShare(k) === 1) { n++; k = addDays(k, -1); }
  return n;
}
function allBest() {
  let best = 0, run = 0;
  for (let i = 365; i >= 0; i--) { const k = addDays(ymd(), -i); run = dayShare(k) === 1 ? run + 1 : 0; best = Math.max(best, run); }
  return best;
}

/** Home: your streak of full days, and the last 18 weeks as little blocks (darker = more done). */
export function streakCard(onOpen) {
  if (!habits().length) return null;
  const today = ymd(), n = allStreak(), best = allBest();
  const dow = (new Date(today + 'T12:00').getDay() + 6) % 7;
  const start = addDays(today, -(7 * 17 + dow));
  const cols = [];
  for (let w = 0; w < 18; w++) cols.push(h('div.hs-col', Array.from({ length: 7 }, (_, d) => {
    const k = addDays(start, w * 7 + d), f = k > today ? null : dayShare(k);
    return h('i.hs-cell' + (k > today ? '.none' : f == null ? '.pre' : f === 1 ? '.full' : f > 0 ? '.part' : '') + (k === today ? '.today' : ''));
  })));
  const left = dayShare(today) === 1 ? 'All done today' : `${habits().filter((g) => !isDone(g, today)).length} left today`;
  return [
    h('div.section-head', h('h2.section-title', 'Daily goals streak')),
    h('button.card.hs-card', { onclick: onOpen, 'aria-label': `${n} day streak. Open daily goals` },
      h('div.hs-top',
        h('span.hs-flame' + (n ? '.on' : ''), icon('flame', 20)),
        h('div.hs-num', h('b', n), h('span', n === 1 ? ' day' : ' days')),
        h('div.hs-meta', h('span', left), best > n ? h('span', `Best ${best}`) : n ? h('span.gold-text', 'Your best yet') : null)),
      h('div.hs-grid', cols)),
  ];
}

// ---------- Becoming automatic ----------
// A UCL study (Lally et al., 2010) found a new daily habit took 66 days on average to
// feel automatic (anywhere from 18 to 254), and that missing a day now and then didn't
// reset it. So progress counts days done, not an unbroken streak.
export const FORM_DAYS = 66;
export const doneDays = (g) => Object.keys(state.checks).filter((k) => k >= habitStart(g) && isDone(g, k)).length;
export function stage(g) {
  const n = doneDays(g);
  if (n >= FORM_DAYS) return { n, word: 'Formed', sub: 'This one runs on autopilot now.' };
  if (n >= 45) return { n, word: 'Almost automatic', sub: `${FORM_DAYS - n} more days` };
  if (n >= 21) return { n, word: 'Building', sub: `${FORM_DAYS - n} days to automatic` };
  return { n, word: 'Starting', sub: `${FORM_DAYS - n} days to automatic` };
}
const MILESTONES = [7, 21, 30, 66, 100];

/** Twelve weeks of squares, Monday at the top. Tap a past day to mark it done or not. */
function heatMap(g, redraw) {
  const today = ymd();
  const dow = (new Date(today + 'T12:00').getDay() + 6) % 7;
  const start = addDays(today, -(7 * 11 + dow));
  const cols = [];
  for (let w = 0; w < 12; w++) {
    cols.push(h('div.hm-col', Array.from({ length: 7 }, (_, d) => {
      const k = addDays(start, w * 7 + d);
      if (k > today || k < habitStart(g)) return h('i.hm-cell.future');   // before it started counting: not a miss
      return h('button.hm-cell' + (isDone(g, k) ? '.on' : '') + (k === today ? '.today' : ''), {
        'aria-label': `${fmtDate(new Date(k + 'T12:00').getTime(), { weekday: 'short', month: 'short', day: 'numeric' })}: ${isDone(g, k) ? 'done' : 'not done'}`,
        onclick: () => { setDone(g, k, !isDone(g, k)); redraw(); },
      });
    })));
  }
  return h('div.hm', h('div.hm-days', ['M', '', 'W', '', 'F', '', 'S'].map((d) => h('span', d))), h('div.hm-grid', cols));
}

const hourLabel = (hr) => new Date(2000, 0, 1, hr).toLocaleTimeString([], { hour: 'numeric' });

function editHabit(g, redraw) {
  actionSheet(g.name, [
    { label: 'Rename', onClick: async () => { const n = (await promptBox('Rename', g.name))?.trim(); if (n) { commit((s) => { const x = s.goals.custom.find((y) => y.id === g.id); if (x) x.name = n.slice(0, 40); }); redraw(); } } },
    { label: g.remind != null ? `Reminder: ${hourLabel(g.remind)}` : 'Add a reminder', onClick: () => reminderSheet(g, redraw) },
    { label: 'Delete', danger: true, onClick: async () => {
      if (!(await confirmBox(`Delete “${g.name}”?`, 'Your groups stop hearing about it. Past days stay in your history.', { ok: 'Delete', danger: true }))) return;
      commit((s) => { s.goals.custom = s.goals.custom.filter((x) => x.id !== g.id); });
      redraw();
    } },
  ]);
}

function reminderSheet(g, redraw) {
  const hours = [6, 7, 8, 9, 12, 15, 17, 18, 19, 20, 21, 22];
  const set = (hr) => {
    commit((s) => { const x = s.goals.custom.find((y) => y.id === g.id); if (x) { if (hr == null) delete x.remind; else x.remind = hr; } });
    s0.close(); redraw();
    toast(hr == null ? 'Reminder off' : `Reminder at ${hourLabel(hr)} if it’s not done`);
  };
  const s0 = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s0.close() }, 'Cancel'), h('div.sheet-title', 'Reminder'), h('span')),
    h('p.fine', `A notification at this time if “${g.name}” isn’t done yet. Needs an account with notifications on.`),
    h('div.hour-grid', hours.map((hr) => h('button.chip' + (g.remind === hr ? '.on' : ''), { onclick: () => set(hr) }, hourLabel(hr)))),
    g.remind != null ? h('button.btn.dark.wide', { onclick: () => set(null) }, 'No reminder') : null));
}

async function addHabit(redraw) { pickDailyGoal(redraw); }

/** Add a daily goal: one that ticks itself from something Carver tracks, or your own. */
export function pickDailyGoal(after = () => {}) {
  if (habits().length >= MAX_HABITS) { toast(`You can have ${MAX_HABITS} daily goals`); return; }
  const have = new Set(habits().map((g) => linkOf(g)?.k).filter(Boolean));
  const add = (goal) => { commit((s) => { s.goals.custom.push({ id: uid(), since: ymd(), ...goal }); }); s.close(); toast(`${goal.name} added`); after(); };
  const s = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', 'New daily goal'), h('span')),
    h('label.form-label', 'Ticks itself'),
    h('div.group', autoGoals().filter((a) => !have.has(a.k)).map((a) => h('button.group-row.dg-pick', { onclick: () => add({ name: a.name, auto: a.k }) },
      h('span.dg-pick-text', h('b', a.name), h('span', a.sub())), h('span.dg-pick-add', icon('plus', 16))))),
    h('label.form-label', 'Your own'),
    h('div.group', h('button.group-row.dg-pick', { onclick: async () => {
      const name = (await promptBox('Daily goal', '', { placeholder: 'e.g. 50 pushups, Read 10 pages' }))?.trim();
      if (name) add({ name: name.slice(0, 40), auto: 'none' });
    } }, h('span.dg-pick-text', h('b', 'Something else'), h('span', 'You slide it when it’s done')), h('span.dg-pick-add', icon('plus', 16)))),
  ), { full: true });
}

// ---------- The Habits tab ----------

export function habitsPage() {
  const el = h('div.page');
  const body = h('div.scroll-body');
  function draw() {
    const list = habits(), today = ymd();
    const doneToday = list.filter((g) => isDone(g, today)).length;
    fill(body,
      navBar({ title: 'Habits', back: false, large: true, wip: true, right: [goalsButton('daily'), h('button.icon-btn.gold-text', { onclick: () => addHabit(draw), 'aria-label': 'Add a daily goal' }, icon('plus', 24))] }),
      list.length ? [
        h('section.card.habit-sum',
          h('div', h('div.energy-v', `${doneToday}/${list.length}`), h('div.energy-k', 'done today')),
          h('div.streak-row', list.filter((g) => streak(g) > 0).sort((a, b) => streak(b) - streak(a)).slice(0, 4).map((g) =>
            h('span.streak-pill' + (streak(g) >= 7 ? '.hot' : ''), icon('flame', 14), h('b', streak(g)), h('span', g.name)))),
          list.some((g) => streak(g) > 0) ? null : h('div.energy-k.streak-none', 'Streaks show here')),
        h('section.card.habits', list.map((g) => habitSlider(g, today))),
        h('div.section-head', h('h2.section-title', 'Streaks')),
        list.map((g) => {
          const cur = streak(g), best = bestStreak(g), pct = Math.round(rate(g) * 100), st = stage(g);
          return h('section.card.habit-card',
            h('div.habit-top',
              h('div.flame' + (cur >= 7 ? '.hot' : cur > 0 ? '.on' : ''), icon('flame', 22), h('b', cur), h('span', 'days')),
              h('div.habit-mid', h('div.habit-name', g.name), h('div.habit-meta', [`best ${best}`, `${pct}% last 30 days`, g.remind != null ? `reminder ${hourLabel(g.remind)}` : null].filter(Boolean).join(' · '))),
              h('button.icon-btn', { onclick: () => editHabit(g, draw), 'aria-label': `${g.name} options` }, icon('more'))),
            h('div.form-track', h('div.form-head', h('b', st.word), h('span', st.n >= FORM_DAYS ? st.sub : `${st.n} of ${FORM_DAYS} days · ${st.sub}`)),
              h('div.form-bar', h('i', { style: { width: `${Math.min(100, (st.n / FORM_DAYS) * 100)}%` } }), [21, 45].map((m) => h('span.form-tick', { style: { left: `${(m / FORM_DAYS) * 100}%` } })))),
            h('div.miles', MILESTONES.map((m) => h('span.mile' + (best >= m ? '.on' : ''), `${m}`))),
            heatMap(g, draw));
        }),
        h('p.fine', `Tap a square to fix a day. A habit takes about ${FORM_DAYS} days of doing it to feel automatic (anywhere from 18 to 254), and a missed day doesn’t reset that.`),
        list.length < MAX_HABITS ? h('button.btn.dark.wide', { onclick: () => addHabit(draw) }, icon('plus', 16), 'Add a daily goal') : null,
      ] : h('div.empty',
        h('div.empty-icon', icon('check', 40)),
        h('div.empty-title', 'Build a habit'),
        h('div.empty-text', 'Things you do each day or don’t, like 50 pushups or reading 10 pages. Slide one across when it’s done.'),
        h('button.btn.gold.wide', { onclick: () => addHabit(draw) }, 'Add your first daily goal')),
      h('div.bottom-space'),
    );
  }
  draw();
  el.append(body);
  return { el, refresh: draw };
}
