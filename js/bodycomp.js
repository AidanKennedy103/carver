// Body composition and (optional) tape measurements, for the Body tab.
//
// Composition readings are open-ended on purpose: a smart scale (or the future
// Carver scale) can fill in any of fat %, muscle, water % and bone, tagged with
// where they came from. state.body.comp = [{ id, ts, fat, muscle, water, bone, source }]
// (muscle and bone in kg). Measurements are off until you turn them on:
// state.body.measures = [{ id, ts, waist, chest, … }] in cm.

import { h, fill, sheet, toast, confirmBox, fmtDate, icon, promptBox, actionSheet } from './ui.js';
import { state, commit, uid, bodyDisplay, bodyFromDisplay, bodyUnit } from './store.js';
import { lineChart, fitNote, seriesChart } from './charts.js';
import { latestWeight, deleteWeight } from './body.js';

const comp = () => (state.body.comp || []).slice().sort((a, b) => a.ts - b.ts);   // oldest first, however they came in
const measures = () => state.body.measures || [];
const latest = (list, key) => [...list].reverse().find((x) => x[key] != null) || null;
const first30 = (list, key) => { const since = Date.now() - 30 * 864e5; return list.find((x) => x[key] != null && x.ts >= since) || null; };

// ---------- Composition ----------

const COMP = [
  { k: 'fat', label: 'Body fat', unit: '%', pct: true },
  { k: 'lean', label: 'Lean mass', mass: true },
  { k: 'muscle', label: 'Muscle mass', mass: true },
  { k: 'water', label: 'Body water', unit: '%', pct: true },
  { k: 'bone', label: 'Bone mass', mass: true },
];
const showComp = (c, v) => (c.mass ? `${bodyDisplay(v)} ${bodyUnit()}` : `${Math.round(v * 10) / 10}%`);

// ---------- Scans (DEXA and friends): the accurate readings your scale is calibrated to ----------
// Home scales guess body fat from electrical resistance and are often a few % off, but they're
// consistent. So when you add a scan, the scale's readings from within 3 days of it give the
// offset, and every scale reading after that (until the next scan) is shifted by it.

export const SCANS = [['dexa', 'DEXA'], ['inbody', 'InBody'], ['bodpod', 'Bod Pod'], ['hydro', 'Hydrostatic'], ['calipers', 'Calipers']];
const scanName = (src) => SCANS.find(([k]) => k === src)?.[1] || null;
const isScan = (r) => !!scanName(r.source);
const NEAR = 3 * 864e5;
const r1 = (v) => Math.round(v * 10) / 10;

/** Each scan with fat %, and how far off the scale was around it (null if you didn't weigh in on it then). */
export function scans() {
  return comp().filter((r) => isScan(r) && r.fat != null).map((sc) => {
    const near = comp().filter((x) => !isScan(x) && x.fat != null && Math.abs(x.ts - sc.ts) <= NEAR);
    const read = near.length ? near.reduce((a, x) => a + x.fat, 0) / near.length : null;
    return { ...sc, scaleRead: read, offset: read == null ? null : sc.fat - read };
  });
}
/** The scan a scale reading is calibrated to: the latest one before it (or just after it), if it has an offset. */
function calFor(ts) {
  const list = scans().filter((x) => x.offset != null);
  return list.filter((x) => x.ts <= ts + NEAR).pop() || list[0] || null;
}
/** Body fat % for a reading: scans as they are, scale readings shifted to match your scans. */
export const fatOf = (r) => (r.fat == null ? null : isScan(r) ? r.fat : r1(r.fat + (calFor(r.ts)?.offset || 0)));

