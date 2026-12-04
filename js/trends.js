// Trends: your numbers over time, and your estimated metabolism worked out
// from what you eat and how your weight moves.

import { h, fill, icon, navBar, fmtNum, fmtDate, swipeSegment, sheet } from './ui.js';
import { state, ymd, dayTotals, weekStart, workoutStats, toDisplay, unit, bodyDisplay, bodyUnit, daySkipped, setDayCheck, gymWorkouts } from './store.js';
import { lineChart, barChart, COLORS } from './charts.js';
import { trend, latestWeight } from './body.js';
import { activityKcal } from './fitness.js';

const KCAL_PER_KG = 7700;   // energy in a kilogram of body weight change (common estimate)
const LIFT_MET = 5;         // weight training ≈ 5 METs (kcal per kg per hour)

let range = 28;
export const NEED = { food: 14, weigh: 4, spread: 10 };
// Confidence: Low until there's a lot of data. High = about a month of near-daily logging.
export const SURE = { mid: { food: 18, weigh: 7 }, high: { food: 24, weigh: 12 } };

/**
 * Estimate maintenance calories (TDEE) from intake and weight trend:
 *   maintenance = average intake − (weight change × 7700 kcal/kg) / days
 * then take out workout calories to estimate what you burn without training.
 */
/**
 * Finished days with food logged in the window: [{ k, kcal, odd? }].
 * A day "looks off" when it's far from your usual (under half or over 1.8× your
 * median, or under 1,000 kcal): usually a day you didn't finish logging. Those
 * are asked about and left out until you say they were real.
 */
export function foodDays(days = 28) {
  const out = [];
  for (let i = days - 1; i >= 1; i--) {
    const k = ymd(Date.now() - i * 864e5);
    const t = dayTotals(k);
    if (t.entries) out.push({ k, kcal: t.kcal });   // nothing logged: not a day at all
  }
  const sorted = out.map((d) => d.kcal).sort((a, b) => a - b);
  const med = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  for (const d of out) {
    if (state.food.keep?.[d.k]) continue;
    if (d.kcal < Math.max(1000, med * 0.5)) d.odd = 'much lower than usual';
    else if (sorted.length >= 5 && d.kcal > med * 1.8) d.odd = 'much higher than usual';
  }
  return out;
}

export function metabolism(days = 28) {
  const end = Date.now();
  const startTs = end - days * 864e5;
  const fd = foodDays(days);
  const logged = fd.filter((d) => !d.odd && !daySkipped(d.k)).map((d) => d.kcal);
  const tr = trend().filter((p) => p.x >= startTs);
  // Enough to see past day-to-day water swings: two weeks of food and 4 weigh-ins at least 10 days apart end to end
  const spread = tr.length > 1 ? (tr[tr.length - 1].x - tr[0].x) / 864e5 : 0;
  if (logged.length < NEED.food || tr.length < NEED.weigh || spread < NEED.spread) {
    return { ready: false, odd: fd.filter((d) => d.odd && !daySkipped(d.k)).length, logged: logged.length, weighins: tr.length, spread: Math.floor(spread),
      need: { food: Math.max(0, NEED.food - logged.length), weigh: Math.max(0, NEED.weigh - tr.length), spread: Math.max(0, Math.ceil(NEED.spread - spread)) } };
  }
  const span = Math.max(7, (tr[tr.length - 1].x - tr[0].x) / 864e5);
  const dKg = tr[tr.length - 1].y - tr[0].y;
  const intake = logged.reduce((a, b) => a + b, 0) / logged.length;
  const tdee = intake - (dKg * KCAL_PER_KG) / span;
  const kg = latestWeight()?.kg || 75;
  const ws = gymWorkouts().filter((w) => w.start >= startTs);
  const acts = state.activities.filter((a) => a.start >= startTs);
  // Lifting at ~5 METs, plus cardio (Health's active calories, or an estimate)
  const liftKcal = ws.reduce((n, w) => n + ((LIFT_MET - 1) * kg * workoutStats(w).duration) / 36e5, 0);
  const workoutKcal = (liftKcal + acts.reduce((n, a) => n + activityKcal(a), 0)) / days;
  const at = (lv) => logged.length >= lv.food && tr.length >= lv.weigh;
  const confidence = at(SURE.high) ? 'High' : at(SURE.mid) ? 'Medium' : 'Low';
  const toHigh = { food: Math.max(0, SURE.high.food - logged.length), weigh: Math.max(0, SURE.high.weigh - tr.length) };
  return { ready: true, tdee, intake, dKg, span, workoutKcal, resting: tdee - workoutKcal, logged: logged.length, weighins: tr.length, confidence, toHigh, workouts: ws.length, activities: acts.length };
}

