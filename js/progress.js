// Progress: body weight, progress photos, and your monthly goals and recaps.

import { h, fill, icon, push, pop, navBar, toast, actionSheet, confirmBox, fmtDate, swipe, swipeSegment, sheet } from './ui.js';
import { commit, state } from './store.js';
import { bodyDisplay as toDisplay, bodyUnit as unit } from './store.js';
import { lineChart, fitNote } from './charts.js';
import { weights, latestWeight, trend, change, logWeightSheet, importSheet, weightRow } from './body.js';
import { photos, addPhoto, deletePhoto, loadInto } from './photos.js';
import { monthlySection } from './monthly.js';
import { account, enabled as cloudOn } from './cloud.js';
import { sharePhoto } from './groups.js';
import { compSection, measureSection, weightGoalText, metricChart, GAP_DAYS, scanPins } from './bodycomp.js';
import { importHealth } from './health.js';
import { goalsButton } from './goals.js';

const fmtW = (kg) => `${toDisplay(kg)} ${unit()}`;
const signed = (kg) => { const v = +toDisplay(Math.abs(kg)); return `${kg > 0 ? '+' : kg < 0 ? '−' : ''}${v} ${unit()}`; };

/** Opens the camera / photo library and saves the picture as a progress photo. */
export function takeProgressPhoto() {
  const input = h('input', { type: 'file', accept: 'image/*', hidden: true });
  input.addEventListener('change', async () => {
    const f = input.files[0];
    input.remove();
    if (!f) return;
    try { toast('Saving photo…'); await addPhoto(f); toast('Progress photo saved'); }
    catch { toast('Could not save that photo'); }
  });
  document.body.append(input);
  input.click();
}

/** Weight, body composition, photos and monthly recaps. tab: shown as the Body tab. */
export function progressPage({ tab = false } = {}) {
  const el = h('div.page.metrics-page');
  const body = h('div.scroll-body');

  function draw() {
    const last = latestWeight();
    const c30 = change(30);
    const recent = trend().filter((p) => p.x > Date.now() - 90 * 864e5);
    const pics = photos();

    fill(body,
      navBar({ title: 'Physical Metrics', back: !tab, backLabel: 'Home', large: true, right: [goalsButton('body')] }),

      // Weight
      h('div.section-head', h('h2.section-title', 'Weight'), weights().length ? h('button.link', { onclick: () => push(weightScreen) }, 'History') : null),
      h('section.card.weight-card',
        // The chart's own readout is the number up top (latest weigh-in and its change), so nothing repeats it
        last ? null : h('div.empty-text.left', 'Log your weight to see your trend.'),
        metricChart(trend(), { pins: () => [...scanPins(), ...photos().map((p) => ({ x: p.ts, label: `Progress photo, ${fmtDate(p.ts, { month: 'short', day: 'numeric' })}`, prompt: `View progress pic from ${fmtDate(p.ts, { month: 'short', day: 'numeric', ...(new Date(p.ts).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) })}`, el: icon('camera', 13), onClick: () => push(() => photoScreen(p.id)) }))] }),
        h('div.btn-pair',
          h('button.btn.gold', { onclick: logWeightSheet }, icon('plus', 18), 'Log weight'),
          h('button.btn.dark', { onclick: importSheet, 'aria-label': 'Sync from your scale or Apple Health' }, icon('scale', 18), 'Sync'))),

      // Body: composition, BMI and progress photos (kept behind a tap) as one grid of tiles
      compSection({ photos: { count: pics.length, latest: pics[0]?.ts, open: () => push(allPhotosScreen), take: takeProgressPhoto } }),
      monthlySection(),
      h('div.bottom-space'),
    );
  }
  draw();
  el.append(body);
  return { el, refresh: draw };
}

// ---------- Weight: its own page (from Home), like a lift's page ----------