/** Add a DEXA, InBody, Bod Pod, hydrostatic or caliper scan, on the day it was done. */
function logScan() {
  let kind = 'dexa';
  const today = new Date(), iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const date = h('input.field.scan-date', { type: 'date', value: iso, max: iso, 'aria-label': 'Scan date' });
  const kinds = h('div.chips.scan-kinds');
  const drawKinds = () => fill(kinds, SCANS.map(([k, label]) => h('button.chip' + (k === kind ? '.on' : ''), { onclick: () => { kind = k; drawKinds(); } }, label)));
  drawKinds();
  const FIELDS = [['fat', 'Body fat', '%'], ['fatMass', 'Fat mass', 'mass'], ['lean', 'Lean mass', 'mass'], ['bone', 'Bone mass', 'mass'], ['visceral', 'Visceral fat', 'mass']];
  const inputs = {};
  // Scan reports come in either unit (lots of DEXA reports are in kg): pick the one on yours
  let mu = bodyUnit();
  const unitTags = [];
  const unitSeg = h('div.segment.scan-unit');
  const drawUnit = () => {
    fill(unitSeg, [['lb', 'lb'], ['kg', 'kg']].map(([v, l]) => h('button' + (mu === v ? '.on' : ''), { onclick: () => { mu = v; drawUnit(); } }, l)));
    unitTags.forEach((t) => { t.textContent = mu; });
  };
  const s = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', 'Add a scan'), h('button.link.strong', { onclick: save }, 'Save')),
    h('p.fine', 'Copy the numbers from your scan report. Fill in what it gives you; body fat alone is enough.'),
    kinds,
    h('div.scan-unit-row', h('span', 'Masses on the report are in'), unitSeg),
    h('div.group', h('label.goal-row', h('span', 'Date of scan'), date),
      FIELDS.map(([k, label, u]) => {
        inputs[k] = h('input.field.goal-input', { inputmode: 'decimal', placeholder: '—', 'aria-label': label });
        const tag = h('span.goal-unit', u === 'mass' ? mu : u);
        if (u === 'mass') unitTags.push(tag);
        return h('label.goal-row', h('span', label), h('span.goal-field', inputs[k], tag));
      })),
    h('p.fine', 'If you weigh in on your smart scale within 3 days of the scan, Carver works out how far off the scale reads and corrects its body fat and lean mass from then on.')));
  drawUnit();
  function save() {
    const num = (k) => { const v = parseFloat(inputs[k].value.replace(',', '.')); return v > 0 ? v : null; };
    const ts = date.value ? new Date(date.value + 'T12:00').getTime() : Date.now();
    const r = { id: uid(), ts, source: kind };
    let fat = num('fat');
    const fm = num('fatMass'), lean = num('lean'), bone = num('bone'), vis = num('visceral');
    if (fat != null && fat >= 75) { toast('Body fat looks too high'); return; }
    const kg = (v) => (mu === 'lb' ? v / 2.20462262 : v);   // stored in kg, whatever the report used
    if (lean) r.lean = kg(lean);
    if (bone) r.bone = kg(bone);
    if (fm) r.fatMass = kg(fm);
    if (vis) r.visceral = kg(vis);
    // DEXA reports often lead with masses: work the % out from them if it's missing
    if (fat == null && fm && lean) fat = (fm / (fm + lean + (bone || 0))) * 100;
    if (fat != null) r.fat = r1(fat);
    if (r.fat == null && r.lean == null) { toast('Add body fat, or fat and lean mass'); return; }
    commit((st) => { st.body.comp = [...(st.body.comp || []), r].sort((a, b) => a.ts - b.ts); });
    s.close();
    const sc = scans().find((x) => x.id === r.id);
    toast(sc?.offset != null && Math.abs(sc.offset) >= 0.5 ? `Saved. Your scale reads ${Math.abs(r1(sc.offset))}% ${sc.offset > 0 ? 'low' : 'high'}; corrected from now on` : 'Scan saved');
  }
}

/** What "+ Add" offers: a quick reading, or a proper scan. */
function addComp() {
  actionSheet('Body composition', [
    { label: 'Smart scale or calipers reading', onClick: logComp },
    { label: 'DEXA, InBody or other scan', onClick: logScan },
  ]);
}

