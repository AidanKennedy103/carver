// Groups: friends keeping each other accountable.
//
// Carver posts to your groups on its own after each sync: finished workouts
// (with PRs), runs and other cardio, finished daily goals, hitting your protein
// or calorie goal, and closing your weekly gym goal. The server adds the rest
// (supabase/functions/carver-push): missed daily goals at 8 am the next day and a
// summary every Monday morning, and sends phone notifications for all of it.
// Each person picks what they share with each group.

import { h, fill, icon, push, pop, navBar, sheet, toast, actionSheet, confirmBox, promptBox, fmtDate, fmtNum, fmtDurationWords, swipe } from './ui.js';
import { state, commit, ymd, addDays, dayTotals, weekStart, workoutStats, exercise, toDisplay, unit, DAY_SHORT, kcalHit, foodAim, tabOn, gymWorkouts, e1rm, e1rmHistory, splitPlans, dayLog, dayGoals, allExercises, savePlan, uid, MAX_PLANS } from './store.js';
import { client, enabled, account } from './cloud.js';
import { signInSheet } from './account.js';
import { activityType } from './fitness.js';
import { habits, isDone } from './habits.js';
import { pushRow, pushNudge } from './push.js';
import { goalsButton } from './goals.js';
import { tally } from './volume.js';

export const SHARES = [
  { k: 'workouts', label: 'Finished workouts', sub: 'Name, time and sets' },
  { k: 'prs', label: 'Personal records', sub: 'Shown with the workout' },
  { k: 'numbers', label: 'Show my numbers', sub: 'Weights on your PRs and total volume. Off: just “Bench press PR”', def: false },
  { k: 'cardio', label: 'Runs, rides and other cardio', sub: 'From the Fitness tab' },
  { k: 'week', label: 'Closing your weekly gym goal' },
];
const RECENT = 36 * 36e5;   // only things from the last day and a half get posted

// ---------- Data ----------

const cache = (k, v) => {
  try {
    if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null');
    localStorage.setItem(k, JSON.stringify(v));
  } catch { /* storage full or blocked */ }
  return v;
};
/** Your groups: [{ id, name, code, owner, myName, shares }] (cached for offline). */
export const myGroups = () => cache('carver.groups') || [];
export const cachedFeed = () => cache('carver.feed') || [];

export async function loadGroups() {
  const u = account();
  if (!u) return [];
  const db = await client();
  let { data, error } = await db.from('carver_members').select('name, shares, carver_groups(id, name, code, created_by, personal, handle, bio, private)').eq('user_id', u.id);
  if (error) ({ data, error } = await db.from('carver_members').select('name, shares, carver_groups(id, name, code, created_by, personal, handle, bio)').eq('user_id', u.id));   // before social8.sql
  if (error) ({ data, error } = await db.from('carver_members').select('name, shares, carver_groups(id, name, code, created_by)').eq('user_id', u.id));   // before social6.sql
  if (error) throw error;
  const list = (data || []).filter((r) => r.carver_groups).map((r) => ({
    id: r.carver_groups.id, name: r.carver_groups.name, code: r.carver_groups.code,
    owner: r.carver_groups.created_by === u.id, createdBy: r.carver_groups.created_by, myName: r.name, shares: r.shares || {},
    personal: !!r.carver_groups.personal, handle: r.carver_groups.handle || null, bio: r.carver_groups.bio || null, private: !!r.carver_groups.private,
  })).sort((a, b) => a.name.localeCompare(b.name));
  return cache('carver.groups', list);
}

const HIDDEN_KINDS = '(habit,missed,protein,kcal,started,gym,weekly)';   // never shown on the feed (see GOAL_POSTS)
/** Recent posts from your groups, newest first, with each poster's name. */
export async function loadFeed(groupIds = myGroups().map((g) => g.id)) {
  if (!groupIds.length || !account()) return [];
  const db = await client();
  const [ev, mem] = await Promise.all([
    // Daily goal updates are posted for everyone every hour: skip them here, or they push real posts out of the list
    db.from('carver_events').select('id, group_id, user_id, kind, ref, data, created_at').in('group_id', groupIds).not('kind', 'in', HIDDEN_KINDS).order('created_at', { ascending: false }).limit(100),
    db.from('carver_members').select('group_id, user_id, name, joined_at').in('group_id', groupIds),
  ]);
  if (ev.error) throw ev.error;
  const names = new Map((mem.data || []).map((m) => [m.group_id + m.user_id, m.name]));
  const ids = (ev.data || []).map((e) => e.id);
  let kudos = [], comments = [];
  if (ids.length) {
    const [r, c] = await Promise.all([
      db.from('carver_reactions').select('event_id, user_id, kind').in('event_id', ids),
      db.from('carver_comments').select('id, event_id, user_id, body, created_at').in('event_id', ids).order('created_at'),
    ]);
    kudos = r.data || []; comments = c.data || [];
  }
  const members = new Map();
  for (const m of mem.data || []) members.set(m.group_id, [...(members.get(m.group_id) || []), m]);
  cache('carver.members', Object.fromEntries(members));
  const feed = (ev.data || []).map((e) => ({
    ...e, who: names.get(e.group_id + e.user_id) || 'Someone', me: e.user_id === account().id,
    reacts: kudos.filter((k) => k.event_id === e.id).map((k) => ({ u: k.user_id, k: k.kind })),
    comments: comments.filter((c) => c.event_id === e.id).map((c) => ({ ...c, who: names.get(e.group_id + c.user_id) || 'Someone', me: c.user_id === account().id })),
  }));
  if (groupIds.length === myGroups().length) cache('carver.feed', feed.slice(0, 40));
  prAlert(feed);
  return feed;
}
/** A friend hit a PR you haven't seen: a gold banner slides in (once per post). */
export function prAlert(feed) {
  const seen = cache('carver.prSeen');
  const fresh = feed.filter((e) => e.kind === 'workout' && e.data?.prs?.length && !e.me && Date.now() - Date.parse(e.created_at) < 24 * 36e5);
  if (!seen) { cache('carver.prSeen', fresh.map((e) => e.id)); return; }   // first time: don't replay old ones
  const show = fresh.filter((e) => !seen.includes(e.id));
  if (!show.length) return;
  cache('carver.prSeen', [...seen, ...show.map((e) => e.id)].slice(-200));
  const e = show[0], p = e.data.prs[0];
  const more = show.length - 1 + (e.data.prs.length - 1);
  document.querySelector('.pr-toast')?.remove();
  const el = h('button.pr-toast', { onclick: () => { el.remove(); openSocial(); } },
    h('span.pr-toast-ico', icon('trophy', 20)),
    h('span.pr-toast-text',
      h('span.pr-toast-k', 'New PR'),
      h('b', `${e.who} hit a PR`),
      h('span', `${p.ex}${p.kg != null ? ` · ${toDisplay(p.kg)} ${unit()}` : p.reps ? ` · ${p.reps} reps` : ''}${more > 0 ? ` · +${more} more` : ''}`)));
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 400); }, 6500);
}

export const groupMembers = (gid) => (cache('carver.members') || {})[gid] || [];

const defaultName = () => state.profile.name?.trim() || account()?.email?.split('@')[0] || 'Me';

// ---------- Your profile: the one place your posts go; people who follow you see them ----------
/** Your profile ({ id, name, handle, bio, … }), or null before it's made. */
export const myProfile = () => myGroups().find((g) => g.personal && g.owner) || null;
/** Profiles you follow. */
export const following = () => myGroups().filter((g) => g.personal && !g.owner);
// Weights show on your posts unless you turn them off on the post itself
const profileTarget = (p) => ({ ...p, shares: { ...p.shares, numbers: p.shares?.numbers !== false } });
let profileP = null;
/** Your profile, made the first time it's needed (needs supabase/social6.sql). */
export async function ensureProfile() {
  if (!account()) return null;
  if (myProfile()) return myProfile();
  profileP ||= (async () => {
    const db = await client();
    const { error } = await db.rpc('carver_my_profile', { member_name: defaultName() });
    if (error) throw error;
    await loadGroups();
    return myProfile();
  })().finally(() => { profileP = null; });
  return profileP;
}

async function askName() {
  if (state.profile.name?.trim()) return state.profile.name.trim();
  const n = await promptBox('Your name in groups', defaultName(), { placeholder: 'First name' });
  if (!n?.trim()) return null;
  commit((s) => { s.profile.name = n.trim(); });
  return n.trim();
}

export async function createGroup() {
  const name = await promptBox('Name your group', '', { placeholder: 'e.g. Gym crew' });
  if (!name?.trim()) return null;
  const me = await askName();
  if (!me) return null;
  const db = await client();
  const { data, error } = await db.rpc('carver_create_group', { group_name: name.trim().slice(0, 40), member_name: me.slice(0, 30) });
  if (error) { toast(error.message || 'Couldn’t make the group'); return null; }
  await loadGroups();
  publish();
  return data;
}

export async function joinGroup() {
  const code = await promptBox('Join a group', '', { placeholder: 'Invite code, e.g. K7Q2XM' });
  if (!code?.trim()) return null;
  const me = await askName();
  if (!me) return null;
  const db = await client();
  const { data, error } = await db.rpc('carver_join_group', { invite: code.trim().toUpperCase(), member_name: me.slice(0, 30) });
  if (error) { toast(/No group/i.test(error.message) ? 'No group with that code' : error.message); return null; }
  await loadGroups();
  publish();
  toast(`Joined ${data.name}`);
  return data;
}

async function updateMe(gid, changes) {
  const db = await client();
  const { error } = await db.from('carver_members').update(changes).eq('group_id', gid).eq('user_id', account().id);
  if (error) throw error;
  await loadGroups();
}

async function leaveGroup(g) {
  if (!(await confirmBox(`Leave ${g.name}?`, g.owner ? 'You made this group. It keeps going for everyone else.' : 'You can join again with the invite code.', { ok: 'Leave', danger: true }))) return false;
  const db = await client();
  const { error } = await db.from('carver_members').delete().eq('group_id', g.id).eq('user_id', account().id);
  if (error) { toast('Couldn’t leave. Try again.'); return false; }
  await loadGroups();
  return true;
}

// ---------- Posting ----------

/** What happened lately that's worth telling your groups. */
function happenings() {
  const now = Date.now(), out = [];
  const a = state.active;
  if (a && !a.past && a.start > now - 3 * 36e5) out.push({ kind: 'started', ref: 's:' + a.id, share: 'gym', data: { name: a.name || 'Workout' } });
  for (const w of state.workouts) {
    if ((w.end || w.start) < now - RECENT) break;   // newest first
    if (w.imported) continue;                         // history brought in from another app isn't news
    if (w.post?.skip || (w.post?.draft && now - w.post.draft < 30 * 6e4)) continue;   // kept private, or still being edited
    out.push({ kind: 'workout', ref: 'w:' + w.id, share: 'workouts', data: workoutPost(w) });
  }
  for (const a of state.activities || []) {
    if (a.start < now - RECENT) break;
    out.push({ kind: 'cardio', ref: 'a:' + a.id, share: 'cardio', data: { type: a.type, mins: Math.round(a.dur / 6e4), m: a.dist ? Math.round(a.dist) : null, kcal: a.kcal || null } });
  }
  const g = state.goals;
  for (const day of [addDays(ymd(), -1), ymd()]) {
    const t = dayTotals(day);
    if (!t.entries) continue;
    if (t.p >= g.p) out.push({ kind: 'protein', ref: 'p:' + day, share: 'protein', data: { g: Math.round(t.p), goal: g.p, day } });
    // A maximum (losing fat) can still be broken later in the day, so only finished days are shared
    if (kcalHit(t.kcal, g.kcal, day) && (foodAim() !== 'cut' || day < ymd())) out.push({ kind: 'kcal', ref: 'k:' + day, share: 'kcal', data: { kcal: Math.round(t.kcal), goal: g.kcal, day } });
  }
  for (const day of [addDays(ymd(), -1), ymd()]) {
    for (const hb of habits()) if (isDone(hb, day)) out.push({ kind: 'habit', ref: `h:${hb.id}:${day}`, share: 'habits', data: { name: hb.name, day } });
  }
  const n = gymWorkouts().filter((w) => w.start >= weekStart()).length;
  if (n >= g.workoutsPerWeek) out.push({ kind: 'week', ref: 'wk:' + ymd(weekStart()), share: 'week', data: { n, goal: g.workoutsPerWeek } });
  return out;
}

let posting = false;
/** Post anything new to each group you share it with. Safe to call often: each thing posts once. */
const POST_KINDS = new Set();   // nothing posts by itself: people only see a workout when you tap Post
export async function publish() {
  if (!enabled() || !account() || posting) return;
  posting = true;
  try {
    if (!myGroups().length) await loadGroups();
    const p = await ensureProfile();
    if (!p) return;
    syncCard().catch(() => {});   // new PRs reach your profile
    const groups = [profileTarget(p)];
    const done = new Set(cache('carver.posted') || []);
    const rows = [];
    for (const item of happenings()) {
      if (!POST_KINDS.has(item.kind)) continue;
      for (const gr of groups) {
        if (gr.shares[item.share] === false) continue;
        const key = gr.id + '|' + item.ref;
        if (done.has(key)) continue;
        const data = item.kind === 'workout' ? forGroup(item.data, gr) : item.data;
        rows.push({ key, row: { group_id: gr.id, user_id: account().id, kind: item.kind, ref: item.ref, data } });
      }
    }
    if (!rows.length) return;
    const db = await client();
    const { error } = await db.from('carver_events').upsert(rows.map((r) => r.row), { onConflict: 'group_id,user_id,ref', ignoreDuplicates: true });
    if (error) return;
    rows.forEach((r) => done.add(r.key));
    cache('carver.posted', [...done].slice(-400));
  } catch { /* offline: next sync tries again */ } finally { posting = false; }
}

// Which statue muscle (img/statue/<name>.png) each muscle group lights up
const STATUE = { Chest: 'chest', Back: 'back', Shoulders: 'shoulders', Biceps: 'biceps', Triceps: 'triceps', Forearms: 'forearms', Quads: 'quads', Hamstrings: 'hamstrings',
  Glutes: 'glutes', Calves: 'calves', Core: 'core', Traps: 'traps', 'Lower back': 'lowerback', Obliques: 'obliques', Adductors: 'quads', Abductors: 'glutes' };
const STATUE_NAME = { chest: 'Chest', back: 'Back', shoulders: 'Shoulders', biceps: 'Biceps', triceps: 'Triceps', forearms: 'Forearms', quads: 'Quads', hamstrings: 'Hamstrings',
  glutes: 'Glutes', calves: 'Calves', core: 'Abs', traps: 'Traps', lowerback: 'Lower back', obliques: 'Obliques' };