/** Days that look off: ask whether to leave them out. */
function oddDaysCard(redraw) {
  const fd = foodDays(56);
  const ask = fd.filter((d) => d.odd && !daySkipped(d.k));
  const out = fd.filter((d) => daySkipped(d.k));
  if (!ask.length && !out.length) return null;
  const day = (k) => fmtDate(new Date(k + 'T12:00').getTime(), { weekday: 'short', month: 'short', day: 'numeric' });
  const set = (k, v) => { setDayCheck(k, v); redraw(); };
  return h('section.card.odd-card',
    ask.length ? [
      h('div.odd-title', icon('alert', 15), `${ask.length === 1 ? 'This day looks' : 'These days look'} off`),
      h('p.fine', 'Left out of your metabolism until you keep them.'),
      ask.slice(0, 8).map((d) => h('div.odd-row',
        h('div.odd-text', h('b', day(d.k)), h('span', `${fmtNum(d.kcal)} kcal · ${d.odd}`)),
        h('button.btn.small.dark', { onclick: () => set(d.k, 'keep') }, 'Keep'),
        h('button.btn.small.gold-soft', { onclick: () => set(d.k, 'skip') }, 'Leave out'))),
    ] : null,
    out.length ? h('details.odd-out',
      h('summary', `${out.length} day${out.length === 1 ? '' : 's'} left out`),
      out.map((d) => h('div.odd-row', h('div.odd-text', h('b', day(d.k)), h('span', `${fmtNum(d.kcal)} kcal`)), h('button.link.small-link', { onclick: () => set(d.k, null) }, 'Put back')))) : null);
}

/** One short line on the card: how sure the number is (the details are behind the ⓘ). */
function confidencePill(m) {
  const step = { Low: 1, Medium: 2, High: 3 }[m.confidence];
  return h('div.conf-pill.' + m.confidence.toLowerCase(), h('span', m.confidence === 'Low' ? 'Early guess' : m.confidence === 'Medium' ? 'Getting closer' : 'Solid'), h('span.conf-meter', [1, 2, 3].map((i) => h('i' + (i <= step ? '.on' : '')))));
}

/** Everything behind the number, for anyone who wants it. */
function metabolismInfo(m) {
  const s = sheet(h('div.form',
    h('div.sheet-head', h('span'), h('div.sheet-title', 'Your metabolism'), h('button.link.strong', { onclick: () => s.close() }, 'Done')),
    h('p.scan-why', 'Carver works out how many calories you burn from what you eat and how your weight moves: if you ate a steady amount and your weight held, that amount is your maintenance.'),
    m.ready ? [
      confidenceBar(m),
      h('p.scan-why', `You ate ${fmtNum(m.intake)} kcal a day on average and your weight trend moved ${m.dKg >= 0 ? '+' : '−'}${bodyDisplay(Math.abs(m.dKg))} ${bodyUnit()} over ${Math.round(m.span)} days.`),
      h('p.scan-why', `“Without workouts” is your burn on rest days. Your ${m.workouts} gym workout${m.workouts === 1 ? '' : 's'}${m.activities ? ` and ${m.activities} activit${m.activities === 1 ? 'y' : 'ies'}` : ''} added about ${fmtNum(m.workoutKcal)} kcal a day.${m.activities ? '' : ' Import runs and rides on Fitness to sharpen this.'}`)] : null,
    h('label.form-label', 'Using it'),
    h('p.scan-why', 'To lose fat, eat 300–500 below maintenance. To build muscle, 200–300 above. It sharpens as you log, and days that look off can be left out.')));
}

/** How much to trust the number: a 3-step meter and what it takes to firm up. */
function confidenceBar(m) {
  const step = { Low: 1, Medium: 2, High: 3 }[m.confidence];
  const more = [m.toHigh.food ? `${m.toHigh.food} more day${m.toHigh.food === 1 ? '' : 's'} of food` : null, m.toHigh.weigh ? `${m.toHigh.weigh} more weigh-in${m.toHigh.weigh === 1 ? '' : 's'}` : null].filter(Boolean).join(' and ');
  return h('div.conf.' + m.confidence.toLowerCase(),
    h('div.conf-top', h('b', m.confidence === 'Low' ? 'Low confidence: an early guess' : m.confidence === 'Medium' ? 'Medium confidence: getting closer' : 'High confidence'),
      h('span.conf-meter', [1, 2, 3].map((i) => h('i' + (i <= step ? '.on' : ''))))),
    m.confidence === 'High'
      ? h('span.conf-sub', 'Based on about a month of steady logging. Keep logging and it keeps up with you.')
      : h('span.conf-sub', `${m.confidence === 'Low' ? 'Could be off by a few hundred calories.' : 'Could still be off by a couple hundred calories.'} Reliable after about ${SURE.high.food} days of food and ${SURE.high.weigh} weigh-ins: ${more} to go.${m.confidence === 'Low' ? ' Don’t change your diet on it yet.' : ''}`));
}