/** One line about your latest scan and the correction it gives your scale. */
function scanLine() {
  const list = scans();
  const last = list[list.length - 1] || comp().filter(isScan).pop();
  if (!last) return h('button.dexa-row.empty', { onclick: logScan }, icon('target', 15), h('span.dexa-text', 'Calibrate with a DEXA scan'), h('span.dexa-go', '›'));
  const when = fmtDate(last.ts, { month: 'short', day: 'numeric', ...(new Date(last.ts).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  const off = last.offset;
  const chip = off == null ? h('span.dexa-chip.muted', 'not calibrated')
    : Math.abs(off) < 0.5 ? h('span.dexa-chip', 'scale matches')
      : h('span.dexa-chip', `scale ${off > 0 ? '+' : '−'}${Math.abs(r1(off))}% corrected`);
  return h('button.dexa-row', { onclick: () => scanInfo(last), 'aria-label': `${scanName(last.source)} scan on ${when}. What it means` }, icon('target', 15), h('span.dexa-text', h('b', `${scanName(last.source)} scan`), ` ${when}${last.fat != null ? ` · ${r1(last.fat)}% fat` : ''}`), chip, h('span.dexa-go', '›'));
}

/** What a scan is and what Carver does with it, its numbers, and add / delete. */
export function scanInfo(sc) {
  if (!sc) { logScan(); return; }
  const name = scanName(sc.source) || 'Scan';
  const cal = scans().find((x) => x.id === sc.id);
  const when = fmtDate(sc.ts, { month: 'long', day: 'numeric', year: 'numeric' });
  const row = (k, v) => (v == null ? null : h('div.group-row', h('span', k), h('span.row-val', v)));
  const off = cal?.offset;
  const what = { dexa: 'A DEXA scan measures fat, lean mass and bone with a low-dose X-ray. It’s the most accurate body-fat test most people can get, usually within 1–2%.',
    inbody: 'An InBody scan sends a small current through your body, like a smart scale but with more contact points, so it’s usually closer than a home scale.',
    bodpod: 'A Bod Pod works out body fat from how much air your body displaces. It’s accurate to a couple of percent.',
    hydro: 'Underwater weighing works out body fat from your weight in water. It’s one of the most accurate methods.',
    calipers: 'Calipers measure skinfolds at a few spots. In practised hands they’re fairly accurate.' }[sc.source] || '';
  const s = sheet(h('div.form',
    h('div.sheet-head', h('span'), h('div.sheet-title', `${name} scan`), h('button.link.strong', { onclick: () => s.close() }, 'Done')),
    h('p.fine', when),
    h('div.group',
      row('Body fat', sc.fat != null ? `${r1(sc.fat)}%` : null),
      row('Lean mass', sc.lean != null ? `${bodyDisplay(sc.lean)} ${bodyUnit()}` : null),
      row('Fat mass', sc.fatMass != null ? `${bodyDisplay(sc.fatMass)} ${bodyUnit()}` : null),
      row('Bone', sc.bone != null ? `${bodyDisplay(sc.bone)} ${bodyUnit()}` : null),
      row('Visceral fat', sc.visceral != null ? `${bodyDisplay(sc.visceral)} ${bodyUnit()}` : null)),
    h('label.form-label', 'Why it matters'),
    h('p.scan-why', what),
    h('p.scan-why', off == null ? 'Your smart scale didn’t log body fat within 3 days of this scan, so it couldn’t be used to correct the scale. Weigh in on the scale near your next scan and Carver will line them up.'
      : Math.abs(off) < 0.5 ? 'Your smart scale read within half a percent of it, so its numbers are used as they are.'
        : `Your smart scale read ${Math.abs(r1(off))}% ${off > 0 ? 'lower' : 'higher'} than this scan, so Carver ${off > 0 ? 'adds' : 'takes off'} ${Math.abs(r1(off))}% to every scale reading after it (body fat and lean mass). On the charts, scans are the blue points.`),
    h('div.btn-pair',
      h('button.btn.dark', { onclick: async () => { if (await confirmBox(`Delete this ${name} scan?`, 'Your scale readings stop being corrected by it.', { ok: 'Delete', danger: true })) { commit((st) => { st.body.comp = st.body.comp.filter((x) => x.id !== sc.id); }); s.close(); toast('Scan deleted'); } } }, 'Delete'),
      h('button.btn.gold', { onclick: () => { s.close(); logScan(); } }, icon('plus', 16), 'Add a scan'))));
}

/** Scans as pins over the weight chart (tap one for what it is). */
export function scanPins() {
  return comp().filter(isScan).map((sc) => ({
    x: sc.ts, el: h('span.pin-scan', icon('target', 12)), label: `${scanName(sc.source)} scan, ${fmtDate(sc.ts, { month: 'short', day: 'numeric' })}`,
    prompt: `${scanName(sc.source)} scan ${fmtDate(sc.ts, { month: 'short', day: 'numeric' })}${sc.fat != null ? ` · ${r1(sc.fat)}% fat` : ''}`, onClick: () => scanInfo(sc),
  }));
}

// ---------- BMI ----------

const heightM = () => (state.profile?.heightCm ? state.profile.heightCm / 100 : null);
export const bmiOf = (kg) => (heightM() && kg ? kg / heightM() ** 2 : null);
const BMI_BANDS = [[18.5, 'under'], [25, 'in the healthy range'], [30, 'over'], [Infinity, 'well over']];
const bmiWord = (b) => BMI_BANDS.find(([top]) => b < top)[1];
// A word under the BMI tile (it only uses height and weight, so lifters often read high)
const BMI_SHORT = (b) => (b < 18.5 ? 'Under' : b < 25 ? 'Healthy' : b < 30 ? 'Over' : 'Well over');

/** Ask for height once (it's also the diet coach's). Takes 5'10", 70 (inches) or 178 (cm). */
async function askHeight() {
  const cm = state.profile?.heightCm;
  const was = cm ? (imperial() ? `${Math.floor(cm / 2.54 / 12)}'${Math.round(cm / 2.54) % 12}"` : String(cm)) : '';
  const v = await promptBox('Your height', was, { placeholder: imperial() ? `5'10"` : '178 cm' });
  if (v == null || v === '') return;
  const ftIn = v.match(/^(\d)\s*(?:'|’|ft|\s)\s*(\d{1,2})?/);
  const n = parseFloat(v);
  const out = ftIn ? Math.round(((+ftIn[1]) * 12 + (+ftIn[2] || 0)) * 2.54) : n > 100 && n < 250 ? Math.round(n) : n >= 48 && n <= 90 ? Math.round(n * 2.54) : null;
  if (!out) { toast('Try something like 5\'10" or 178'); return; }
  commit((s) => { s.profile = { ...(s.profile || {}), heightCm: out }; });
}

function bmiTile(w) {
  const b = bmiOf(w?.kg);
  return h('button.tile.bmi-tile', { onclick: askHeight, 'aria-label': b ? `BMI ${b.toFixed(1)}. Tap to change your height.` : 'Add your height for BMI' },
    h('div.tile-v', b ? b.toFixed(1) : '—'), h('div.tile-k', b ? 'BMI' : 'BMI: add height'), b ? h('div.tile-s', BMI_SHORT(b)) : null);
}

/**
 * The Body card: an even grid of tiles (body fat, lean mass, BMI, muscle, water, bone, photos)
 * and your latest scan in one line. One "+ Add" covers a reading, a scan, a photo, or tape
 * measurements (kept out of sight until someone goes looking).
 * photos: { count, latest, open(), take() } from the Physical Metrics page.
 */
export function compSection({ photos: ph = null } = {}) {
  const list = comp();
  const fat = latest(list, 'fat');
  const w = latestWeight();
  const lean = latest(list, 'lean');
  const since = first30(list, 'fat');
  const fatV = fat ? fatOf(fat) : null;
  // Under every tile: the day it's from (the year too, if it isn't this one)
  const day = (ts) => fmtDate(ts, { month: 'short', day: 'numeric', ...(new Date(ts).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  const tile = (v, unitTxt, k, sub = null, opts = {}) => h((opts.onclick ? 'button' : 'div') + '.bt' + (opts.cls || ''), opts.onclick ? { onclick: opts.onclick } : {},
    h('b.bt-v', v, unitTxt ? h('small', unitTxt) : null), h('span.bt-k', k), sub ? h('span.bt-s' + (opts.subCls || ''), sub) : null);
  const tiles = [];
  if (fat) {
    tiles.push(tile(String(Math.round(fatV * 10) / 10), '%', 'Body fat', day(fat.ts)));
    const leanKg = lean && Math.abs(lean.ts - fat.ts) < 864e5 ? lean.lean : w ? w.kg * (1 - fatV / 100) : null;
    if (leanKg) tiles.push(tile(bodyDisplay(leanKg), ` ${bodyUnit()}`, 'Lean mass', day(lean && Math.abs(lean.ts - fat.ts) < 864e5 ? lean.ts : fat.ts)));
  } else tiles.push(tile('—', '', 'Body fat', 'Add a reading', { onclick: addComp, cls: '.add' }));
  if (w) { const b = bmiOf(w.kg); tiles.push(tile(b ? b.toFixed(1) : '—', '', 'BMI', b ? day(w.ts) : 'Add height', { onclick: askHeight })); }
  for (const c of COMP.filter((x) => ['muscle', 'water', 'bone'].includes(x.k))) {
    const x = latest(list, c.k);
    if (x) tiles.push(c.mass ? tile(bodyDisplay(x[c.k]), ` ${bodyUnit()}`, c.label, day(x.ts)) : tile(String(Math.round(x[c.k] * 10) / 10), '%', c.label, day(x.ts)));
  }
  // Measurements, only once someone has turned them on
  if (state.settings.measure) {
    const ms = measures(), spots = state.settings.measureSpots || ['waist', 'chest', 'arms'];
    for (const k of spots) { const x = latest(ms, k); if (x) tiles.push(tile(String(Math.round((imperial() ? x[k] / 2.54 : x[k]) * 10) / 10), ` ${lenUnit()}`, SPOTS.find((q) => q[0] === k)[1], day(x.ts), { onclick: () => logMeasure(spots) })); }
  }
  return [
    h('div.section-head', h('h2.section-title', 'Body'), h('button.link', { onclick: () => addMenu(ph) }, '+ Add')),
    h('section.card.body-card', h('div.bt-grid', tiles),
      // Progress photos: a row you can tap (kept out of the grid, so every tile there is just a number)
      ph ? h('button.ph-row', { onclick: ph.count ? ph.open : ph.take },
        icon('camera', 17),
        h('span.ph-row-t', ph.count ? 'Progress photos' : 'Add a progress photo'),
        h('span.ph-row-s', ph.count ? `${ph.count} · ${day(ph.latest)}` : 'Hidden till tapped'),
        h('span.ph-row-go', '›')) : null),
  ];
}

/** Everything "+ Add" on the Body card can add. */
function addMenu(ph) {
  actionSheet('Add', [
    { label: 'Body fat or smart-scale reading', onClick: logComp },
    { label: 'DEXA, InBody or other scan', onClick: logScan },
    ph ? { label: 'Progress photo', onClick: ph.take } : null,
    { label: 'Tape measurements', onClick: () => { if (!state.settings.measure) commit((st) => { st.settings.measure = true; }); logMeasure(state.settings.measureSpots || ['waist', 'chest', 'arms']); } },
  ].filter(Boolean));
}

function logComp() {
  const inputs = {};
  const s = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', 'Body composition'), h('button.link.strong', { onclick: save }, 'Save')),
    h('p.fine', 'From a smart scale, a DEXA or InBody scan, or calipers. Fill in what you have.'),
    h('div.group', COMP.map((c) => {
      inputs[c.k] = h('input.field.goal-input', { inputmode: 'decimal', placeholder: '—', 'aria-label': c.label });
      return h('label.goal-row', h('span', c.label), h('span.goal-field', inputs[c.k], h('span.goal-unit', c.mass ? bodyUnit() : '%')));
    }))));
  setTimeout(() => inputs.fat.focus(), 300);
  function save() {
    const r = { id: uid(), ts: Date.now(), source: 'manual' };
    for (const c of COMP) {
      const v = parseFloat(inputs[c.k].value.replace(',', '.'));
      if (!(v > 0)) continue;
      if (c.pct && v >= 75) { toast(`${c.label} looks too high`); return; }
      r[c.k] = c.mass ? bodyFromDisplay(v) : v;
    }
    if (Object.keys(r).length <= 3) { toast('Fill in at least one'); return; }
    commit((st) => { st.body.comp = [...(st.body.comp || []), r].sort((a, b) => a.ts - b.ts); });
    s.close(); toast('Saved');
  }
}

// ---------- One chart for every body metric ----------

/** Lean mass at each body-fat reading, using the weigh-in closest to it (within 3 days). */
function leanPoints() {
  const ws = state.body.weights;
  const measured = comp().filter((c) => c.lean != null).map((c) => ({ x: c.ts, y: c.lean, ...(isScan(c) ? { scan: scanName(c.source) } : {}) }));
  if (!ws.length) return measured;
  return [...measured, ...comp().filter((c) => c.fat != null && c.lean == null && !measured.some((m) => Math.abs(m.x - c.ts) < 864e5)).map((c) => {
    let best = null;
    for (const w of ws) if (Math.abs(w.ts - c.ts) < 3 * 864e5 && (!best || Math.abs(w.ts - c.ts) < Math.abs(best.ts - c.ts))) best = w;
    return best ? { x: c.ts, y: best.kg * (1 - fatOf(c) / 100) } : null;
  }).filter(Boolean)].sort((a, b) => a.x - b.x);
}

/** The metrics you have at least two readings of: { k, label, pts (kg/%/cm), show, fmt }. */
export function bodyMetrics(trendPts) {
  const mass = (v) => +bodyDisplay(v), pct = (v) => Math.round(v * 10) / 10;
  const out = [
    { k: 'weight', label: 'Weight', pts: trendPts.map((p) => ({ x: p.x, y: p.raw ?? p.y, id: p.id })), show: mass, unit: bodyUnit(), weighIns: true },   // each weigh-in, as you stepped on the scale
    { k: 'fat', label: 'Body fat', pts: comp().filter((x) => x.fat != null).map((x) => ({ x: x.ts, y: fatOf(x), ...(isScan(x) ? { scan: scanName(x.source) } : {}) })), show: pct, unit: '%' },
    { k: 'lean', label: 'Lean mass', pts: leanPoints(), show: mass, unit: bodyUnit() },
    { k: 'bmi', label: 'BMI', pts: heightM() ? trendPts.map((p) => ({ x: p.x, y: p.y / heightM() ** 2 })) : [], show: pct, unit: '' },
    { k: 'muscle', label: 'Muscle', pts: comp().filter((x) => x.muscle != null).map((x) => ({ x: x.ts, y: x.muscle, ...(isScan(x) ? { scan: scanName(x.source) } : {}) })), show: mass, unit: bodyUnit() },
    { k: 'water', label: 'Water', pts: comp().filter((x) => x.water != null).map((x) => ({ x: x.ts, y: x.water })), show: pct, unit: '%' },
  ];
  if (state.settings.measure) for (const [k, label] of SPOTS) {
    const pts = measures().filter((x) => x[k] != null).map((x) => ({ x: x.ts, y: x[k] }));
    out.push({ k, label, pts, show: (cm) => Math.round((imperial() ? cm / 2.54 : cm) * 10) / 10, unit: lenUnit() });
  }
  return out.filter((m) => m.pts.length > 1);
}

const RANGES = [['1M', 30], ['3M', 91], ['1Y', 365], ['All', 1e5]];
const RANGE_WORD = { 30: 'a month', 91: '3 months', 365: 'a year', 1e5: 'all time' };
// Longer ranges show fewer points, like FitIndex: every weigh-in for a month, weekly averages for 3 months, monthly after that
const GRAN = { 30: 'day', 91: 'week', 365: 'month', 1e5: 'month' };
function bucket(list, gran) {
  if (gran === 'day') return list.map((p) => ({ ...p, n: 1, gran }));
  const keyOf = (t) => {
    const d = new Date(t);
    if (gran === 'month') return d.getFullYear() * 12 + d.getMonth();
    d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime();
  };
  const groups = new Map();
  for (const p of list) { const k = keyOf(p.x); (groups.get(k) || groups.set(k, []).get(k)).push(p); }
  return [...groups.values()].map((g) => ({ x: g.reduce((a, p) => a + p.x, 0) / g.length, y: Math.round((g.reduce((a, p) => a + p.y, 0) / g.length) * 10) / 10, n: g.length, gran, start: g[0].x, ...(g.some((p) => p.scan) ? { scan: g.find((p) => p.scan).scan } : {}) }));
}
/** Weigh-ins more than this many days apart start a new section of the line. */
export const GAP_DAYS = 10;
/** The chart with a chip for each metric and Week / Month / Year, FitIndex style. Remembers your pick. */
const VIEWS = [['week', 'Week'], ['month', 'Month'], ['year', 'Year']];
const VIEW_GRAN = { week: 'day', month: 'week', year: 'month' };
const VIEW_DAYS = { week: 30, month: 91, year: 365 };
/** opts.pins(): progress photos (or anything) to pin over the chart at their dates. */
export function metricChart(trendPts, { pins = null, only = null } = {}) {
  const list = bodyMetrics(trendPts).filter((x) => !only || x.k === only);
  if (!list.length) return null;
  const wrap = h('div.metric-chart');
  function draw() {
    const k = only || (list.some((m) => m.k === state.settings.bodyMetric) ? state.settings.bodyMetric : list[0].k);
    const view = VIEWS.some(([v]) => v === state.settings.bodyView) ? state.settings.bodyView : 'week';
    const m = list.find((x) => x.k === k);
    const gran = VIEW_GRAN[view];
    const all = m.pts.map((p) => ({ ...p, y: m.show(p.y) }));
    const data = bucket(all, gran);
    const fmtV = (v) => (Math.abs(v) >= 100 ? (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '') : String(Math.round(v * 10) / 10));
    const since = Date.now() - VIEW_DAYS[view] * 864e5;
    const recent = all.filter((p) => p.x >= since);
    const last = all[all.length - 1].y;
    const d = recent.length > 1 ? Math.round((last - recent[0].y) * 10) / 10 : null;
    const goalKg = k === 'weight' && state.goals.weight ? state.goals.weight : null;

    // The number up top: the latest, or the point you tapped
    const nowV = h('b'), nowS = h('span.metric-d'), nowDel = h('span.metric-del'), nowNote = h('div.scan-note');
    const showNow = (p) => {
      // A single weigh-in you tapped can be deleted right here (a reading that's way off, say)
      // Tapped a scan's dot: say what it is (and open the details)
      const sc = p?.scan ? comp().filter(isScan).sort((a, b) => Math.abs(a.ts - p.x) - Math.abs(b.ts - p.x))[0] : null;
      fill(nowNote, sc ? h('button.scan-key', { onclick: () => scanInfo(sc) }, h('i.scan-dot'), h('span', h('b', `${p.scan} scan`), ': the most accurate reading. Your scale’s numbers are corrected to match it.'), h('span.dexa-go', '›')) : null);
      fill(nowDel, p && p.id && m.weighIns && (p.n || 1) === 1 ? h('button.metric-del-btn', { onclick: async () => {
        if (!(await confirmBox(`Delete the ${fmtV(p.y)} ${m.unit} weigh-in?`, fmtDate(p.x, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }), { ok: 'Delete', danger: true }))) return;
        deleteWeight(p.id); toast('Weigh-in deleted');
      } }, icon('trash', 14), 'Delete') : null);
      if (!p) {
        fill(nowV, fmtV(last));
        fill(nowS, d != null ? ` ${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d)} ${m.unit} in ${{ week: 'a month', month: '3 months', year: 'a year' }[view]}` : '');
        return;
      }
      fill(nowV, fmtV(p.y));
      const yr = (t) => (new Date(t).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {});   // the year only when it isn't this one
      fill(nowS, ` ${p.gran === 'week' ? `avg, week of ${fmtDate(p.start, { month: 'short', day: 'numeric', ...yr(p.start) })}` : p.gran === 'month' ? `avg, ${fmtDate(p.x, { month: 'long', ...yr(p.x) })}` : fmtDate(p.x, { weekday: 'short', month: 'short', day: 'numeric', ...yr(p.x) })}`, p.scan ? h('span.scan-tag', `${p.scan} scan`) : null);
    };
    showNow(null);

    fill(wrap,
      // One line of controls: what the chart shows (Weight ▾) and over how long
      h('div.metric-bar',
        list.length > 1 ? h('button.metric-pick', { onclick: () => actionSheet('Show', list.map((x) => ({ label: (x.k === k ? '✓ ' : '') + x.label, onClick: () => { state.settings.bodyMetric = x.k; commit(); } }))) }, m.label, h('span.metric-caret', '▾'))
          : only ? h('span') : h('span.metric-pick.static', m.label),
        h('div.segment.metric-range.small', VIEWS.map(([v, l]) => h('button' + (v === view ? '.on' : ''), { onclick: () => { state.settings.bodyView = v; commit(); } }, l)))),
      h('div.metric-now', nowV, h('span', ` ${m.unit}`), nowS, nowDel,
        k === 'weight' && weightGoalText() ? h('span.metric-goal', icon('target', 12), weightGoalText().replace(/ · goal.*/, '')) : null),
      seriesChart(data, {
        per: view === 'year' ? 8 : 7, height: 300, labels: view !== 'year' || data.length <= 8, goal: goalKg ? m.show(goalKg) : null,
        minSpan: m.weighIns ? ({ week: 4, month: 6, year: 12 }[view] / (bodyUnit() === 'lb' ? 1 : 2.2)) : 0, fmtY: fmtV, label: `${m.label} over time`,
        fmtX: (t) => new Date(t).toLocaleDateString(undefined, gran === 'month' ? { month: 'short' } : { month: 'numeric', day: 'numeric' }),
        onSelect: showNow, pins: pins ? pins() : [],
      }),
      m.weighIns ? fitNote(recent.length > 2 ? recent : all, m.unit) : null,
      nowNote);
  }
  draw();
  return wrap;
}

// ---------- Measurements (optional) ----------

const SPOTS = [['waist', 'Waist'], ['chest', 'Chest'], ['hips', 'Hips'], ['arms', 'Arms'], ['thighs', 'Thighs'], ['neck', 'Neck'], ['calves', 'Calves']];
const imperial = () => bodyUnit() === 'lb';
const lenUnit = () => (imperial() ? 'in' : 'cm');
const showLen = (cm) => `${Math.round((imperial() ? cm / 2.54 : cm) * 10) / 10} ${lenUnit()}`;

export function measureSection() {
  const on = state.settings.measure;
  if (!on) return h('button.link.measure-on', { onclick: () => commit((st) => { st.settings.measure = true; }) }, '+ Track tape measurements too (optional)');
  const list = measures();
  const spots = state.settings.measureSpots || ['waist', 'chest', 'arms'];
  return [
    h('div.section-head', h('h2.section-title', 'Measurements'), h('button.link', { onclick: () => logMeasure(spots) }, '+ Add')),
    h('section.card.list-card',
      spots.map((k) => {
        const x = latest(list, k), s0 = first30(list, k);
        const d = x && s0 && s0 !== x ? x[k] - s0[k] : null;
        return h('div.group-row', h('span', SPOTS.find((s) => s[0] === k)[1]),
          h('span.row-val', x ? `${showLen(x[k])}${d ? ` · ${d > 0 ? '+' : '−'}${showLen(Math.abs(d))} in 30 days` : ''}` : 'Not yet'));
      })),
    h('div.text-actions',
      h('button.link.plain', { onclick: chooseSpots }, 'Choose what to measure'),
      h('button.link.plain', { onclick: async () => { if (await confirmBox('Stop tracking measurements?', 'Past ones stay saved.', { ok: 'Stop' })) commit((st) => { st.settings.measure = false; }); } }, 'Turn off')),
  ];
}

function chooseSpots() {
  const picked = new Set(state.settings.measureSpots || ['waist', 'chest', 'arms']);
  const box = h('div.chips.tight.no-drag');
  const draw = () => fill(box, SPOTS.map(([k, l]) => h('button.chip' + (picked.has(k) ? '.on' : ''), { onclick: () => { if (picked.has(k)) picked.delete(k); else picked.add(k); draw(); } }, l)));
  draw();
  const s = sheet(h('div.form',
    h('div.sheet-head', h('span'), h('div.sheet-title', 'What to measure'), h('button.link.strong', {
      onclick: () => { if (!picked.size) { toast('Pick at least one'); return; } commit((st) => { st.settings.measureSpots = SPOTS.map((x) => x[0]).filter((k) => picked.has(k)); }); s.close(); },
    }, 'Done')),
    box));
}

function logMeasure(spots) {
  const inputs = {};
  const s = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', 'Measurements'), h('button.link.strong', { onclick: save }, 'Save')),
    h('p.fine', 'Measure at the same time of day, relaxed, tape snug but not tight.'),
    h('div.group', spots.map((k) => {
      inputs[k] = h('input.field.goal-input', { inputmode: 'decimal', placeholder: '—', 'aria-label': k });
      return h('label.goal-row', h('span', SPOTS.find((x) => x[0] === k)[1]), h('span.goal-field', inputs[k], h('span.goal-unit', lenUnit())));
    }))));
  function save() {
    const r = { id: uid(), ts: Date.now() };
    for (const k of spots) { const v = parseFloat(inputs[k].value.replace(',', '.')); if (v > 0) r[k] = imperial() ? v * 2.54 : v; }
    if (Object.keys(r).length <= 2) { toast('Fill in at least one'); return; }
    commit((st) => { st.body.measures = [...(st.body.measures || []), r].sort((a, b) => a.ts - b.ts); });
    s.close(); toast('Saved');
  }
}

// ---------- Goal weight ----------

/** "4.2 lb to go" toward your goal weight, or null without one. */
export function weightGoalText() {
  const g = state.goals.weight, w = latestWeight();
  if (!g || !w) return null;
  const d = w.kg - g;
  if (Math.abs(d) < 0.25) return 'At your goal weight';
  return `${bodyDisplay(Math.abs(d))} ${bodyUnit()} to go · goal ${bodyDisplay(g)} ${bodyUnit()}`;
}