const workSetsOf = (e) => (e.sets || []).filter((s) => s.done && s.type !== 'w');

// ----- Where a PR lands among gym-goers of your sex and age (an estimate) -----
// Typical 1-rep max as a multiple of bodyweight for lifters aged 25–34 at 80 kg (men) or 62 kg (women):
// about where common strength standards put "intermediate", stronger than half of people who lift.
// Heavier people lift more, but not in proportion (bodyweight^0.67); strength eases off with age.
// Pull-ups, chin-ups and dips count your bodyweight in the lift (x: 1, in proportion to bodyweight).
const RANK_LIFTS = {
  bench: { n: 'Bench', m: 1.15, f: 0.65 }, 'incline-bench': { n: 'Incline bench', m: 0.95, f: 0.55 }, cgbp: { n: 'Close-grip bench', m: 1.0, f: 0.55 },
  squat: { n: 'Squat', m: 1.5, f: 1.05 }, 'front-squat': { n: 'Front squat', m: 1.2, f: 0.85 },
  deadlift: { n: 'Deadlift', m: 1.8, f: 1.25 }, 'sumo-deadlift': { n: 'Sumo deadlift', m: 1.8, f: 1.25 }, 'trap-bar-deadlift': { n: 'Trap bar deadlift', m: 1.9, f: 1.35 }, rdl: { n: 'RDL', m: 1.4, f: 1.0 },
  ohp: { n: 'OHP', m: 0.7, f: 0.45 }, 'push-press': { n: 'Push press', m: 0.9, f: 0.55 },
  'bb-row': { n: 'Barbell row', m: 1.0, f: 0.6 }, 'pendlay-row': { n: 'Pendlay row', m: 0.95, f: 0.55 },
  'hip-thrust': { n: 'Hip thrust', m: 1.7, f: 1.4 }, 'power-clean': { n: 'Power clean', m: 1.0, f: 0.65 },
  pullup: { n: 'Pull-up', m: 1.35, f: 1.05, x: 1 }, 'weighted-pullup': { n: 'Weighted pull-up', m: 1.35, f: 1.05, x: 1 }, chinup: { n: 'Chin-up', m: 1.4, f: 1.1, x: 1 },
  dips: { n: 'Dips', m: 1.55, f: 1.1, x: 1 }, 'weighted-dips': { n: 'Weighted dips', m: 1.55, f: 1.1, x: 1 },
};
/** Your latest weigh-in (kg); without one, an average-sized lifter. */
const bodyKg = () => [...(state.body?.weights || [])].sort((a, b) => b.ts - a.ts)[0]?.kg || (state.profile?.sex === 'f' ? 62 : 80);
/** Lifts where you move your own body: the load is bodyweight plus anything added. */
const withBody = (exId) => RANK_LIFTS[exId]?.x === 1;
/** Best estimated 1-rep max (kg) in these sets, counting bodyweight where the lift does. */
const setsBest = (exId, sets, bw = bodyKg()) => Math.max(0, ...sets.map((x) => e1rm(withBody(exId) ? bw + (x.weight || 0) : x.weight, x.reps)));
const AGE_BANDS = [[24, '18–24', 0.93], [34, '25–34', 1], [44, '35–44', 0.97], [54, '45–54', 0.9], [200, '55+', 0.8]];
const SPREAD = 0.3;   // how widely lifters vary (log scale): beginner ≈ 5th percentile, elite ≈ 95th
const normCdf = (z) => { const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2); const e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2); return z >= 0 ? (1 + e) / 2 : (1 - e) / 2; };
/** Where an estimated 1-rep max (kg) on a ranked lift lands: { n, p, g, z, kg }, or null without your sex and age. */
function liftRank(exId, top, when = Date.now()) {
  const p = state.profile || {};
  const lift = RANK_LIFTS[exId];
  if (!lift || !top || !(p.sex === 'm' || p.sex === 'f') || !p.birthYear) return null;
  const age = new Date(when).getFullYear() - p.birthYear;
  const band = AGE_BANDS.find(([t]) => age <= t);
  const ref = p.sex === 'f' ? 62 : 80;
  const bw = bodyKg();
  const typical = lift[p.sex] * ref * Math.pow(bw / ref, lift.x ?? 0.67) * band[2];
  const z = Math.max(-2.9, Math.min(2.9, Math.log(top / typical) / SPREAD));
  const pct = Math.max(1, Math.min(99, Math.round(normCdf(z) * 100)));
  // Bodyweight lifts show what's added on top of you ("body + 20 lb")
  return { id: exId, n: lift.n, p: pct, g: `${p.sex === 'f' ? 'Women' : 'Men'} ${band[1]}`, z: Math.round(z * 100) / 100, kg: Math.round((lift.x === 1 ? top - bw : top) * 10) / 10, ...(lift.x === 1 ? { body: 1 } : {}) };
}
/** Every PR in a workout that can go on a bell curve, best first: [{ id, n: 'Bench', p: 78, g: 'Men 25–34', z, kg }]. Empty without your sex and age. */
function prRanks(w) {
  const out = [];
  for (const e of w.exercises || []) {
    if (!RANK_LIFTS[e.exId] || out.some((r) => r.id === e.exId) || !(w.prList || []).some((x) => x.exId === e.exId)) continue;
    const r = liftRank(e.exId, setsBest(e.exId, workSetsOf(e)), w.start || Date.now());
    if (r) out.push(r);
  }
  return out.sort((a, b) => b.p - a.p);
}
const prRank = (w) => prRanks(w)[0] || null;
/** One chip per curve, to take any of them off the post: [['rank:bench', 'Bench curve']]. */
export const rankChips = (w) => (w ? prRanks(w).map((r) => ['rank:' + r.id, `${r.n} curve`]) : []);
/** A workout with a PR that could be ranked: what the profile still needs for it ('sex', 'age'). null when there's nothing to rank. */
export function rankNeeds(w) {
  const ranked = (w.exercises || []).some((e) => RANK_LIFTS[e.exId] && workSetsOf(e).length && (w.prList || []).some((x) => x.exId === e.exId));
  if (!ranked) return null;
  const p = state.profile || {};
  return [!(p.sex === 'm' || p.sex === 'f') && 'sex', !p.birthYear && 'age'].filter(Boolean);
}
/** Whether a workout has a PR that can be ranked (for the after-workout page). */
export const hasRank = (w) => !!prRank(w);

/** What a finished workout looks like as a group post. */
function workoutPost(w) {
  const st = workoutStats(w);
  const exs = [...new Set((w.exercises || []).filter((e) => (e.sets || []).some((s) => s.done)).map((e) => exercise(e.exId).name))];
  // How hard each muscle was worked (1–3), from sets per muscle: helping muscles count half
  const mus = {};
  for (const [m, v] of Object.entries(tally((w.exercises || []).map((e) => ({ exId: e.exId, sets: workSetsOf(e).length }))))) {
    const k = STATUE[m];
    if (k && v.total > 0) mus[k] = Math.max(mus[k] || 0, v.total >= 6 ? 3 : v.total >= 3 ? 2 : 1);
  }
  // Each exercise with its heaviest set (most reps breaks a tie)
  const ex = (w.exercises || []).map((e) => {
    const s = workSetsOf(e);
    if (!s.length) return null;
    const top = s.reduce((b, x) => ((x.weight || 0) > (b.weight || 0) || ((x.weight || 0) === (b.weight || 0) && (x.reps || 0) > (b.reps || 0)) ? x : b));
    const info = exercise(e.exId);
    return { id: e.exId, n: info.name, s: s.length, kg: top.weight || null, r: top.reps || null, m: STATUE[info.muscle] || null, pr: (w.prList || []).some((p) => p.exId === e.exId) || undefined };
  }).filter(Boolean).slice(0, 12);
  const out = { name: w.name || 'Workout', mins: Math.round(st.duration / 6e4), sets: st.sets, kg: Math.round(st.volume), exs: exs.slice(0, 12), mus, ex,
    prs: (w.prList || []).slice(0, 5).map((p) => ({ ex: exercise(p.exId).name, kind: p.kind, kg: p.kg, reps: p.reps })) };
  // What you changed on the after-workout page: the name, a caption, which stats show
  const p = w.post || {}, hide = new Set(p.hide || []);
  if (p.title) out.name = p.title;
  if (p.note) out.note = p.note;
  const pose = poseOf(p);
  if (pose === 'none' || (pose !== 'stance' && POSES.some(([k]) => k === pose))) out.pose = pose;
  if (hide.has('mins')) delete out.mins;
  if (hide.has('kg')) out.kg = null;
  if (hide.has('sets')) delete out.sets;
  // A bell curve for each ranked PR, minus any you took off
  const ranks = hide.has('prs') || hide.has('rank') ? [] : prRanks(w).filter((r) => !hide.has('rank:' + r.id)).slice(0, 6);
  if (ranks.length) { out.ranks = ranks; out.rank = ranks[0]; }   // rank: the first one, for older versions of the app
  if (hide.has('prs')) { out.prs = []; out.ex = out.ex.map(({ pr, ...x }) => x); }
  if (p.wt != null) out.wt = p.wt;   // weights on or off for this post (otherwise each group's "Show my numbers" decides)
  return out;
}

/** A post with the weights taken out (its curves keep where you rank). */
const noKg = (d) => ({ kg: null, ex: d.ex?.map(({ kg, r, ...x }) => x), rank: d.rank && { ...d.rank, kg: undefined }, ranks: d.ranks?.map((x) => ({ ...x, kg: undefined })) });
/** A workout as one group sees it: no PRs if you don't share them, no weights unless you show your numbers. */
function forGroup(data, gr) {
  const { wt, ...rest } = data;
  let d = gr.shares?.prs === false ? { ...rest, prs: [], rank: undefined, ranks: undefined, ex: rest.ex?.map(({ pr, ...x }) => x) } : rest;
  if (!(wt ?? gr.shares?.numbers === true)) d = { ...d, ...noKg(d), prs: (d.prs || []).map((p) => ({ ex: p.ex, kind: p.kind })) };
  return d;
}

/** The groups a finished workout goes to. */
/** Where a finished workout posts: your profile (made when you first post, if it isn't yet). */
export const postTargets = () => (account() ? [myProfile() ? profileTarget(myProfile()) : { id: null, name: 'your followers', shares: { numbers: true } }] : []);

/** Post a workout from its after-workout page, with an optional photo. Returns how many groups got it. */
export async function postFinished(w, photo = null) {
  const db = await client();
  const done = new Set(cache('carver.posted') || []);
  const rows = [];
  let targets = postTargets();
  if (targets[0] && !targets[0].id) targets = [profileTarget(await ensureProfile())];
  for (const g of targets) {
    const key = g.id + '|w:' + w.id;
    if (done.has(key)) continue;
    let data = forGroup(workoutPost(w), g);
    if (photo) {
      const path = `groups/${g.id}/${account().id}-w${w.id}.jpg`;
      const up = await db.storage.from('carver-photos').upload(path, photo, { upsert: true, contentType: 'image/jpeg' });
      if (!up.error) data = { ...data, photo: path };
    }
    rows.push({ key, row: { group_id: g.id, user_id: account().id, kind: 'workout', ref: 'w:' + w.id, data } });
  }
  if (!rows.length) return 0;
  const { error } = await db.from('carver_events').upsert(rows.map((r) => r.row), { onConflict: 'group_id,user_id,ref', ignoreDuplicates: true });
  if (error) throw error;
  rows.forEach((r) => done.add(r.key));
  cache('carver.posted', [...done].slice(-400));
  return rows.length;
}

/** How the post will look, for the after-workout page. */
export function workoutPreview(w, photoUrl = null) {
  let data = workoutPost(w);
  if (data.wt === false) data = { ...data, ...noKg(data) };
  const e = { id: 'preview', who: state.profile.name?.trim() || 'You', user_id: account()?.id || '', me: true, created_at: new Date().toISOString(), data: { ...data, photoUrl } };
  return workoutCard(e, { time: 'clock', actions: null });
}

/** Post one workout to a group you pick (even if that group doesn't get workouts automatically). */
export async function postWorkout(w) {
  if (!account()) { signInSheet(); return; }
  try {
    const p = profileTarget(await ensureProfile());
    const db = await client();
    const { error } = await db.from('carver_events').upsert([{ group_id: p.id, user_id: account().id, kind: 'workout', ref: 'w:' + w.id, data: forGroup(workoutPost(w), p) }], { onConflict: 'group_id,user_id,ref', ignoreDuplicates: true });
    if (error) throw error;
    toast('Posted');
  } catch { toast('Couldn’t post. Are you online?'); }
}

/**
 * After a popular workout (Cindy, Murph…): make sure each group you share workouts with has a
 * leaderboard for it this week. Your result reaches it as a normal workout post.
 */
export async function postChallengeBoard(c, score) {
  if (!enabled() || !account()) return;
  try {
    const groups = myGroups().length ? myGroups() : await loadGroups();
    const db = await client();
    const since = new Date(Date.now() - 7 * 864e5).toISOString();
    for (const g of groups.filter((x) => x.shares.workouts !== false)) {
      const { data } = await db.from('carver_events').select('id, data').eq('group_id', g.id).eq('kind', 'challenge').gte('created_at', since);
      if ((data || []).some((e) => e.data?.wod === c.id && e.data?.end >= ymd())) continue;
      await db.from('carver_events').insert({ group_id: g.id, user_id: account().id, kind: 'challenge', ref: 'c:' + c.id + ':' + ymd(),
        data: { title: `${c.name}: beat ${score}`, wod: c.id, score, start: ymd(), end: addDays(ymd(), 6) } });
    }
    await publish();
  } catch { /* offline: the workout still posts on the next sync */ }
}

/** Take back a post in every group (you unchecked a daily goal). */
export async function unpublish(ref) {
  const done = new Set(cache('carver.posted') || []);
  for (const k of [...done]) if (k.endsWith('|' + ref)) done.delete(k);
  cache('carver.posted', [...done]);
  if (!account()) return;
  try {
    const db = await client();
    if (ref.startsWith('w:')) await db.storage.from('carver-photos').remove(myGroups().map((g) => `groups/${g.id}/${account().id}-w${ref.slice(2)}.jpg`)).catch(() => {});
    await db.from('carver_events').delete().eq('user_id', account().id).eq('ref', ref);
  } catch { /* offline */ }
}

// ---------- Showing posts ----------