/** Two panels on the same dates: your weight trend, and calories eaten (7-day average) against your maintenance. */
function metaChart(m, days) {
  const start = Date.now() - days * 864e5;
  const weight = trend().filter((p) => p.x >= start);
  const daily = [];
  for (let ts = start + 864e5; ts < Date.now(); ts += 864e5) {
    const k = ymd(ts);
    if (k === ymd()) continue;
    const t = dayTotals(k);
    if (t.entries && t.kcal > 600 && !daySkipped(k)) daily.push({ x: new Date(k + 'T12:00').getTime(), kcal: t.kcal });
  }
  const kcal = daily.map((d) => {
    const wk = daily.filter((e) => e.x <= d.x && e.x > d.x - 7 * 864e5);
    return { x: d.x, y: Math.round(wk.reduce((n, e) => n + e.kcal, 0) / wk.length) };
  });
  // Same dates across both panels, each with its own scale
  const xs = weight.map((p) => p.x).concat(kcal.map((p) => p.x));
  const xDomain = [Math.min(...xs), Math.max(...xs)];
  const day = (t) => fmtDate(t, { month: 'short', day: 'numeric' });
  return [
    h('div.meta-panel-k', 'Weight trend', h('span', bodyUnit())),
    lineChart(weight.map((p) => ({ ...p, y: +bodyDisplay(p.y) })), {
      height: 130, dots: false, xDomain, fmtY: (v) => (Math.abs(v - Math.round(v)) < 0.05 ? Math.round(v) : v.toFixed(1)), label: 'Weight trend',
      tip: (p) => `<b>${bodyDisplay(p.raw)} ${bodyUnit()}</b><span>Trend ${p.y.toFixed(1)} · ${day(p.x)}</span>`,
    }),
    h('div.meta-panel-k', 'Calories eaten', h('span', '7-day average')),
    lineChart(kcal, {
      height: 110, dots: false, area: false, color: COLORS.calories, goal: Math.round(m.tdee), goalColor: COLORS.calories, xDomain, minSpan: 400,
      fmtY: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v), label: 'Calories eaten, 7-day average, against maintenance', empty: 'Log food to see it here',
      tip: (p) => `<b>${fmtNum(p.y)} kcal a day</b><span>${fmtNum(Math.abs(p.y - m.tdee))} ${p.y > m.tdee ? 'over' : 'under'} maintenance · ${day(p.x)}</span>`,
    }),
    h('div.chart-legend',
      h('span', h('i.key-line', { style: { background: COLORS.calories } }), 'Calories eaten'),
      h('span', h('i.key-line.dash', { style: { borderColor: COLORS.calories } }), `Maintenance ${fmtNum(m.tdee)}`)),
  ];
}