export function weightPage() {
  const el = h('div.page');
  const body = h('div.scroll-body');
  const PERIODS = [['1M', 30], ['3M', 91], ['6M', 182], ['1Y', 365], ['All', 0]];
  const dateLong = (t) => fmtDate(t, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const lbs = (kg) => toDisplay(kg);
  const signed = (kg) => `${kg > 0 ? '+' : kg < 0 ? '−' : '±'}${toDisplay(Math.abs(kg))} ${unit()}`;
  /** Longer periods show the average of each week or month, so the line stays readable. */
  const avgPer = (list, gran) => {
    if (gran === 'day') return list;
    const keyOf = (t) => { const d = new Date(t); if (gran === 'month') return d.getFullYear() * 12 + d.getMonth(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
    const g = new Map();
    for (const q of list) { const k = keyOf(q.x); (g.get(k) || g.set(k, []).get(k)).push(q); }
    return [...g.values()].map((arr) => ({ x: arr[arr.length - 1].x, y: arr.reduce((n, q) => n + q.y, 0) / arr.length, n: arr.length, gran, start: arr[0].x }));
  };

  function draw() {
    const days = PERIODS.some(([, d]) => d === state.settings.wtPeriod) ? state.settings.wtPeriod : 91;   // opens on 3 months
    const all = weights().map((w) => ({ x: w.ts, y: w.kg, id: w.id }));
    const since = days ? Date.now() - days * 864e5 : 0;
    const pts = all.filter((q) => q.x >= since);
    const gran = !days || days >= 365 ? 'month' : days >= 182 ? 'week' : 'day';
    const plotted = avgPer(pts, gran);
    const low = pts.reduce((m, q) => (!m || q.y < m.y ? q : m), null);
    const high = pts.reduce((m, q) => (!m || q.y > m.y ? q : m), null);
    const last = pts[pts.length - 1], first = pts[0];
    const word = PERIODS.find(([, d]) => d === days)[0];
    const periodText = days ? { '1M': 'this month', '3M': 'in 3 months', '6M': 'in 6 months', '1Y': 'this year' }[word] : 'all time';

    // The readout: your latest weigh-in, or the point under your finger
    const rv = h('div.lx-val'), rs = h('div.lx-sub'), rg = h('div.lx-sets');
    const readout = (q0) => {
      const q = q0 || last;
      if (!q) { fill(rv, '—'); fill(rs, all.length ? 'No weigh-ins in this period' : 'Log your weight to see your trend'); fill(rg); return; }
      fill(rv, lbs(q.y), h('span.lx-unit', ` ${unit()}`));
      fill(rs, q.gran === 'month' ? `Average in ${fmtDate(q.x, { month: 'long', year: 'numeric' })}` : q.gran === 'week' ? `Average, week of ${fmtDate(q.start, { month: 'short', day: 'numeric' })}` : `${q0 ? '' : 'Latest · '}${dateLong(q.x)}`);
      fill(rg, !q0 && weightGoalText() ? h('span.lx-set', icon('target', 13), ` ${weightGoalText()}`) : null);
    };
    readout(null);

    fill(body,
      h('h2.detail-title', 'Weight'),
      h('div.lx-readout', rv, rs, rg),
      h('section.card.chart-card.lx-chart', lineChart(plotted.map((q) => ({ ...q, kg: q.y, y: +lbs(q.y) })), {
        area: true, gap: { day: GAP_DAYS, week: 45, month: 100 }[gran], height: 220,
        fmtY: (v) => Math.round(v), label: 'Weight',
        fmtX: (t) => new Date(t).toLocaleDateString(undefined, days && days <= 182 ? { month: 'short', day: 'numeric' } : { month: 'short', year: '2-digit' }),
        dots: plotted.length <= 40, sticky: true,
        onSelect: (q) => readout(q ? plotted.find((x) => x.x === q.x) : null),
        empty: all.length ? 'Nothing in this period. Try a longer one.' : 'Log your weight to see your graph',
      })),
      h('div.segment.range.lx-period', PERIODS.map(([l, d]) => h('button' + (d === days ? '.on' : ''), { onclick: () => { state.settings.wtPeriod = d; commit(); draw(); } }, l))),
      pts.length ? h('div.lx-stats.weight-stats',
        h('div.lx-stat', h('span.lx-k', 'Change'), h('span.lx-v' + (pts.length > 1 && last.y - first.y < 0 ? '.down' : ''), pts.length > 1 ? signed(last.y - first.y) : '—'), h('span.lx-d', periodText)),
        h('div.lx-stat', h('span.lx-k', 'Lowest'), h('span.lx-v', `${lbs(low.y)} ${unit()}`), h('span.lx-d', fmtDate(low.x, { month: 'short', day: 'numeric' }))),
        h('div.lx-stat', h('span.lx-k', 'Highest'), h('span.lx-v', `${lbs(high.y)} ${unit()}`), h('span.lx-d', fmtDate(high.x, { month: 'short', day: 'numeric' })))) : null,
      h('div.btn-pair.weight-btns',
        h('button.btn.gold', { onclick: logWeightSheet }, icon('plus', 18), 'Log weight'),
        h('button.btn.dark', { onclick: () => push(weightScreen) }, 'All weigh-ins')),
      h('p.fine.lx-note', 'Tap or drag across the chart to see each weigh-in. 6M and longer show weekly or monthly averages.'),
      h('div.bottom-space'));
  }
  draw();
  el.append(navBar({ title: 'Weight', backLabel: 'Home' }), body);
  return { el, refresh: draw };
}

// ---------- Weight history ----------

function weightScreen() {
  const el = h('div.page');
  const body = swipeSegment(h('div.scroll-body'));
  let range = 90;
  function draw() {
    const all = trend();
    const shown = range ? all.filter((p) => p.x > Date.now() - range * 864e5) : all;
    fill(body,
      h('h2.detail-title', 'Weight'),
      h('div.detail-date', `Each dot is a weigh-in. A break of more than ${GAP_DAYS} days starts a new section. The dashed line is your trend. Scroll the chart side to side to go back in time.`),
      h('div.segment.range', [[30, '1M'], [90, '3M'], [365, '1Y'], [0, 'All']].map(([d, l]) => h('button' + (range === d ? '.on' : ''), { onclick: () => { range = d; draw(); } }, l))),
      h('section.card.chart-card', lineChart((range ? all : shown).map((p) => ({ ...p, y: +toDisplay(p.raw ?? p.y), avg: +toDisplay(p.y) })), {
        height: 200, dots: 'all', gap: GAP_DAYS, area: false, scroll: range || null,
        fit: shown.map((p) => ({ x: p.x, y: +toDisplay(p.raw ?? p.y) })), fmtY: (v) => Math.round(v), label: 'Weigh-ins',
        tip: (p) => `<b>${p.y} ${unit()}</b><span>7-day avg ${p.avg} · ${fmtDate(p.x, { month: 'short', day: 'numeric' })}</span>`,
      })),
      fitNote(shown.map((p) => ({ x: p.x, y: +toDisplay(p.raw ?? p.y) })), unit()),
      h('div.stats-inline',
        ...[[7, 'Week'], [30, 'Month'], [90, '3 months']].map(([d, l]) => { const c = change(d); return h('div.stat', h('span.stat-k', l), h('span.stat-v', c == null ? '—' : signed(c))); })),
      h('div.section-head', h('h2.section-title', 'Weigh-ins')),
      h('section.card.list-card', weights().slice().reverse().slice(0, 200).map(weightRow)),
      h('div.bottom-space'),
    );
  }
  draw();
  el.append(navBar({ title: 'Weight', backLabel: 'Progress', right: [h('button.link', { onclick: logWeightSheet }, 'Log')] }), body);
  return { el, refresh: draw };
}

// ---------- Photos ----------

function allPhotosScreen() {
  const el = h('div.page', navBar({ title: 'Progress photos', backLabel: 'Progress' }),
    h('div.scroll-body', h('div.photo-grid', photos().map((p) => h('button.photo-thumb', { onclick: () => push(() => photoScreen(p.id)) },
      loadInto(h('img', { alt: 'Progress photo', loading: 'lazy' }), p.id), h('span.photo-date', fmtDate(p.ts, { month: 'short', day: 'numeric', year: '2-digit' }))))), h('div.bottom-space')));
  return { el };
}

const weightNear = (ts) => {
  let best = null;
  for (const w of weights()) if (Math.abs(w.ts - ts) < 4 * 864e5 && (!best || Math.abs(w.ts - ts) < Math.abs(best.ts - ts))) best = w;
  return best;
};

function photoScreen(id) {
  const p = photos().find((x) => x.id === id);
  const w = p && weightNear(p.ts);
  const el = h('div.page.photo-page',
    navBar({
      title: p ? fmtDate(p.ts, { month: 'long', day: 'numeric', year: 'numeric' }) : 'Photo', backLabel: 'Back',
      right: [h('button.icon-btn', {
        'aria-label': 'Photo options',
        onclick: () => actionSheet('Progress photo', [
          { label: 'Compare with another', onClick: () => pickCompare(id) },
          { label: 'Change date', onClick: () => redate(p) },
          ...(cloudOn() ? [{ label: 'Share with a group', onClick: () => sharePhoto(p) }] : []),
          { label: 'Delete photo', danger: true, onClick: async () => { if (await confirmBox('Delete this photo?', 'This cannot be undone.', { ok: 'Delete', danger: true })) { await deletePhoto(id); pop(); } } },
        ]),
      }, icon('more'))],
    }),
    h('div.scroll-body',
      loadInto(h('img.photo-full', { alt: 'Progress photo' }), id, 'full'),
      w ? h('p.fine.center', `Weight around then: ${fmtW(w.kg)}`) : null,
      h('button.btn.dark.wide', { onclick: () => pickCompare(id) }, 'Compare with another photo'),
      h('div.bottom-space')),
  );
  // Swipe for the next or previous photo (the list is newest first: swipe left for older)
  const at = () => photos().findIndex((x) => x.id === id);
  const show = (d) => () => {
    const next = photos()[at() + d];
    if (!next) return false;
    el.replaceChildren(...photoScreen(next.id).el.childNodes);
    id = next.id;
  };
  swipe(el, { left: show(1), right: show(-1) });
  return { el };
}

/** Move a photo to another day: it moves on the chart and in the strip too. */
function redate(p) {
  const d = new Date(p.ts);
  const val = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const input = h('input.field', { type: 'date', value: val, max: new Date().toISOString().slice(0, 10) });
  const s = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', 'Photo date'),
      h('button.link.strong', { onclick: () => {
        if (!input.value) return;
        const ts = new Date(input.value + 'T12:00').getTime();
        commit((st) => { const x = st.body.photos.find((y) => y.id === p.id); if (x) x.ts = ts; st.body.photos.sort((a, b) => b.ts - a.ts); });
        s.close(); toast('Date changed'); pop();
      } }, 'Save')),
    h('p.fine', 'The day this photo shows. It’s pinned to your weight and body numbers from around then.'),
    input));
}