const ago = (iso) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 6e4);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.round(m / 60)}h`;
  return fmtDate(Date.parse(iso), { month: 'short', day: 'numeric' });
};
const MI = 1609.344;
const dist = (m) => (unit() === 'kg' ? `${(m / 1000).toFixed(1)} km` : `${(m / MI).toFixed(1)} mi`);

function describe(e) {
  const d = e.data || {};
  const list = (names) => names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  switch (e.kind) {
    case 'photo': return { ico: 'camera', text: 'shared a progress photo', photo: d.path };
    case 'challenge': return { ico: 'flag', text: `started a challenge: ${d.title}`, sub: d.end ? `Until ${fmtDate(Date.parse(d.end + 'T12:00'), { month: 'short', day: 'numeric' })}` : '' };
    case 'started': return { ico: 'pin', text: 'is at the gym', sub: d.name && d.name !== 'Workout' ? `Started ${d.name}` : '' };
    case 'gym': return { ico: 'pin', text: `is heading to the gym ${d.when || 'now'}`, sub: d.note || 'Join them?' };
    case 'note': return { ico: 'chat', text: 'posted', quote: d.text };
    case 'food': return { ico: 'apple', text: 'posted their day of eating', sub: `${fmtNum(d.kcal || 0)} kcal · ${d.p || 0} g protein` };
    case 'workout': return {
      ico: 'dumbbell', text: `finished ${d.name}`,
      tiles: [d.mins ? ['Time', fmtDurationWords(d.mins * 6e4)] : null, d.sets ? ['Sets', String(d.sets)] : null, d.kg ? ['Volume', `${fmtNum(+toDisplay(d.kg))} ${unit()}`] : null].filter(Boolean),
      exs: d.exs || [],
      prs: (d.prs || []).map((p) => ({ ex: p.ex, what: `${p.kind}${p.kg != null ? ` · ${toDisplay(p.kg)} ${unit()}` : p.reps ? ` · ${p.reps} reps` : ''}` })),
    };
    case 'cardio': { const t = activityType(d.type); return { ico: t.icon, text: `did a ${t.name.toLowerCase()}`, sub: [d.m ? dist(d.m) : '', d.mins ? fmtDurationWords(d.mins * 6e4) : '', d.kcal ? `${fmtNum(d.kcal)} kcal` : ''].filter(Boolean).join(' · ') }; }
    case 'protein': return { ico: 'check', text: 'hit their protein goal', sub: `${d.g} of ${d.goal} g` };
    case 'kcal': return { ico: 'target', text: 'hit their calorie goal', sub: `${fmtNum(d.kcal)} kcal` };
    case 'week': return { ico: 'flame', text: 'closed their weekly gym goal', sub: `${d.n} workout${d.n === 1 ? '' : 's'} this week` };
    case 'habit': return { ico: 'check', text: `did ${list(d.names || [d.name])}`, sub: d.day && e.created_at && d.day < ymd(Date.parse(e.created_at)) ? `for ${fmtDate(Date.parse(d.day + 'T12:00'), { weekday: 'long' })}` : '' };
    case 'missed': return { ico: 'close', text: `missed ${list(d.names || [d.name])}`, sub: d.day ? `on ${fmtDate(Date.parse(d.day + 'T12:00'), { weekday: 'long' })}` : '', bad: true };
    case 'weekly': return { ico: 'calendar', text: 'weekly summary', sub: d.week ? `Week of ${fmtDate(Date.parse(d.week + 'T12:00'), { month: 'short', day: 'numeric' })}` : '', lines: weeklyLines(d) };
    default: return { ico: '•', text: 'did something' };
  }
}

/** "Workouts 5/5", "Protein 5/7 days"… for a weekly summary. */
export function weeklyLines(d) {
  const out = [];
  if (d.workouts) out.push(['dumbbell', 'Workouts', `${d.workouts.n}/${d.workouts.goal}`, d.workouts.n >= d.workouts.goal]);
  if (d.protein) out.push(['plate', 'Protein', `${d.protein.days}/${d.protein.of}`, d.protein.days >= d.protein.of - 1]);
  if (d.kcal) out.push(['flame', 'Calories', `${d.kcal.days}/${d.kcal.of}`, d.kcal.days >= d.kcal.of - 1]);
  for (const x of d.habits || []) out.push(['target', x.name, `${x.days}/${x.of}`, x.days >= x.of]);
  return out;
}

// Each person keeps one color everywhere
const AV_COLORS = ['#b8862a', '#16917f', '#c2493a', '#7d57c9', '#2e7fc4', '#b4527a', '#4f8f35', '#b06a2a'];
const avColor = (id = '') => AV_COLORS[[...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % AV_COLORS.length];
export const avatar = (name, id, badge) => h('span.av', { style: { background: avColor(id) }, 'data-uid': id || '', 'data-name': name || '' }, (name || '?').trim()[0]?.toUpperCase() || '?', badge ? h('span.av-badge', typeof badge === 'string' && /^[a-z]+$/.test(badge) ? icon(badge, 11) : badge) : null);

/**
 * Make the feed read like a story, not a list of alerts: one line per person
 * per day for daily goals (done, or missed), and "at the gym" disappears once
 * that workout is posted.
 */
const GOAL_POSTS = new Set(['habit', 'missed', 'protein', 'kcal', 'started', 'gym', 'weekly']);   // small text updates (goals, gym check-ins): kept off the feed
export function tidyFeed(feed) {
  const out = [], merged = new Map();
  for (const e of [...feed].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))) {   // newest first
    if (GOAL_POSTS.has(e.kind)) continue;
    if (e.kind === 'started' && (Date.now() - Date.parse(e.created_at) > 4 * 36e5 || feed.some((x) => x.kind === 'workout' && x.user_id === e.user_id && x.group_id === e.group_id && x.created_at > e.created_at))) continue;
    if (e.kind === 'habit' || e.kind === 'missed') {
      const key = [e.group_id, e.user_id, e.kind, e.data?.day].join('|');
      const m = merged.get(key);
      if (m) { m.data.names.push(e.data.name); m.merged = true; continue; }
      const copy = { ...e, data: { ...e.data, names: [e.data?.name] } };
      merged.set(key, copy);
      out.push(copy);
      continue;
    }
    out.push(e);
  }
  return out;
}

const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const CAN_REACT = new Set(['workout', 'cardio', 'week', 'photo', 'habit', 'challenge', 'gym', 'protein', 'kcal', 'weekly', 'note', 'food']);

// Reactions: a few emojis you can pin to a post (one of each per person). Older 'kudos' show as a clap.
export const REACTS = [['fire', '🔥'], ['strong', '💪'], ['clap', '👏'], ['heart', '❤️'], ['laugh', '😂'], ['wow', '😮']];
const emojiOf = (k) => (REACTS.find((r) => r[0] === k) || REACTS[2])[1];

let reactSaving = 0;   // when a reaction was last sent: the chat's refresh waits so it doesn't undo it
/** Add or take back one of your reactions on a post. */
async function toggleReact(e, kind, redraw) {
  const me = account().id;
  if (String(e.id).startsWith('tmp')) return;   // a message still sending
  const before = e.reacts || [];
  const mine = before.some((r) => r.u === me && r.k === kind);
  e.reacts = mine ? before.filter((r) => !(r.u === me && r.k === kind)) : [...before, { u: me, k: kind }];
  reactSaving = Date.now();
  redraw();
  try {
    const db = await client();
    const q = mine ? db.from('carver_reactions').delete().eq('event_id', e.id).eq('user_id', me).eq('kind', kind) : db.from('carver_reactions').insert({ event_id: e.id, kind });
    const { error } = await q;
    if (error && !/duplicate/i.test(error.message || '')) throw error;   // already there counts as saved
  } catch (err) {
    e.reacts = before; redraw();
    console.warn('Reaction not saved', err);
    // The server refusing the emoji means supabase/social4.sql hasn't been run; anything else is the connection
    const why = `${err?.code || ''} ${err?.message || ''}`;
    toast(/check constraint|23514|kind_check/i.test(why) ? 'The server needs an update before it can save hearts (supabase/social4.sql).'
      : !err?.message || /fetch|network|load failed/i.test(why) ? 'Couldn’t save that reaction. Check your connection.'
      : `Couldn’t save that reaction: ${err.message}`, 6000);
  } finally { reactSaving = Date.now(); }
}

/** The emoji picker that pops up from React. */
function reactPicker(e, redraw, anchor) {
  document.querySelector('.react-pop')?.remove();
  const me = account().id;
  const pop = h('div.react-pop', REACTS.map(([k, em]) => h('button.react-opt' + ((e.reacts || []).some((r) => r.u === me && r.k === k) ? '.on' : ''), {
    onclick: (ev) => { ev.stopPropagation(); pop.remove(); toggleReact(e, k, redraw); }, 'aria-label': `React ${k}`,
  }, em)));
  anchor.after(pop);
  setTimeout(() => document.addEventListener('click', function off(ev) { if (!pop.contains(ev.target)) { pop.remove(); document.removeEventListener('click', off, true); } }, true), 0);
}

/** Comments on a post, and a box to add one. */
function commentsSheet(e, redraw) {
  const list = h('div.cm-list');
  const input = h('input.cm-in', { placeholder: 'Write a comment…', maxlength: 280, enterkeyhint: 'send', onkeydown: (ev) => { if (ev.key === 'Enter') send(); } });
  const draw = () => {
    fill(list, (e.comments || []).length ? e.comments.map((c) => commentBubble(c, () => remove(c)))
      : h('div.cm-none', h('b', 'No comments yet'), h('span', 'Say something nice.')));
    list.scrollTop = list.scrollHeight;
  };
  async function send() {
    const body = input.value.trim();
    if (!body) return;
    input.value = '';
    const c = { id: 'tmp', event_id: e.id, user_id: account().id, body, who: 'You', me: true, created_at: new Date().toISOString() };
    e.comments = [...(e.comments || []), c];
    draw(); redraw();
    try {
      const db = await client();
      const { data, error } = await db.from('carver_comments').insert({ event_id: e.id, body }).select('id').single();
      if (error) throw error;
      c.id = data.id;
    } catch (err) { toast(err?.message && !/fetch|network|load failed/i.test(err.message) ? `Couldn’t post that comment: ${err.message}` : 'Couldn’t post that comment. Check your connection.'); e.comments = e.comments.filter((x) => x !== c); draw(); redraw(); }
  }
  async function remove(c) {
    e.comments = e.comments.filter((x) => x !== c); draw(); redraw();
    try { const db = await client(); await db.from('carver_comments').delete().eq('id', c.id); } catch { /* offline */ }
  }
  draw();
  const s = sheet(h('div.form.cm-sheet',
    h('div.sheet-head', h('span'), h('div.sheet-title', `Comments${e.comments?.length ? ` · ${e.comments.length}` : ''}`), h('button.link.strong', { onclick: () => s.close() }, 'Done')),
    h('div.cm-post', eventRow(e, { time: 'ago' })),
    list,
    h('div.cm-bar', avatar(state.profile.name || 'You', account().id), h('div.cm-field', input, h('button.cm-send', { onclick: send, 'aria-label': 'Send' }, icon('up', 18))))));
  setTimeout(() => input.focus(), 300);
}

/** One comment: face, then a bubble with name and text, and when it was. */
function commentBubble(c, onDelete = null) {
  return h('div.cmb' + (c.me ? '.mine' : ''),
    avatar(c.who, c.user_id),
    h('div.cmb-col',
      h('div.cmb-bubble', h('b', c.me ? 'You' : c.who), h('span', c.body)),
      h('div.cmb-meta', c.created_at ? ago(c.created_at) : 'now', c.me && onDelete ? h('button.cmb-del', { onclick: onDelete }, 'Delete') : null)));
}

/** The ... at the top right of your own post: edit it or delete it. */
export function postMenu(e, actions) {
  if (!e.me && e.kind === 'workout' && e.data?.ex?.length) return h('button.post-menu', { 'aria-label': 'Post options', onclick: (ev) => {
    ev.stopPropagation();
    actionSheet(null, [{ label: 'Save to my workouts', onClick: () => saveRoutine(e.data.name || 'Workout', e.data.ex) }]);
  } }, icon('more', 20));
  if (!e.me || !actions?.remove) return null;
  const canEdit = e.kind === 'workout' || e.kind === 'note';
  return h('button.post-menu', { 'aria-label': 'Post options', onclick: (ev) => {
    ev.stopPropagation();
    actionSheet(null, [
      canEdit ? { label: 'Edit post', onClick: () => editPost(e, actions.redraw) } : null,
      { label: 'Delete post', danger: true, onClick: actions.remove },
    ].filter(Boolean));
  } }, icon('more', 20));
}

const EDIT_STATS = [['mins', 'Time'], ['kg', 'Volume'], ['sets', 'Sets'], ['prs', 'PRs'], ['wt', 'Weights']];   // then one chip per PR curve

/** Change a post you already made: a workout's name, caption, pose and what shows; a written post's text. */
function editPost(e, redraw) {
  const save = async (data, btn) => {
    btn.disabled = true;
    try {
      const db = await client();
      const { error } = await db.from('carver_events').update({ data }).eq('id', e.id);
      if (error) throw error;
      e.data = data; s.close(); redraw?.(); toast('Post updated');
    } catch { btn.disabled = false; toast('Couldn’t save it. Are you online?'); }
  };
  let s;
  if (e.kind === 'note') {
    const text = h('textarea.sum-note', { rows: 4, maxlength: 280, 'aria-label': 'Post' }, e.data?.text || '');
    s = sheet(h('div.edit-post',
      h('div.sheet-title', 'Edit post'),
      h('div.sum-fields', text),
      h('button.btn.gold.wide', { onclick: (ev) => { const t = text.value.trim(); if (t || e.data?.photo) save({ ...e.data, text: t }, ev.currentTarget); } }, 'Save')));
    return;
  }
  const w = state.workouts.find((x) => 'w:' + x.id === e.ref);
  const post = { ...(w?.post || {}) };
  if (!w) { post.title = e.data?.name; post.note = e.data?.note; post.pose = e.data?.pose || 'stance'; }
  const title = h('input', { value: post.title || w?.name || e.data?.name || '', placeholder: 'Workout name', maxlength: 60, 'aria-label': 'Workout name' });
  const note = h('textarea.sum-note', { rows: 2, maxlength: 280, placeholder: 'How did it go?', 'aria-label': 'Caption' }, post.note || '');
  const poses = h('div.sum-poses'), chips = h('div.sum-chips');
  const drawPoses = () => {
    const now = poseOf(post);
    fill(poses, POSE_CHOICES.map(([k, label]) => h('button.sum-pose' + (k === now ? '.on' : ''), { 'aria-pressed': String(k === now), 'aria-label': label,
      onclick: () => { post.pose = k; drawPoses(); } }, poseThumb(k), h('span', label))));
  };
  const drawChips = () => {
    const hide = new Set(post.hide || []);
    fill(chips, EDIT_STATS.concat(rankChips(w)).map(([k, label]) => {
      const on = k === 'wt' ? post.wt !== false : !hide.has(k);
      return h('button.sum-chip' + (on ? '.on' : ''), { 'aria-pressed': String(on), onclick: () => {
        if (k === 'wt') post.wt = !on;
        else { if (on) hide.add(k); else hide.delete(k); post.hide = [...hide]; }
        drawChips();
      } }, on ? icon('check', 13) : null, label);
    }));
  };
  drawPoses();
  if (w) drawChips();
  s = sheet(h('div.edit-post',
    h('div.sheet-title', 'Edit post'),
    h('div.sum-fields', title, note),
    h('div.sum-label', 'Statue'), poses,
    w ? [h('div.sum-label', 'Show'), chips] : null,
    h('button.btn.gold.wide', { onclick: (ev) => {
      post.title = title.value.trim() || null;
      post.note = note.value.trim() || null;
      let data;
      if (w) {
        commit((st) => { const x = st.workouts.find((y) => y.id === w.id); if (x) x.post = { ...post }; });
        const g = myGroups().find((x) => x.id === e.group_id) || { shares: { numbers: true } };
        data = forGroup(workoutPost({ ...w, post }), g);
        if (e.data?.photo) data.photo = e.data.photo;
      } else {
        data = { ...e.data, name: post.title || e.data?.name || 'Workout' };
        if (post.note) data.note = post.note; else delete data.note;
        if (post.pose && post.pose !== 'stance') data.pose = post.pose; else delete data.pose;
      }
      save(data, ev.currentTarget);
    } }, 'Save')));
}

/** Under a post, Strava style: who reacted ("Sam, Maya and 4 others"), then heart, comments, other emojis (and Remove on yours). */
function postActions(e, redraw, onRemove) {
  if (!CAN_REACT.has(e.kind)) return null;
  const me = account()?.id, c = e.comments?.length || 0, rs = e.reacts || [];
  const hearts = rs.filter((r) => r.k === 'heart').length, myHeart = rs.some((r) => r.u === me && r.k === 'heart');
  const names = new Map(groupMembers(e.group_id).map((m) => [m.user_id, m.name]));
  const people = [...new Set(rs.map((r) => r.u))].sort((x, y) => (y === me) - (x === me));   // you first
  const named = people.map((u) => (u === me ? 'You' : names.get(u) || 'Someone'));
  const who = named.length <= 2 ? named.join(' and ') : `${named.slice(0, 2).join(', ')} and ${named.length - 2} other${named.length === 3 ? '' : 's'}`;
  const emojis = [...new Set(rs.map((r) => (r.k === 'kudos' ? 'clap' : r.k)))].slice(0, 4).map(emojiOf).join('');
  const reactBtn = h('button.pf-btn', { onclick: () => reactPicker(e, redraw, reactBtn), 'aria-label': 'React with an emoji' }, icon('plus', 16));
  return h('div.post-foot',
    people.length ? h('div.pf-likers',
      h('span.pf-faces', people.slice(0, 3).map((u) => avatar(u === me ? 'You' : names.get(u), u))),
      h('span.pf-who', who), h('span.pf-em', emojis)) : null,
    h('div.pf-row',
      h('button.pf-btn' + (myHeart ? '.on' : ''), { onclick: () => toggleReact(e, 'heart', redraw), 'aria-label': myHeart ? 'Take back your heart' : 'Heart' }, icon('heart', 21), hearts ? h('b', hearts) : null),
      h('button.pf-btn', { onclick: () => commentsSheet(e, redraw), 'aria-label': 'Comments' }, icon('chat', 20), c ? h('b', c) : null),
      reactBtn),
    // Strava style: the latest comments right on the post, tap for the rest.
    c ? h('div.cm-thread', { onclick: () => commentsSheet(e, redraw) },
      c > 2 ? h('button.cm-all', `View all ${c} comments`) : null,
      e.comments.slice(-2).map((x) => commentBubble(x))) : null);
}

/** "Today at 6:40 PM", "Yesterday at 7:15 AM", "Monday, Nov 10 at 9:02 AM" */
const when = (iso) => `${dayHead(iso)} at ${clock(iso)}`;

export function eventRow(e, { showGroup = false, time = 'ago', actions = null } = {}) {
  if (actions && e.kind === 'workout' && e.data?.mus) return workoutCard(e, { time, actions });
  if (actions && e.kind === 'food') return foodCard(e, { time, actions });
  const x = describe(e);
  const grp = showGroup ? myGroups().find((g) => g.id === e.group_id)?.name : null;
  return h('div.feed-row' + (x.bad ? '.bad' : '') + (e.kind === 'weekly' ? '.weekly' : '') + (x.prs?.length ? '.has-pr' : ''),
    avatar(e.who, e.user_id, x.ico),
    h('div.feed-text',
      e.kind === 'weekly'
        ? h('div.feed-line', h('b', e.me ? 'Your' : `${e.who}’s`), ' week')
        : h('div.feed-line', h('b', e.me ? 'You' : e.who), ' ', x.text),
      x.sub || grp ? h('div.feed-sub', [x.sub, grp].filter(Boolean).join(' · ')) : null,
      x.tiles?.length ? h('div.wk-tiles', x.tiles.map(([k, v]) => h('div.wk-tile', h('b', v), h('span', k)))) : null,
      x.exs?.length ? h('div.wk-exs', x.exs.length > 4 ? `${x.exs.slice(0, 4).join(' · ')} · +${x.exs.length - 4} more` : x.exs.join(' · ')) : null,
      (x.extra || []).map((t) => h('div.feed-pr', t)),
      x.prs?.length ? h('div.pr-burst',
        h('span.pr-ribbon', icon('trophy', 12), x.prs.length > 1 ? `${x.prs.length} new PRs` : 'New PR'),
        x.prs.map((p) => h('div.pr-line', h('b', p.ex), h('span', p.what)))) : null,
      // The week as goal tiles: lit gold for each goal hit, dim for a miss, with "4 of 5 goals" on top
      x.lines?.length ? h('div.wk-goals',
        h('div.wkg-count', h('b', x.lines.filter((l) => l[3]).length), ` of ${x.lines.length} goal${x.lines.length === 1 ? '' : 's'}`),
        h('div.wkg-grid', x.lines.map(([ico, label, val, good]) => h('div.wkg-tile' + (good ? '.hit' : ''), { 'aria-label': `${label} ${val}${good ? ', hit' : ''}` },
          icon(ico || 'check', 19), h('b', val), h('span', label))))) : null,
      x.quote ? h('div.feed-quote', x.quote) : null,
      x.photo ? groupPhoto(x.photo) : null,
      actions ? postActions(e, actions.redraw, actions.remove) : null),
    postMenu(e, actions),
    time === 'day' ? null : h('span.feed-when', time === 'clock' ? clock(e.created_at) : ago(e.created_at)));
}

/** The marble statue with the muscles a workout hit lit up in gold (1 = a little, 3 = a lot). */
/** The statue's poses: [key, name, width of the picture at 747 tall]. Stance is the original, the rest live in img/statue/<key>/. */
export const POSES = [['stance', 'Stance', 978], ['biceps', 'Double biceps', 901], ['side', 'Side', 721], ['lats', 'Abs & lats', 844], ['relaxed', 'Relaxed', 816], ['most', 'Most muscular', 862]];
const poseDir = (pose) => (pose && pose !== 'stance' && POSES.some(([k]) => k === pose) ? `img/statue/${pose}/` : 'img/statue/');
/** The statue as a small picture, for picking a pose. */
export const poseThumb = (pose) => (pose === 'none' ? h('span.pose-none', icon('close', 22)) : h('img', { src: poseDir(pose) + 'base.png', alt: '', draggable: 'false' }));
/** The pose picker's choices: no statue at all, then each pose. */
export const POSE_CHOICES = [['none', 'No statue'], ...POSES.map(([k, n]) => [k, n])];
/** A post's pose: what you picked, else no statue for women (only a male statue exists so far), else Stance. */
export const poseOf = (post = {}) => post.pose || (state.profile?.sex === 'f' ? 'none' : 'stance');

export function statue(mus = {}, pose = 'stance') {
  const hit = Object.entries(mus).filter(([k, lv]) => STATUE_NAME[k] && lv > 0).sort((a, b) => a[1] - b[1]);
  const dir = poseDir(pose), w = (POSES.find(([k]) => dir === poseDir(k)) || POSES[0])[2];
  // every pose is the same height, so a narrower pose is just narrower
  return h('div.statue', { role: 'img', style: { aspectRatio: `${w} / 747`, maxWidth: `${Math.round(270 * w / 978)}px` }, 'aria-label': hit.length ? `Muscles worked: ${hit.map(([k]) => STATUE_NAME[k]).reverse().join(', ')}` : 'Muscle map' },
    h('img', { src: dir + 'base.png', alt: '', draggable: 'false' }),
    hit.map(([k, lv], i) => h('i.st-m.lv' + lv, { style: { WebkitMaskImage: `url(${dir}${k}.png)`, maskImage: `url(${dir}${k}.png)`, animationDelay: `${150 + i * 110}ms` } })));
}

/**
 * The statue as a fatigue map: every muscle light gold, recovering ones light red, fatigued ones red.
 * levels: { Chest: 'hi' | 'mid', … } by muscle group name; anything not listed is fresh.
 */
export function fatigueStatue(levels = {}) {
  const lv = {};
  const rank = { hi: 2, mid: 1 };
  for (const [m, l] of Object.entries(levels)) { const k = STATUE[m]; if (k && (rank[l] || 0) > (rank[lv[k]] || 0)) lv[k] = l; }
  const dir = poseDir('stance');
  return h('div.statue.fatigue', { role: 'img', style: { aspectRatio: '978 / 747' }, 'aria-label': 'Muscle fatigue map' },
    h('img', { src: dir + 'base.png', alt: '', draggable: 'false' }),
    Object.keys(STATUE_NAME).map((k) => h('i.st-m.fg-' + (lv[k] || 'fresh'), { style: { WebkitMaskImage: `url(${dir}${k}.png)`, maskImage: `url(${dir}${k}.png)` } })));
}

/** A PR on a bell curve of lifters the same sex and age: everyone it beats is shaded gold. */
function rankCard(r) {
  const W = 300, B = 50, z0 = Math.max(-2.9, Math.min(2.9, r.z || 0));
  const x = (z) => ((z + 3) / 6) * W, y = (z) => B - Math.exp(-z * z / 2) * 40;
  let line = '', area = `M${x(-3)},${B}`;
  for (let z = -3; z <= 3.001; z += 0.1) {
    line += `${line ? 'L' : 'M'}${x(z).toFixed(1)},${y(z).toFixed(1)}`;
    if (z <= z0) area += `L${x(z).toFixed(1)},${y(z).toFixed(1)}`;
  }
  area += `L${x(z0).toFixed(1)},${y(z0).toFixed(1)}L${x(z0).toFixed(1)},${B}Z`;
  const svg = h('div.rank-curve');
  svg.innerHTML = `<svg viewBox="0 0 ${W} 56" preserveAspectRatio="none" aria-hidden="true"><path d="${area}" style="fill:var(--gold-bg-2)"/><path d="${line}" style="fill:none;stroke:var(--muted);stroke-width:1.5" vector-effect="non-scaling-stroke"/><line x1="0" x2="${W}" y1="${B}" y2="${B}" style="stroke:var(--line-2)" vector-effect="non-scaling-stroke"/><line x1="${x(z0)}" x2="${x(z0)}" y1="${y(z0) - 6}" y2="${B}" style="stroke:var(--gold-hi);stroke-width:2.5" vector-effect="non-scaling-stroke"/></svg><i style="left:${(x(z0) / W) * 100}%;top:${((y(z0) - 6) / 56) * 100}%"></i>`;
  return h('div.rank', { role: 'img', 'aria-label': `${r.n} PR: stronger than about ${r.p}% of ${r.g.toLowerCase()} who lift` },
    h('div.rank-top', h('b', `${r.n}${/ best$/.test(r.n) ? '' : ' PR'} · stronger than `, h('em', `${r.p}%`)), h('span', r.g)),
    svg,
    h('div.rank-foot', h('span', 'Beginner'), h('span', r.kg == null ? 'An estimate' : r.body ? `Est. 1-rep max: body + ${Math.max(0, Math.round(+toDisplay(r.kg)))} ${unit()}` : `Est. 1-rep max ${Math.round(+toDisplay(r.kg))} ${unit()}`), h('span', 'Elite')));
}

/** A finished workout, Strava style: stats, the statue lit up where it hit, then the exercises. */
function workoutCard(e, { time, actions }) {
  const d = e.data || {};
  const prs = d.prs?.length || 0;
  const stats = [
    d.mins ? ['Time', fmtDurationWords(d.mins * 6e4)] : null,
    d.kg ? ['Volume', `${fmtNum(+toDisplay(d.kg))} ${unit()}`] : null,
    d.sets ? ['Sets', String(d.sets)] : null,
    prs ? ['PRs', h('span.wc-pr', icon('trophy', 15), prs)] : null,
  ].filter(Boolean);
  const tags = Object.entries(d.mus || {}).filter(([k, lv]) => STATUE_NAME[k] && lv >= 2).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => STATUE_NAME[k]);
  const exs = d.ex || (d.exs || []).map((n) => ({ n }));
  let open = false;
  const list = h('div.wc-exs');
  const drawList = () => fill(list,
    (open ? exs : exs.slice(0, 3)).map((x) => h('div.wc-ex',
      h('i.wc-bar.lv' + (d.mus?.[x.m] || 0)),
      h('div.wc-exn', h('b', x.n), x.pr ? h('span.wc-prtag', 'PR') : null, x.s ? h('span', `${x.s} set${x.s === 1 ? '' : 's'}`) : null),
      x.kg ? h('div.wc-top', `${toDisplay(x.kg)} × ${x.r || 1}`) : x.r ? h('div.wc-top', `${x.r} reps`) : null)),
    exs.length > 3 ? h('button.wc-more', { onclick: (ev) => { ev.stopPropagation(); open = !open; drawList(); } },
      open ? 'Show less' : `+${exs.length - 3} more exercise${exs.length - 3 === 1 ? '' : 's'}`) : null);
  drawList();
  return h('div.wo-card',
    h('div.wc-head', avatar(e.who, e.user_id),
      h('div.wc-who', h('b', e.me ? 'You' : e.who), h('span', time === 'day' ? when(e.created_at) : time === 'clock' ? clock(e.created_at) : ago(e.created_at))),
      postMenu(e, actions)),
    h('div.wc-title', d.name || 'Workout'),
    d.note ? h('div.wc-note', d.note) : null,
    stats.length ? h('div.wc-stats', stats.map(([k, v]) => h('div', h('span', k), h('b', v)))) : null,
    d.photo ? groupPhoto(d.photo) : d.photoUrl ? h('img.feed-photo', { src: d.photoUrl, alt: 'Workout photo' }) : null,
    d.pose === 'none' ? null : statue(d.mus, d.pose),
    tags.length ? h('div.wc-tags', tags.map((t) => h('span', t))) : null,
    (d.ranks || (d.rank ? [d.rank] : [])).map(rankCard),
    exs.length ? list : null,
    actions ? postActions(e, actions.redraw, actions.remove) : null);
}

/** "Today", "Yesterday", "Monday, Nov 10" */
const dayHead = (iso) => {
  const k = ymd(Date.parse(iso));
  return k === ymd() ? 'Today' : k === addDays(ymd(), -1) ? 'Yesterday' : fmtDate(Date.parse(iso), { weekday: 'long', month: 'short', day: 'numeric' });
};

/** This week for everyone in the group: days trained, workouts, daily goals done and missed. */
function weekBoard(g, feed, members) {
  const mon = ymd(weekStart()), today = ymd();
  const days = Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  const people = (members.length ? members : [{ user_id: account()?.id, name: g.myName }]).map((m) => {
    const mine = feed.filter((e) => e.user_id === m.user_id && e.group_id === g.id);
    const trained = new Set(mine.filter((e) => (e.kind === 'workout' || e.kind === 'cardio') && ymd(Date.parse(e.created_at)) >= mon).map((e) => ymd(Date.parse(e.created_at))));
    return {
      ...m, me: m.user_id === account()?.id, trained,
      workouts: mine.filter((e) => e.kind === 'workout' && ymd(Date.parse(e.created_at)) >= mon).length,
      done: mine.filter((e) => e.kind === 'habit' && (e.data?.day || '') >= mon).length,
      missed: mine.filter((e) => e.kind === 'missed' && (e.data?.day || '') >= mon).length,
    };
  }).sort((a, b) => b.workouts - a.workouts || b.done - a.done || a.missed - b.missed);
  return h('section.card.board',
    h('div.board-days', h('span'), days.map((k) => h('span' + (k === today ? '.today' : ''), DAY_SHORT[days.indexOf(k)][0]))),
    people.map((p) => h('div.board-row',
      h('div.board-who', avatar(p.name, p.user_id), h('div.board-name', h('b', p.me ? 'You' : p.name),
        h('span', [`${p.workouts} workout${p.workouts === 1 ? '' : 's'}`, p.done ? `${p.done} goal${p.done === 1 ? '' : 's'} done` : null, p.missed ? `${p.missed} missed` : null].filter(Boolean).join(' · ')))),
      h('div.board-dots', days.map((k) => h('i' + (p.trained.has(k) ? '.on' : k > today ? '.later' : '')))))),
  );
}

const signed = new Map();
/** A shared progress photo, loaded through a short-lived private link. */
function groupPhoto(path) {
  const img = h('img.feed-photo', { alt: 'Progress photo', loading: 'lazy' });
  const show = (u) => { img.src = u; };
  const hit = signed.get(path);
  if (hit && hit.until > Date.now()) show(hit.url);
  else client().then((db) => db.storage.from('carver-photos').createSignedUrl(path, 3600)).then(({ data }) => {
    if (data?.signedUrl) { signed.set(path, { url: data.signedUrl, until: Date.now() + 50 * 6e4 }); show(data.signedUrl); }
  }).catch(() => {});
  return img;
}

/** Share one of your progress photos with a group (asks which one). */
export async function sharePhoto(photo) {
  if (!account()) { signInSheet(); return; }
  const go = async () => {
    if (!(await confirmBox('Share this photo?', 'Everyone who follows you will see it. You can delete it later.', { ok: 'Share' }))) return;
    try {
      const g = await ensureProfile();
      const { getRecord } = await import('./photos.js');
      const rec = await getRecord(photo.id);
      if (!rec) throw new Error('missing');
      const db = await client();
      const path = `groups/${g.id}/${account().id}-${photo.id}.jpg`;
      const up = await db.storage.from('carver-photos').upload(path, rec.full, { upsert: true, contentType: 'image/jpeg' });
      if (up.error) throw up.error;
      const { error } = await db.from('carver_events').upsert({ group_id: g.id, user_id: account().id, kind: 'photo', ref: 'ph:' + photo.id, data: { path, ts: photo.ts } }, { onConflict: 'group_id,user_id,ref', ignoreDuplicates: true });
      if (error) throw error;
      toast('Shared');
    } catch { toast('Couldn’t share it. Check your connection.'); }
  };
  go();
}

/** Remove one of your own posts (and its photo) from a group. */
async function deletePost(e) {
  if (!(await confirmBox('Delete this post?', 'It disappears for everyone who follows you.', { ok: 'Delete', danger: true }))) return false;
  const db = await client();
  const pic = e.kind === 'photo' ? e.data?.path : e.data?.photo;
  if (pic) await db.storage.from('carver-photos').remove([pic]).catch(() => {});
  const { error } = await db.from('carver_events').delete().eq('id', e.id);
  if (error) { toast('Couldn’t remove it'); return false; }
  return true;
}

// ---------- Home card ----------

let lastFetch = 0;
/** The Groups card on Home. Fills in from the cache, then refreshes. */
/** Social: the tab if you have it, otherwise the same page pushed over Home. */
async function openSocial() {
  const [{ socialPage }, { goTab }] = await Promise.all([import('./social.js'), import('./tabs.js')]);
  if (tabOn('social')) goTab('social'); else push(() => socialPage({ tab: false }));
}

export function groupsCard() {
  if (!enabled()) return null;
  const box = h('div');
  const draw = (feed = cachedFeed()) => {
    if (!account()) {
      fill(box, h('button.card.prompt', { onclick: signInSheet },
        h('span.prompt-ico', icon('users', 20)), h('span.today-text', h('span.today-k.strong', 'Train with friends'), h('span.today-v', 'Sign in to make a group and see each other’s workouts')), h('span.prompt-go', icon('back', 16))));
      return;
    }
    if (!myGroups().length) {
      fill(box, h('button.card.prompt', { onclick: openSocial },
        h('span.prompt-ico', icon('users', 20)), h('span.today-text', h('span.today-k.strong', 'Make a group'), h('span.today-v', 'Friends see when you train and hit your goals')), h('span.prompt-go', icon('back', 16))));
      return;
    }
    fill(box, h('button.card.list-card.feed-card', { onclick: openSocial },
      feed.length ? tidyFeed(feed).slice(0, 3).map((e) => eventRow(e, { showGroup: myGroups().length > 1 })) : h('div.feed-empty', 'Nothing yet. Finish a workout and your group sees it here.'),
      h('div.feed-more', myGroups().length === 1 ? `Open ${myGroups()[0].name}` : 'Open groups', icon('back', 14))));
  };
  draw();
  // Home redraws often; only ask the server once a minute
  if (account() && Date.now() - lastFetch > 60000) {
    lastFetch = Date.now();
    loadGroups().then(() => loadFeed()).then((f) => { if (box.isConnected) draw(f); }).catch(() => {});
  }
  return box;
}

// ---------- Social: one feed of you and everyone you follow ----------

/** Follow or unfollow a profile ({ id, name, created_by }). */
export async function setFollow(p, on) {
  const db = await client();
  if (on) {
    const { data, error } = await db.rpc('carver_follow', { profile: p.id, member_name: myProfile()?.name || defaultName() });
    if (error) throw error;
    if (data === 'requested') return 'requested';
  } else {
    const { error } = await db.from('carver_members').delete().eq('group_id', p.id).eq('user_id', account().id);
    if (error) throw error;
  }
  await loadGroups();
  return on ? 'following' : 'none';
}
/** Follow / Following, for a profile row or someone's profile. */
function followButton(p, after) {
  const on = myGroups().some((g) => g.id === p.id);
  return h('button.follow-btn' + (on ? '.on' : ''), { onclick: async (ev) => {
    ev.stopPropagation();
    if (on && !(await confirmBox(`Unfollow ${p.name}?`, 'Their posts leave your feed.', { ok: 'Unfollow', danger: true }))) return;
    ev.target.disabled = true;
    try { if ((await setFollow(p, !on)) === 'requested') { toast(`Asked ${p.name} to follow them`); ev.target.textContent = 'Requested'; return; } } catch { toast('Couldn’t do that. Are you online?'); }
    after?.();
  } }, on ? 'Following' : 'Follow');
}

/** The Social feed: your posts and everyone you follow, newest first. Find people and your profile at the top. */
export function groupsScreen({ tab = false } = {}) {
  const el = h('div.page');
  const body = h('div.scroll-body');
  let feed = cachedFeed(), loading = true;

  async function refresh() {
    loading = true;
    try {
      await loadGroups();
      await ensureProfile().catch(() => {});   // before supabase/social6.sql there are no profiles yet
      feed = await loadFeed();
    } catch { toast('Offline. Showing what Carver saved.'); }
    loading = false;
    draw();
  }
  // The same post can sit in an old group and on a profile: show it once.
  // Everything from the last week, and never fewer than the 10 latest posts.
  const posts = () => {
    const seen = new Set(), week = Date.now() - 7 * 864e5;
    return tidyFeed(feed).filter((e) => { const k = e.user_id + '|' + (e.ref || e.id); if (seen.has(k)) return false; seen.add(k); return true; })
      .filter((e, i) => i < 10 || Date.parse(e.created_at) >= week);
  };

  function draw() {
    const me = myProfile();
    fill(body,
      h('div.fd-head',
        tab ? null : h('button.ch-back', { onclick: pop, 'aria-label': 'Back' }, icon('back', 22)),
        h('h1.fd-title', 'Feed'),
        account() ? h('button.icon-btn', { onclick: () => push(() => findPeople(refresh)), 'aria-label': 'Find people' }, icon('search', 22)) : null,
        account() ? h('button.fd-me', { onclick: () => openProfile(account().id, me?.name, refresh), 'aria-label': 'Your profile' }, avatar(me?.name || defaultName(), account().id)) : null),
      !account()
        ? h('button.card.empty-plan', { onclick: signInSheet }, h('div.empty-title', 'Sign in first'), h('div.empty-text', 'Follow friends and see each other’s workouts.'))
        : [pushNudge(), feedView()],
      h('div.bottom-space'));
    if (account()) body.append(h('button.gs-fab', { onclick: plusMenu, 'aria-label': 'Post or share' }, icon('plus', 26)));
  }

  const QUIET = new Set(['started', 'gym']);   // small grey lines, not posts
  function feedView() {
    const items = posts();
    if (!items.length) {
      if (loading) return h('div.feed-empty.card', 'Loading…');
      return h('div.feed-start',
        h('div.empty-title', following().length ? 'Nothing yet' : 'Follow your friends'),
        h('div.empty-text', following().length ? 'When someone you follow finishes a workout, it shows up here.' : 'Their workouts show up here, and yours show up for them.'),
        h('button.btn.gold', { onclick: () => push(() => findPeople(refresh)) }, icon('search', 16), 'Find people'));
    }
    const actions = (e) => ({ redraw: draw, remove: e.me && !e.merged ? () => deletePost(e).then((ok) => ok && refresh()) : null });
    return h('div.fd', items.map((e) => {
      if (QUIET.has(e.kind)) { const x = describe(e); return h('div.fd-sys', h('b', e.me ? 'You' : e.who), ` ${x.text}${x.sub ? ` · ${x.sub}` : ''}`, h('span', ` · ${when(e.created_at)}`)); }
      const inner = e.kind === 'note'
        ? [h('div.wc-head', avatar(e.who, e.user_id), h('div.wc-who', h('b', e.me ? 'You' : e.who), h('span', when(e.created_at))), postMenu(e, actions(e))),
          e.data?.text ? h('div.fd-text', e.data.text) : null,
          e.data?.photo ? groupPhoto(e.data.photo) : null,
          postActions(e, draw, actions(e).remove)]
        : eventRow(e, { time: 'day', actions: actions(e) });
      return likeOnDoubleTap(h('section.fd-post' + (e.data?.prs?.length ? '.pr' : ''), { 'data-ev': e.id }, inner), e);
    }));
  }
  /** Double-tap a post to heart it (again to take it back). */
  function likeOnDoubleTap(node, e) {
    let last = 0;
    node.addEventListener('click', (ev) => {
      const inner = ev.target.closest('button, a, input, textarea');
      if (inner && inner !== node) return;
      const now = Date.now();
      if (now - last < 350) {
        last = 0;
        const cur = feed.find((x) => x.id === e.id) || e;
        const adding = !(cur.reacts || []).some((r) => r.u === account()?.id && r.k === 'heart');
        toggleReact(cur, 'heart', () => { draw(); if (adding) body.querySelector(`[data-ev="${e.id}"]`)?.classList.add('liked'); });
        return;
      }
      last = now;
    });
    return node;
  }
  /** The + button: write something or share a workout or photo. */
  async function plusMenu() {
    const p = await ensureProfile().catch(() => null);
    if (!p) { toast('Social needs the latest server update (supabase/social6.sql).'); return; }
    actionSheet('Post', [
      { label: 'Write a post', onClick: () => writePost(p, refresh) },
      { label: 'Post your day of eating', onClick: () => postDay() },
      { label: 'Share a workout', onClick: () => {
        const recent = state.workouts.slice(0, 5);
        if (!recent.length) { toast('Finish a workout first'); return; }
        actionSheet('Share which workout?', recent.map((w) => ({ label: `${w.name} · ${fmtDate(w.start, { weekday: 'short', month: 'short', day: 'numeric' })}`, onClick: () => postWorkout(w).then(refresh) })));
      } },
    ]);
  }

  // New posts show up while the feed is open: every 8 s only ones newer than the newest on screen,
  // and once a minute everything recent again (hearts, comments, deletions, names).
  let timer = 0, lastFull = 0;
  async function poll() {
    if (!account() || Date.now() - reactSaving < 4000) return;
    const ids = myGroups().map((g) => g.id);
    if (!ids.length) return;
    const newest = feed.reduce((a, e) => (e.created_at > a ? e.created_at : a), '');
    if (newest && Date.now() - lastFull < 60000) {
      try {
        const db = await client();
        const { data, error } = await db.from('carver_events').select('id, group_id, user_id, kind, ref, data, created_at')
          .in('group_id', ids).not('kind', 'in', HIDDEN_KINDS).gt('created_at', newest).order('created_at', { ascending: false }).limit(50);
        if (error || !data?.length) return;
        const have = new Set(feed.map((e) => e.id));
        const nameOf = (e) => groupMembers(e.group_id).find((m) => m.user_id === e.user_id)?.name;
        const add = data.filter((e) => !have.has(e.id)).map((e) => ({ ...e, who: nameOf(e) || 'Someone', me: e.user_id === account().id, reacts: [], comments: [] }));
        if (!add.length) return;
        if (add.some((e) => !nameOf(e))) lastFull = 0;
        feed = [...add, ...feed]; draw();
      } catch { /* offline */ }
      return;
    }
    lastFull = Date.now();
    try {
      const fresh = await loadFeed();
      if (Date.now() - reactSaving < 4000) return;
      const sig = (list) => list.map((e) => e.id + (e.reacts?.length || 0) + '.' + (e.comments?.length || 0)).join();
      if (sig(fresh) !== sig(feed)) { feed = fresh; draw(); }
    } catch { /* offline */ }
  }

  draw();
  if (account()) refresh();
  body.addEventListener('click', (e) => {
    const a = e.target.closest('.wc-head .av[data-uid], .feed-row > .av[data-uid], .pf-faces .av[data-uid]');
    if (!a || !a.dataset.uid || !account()) return;
    e.stopPropagation();
    openProfile(a.dataset.uid, a.dataset.name, refresh);
  }, true);
  el.append(body);
  return {
    el, refresh: draw,
    onShow() { lastFull = 0; clearInterval(timer); timer = setInterval(() => { if (document.visibilityState === 'visible') poll(); }, 8000); },
    onHide() { clearInterval(timer); },
  };
}

// ---------- Profiles: yours and anyone else's ----------

/** Someone's profile row ({ id, name, handle, bio, private, created_by }), or null if they haven't made one. */
async function fetchProfile(uid) {
  const db = await client();
  let r = await db.from('carver_groups').select('id, name, handle, bio, private, created_by').eq('personal', true).eq('created_by', uid).maybeSingle();
  if (r.error) r = await db.from('carver_groups').select('id, name, handle, bio, created_by').eq('personal', true).eq('created_by', uid).maybeSingle();   // before social8.sql
  if (r.error) throw r.error;
  return r.data;
}
/** 'me', 'following', 'requested' or 'none'. */
async function followState(p) {
  if (p.created_by === account()?.id) return 'me';
  if (myGroups().some((g) => g.id === p.id)) return 'following';
  try {
    const db = await client();
    const { data } = await db.from('carver_follow_requests').select('profile').eq('profile', p.id).eq('user_id', account().id).maybeSingle();
    return data ? 'requested' : 'none';
  } catch { return 'none'; }
}
/** Hearts and comments for some posts, the same shape the feed uses. */
async function withReplies(db, rows, nameOf) {
  const ids = rows.map((e) => e.id);
  let kudos = [], comments = [];
  if (ids.length) {
    const [r, c] = await Promise.all([
      db.from('carver_reactions').select('event_id, user_id, kind').in('event_id', ids),
      db.from('carver_comments').select('id, event_id, user_id, body, created_at').in('event_id', ids).order('created_at'),
    ]);
    kudos = r.data || []; comments = c.data || [];
  }
  return rows.map((e) => ({
    ...e, who: nameOf(e.user_id), me: e.user_id === account().id,
    reacts: kudos.filter((k) => k.event_id === e.id).map((k) => ({ u: k.user_id, k: k.kind })),
    comments: comments.filter((c) => c.event_id === e.id).map((c) => ({ ...c, who: nameOf(c.user_id), me: c.user_id === account().id })),
  }));
}

/** Open someone's profile (or yours). */
export const openProfile = (uid, name, after) => push(() => personPage(uid, name, after));
/** Kept for older callers: tapping a face opens their profile. */
export const profileSheet = (uid, name) => openProfile(uid, name);

/**
 * A profile: picture, name, @username, bio; Workouts, Followers and Following (tap to open);
 * then whatever they chose to show. Private profiles show only the top to people who don't follow them.
 */
function personPage(uid, name = '', after) {
  const el = h('div.page');
  const body = h('div.scroll-body');
  const me = uid === account()?.id;
  let p = me ? myProfile() : null, counts = null, rel = me ? 'me' : 'none', card = null, requests = [], state_ = 'loading', needsUpdate = false;
  const canSee = () => me || rel === 'following' || (p && !p.private);

  async function load() {
    try {
      if (me) { await loadGroups(); p = myProfile() || await ensureProfile(); } else p = await fetchProfile(uid);
      if (!p) { state_ = 'none'; draw(); return; }
      rel = await followState(p);
      const db = await client();
      const [c, k, rq] = await Promise.all([
        db.rpc('carver_profile_counts', { profile: p.id }),
        canSee() ? db.from('carver_profile_cards').select('card').eq('profile', p.id).maybeSingle() : null,
        me && p.private ? db.from('carver_follow_requests').select('user_id, name, created_at').eq('profile', p.id).order('created_at') : null,
      ]);
      counts = c?.data?.[0] || null; card = k?.data?.card || null; requests = rq?.data || [];
      needsUpdate = !!k?.error && /PGRST205|42P01|carver_profile_cards/.test(`${k.error.code} ${k.error.message}`);
      state_ = 'ok';
    } catch { state_ = 'error'; }
    draw();
  }
  const reload = () => { load(); after?.(); };

  function followBtn() {
    if (me) return null;
    const label = rel === 'following' ? 'Following' : rel === 'requested' ? 'Requested' : 'Follow';
    return h('button.follow-btn.big' + (rel === 'none' ? '' : '.on'), { onclick: async (ev) => {
      const btn = ev.currentTarget;
      try {
        if (rel === 'following') {
          if (!(await confirmBox(`Unfollow ${p.name}?`, p.private ? 'Their profile is private: you’d need to ask again to follow.' : 'Their posts leave your feed.', { ok: 'Unfollow', danger: true }))) return;
          btn.disabled = true; await setFollow(p, false); rel = 'none';
        } else if (rel === 'requested') {
          btn.disabled = true;
          const db = await client();
          await db.from('carver_follow_requests').delete().eq('profile', p.id).eq('user_id', account().id);
          rel = 'none';
        } else {
          btn.disabled = true;
          rel = (await setFollow(p, true)) === 'requested' ? 'requested' : 'following';
          if (rel === 'requested') toast('Request sent');
        }
      } catch { toast('Couldn’t do that. Are you online?'); }
      reload();
    } }, label);
  }

  function tab(n, label, open) {
    const ok = canSee() && open;
    return h('button.me-tab', { disabled: !ok, onclick: () => ok && push(open) }, h('b', n == null ? '–' : fmtNum(n)), h('span', label));
  }

  function draw() {
    const title = p?.handle ? '@' + p.handle : 'Profile';
    fill(body,
      navBar({ title, backLabel: 'Back', right: [me && p ? h('button.link.strong', { onclick: () => editProfile(reload) }, 'Edit') : null] }),
      state_ === 'none' ? h('div.feed-empty.card', me ? 'Your profile needs the latest server update (supabase/social6.sql).' : `${name || 'They'} haven’t made a profile yet.`)
      : state_ === 'error' && !p ? h('div.feed-empty.card', 'Couldn’t load this profile. Are you online?')
      : !p ? h('div.feed-empty.card', 'Loading…')
      : [
        h('div.me-top',
          avatar(p.name, p.created_by),
          h('div.me-name', p.name, p.private ? h('span.me-lock', { 'aria-label': 'Private profile' }, icon('lock', 15)) : null),
          p.handle ? h('div.me-handle', '@' + p.handle) : me ? h('button.link', { onclick: () => editProfile(reload) }, 'Pick a username so friends can find you') : null,
          p.bio ? h('p.me-bio', p.bio) : null,
          h('div.me-tabs',
            tab(counts?.workouts, 'Workouts', () => postedWorkouts(p)),
            tab(counts?.followers, 'Followers', () => peopleList(p, 'followers', reload)),
            tab(counts?.following, 'Following', () => peopleList(p, 'following', reload))),
          followBtn()),
        me ? h('div.me-actions',
          h('button.btn.dark', { onclick: () => editProfile(reload) }, icon('edit', 16), 'Edit profile'),
          h('button.btn.dark', { onclick: () => push(() => findPeople(reload)) }, icon('search', 16), 'Find people')) : null,
        me && requests.length ? requestsBox(requests, reload) : null,
        !canSee() ? h('div.me-private',
          icon('lock', 26), h('b', 'This profile is private'),
          h('span', rel === 'requested' ? 'You’ve asked to follow. You’ll see their workouts once they accept.' : 'Follow them to see their workouts, PRs and split.'))
        : me && needsUpdate ? h('div.feed-empty.card', 'Your PRs and split will show here once the server has its latest update (supabase/social8.sql).')
        : profileCard(card, me, () => editProfile(reload), p.name),
      ],
      h('div.bottom-space'));
  }
  draw();
  if (account()) load();
  el.append(body);
  return { el, refresh: draw };
}

/** People asking to follow your private profile. */
function requestsBox(requests, after) {
  const answer = async (r, yes) => {
    try {
      const db = await client();
      const { error } = await db.rpc('carver_answer_follow', { requester: r.user_id, accept: yes });
      if (error) throw error;
      toast(yes ? `${r.name} can see your profile now` : 'Request turned down');
    } catch { toast('Couldn’t do that. Are you online?'); }
    after?.();
  };
  return [
    h('div.section-head', h('h2.section-title', 'Follow requests', h('span.section-count', requests.length))),
    h('section.card.list-card', requests.map((r) => h('div.me-row', avatar(r.name, r.user_id),
      h('div.me-row-text', h('b', r.name), h('span', ago(r.created_at))),
      h('button.follow-btn', { onclick: () => answer(r, true) }, 'Accept'),
      h('button.icon-btn.req-x', { 'aria-label': `Turn down ${r.name}`, onclick: () => answer(r, false) }, icon('close', 18))))),
  ];
}

/** What a profile shows under the top: their PRs and split (only what they chose). */
function profileCard(card, me, edit, who = '') {
  const out = [];
  if (card?.prs?.length) out.push(prsBox(card.prs));
  if (card?.split?.days?.length) out.push(splitBox(card.split, me, who));
  if (!out.length) return me ? h('button.card.me-empty', { onclick: edit },
    h('b', 'Your profile shows nothing else yet'),
    h('span', 'Add your PRs or your split in Edit profile. People only see workouts you post.')) : null;
  return out;
}

// ---------- What your profile shows: nothing until you pick it ----------
/** Your choices: { prs: [exercise ids], rank, split, wt }. */
const cardPrefs = () => state.profile.card || {};
const setCardPrefs = (patch) => commit((st) => { st.profile.card = { ...(st.profile.card || {}), ...patch }; });
/** Your best estimated 1-rep max for an exercise (kg). */
const best1rm = (exId) => (withBody(exId)
  ? setsBest(exId, gymWorkouts().flatMap((w) => w.exercises.filter((e) => e.exId === exId).flatMap(workSetsOf)))
  : Math.max(0, ...e1rmHistory(exId).map((x) => x.y)));
/** How a 1-rep max reads: "140 kg", or "body + 20 kg" on pull-ups and dips. */
const oneRmText = (exId, kg) => (withBody(exId) ? `body + ${fmtNum(Math.max(0, Math.round(+toDisplay(kg - bodyKg()))))} ${unit()}` : `${fmtNum(Math.round(+toDisplay(kg)))} ${unit()}`);
/** Lifts you could show: weight-and-reps exercises you've logged, most logged first. */
function liftChoices() {
  const count = new Map();
  for (const w of gymWorkouts()) for (const e of w.exercises) {
    if (!(e.sets || []).some((s) => s.done && s.reps && (s.weight || withBody(e.exId))) || (exercise(e.exId).type !== 'wr' && !withBody(e.exId))) continue;
    count.set(e.exId, (count.get(e.exId) || 0) + 1);
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}
/** The card other people see, built from your choices and your logged lifts. */
function buildCard() {
  const c = cardPrefs(), out = {};
  const prs = (c.prs || []).map((id) => {
    const kg = best1rm(id);
    if (!kg) return null;
    const r = c.rank && !(c.noCurve || []).includes(id) ? liftRank(id, kg) : null;
    const body = withBody(id) ? { kg: Math.round((kg - bodyKg()) * 10) / 10, body: 1 } : { kg: Math.round(kg * 10) / 10 };
    return { n: exercise(id).name, ...body, ...(r ? { rank: { p: r.p, g: r.g, z: r.z } } : {}) };
  }).filter(Boolean);
  if (prs.length) out.prs = prs;
  if (c.split) {
    const days = splitPlans().filter((pl) => pl.exercises?.length).slice(0, 10).map((pl) => ({
      n: pl.name || 'Workout',
      ex: pl.exercises.slice(0, 15).map((pe) => {
        const sets = (pe.sets || []).filter((x) => x.type !== 'w'), reps = [...new Set(sets.map((x) => x.tReps ?? x.reps).filter(Boolean))];
        const kg = Math.max(0, ...sets.map((x) => x.tWeight ?? x.weight ?? 0));
        return { id: pe.exId, n: exercise(pe.exId).name, s: sets.length, r: reps.length === 1 ? reps[0] : null, ...(c.wt && kg ? { kg } : {}) };
      }),
    }));
    if (days.length) out.split = { days };
  }
  return out;
}

/** Show your split (your Workout tab plans) on your profile, with or without the weights. */
function splitPicker(after) {
  const c = cardPrefs();
  let on = !!c.split, wt = !!c.wt;
  const plans = splitPlans().filter((pl) => pl.exercises?.length);
  const box = h('div');
  const sw = (x) => h('span.switch' + (x ? '.on' : ''), h('i'));
  const draw = () => fill(box,
    !plans.length ? h('div.empty-small', 'Set up your split in the Workout tab first. Its days show here.') : [
      h('div.group',
        h('button.group-row', { onclick: () => { on = !on; draw(); } }, h('span.tab-pick-text', h('span', 'Show my split'), h('span.tab-pick-sub', plans.map((pl) => pl.name).join(', '))), sw(on)),
        on ? h('button.group-row', { onclick: () => { wt = !wt; draw(); } }, h('span.tab-pick-text', h('span', 'Show the weights'), h('span.tab-pick-sub', wt ? 'People see how much you lift' : 'Just the exercises, sets and reps')), sw(wt)) : null),
    ]);
  draw();
  const s = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', 'My split'), h('button.link.strong', { onclick: save }, 'Save')),
    h('p.fine', 'Your workout days from the Workout tab. Changes there show up on your profile.'),
    box));
  async function save() {
    setCardPrefs({ split: on, wt });
    s.close();
    await cardSaved();
    after?.();
  }
}

/** Copy someone's workout into your plans: their exercises, sets and reps (your own weights). */
export async function saveRoutine(name, exs) {
  if (state.plans.length >= MAX_PLANS) { toast(`You already have ${MAX_PLANS} plans. Delete one first.`); return; }
  const lib = allExercises();
  const find = (x) => (x.id && lib.find((e) => e.id === x.id)) || lib.find((e) => e.name.toLowerCase() === (x.n || '').toLowerCase());
  const found = exs.map((x) => [x, find(x)]).filter(([, e]) => e);
  if (!found.length) { toast('None of these exercises are in your library'); return; }
  const n = (await promptBox('Save to my workouts', name, { placeholder: 'Workout name' }))?.trim();
  if (!n) return;
  savePlan({
    id: uid(), name: n.slice(0, 60), created: Date.now(),
    exercises: found.map(([x, e]) => ({ exId: e.id, note: '', rest: 90,
      sets: Array.from({ length: Math.max(1, Math.min(10, x.s || 3)) }, () => ({ id: uid(), type: 'n', tReps: x.r || null, tWeight: null })) })),
  });
  const missed = exs.length - found.length;
  toast(`Saved to your workouts${missed ? ` (${missed} exercise${missed === 1 ? '' : 's'} not in your library left out)` : ''}`);
}

/** Someone's split: each day and its exercises. */
function splitBox(split, me, who) {
  return [
    h('div.section-head', h('h2.section-title', me ? 'My split' : 'Split')),
    h('section.card.me-split', split.days.map((d) => h('div.me-day',
      h('div.me-day-head', h('b.me-day-name', d.n),
        me ? null : h('button.me-day-save', { onclick: () => saveRoutine(`${who}'s ${d.n}`, d.ex) }, icon('plus', 14), 'Save')),
      d.ex.map((x) => h('div.me-day-ex', h('span', x.n),
        h('span.me-day-sets', [x.s ? (x.r ? `${x.s} × ${x.r}` : `${x.s} set${x.s === 1 ? '' : 's'}`) : null, x.kg ? `${fmtNum(Math.round(+toDisplay(x.kg)))} ${unit()}` : null].filter(Boolean).join(' · '))))))),
  ];
}
/** Send your card to the server if it changed (new PRs, new choices). */
export async function syncCard(force = false) {
  const p = myProfile();
  if (!p || !account()) return false;
  const card = buildCard(), key = p.id + JSON.stringify(card);
  if (!force && cache('carver.cardSent') === key) return true;
  const db = await client();
  const { error } = await db.from('carver_profile_cards').upsert({ profile: p.id, card, updated_at: new Date().toISOString() });
  if (error && /PGRST205|42P01|carver_profile_cards/.test(`${error.code} ${error.message}`)) throw new Error('update');
  if (!error) cache('carver.cardSent', key);
  return !error;
}
/** After picking what your profile shows: say whether it reached the server. */
async function cardSaved() {
  try { toast((await syncCard(true)) ? 'Saved' : 'Saved here. It reaches your profile next time you’re online.'); }
  catch (e) { toast(e?.message === 'update' ? 'Saved here. Your profile needs the latest server update (supabase/social8.sql) to show it.' : 'Saved here. It reaches your profile next time you’re online.'); }
}