export function trendsPage() {
  const el = h('div.page');
  const body = swipeSegment(h('div.scroll-body'));

  function draw() {
    const now = Date.now();
    const start = now - range * 864e5;
    const m = metabolism(Math.max(28, Math.min(range, 56)));
    const g = state.goals;

    // Daily food
    const days = [];
    for (let ts = start + 864e5; ts <= now; ts += 864e5) { const k = ymd(ts); const t = dayTotals(k); days.push({ x: ts, k, kcal: t.kcal, p: t.p, logged: t.entries > 0 && !daySkipped(k) }); }
    const short = range > 60;   // long ranges: weekly averages instead of daily bars
    const foodSeries = (key) => short
      ? weeklyAvg(days, key)
      : days.filter((d) => d.logged).map((d) => ({ x: d.x, y: Math.round(d[key]) }));

    // Weekly training
    const weeks = [];
    for (let w = weekStart(start); w <= now; w = weekStart(w + 8 * 864e5)) {
      const ws = gymWorkouts().filter((x) => x.start >= w && x.start < w + 7 * 864e5);
      weeks.push({ x: w, y: ws.length, vol: ws.reduce((n, x) => n + workoutStats(x).volume, 0) });
    }
    const weight = trend().filter((p) => p.x >= start);
    const fmtDay = (t) => fmtDate(t, { month: 'short', day: 'numeric' });

    fill(body,
      navBar({ title: 'Trends', backLabel: 'Home', large: true }),
      h('div.segment.range', [[28, '4W'], [91, '3M'], [182, '6M'], [365, '1Y']].map(([d, l]) => h('button' + (range === d ? '.on' : ''), { onclick: () => { range = d; draw(); } }, l))),

      // Metabolism
      h('div.section-head', h('h2.section-title', 'Your metabolism'), h('button.icon-btn.info-btn', { onclick: () => metabolismInfo(m), 'aria-label': 'How this works' }, icon('info', 20))),
      oddDaysCard(draw),
      m.ready
        ? h('section.card.meta-card',
          confidencePill(m),
          h('div.meta-top' + (m.confidence === 'High' ? '' : '.unsure'),
            h('div', h('div.energy-v', m.confidence === 'High' ? '' : '≈ ', fmtNum(m.tdee)), h('div.energy-k', 'kcal a day to maintain')),
            h('div.energy-goal', h('div.meta-rest', fmtNum(m.resting)), h('div.energy-k', 'without workouts'))),
          metaChart(m, Math.max(28, Math.min(range, 56))),
          h('div.meta-foot', h('span', `${m.logged} days of food · ${m.weighins} weigh-ins`), h('button.link.small', { onclick: () => metabolismInfo(m) }, 'How it works')))
        : h('section.card.meta-card',
          h('div.empty-title.left', 'Not enough data yet'),
          h('p.fine', 'From what you eat and how your weight moves. It waits for enough data to see past water swings.'),
          [[`Days of food logged`, m.logged, NEED.food], [`Weigh-ins`, m.weighins, NEED.weigh], [`Days between first and last weigh-in`, m.spread, NEED.spread]].map(([l, v, n]) => h('div.need-row',
            h('div.need-line', h('span', l), h('b' + (v >= n ? '.done' : ''), v >= n ? '✓' : `${v} of ${n}`)),
            h('div.lb-bar', h('i', { style: { width: Math.min(100, (v / n) * 100) + '%' } })))),
          h('p.fine', 'Last 4 weeks.')),

      h('div.section-head', h('h2.section-title', 'Weight')),
      h('section.card.chart-card', lineChart(weight.map((p) => ({ ...p, y: +bodyDisplay(p.y) })), {
        height: 170, dots: weight.length < 30, fmtY: (v) => Math.round(v), label: 'Weight trend', empty: 'Log your weight to see it here',
        tip: (p) => `<b>${bodyDisplay(p.raw)} ${bodyUnit()}</b><span>Trend ${p.y} · ${fmtDay(p.x)}</span>`,
      })),

      h('div.section-head', h('h2.section-title', 'Calories'), h('span.section-count', short ? 'weekly average' : 'per day')),
      h('section.card.chart-card', barChart(foodSeries('kcal'), {
        height: 160, color: COLORS.calories, goal: g.kcal, fmtY: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v), fmtX: fmtDay, label: 'Calories per day', empty: 'Log food to see it here',
        tip: (p) => `<b>${fmtNum(p.y)} kcal</b><span>${fmtDay(p.x)}</span>`,
      })),

      h('div.section-head', h('h2.section-title', 'Protein'), h('span.section-count', short ? 'weekly average' : 'per day')),
      h('section.card.chart-card', barChart(foodSeries('p'), {
        height: 160, color: COLORS.protein, goal: g.p, fmtX: fmtDay, label: 'Protein per day', empty: 'Log food to see it here',
        tip: (p) => `<b>${fmtNum(p.y)} g</b><span>${fmtDay(p.x)}</span>`,
      })),

      h('div.section-head', h('h2.section-title', 'Workouts'), h('span.section-count', 'per week')),
      h('section.card.chart-card', barChart(weeks.map((w) => ({ ...w, color: w.y >= g.workoutsPerWeek ? COLORS.gold : COLORS.gym, dim: w.y < g.workoutsPerWeek })), {
        height: 140, goal: g.workoutsPerWeek, fmtX: fmtDay, label: 'Workouts per week', empty: 'Finish a workout to see it here',
        tip: (p) => `<b>${p.y} workout${p.y === 1 ? '' : 's'}</b><span>Week of ${fmtDay(p.x)}</span>`,
      })),

      h('div.section-head', h('h2.section-title', 'Volume'), h('span.section-count', `${unit()} per week`)),
      h('section.card.chart-card', barChart(weeks.map((w) => ({ x: w.x, y: Math.round(+toDisplay(w.vol) || 0) })), {
        height: 140, color: COLORS.gold, fmtY: (v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : v), fmtX: fmtDay, label: 'Training volume per week', empty: 'Finish a workout to see it here',
        tip: (p) => `<b>${fmtNum(p.y)} ${unit()}</b><span>Week of ${fmtDay(p.x)}</span>`,
      })),
      h('div.bottom-space'),
    );
  }
  draw();
  el.append(body);
  return { el, refresh: draw };
}

/** Average of the logged days in each week. */
function weeklyAvg(days, key) {
  const out = new Map();
  for (const d of days) {
    if (!d.logged) continue;
    const w = weekStart(d.x);
    const cur = out.get(w) || { n: 0, sum: 0 };
    cur.n++; cur.sum += d[key];
    out.set(w, cur);
  }
  return [...out.entries()].map(([x, v]) => ({ x, y: Math.round(v.sum / v.n) }));
}