function pickCompare(id) {
  const others = photos().filter((p) => p.id !== id);
  if (!others.length) { toast('Add another photo to compare'); return; }
  actionSheet('Compare with', others.slice(0, 12).map((p) => ({ label: fmtDate(p.ts, { month: 'short', day: 'numeric', year: 'numeric' }), onClick: () => push(() => compareScreen(id, p.id)) })));
}

/** Two photos side by side, older on the left, with the weight at each. */
export function compareView(idA, idB) {
  const [a, b] = [photos().find((p) => p.id === idA), photos().find((p) => p.id === idB)].sort((x, y) => x.ts - y.ts);
  const side = (p) => {
    const w = weightNear(p.ts);
    return h('figure.compare-side', loadInto(h('img', { alt: 'Progress photo' }), p.id, 'full'),
      h('figcaption', h('b', fmtDate(p.ts, { month: 'short', day: 'numeric', year: 'numeric' })), w ? h('span', fmtW(w.kg)) : null));
  };
  const wa = weightNear(a.ts), wb = weightNear(b.ts);
  const days = Math.round((b.ts - a.ts) / 864e5);
  return h('div',
    h('div.compare', side(a), side(b)),
    h('p.fine.center', `${days} day${days === 1 ? '' : 's'} apart${wa && wb ? ` · ${signed(wb.kg - wa.kg)}` : ''}`));
}

function compareScreen(idA, idB) {
  return { el: h('div.page', navBar({ title: 'Compare', backLabel: 'Back' }), h('div.scroll-body', compareView(idA, idB), h('div.bottom-space'))) };
}