/** Pick which lifts show on your profile, and whether to show where you rank. */
function prPicker(after) {
  const c = cardPrefs();
  const picked = new Set(c.prs || []);
  let rank = !!c.rank;
  const noCurve = new Set(c.noCurve || []);
  const lifts = liftChoices();
  const list = h('div.group');
  const extra = h('div');
  const sw = (on) => h('span.switch' + (on ? '.on' : ''), h('i'));
  const draw = () => {
    fill(list, lifts.length ? lifts.map((id) => {
      const on = picked.has(id);
      return h('button.group-row', { 'aria-pressed': String(on), onclick: () => { if (on) picked.delete(id); else if (picked.size < 8) picked.add(id); else toast('Up to 8 lifts'); draw(); } },
        h('span.tab-pick-text', h('span', exercise(id).name), h('span.tab-pick-sub', `Est. 1-rep max ${oneRmText(id, best1rm(id))}`)),
        h('span.pick-check' + (on ? '.on' : ''), on ? icon('check', 15) : null));
    }) : h('div.empty-small', 'Log a few lifts first, then pick the ones to show.'));
    const rankable = [...picked].some((id) => RANK_LIFTS[id]);
    const pr = state.profile || {};
    const need = rank && rankable && (!(pr.sex === 'm' || pr.sex === 'f') || !pr.birthYear);
    fill(extra, rankable ? [
      h('div.group', h('button.group-row', { onclick: () => { rank = !rank; draw(); } },
        h('span.tab-pick-text', h('span', 'Show where I rank'), h('span.tab-pick-sub', 'A bell curve for each big lift (squat, bench, deadlift, pull-ups and more), against lifters your sex and age')), sw(rank))),
      rank ? [h('div.sum-label', 'Curves'), h('div.sum-chips', lifts.filter((id) => picked.has(id) && RANK_LIFTS[id]).map((id) => {
        const on = !noCurve.has(id);
        return h('button.sum-chip' + (on ? '.on' : ''), { 'aria-pressed': String(on), onclick: () => { if (on) noCurve.add(id); else noCurve.delete(id); draw(); } }, on ? icon('check', 13) : null, RANK_LIFTS[id].n);
      }))] : null,
      need ? h('div.rank-ask.me-rank-ask',
        h('div.segment', ['m', 'f'].map((k) => h('button' + (pr.sex === k ? '.on' : ''), { onclick: () => { commit((st) => { st.profile.sex = k; }); draw(); } }, k === 'm' ? 'Male' : 'Female'))),
        h('input.field', { type: 'number', inputmode: 'numeric', placeholder: 'Age', value: pr.birthYear ? new Date().getFullYear() - pr.birthYear : '',
          onchange: (ev) => { const a = +ev.target.value; if (a >= 13 && a <= 100) commit((st) => { st.profile.birthYear = new Date().getFullYear() - a; }); } })) : null,
    ] : null);
  };
  draw();
  const s = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', 'PRs on my profile'), h('button.link.strong', { onclick: save }, 'Save')),
    h('p.fine', 'Your best estimated 1-rep max on each lift you pick. It updates as you get stronger.'),
    list, extra));
  async function save() {
    setCardPrefs({ prs: lifts.filter((id) => picked.has(id)), rank, noCurve: [...noCurve] });
    s.close();
    await cardSaved();
    after?.();
  }
}

/** Strength Tracking: where your best on this lift lands among lifters your sex and age. null for lifts that aren't ranked. */
export function liftCurve(exId, redraw) {
  if (!RANK_LIFTS[exId]) return null;
  const kg = best1rm(exId);
  if (!kg) return null;
  const pr = state.profile || {};
  if (!(pr.sex === 'm' || pr.sex === 'f') || !pr.birthYear) {
    const setP = (k, v) => { commit((st) => { st.profile[k] = v; }); redraw?.(); };
    return h('div.rank-ask',
      h('div.rank-ask-text', h('b', 'See where you rank'), h('span', 'On a bell curve of lifters your sex and age.')),
      h('div.rank-ask-row',
        !(pr.sex === 'm' || pr.sex === 'f') ? h('div.segment', [['m', 'Male'], ['f', 'Female']].map(([v, l]) => h('button', { onclick: () => setP('sex', v) }, l))) : null,
        !pr.birthYear ? h('input.field.rank-age', { placeholder: 'Age', inputmode: 'numeric', maxlength: 2, 'aria-label': 'Your age',
          onchange: (ev) => { const n = parseInt(ev.target.value, 10); if (n > 12 && n < 100) setP('birthYear', new Date().getFullYear() - n); } }) : null));
  }
  const r = liftRank(exId, kg);
  return r ? rankCard({ ...r, n: `${r.n} best` }) : null;
}

/** Lifts on someone's profile: each with its 1-rep max, and the bell curve if they show it. */
function prsBox(prs) {
  return [
    h('div.section-head', h('h2.section-title', 'PRs')),
    h('section.card.me-prs', prs.map((x) => x.rank
      ? rankCard({ ...x.rank, n: x.n, kg: x.kg, body: x.body })
      : h('div.me-pr', h('span.tab-pick-text', h('b', x.n), h('span.tab-pick-sub', 'Est. 1-rep max')), h('b.me-pr-kg', `${x.body ? 'body + ' : ''}${fmtNum(Math.max(0, Math.round(+toDisplay(x.kg))))} ${unit()}`)))),
  ];
}

// ---------- A day of eating as a post ----------
const MACRO_TILES = [['kcal', 'Calories', ''], ['p', 'Protein', ' g'], ['c', 'Carbs', ' g'], ['f', 'Fat', ' g']];
const r0 = (n) => Math.round(n || 0);

/** Post a day's calories and macros, and the foods if you want people to see them. */
export async function postDay(day = ymd()) {
  if (!account()) { signInSheet(); return; }
  const { MEALS, amountText } = await import('./food-util.js');
  let p;
  try { p = await ensureProfile(); } catch { p = null; }
  if (!p) { toast('Posting needs the latest server update (supabase/social6.sql).'); return; }
  let showFoods = false, when = day;
  const box = h('div');
  const note = h('textarea.sum-note', { rows: 2, maxlength: 280, placeholder: 'How did eating go?', 'aria-label': 'Caption' });
  const build = () => {
    const t = dayTotals(when), g = dayGoals(when);
    const data = { day: when, kcal: r0(t.kcal), p: r0(t.p), c: r0(t.c), f: r0(t.f), goal: { kcal: r0(g.kcal), p: r0(g.p), c: r0(g.c), f: r0(g.f) } };
    if (showFoods) data.foods = dayLog(when).slice(0, 60).map((e) => ({ m: MEALS.find((x) => x.id === e.meal)?.name || 'Snacks', n: e.name, a: e.quick ? '' : amountText(e), kcal: r0(e.n?.kcal), p: r0(e.n?.p) }));
    return data;
  };
  const sw = (on) => h('span.switch' + (on ? '.on' : ''), h('i'));
  const draw = () => {
    const d = build();
    fill(box,
      h('div.segment.day-seg', [[ymd(), 'Today'], [addDays(ymd(), -1), 'Yesterday'], ...(day < addDays(ymd(), -1) ? [[day, fmtDate(Date.parse(day + 'T12:00'), { month: 'short', day: 'numeric' })]] : [])].map(([k, label]) => h('button' + (when === k ? '.on' : ''), { onclick: () => { when = k; draw(); } }, label))),
      dayTotals(when).entries ? foodTiles(d) : h('div.empty-small', 'Nothing logged that day.'),
      h('div.group', h('button.group-row', { onclick: () => { showFoods = !showFoods; draw(); } },
        h('span.tab-pick-text', h('span', 'Show what I ate'), h('span.tab-pick-sub', showFoods ? `People can tap the post to see all ${dayLog(when).length} foods` : 'Just the totals')), sw(showFoods))));
  };
  draw();
  let busy = false;
  const s = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', 'Post your day'), h('button.link.strong', { onclick: send }, 'Post')),
    box, h('div.sum-fields', note)));
  async function send() {
    if (busy) return;
    if (!dayTotals(when).entries) { toast('Log some food that day first'); return; }
    busy = true;
    try {
      const data = build();
      if (note.value.trim()) data.note = note.value.trim();
      const db = await client();
      const { error } = await db.from('carver_events').upsert({ group_id: p.id, user_id: account().id, kind: 'food', ref: 'd:' + when, data }, { onConflict: 'group_id,user_id,ref' });
      if (error) throw error;
      s.close(); toast('Posted');
    } catch (e) { busy = false; toast(/check constraint|kind_check/i.test(e?.message || '') ? 'Food posts need the latest server update (supabase/social8.sql).' : 'Couldn’t post. Are you online?'); }
  }
}

/** Calories, protein, carbs and fat, each against the goal. */
function foodTiles(d) {
  return h('div.food-tiles', MACRO_TILES.map(([k, label, u]) => {
    const goal = d.goal?.[k];
    return h('div.food-tile' + (k === 'kcal' ? '.big' : ''),
      h('span', label), h('b', fmtNum(d[k] || 0) + u),
      goal ? h('i.food-bar', h('i', { style: `width:${Math.min(100, Math.round(((d[k] || 0) / goal) * 100))}%` })) : null,
      goal ? h('em', `of ${fmtNum(goal)}${u}`) : null);
  }));
}

/** A day-of-eating post in the feed. */
function foodCard(e, { time = 'day', actions = null } = {}) {
  const d = e.data || {};
  const dayName = d.day === ymd(Date.parse(e.created_at)) ? 'Day of eating' : `Day of eating · ${fmtDate(Date.parse(d.day + 'T12:00'), { weekday: 'short', month: 'short', day: 'numeric' })}`;
  return h('div.wo-card',
    h('div.wc-head', avatar(e.who, e.user_id),
      h('div.wc-who', h('b', e.me ? 'You' : e.who), h('span', time === 'day' ? when(e.created_at) : ago(e.created_at))),
      postMenu(e, actions)),
    h('div.wc-title', dayName),
    d.note ? h('div.wc-note', d.note) : null,
    foodTiles(d),
    d.foods?.length ? h('button.food-see', { onclick: () => foodsSheet(e) }, `See what ${e.me ? 'you' : e.who} ate`, h('span.muted', ` · ${d.foods.length} food${d.foods.length === 1 ? '' : 's'}`), icon('back', 14)) : null,
    actions ? postActions(e, actions.redraw, actions.remove) : null);
}

/** Everything in a posted day, by meal. */
function foodsSheet(e) {
  const d = e.data || {}, meals = [];
  for (const x of d.foods || []) { let m = meals.find((y) => y.n === x.m); if (!m) meals.push(m = { n: x.m, list: [] }); m.list.push(x); }
  const s = sheet(h('div.form',
    h('div.sheet-head', h('span'), h('div.sheet-title', e.me ? 'What you ate' : `What ${e.who} ate`), h('button.link.strong', { onclick: () => s.close() }, 'Done')),
    foodTiles(d),
    meals.map((m) => [
      h('label.form-label', `${m.n} · ${fmtNum(m.list.reduce((n, x) => n + (x.kcal || 0), 0))} kcal`),
      h('div.group', m.list.map((x) => h('div.group-row.food-row', h('span.tab-pick-text', h('span', x.n), x.a ? h('span.tab-pick-sub', x.a) : null),
        h('span.food-row-n', h('b', fmtNum(x.kcal || 0)), x.p ? h('span', `${x.p} g protein`) : null)))),
    ])));
}

/** Every workout someone has posted, newest first. */
function postedWorkouts(p) {
  const el = h('div.page');
  const body = h('div.scroll-body');
  let rows = null;
  const draw = () => fill(body,
    navBar({ title: 'Workouts', backLabel: 'Profile' }),
    rows == null ? h('div.feed-empty.card', 'Loading…')
    : !rows.length ? h('div.feed-empty.card', p.created_by === account()?.id ? 'Workouts you post show up here.' : 'No workouts posted yet.')
    : h('div.fd', rows.map((e) => h('section.fd-post' + (e.data?.prs?.length ? '.pr' : ''), { 'data-ev': e.id },
      eventRow(e, { time: 'day', actions: { redraw: draw, remove: e.me ? () => deletePost(e).then((ok) => { if (ok) { rows = rows.filter((x) => x !== e); draw(); } }) : null } })))),
    h('div.bottom-space'));
  (async () => {
    try {
      const db = await client();
      const { data, error } = await db.from('carver_events').select('id, group_id, user_id, kind, ref, data, created_at').eq('group_id', p.id).eq('kind', 'workout').order('created_at', { ascending: false }).limit(100);
      if (error) throw error;
      rows = await withReplies(db, data || [], (u) => (u === p.created_by ? p.name : groupMembers(p.id).find((m) => m.user_id === u)?.name || 'Someone'));
    } catch { rows = rows || []; toast('Couldn’t load workouts. Are you online?'); }
    draw();
  })();
  draw();
  el.append(body);
  return { el };
}

/** Followers or following, for any profile you can see. */
function peopleList(p, which, after) {
  const el = h('div.page');
  const body = h('div.scroll-body');
  let rows = null;
  const mine = p.created_by === account()?.id;
  const draw = () => fill(body,
    navBar({ title: which === 'followers' ? 'Followers' : 'Following', backLabel: 'Profile' }),
    rows == null ? h('div.feed-empty.card', 'Loading…')
    : !rows.length ? h('div.feed-empty.card', which === 'followers' ? 'No followers yet.' : 'Not following anyone yet.')
    : h('section.card.list-card', rows.map((r) => h('div.me-row.tap', { onclick: () => openProfile(r.user_id, r.name, after) },
      avatar(r.name, r.user_id),
      h('div.me-row-text', h('b', r.name), r.handle ? h('span', '@' + r.handle) : null),
      mine && which === 'followers' ? h('button.follow-btn.on', { onclick: async (ev) => {
        ev.stopPropagation();
        if (!(await confirmBox(`Remove ${r.name}?`, 'They stop seeing your posts. They aren’t told.', { ok: 'Remove', danger: true }))) return;
        try { const db = await client(); const { error } = await db.rpc('carver_remove_follower', { follower: r.user_id }); if (error) throw error; rows = rows.filter((x) => x !== r); draw(); after?.(); }
        catch { toast('Couldn’t do that. Are you online?'); }
      } }, 'Remove')
      : r.profile_id && r.user_id !== account()?.id ? followButton({ id: r.profile_id, name: r.name, private: r.private }, () => { draw(); after?.(); }) : null))),
    h('div.bottom-space'));
  (async () => {
    try {
      const db = await client();
      const { data, error } = await db.rpc('carver_profile_people', { profile: p.id, list: which });
      if (error) throw error;
      rows = data || [];
    } catch {
      // Before social8.sql: your own lists from what's already loaded
      rows = !mine ? [] : which === 'following' ? following().map((g) => ({ user_id: g.createdBy, name: g.name, handle: g.handle, profile_id: g.id }))
        : groupMembers(p.id).filter((m) => m.user_id !== account()?.id).map((m) => ({ user_id: m.user_id, name: m.name }));
    }
    draw();
  })();
  draw();
  el.append(body);
  return { el };
}

/** Change your name, username and bio. */
function editProfile(after) {
  const p = myProfile();
  if (!p) return;
  const name = h('input', { value: p.name, maxlength: 30, placeholder: 'Name', 'aria-label': 'Name' });
  const handle = h('input', { value: p.handle || '', maxlength: 20, placeholder: 'username', autocapitalize: 'none', autocorrect: 'off', spellcheck: false, 'aria-label': 'Username',
    oninput: (ev) => { ev.target.value = ev.target.value.toLowerCase().replace(/[^a-z0-9_.]/g, ''); } });
  const bio = h('textarea', { maxlength: 160, rows: 3, placeholder: 'A line about you: what you train for, your gym…', 'aria-label': 'Bio' }, p.bio || '');
  const shows = h('div.group');
  let priv = !!p.private;
  const privBox = h('div.group');
  const drawPriv = () => fill(privBox, h('button.group-row', { onclick: () => { priv = !priv; drawPriv(); } },
    h('span.tab-pick-text', h('span', 'Private profile'), h('span.tab-pick-sub', priv ? 'You approve who follows you. Only followers see your posts, PRs and split.' : 'Anyone can follow you and see what you post.')),
    h('span.switch' + (priv ? '.on' : ''), h('i'))));
  drawPriv();
  const s = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', 'Edit profile'), h('button.link.strong', { onclick: save }, 'Save')),
    h('div.sum-fields.me-fields', name, h('label.me-at', h('span', '@'), handle), bio),
    privBox,
    h('label.form-label', 'On your profile'),
    shows,
    h('p.fine', 'People find you by your name or username. They only see workouts you post, and only what you add here.')));
  function drawShows() {
    const c = cardPrefs();
    const names = (c.prs || []).map((id) => exercise(id).name);
    fill(shows,
      h('button.group-row', { onclick: () => prPicker(() => { drawShows(); after?.(); }) },
        h('span.tab-pick-text', h('span', 'PRs'), h('span.tab-pick-sub', names.length ? names.join(', ') : 'Off')), h('span.row-val', '›')),
      h('button.group-row', { onclick: () => splitPicker(() => { drawShows(); after?.(); }) },
        h('span.tab-pick-text', h('span', 'My split'), h('span.tab-pick-sub', c.split ? (c.wt ? 'On, with weights' : 'On, no weights') : 'Off')), h('span.row-val', '›')));
  }
  drawShows();
  async function save() {
    const n = name.value.trim(), u = handle.value.trim() || null, b = bio.value.trim() || null;
    if (!n) { toast('Add your name'); return; }
    if (u && !/^[a-z0-9_.]{3,20}$/.test(u)) { toast('Usernames are 3 to 20 letters, numbers, dots or underscores'); return; }
    try {
      const db = await client();
      let { error } = await db.from('carver_groups').update({ name: n, handle: u, bio: b, private: priv }).eq('id', p.id);
      if (error && /private/i.test(error.message || '') && !priv) ({ error } = await db.from('carver_groups').update({ name: n, handle: u, bio: b }).eq('id', p.id));   // before social8.sql
      if (error && /private/i.test(error.message || '')) { toast('Private profiles need the latest server update (supabase/social8.sql).'); return; }
      if (error) throw error;
      if (p.private && !priv) {   // going public: let in everyone who asked
        const { data: asked } = await db.from('carver_follow_requests').select('user_id').eq('profile', p.id);
        await Promise.all((asked || []).map((r) => db.rpc('carver_answer_follow', { requester: r.user_id, accept: true })));
      }
      await db.from('carver_members').update({ name: n }).eq('user_id', account().id);   // your name on everything you've posted
      commit((st) => { st.profile.name = n; });
      await loadGroups();
      s.close(); toast('Saved'); after?.();
    } catch (e) { toast(/duplicate|23505|unique/i.test(`${e?.code} ${e?.message}`) ? 'That username is taken' : 'Couldn’t save. Are you online?'); }
  }
}

/** Search people by name or username and follow them. */
function findPeople(after) {
  const el = h('div.page');
  const body = h('div.scroll-body');
  const list = h('div');
  const input = h('input.field.find-in', { type: 'search', placeholder: 'Name or username', autocapitalize: 'none', autocorrect: 'off', enterkeyhint: 'search', 'aria-label': 'Search people' });
  let t = 0, last = [];
  const drawList = () => fill(list, last.length
    ? h('section.card.list-card', last.map((p) => h('div.me-row.tap', { onclick: () => openProfile(p.created_by, p.name, after) }, avatar(p.name, p.created_by), h('div.me-row-text', h('b', p.name), p.handle ? h('span', '@' + p.handle) : null),
      followButton(p, () => { drawList(); after?.(); }))))
    : h('div.empty-small', input.value.trim().length < 2 ? 'Search by name or username.' : 'Nobody found. Check the spelling, or ask them for their username.'));
  async function search() {
    const q = input.value.trim().replace(/^@/, '').replace(/[%,()*\\]/g, '');
    if (q.length < 2) { last = []; drawList(); return; }
    try {
      const db = await client();
      const { data, error } = await db.from('carver_groups').select('id, name, handle, bio, created_by').eq('personal', true)
        .or(`handle.ilike.%${q}%,name.ilike.%${q}%`).neq('created_by', account().id).limit(25);
      if (error) throw error;
      if (input.value.trim().replace(/^@/, '').replace(/[%,()*\\]/g, '') === q) { last = data || []; drawList(); }
    } catch { fill(list, h('div.empty-small', 'Couldn’t search. Are you online?')); }
  }
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(search, 300); });
  fill(body, navBar({ title: 'Find people', backLabel: 'Back' }), input, list, h('div.bottom-space'));
  drawList();
  setTimeout(() => input.focus(), 350);
  el.append(body);
  return { el };
}

/** Write a short post, with a photo if you like. */
function writePost(g, after) {
  const ta = h('textarea.field.post-in', { rows: 4, maxlength: 280, placeholder: 'Leg day was rough. Who’s training tomorrow?' });
  const count = h('span.fine', '0 / 280');
  ta.addEventListener('input', () => { count.textContent = `${ta.value.length} / 280`; });
  let photo = null, url = null;
  const box = h('div');
  const picker = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async (ev) => {
    const f = ev.target.files?.[0];
    if (!f) return;
    const { resize } = await import('./photos.js');
    photo = await resize(f, 1400);
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(photo);
    draw();
  } });
  const draw = () => fill(box, photo
    ? h('div.post-pic', h('img', { src: url, alt: 'Photo to post' }),
      h('button.post-pic-x', { 'aria-label': 'Remove photo', onclick: () => { photo = null; URL.revokeObjectURL(url); url = null; draw(); } }, icon('close', 16)))
    : h('button.sum-photo-btn', { onclick: () => picker.click() }, icon('camera', 18), 'Add a photo'), picker);
  draw();
  const s = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', 'New post'), h('button.link.strong', { onclick: send }, 'Post')),
    ta, count, box));
  setTimeout(() => ta.focus(), 300);
  let busy = false;
  async function send() {
    const text = ta.value.trim();
    if ((!text && !photo) || busy) return;
    busy = true;
    try {
      const db = await client();
      const ts = Date.now(), data = { text };
      if (photo) {
        const path = `groups/${g.id}/${account().id}-n${ts}.jpg`;
        const up = await db.storage.from('carver-photos').upload(path, photo, { upsert: true, contentType: 'image/jpeg' });
        if (up.error) throw up.error;
        data.photo = path;
      }
      const { error } = await db.from('carver_events').insert({ group_id: g.id, kind: 'note', ref: 'n:' + ts, data });
      if (error) throw error;
      s.close(); toast('Posted'); after?.();
    } catch (e) { busy = false; toast(/check constraint/i.test(e?.message || '') ? 'Posts need the latest server update (supabase/social3.sql).' : 'Couldn’t post. Are you online?'); }
  }
}

/** Everything a group has posted lately, by day. */
function activityScreen(g, days, row) {
  const el = h('div.page');
  el.append(h('div.scroll-body',
    navBar({ title: 'Activity', backLabel: g.name }),
    days.map((d) => h('div.feed-day', h('div.feed-day-head', d.label), h('section.card.list-card.feed-list', d.items.map(row)))),
    h('div.bottom-space')));
  return { el };
}

/** Invite code, what I share, notifications, leaving. */
function groupSettings(g, after, more = null, wins = null) {
  const s = sheet(h('div.form',
    h('div.sheet-head', h('span'), h('div.sheet-title', g.name), h('button.link.strong', { onclick: () => s.close() }, 'Done')),
    h('div.group',
      wins ? h('button.group-row', { onclick: () => { s.close(); wins(); } }, h('span', 'Wins and challenges'), h('span.row-val', '›')) : null,
      h('div.group-row', h('span', 'Invite code'), h('b.gold-text.code-big', g.code)),
      h('button.group-row', { onclick: () => invite(g) }, h('span', 'Send an invite'), h('span.row-val', '›')),
      h('button.group-row', { onclick: () => { s.close(); sharesSheet(g, after); } }, h('span', 'What I share'), h('span.row-val', '›')),
      more ? h('button.group-row', { onclick: () => { s.close(); more(); } }, h('span', 'Make or join another group'), h('span.row-val', '›')) : null),
    h('label.form-label', 'Notifications'),
    h('section.card.push-card', pushRow()),
    h('button.link.red-text.leave', { onclick: () => { s.close(); leaveGroup(g).then((ok) => ok && after()); } }, 'Leave group'),
  ));
}

async function invite(g) {
  const text = `Join my group “${g.name}” on Carver. Open ${location.origin}, sign in, then Home → Groups → + → Join with code: ${g.code}`;
  if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text); toast('Invite copied'); } catch { toast(`Invite code: ${g.code}`); }
}

function sharesSheet(g, after) {
  const shares = { ...g.shares };
  const nameIn = h('input.field.goal-input.wide', { value: g.myName, maxlength: 30, 'aria-label': 'Your name in this group' });
  const save = async () => {
    const name = nameIn.value.trim() || g.myName;
    try { await updateMe(g.id, { shares, name }); s.close(); toast('Saved'); after?.(); publish(); }
    catch { toast('Couldn’t save. Check your connection.'); }
  };
  const s = sheet(h('div.form',
    h('div.sheet-head', h('button.link', { onclick: () => s.close() }, 'Cancel'), h('div.sheet-title', 'What I share'), h('button.link.strong', { onclick: save }, 'Save')),
    h('p.fine', `What ${g.name} sees. Turning one off doesn’t remove past posts.`),
    h('div.group', SHARES.map((x) => h('label.goal-row.share-row',
      h('span', x.label, x.sub ? h('span.share-sub', x.sub) : null),
      h('input.toggle', { type: 'checkbox', checked: x.def === false ? shares[x.k] === true : shares[x.k] !== false, onchange: (e) => { shares[x.k] = e.target.checked; } })))),
    h('label.form-label', 'Your name in this group'),
    h('div.group', h('label.goal-row', h('span', 'Name'), h('span.goal-field', nameIn))),
  ));
}
