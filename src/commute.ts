// Commute routines: which trip matters right now, when to leave, and what changed.

import { Connection } from './transit';
import { hhmm, minutesUntil, parseHm, zurich } from './time';
import { Strings } from './i18n';

export interface Routine {
  id: string;
  label: string;       // "Zur Arbeit"
  from: string;        // station name as known to the API
  to: string;
  days: number[];      // 0 = Sunday ... 6 = Saturday
  start: string;       // "05:00" (Swiss time, inclusive)
  end: string;         // "11:00" (exclusive). end <= start wraps past midnight.
  walkMin: number;     // walk from door to platform
  items: string[];     // "bring" checklist shown shortly before leaving
}

export const WEEKDAYS = [1, 2, 3, 4, 5];

export function makeDefaultRoutines(home: string, work: string, homeWalk: number, workWalk: number, s: Strings): Routine[] {
  if (!home || !work) return [];
  return [
    { id: 'to-work', label: s.defaultWork, from: home, to: work, days: WEEKDAYS, start: '04:00', end: '11:00', walkMin: homeWalk, items: [] },
    { id: 'to-home', label: s.defaultHome, from: work, to: home, days: WEEKDAYS, start: '11:00', end: '23:59', walkMin: workWalk, items: [] },
  ];
}

function inWindow(r: Routine, minutes: number): boolean {
  const a = parseHm(r.start) ?? 0;
  const b = parseHm(r.end) ?? 1440;
  return a < b ? minutes >= a && minutes < b : minutes >= a || minutes < b;
}

/** Distance (minutes) from `minutes` to the routine's window, by time of day only. */
function windowDistance(r: Routine, minutes: number): number {
  if (inWindow(r, minutes)) return 0;
  const a = parseHm(r.start) ?? 0;
  const b = parseHm(r.end) ?? 1440;
  const d = (x: number) => Math.min(Math.abs(x - minutes), 1440 - Math.abs(x - minutes));
  return Math.min(d(a), d(b));
}

/**
 * The routine for this moment. Scheduled ones win; if nothing is scheduled
 * (weekend, night) the routine closest by time of day is offered, marked inactive.
 */
export function activeRoutine(routines: Routine[], now: number): { routine: Routine; scheduled: boolean } | null {
  const valid = routines.filter((r) => r.from && r.to);
  if (!valid.length) return null;
  const z = zurich(now);
  const hit = valid.find((r) => r.days.includes(z.dow) && inWindow(r, z.minutes));
  if (hit) return { routine: hit, scheduled: true };
  const best = [...valid].sort((x, y) => windowDistance(x, z.minutes) - windowDistance(y, z.minutes))[0];
  return { routine: best, scheduled: false };
}

export function leaveAt(c: Connection, walkMin: number): number {
  return c.depReal - walkMin * 60000;
}

/** Connections you can still catch (1 minute of grace), cancelled ones dropped. */
export function catchable(conns: Connection[], walkMin: number, now: number): Connection[] {
  return conns.filter((c) => !c.cancelled && leaveAt(c, walkMin) >= now - 60000);
}

export function leaveLabel(c: Connection, walkMin: number, now: number, s: Strings): string {
  const t = leaveAt(c, walkMin);
  const m = minutesUntil(t, now);
  if (m <= 0) return s.leaveNow;
  if (m >= 60) return s.leaveAt(hhmm(t));
  return s.leaveIn(m);
}

/** Key that identifies the same train across refreshes. */
export const connKey = (c: Connection) => `${c.dep}|${c.products.join(',')}`;

/** Compare the train you were going to take with fresh data. Returns an alert or null. */
export function diffAlert(prev: Connection | null, fresh: Connection[], s: Strings): string | null {
  if (!prev) return null;
  const same = fresh.find((c) => connKey(c) === connKey(prev));
  if (!same) return null;
  if (same.cancelled && !prev.cancelled) return s.alertCancel;
  if (same.platformChanged && same.platform !== prev.platform) return s.alertPlatform(same.platform);
  if (same.delayMin - prev.delayMin >= 2) return s.alertDelay(same.delayMin);
  return null;
}

/** Line of the first vehicle you board ("S19", "Bus 3"). */
export const firstLine = (c: Connection) => c.legs.find((l) => !l.walk)?.line ?? c.products[0] ?? '';
const isRoad = (line: string) => /^(Bus|Tram)\b/.test(line);

/** One-line summary: "06:26  S19  Gleis 4  +2" */
export function connLine(c: Connection, s: Strings): string {
  const line = firstLine(c);
  const parts = [hhmm(c.dep), line];
  const pf = isRoad(line) ? s.stop : s.platform;
  if (c.platform) parts.push(c.platformChanged ? s.platformNew(c.platform) : `${pf} ${c.platform}`);
  if (c.cancelled) parts.push(s.cancelled);
  else if (c.delayMin > 0) parts.push(s.delay(c.delayMin));
  return parts.join('  ');
}

export interface CardInput {
  routine: Routine;
  scheduled: boolean;
  conns: Connection[];     // catchable, sorted
  index: number;           // which connection is focused (swipe)
  now: number;
  offlineSince: number | null;
  alert: string | null;
}

/** The main heads-up card. Returns title + body (max ~7 lines for the 576x248 area). */
export function card(inp: CardInput, s: Strings): { title: string; body: string } {
  const r = inp.routine;
  const title = `${r.label}  ${r.from} > ${r.to}${inp.scheduled ? '' : `  (${s.outside})`}`;
  const c = inp.conns[inp.index];
  if (!c) {
    return { title, body: `${inp.offlineSince ? s.noNet : s.noConn}\n\n${s.hints}` };
  }
  const lines: string[] = [];
  if (inp.alert) lines.push(`! ${inp.alert}`);
  const pos = inp.conns.length > 1 ? `   ${inp.index + 1}/${inp.conns.length}` : '';
  lines.push(`${leaveLabel(c, r.walkMin, inp.now, s)}   (${s.walk(r.walkMin)})${pos}`);
  lines.push(connLine(c, s));
  const tr = c.transfers === 0 ? s.direct : s.transfers(c.transfers);
  lines.push(`${s.arrival} ${hhmm(c.arrReal)}  -  ${c.durationMin} ${s.min}  -  ${tr}`);
  if (c.cap2) lines.push(`${s.cap} ${s.cls2}: ${s.capLevels[c.cap2] ?? '?'}${c.cap1 ? `   ${s.cls1}: ${s.capLevels[c.cap1] ?? '?'}` : ''}`);
  // Same train with a different change further on is not a real alternative: skip it.
  const seen = new Set([`${c.dep}|${firstLine(c)}`]);
  const later = inp.conns.slice(inp.index + 1).filter((n) => {
    const k = `${n.dep}|${firstLine(n)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const next = later.slice(0, 2).map((n) => `${hhmm(n.dep)} ${firstLine(n)}${n.delayMin ? ` +${n.delayMin}` : ''}`);
  if (next.length) lines.push(`${s.then}: ${next.join('  -  ')}`);
  const leaveMin = minutesUntil(leaveAt(c, r.walkMin), inp.now);
  if (r.items.length && leaveMin <= 10 && inp.index === 0) lines.push(`${s.bring}: ${r.items.join(', ')}`);
  if (inp.offlineSince) lines.push(s.offline(hhmm(inp.offlineSince)));
  return { title, body: lines.slice(0, 7).join('\n') };
}

/** Detail view of one connection with every leg. */
export function details(c: Connection, s: Strings): string {
  const out: string[] = [];
  for (const l of c.legs) {
    if (l.walk) {
      out.push(`   ${s.walkLeg(Math.max(1, Math.round((l.arr - l.dep) / 60000)))}`);
      continue;
    }
    const delay = l.depReal - l.dep >= 60000 ? ` +${Math.round((l.depReal - l.dep) / 60000)}` : '';
    const pf = l.platform ? `  ${s.platform} ${l.platform}${l.platformChanged ? '!' : ''}` : '';
    out.push(`${hhmm(l.dep)}${delay}  ${l.from}${pf}`);
    out.push(`   ${l.line} ${s.to} ${l.direction}`);
    out.push(`${hhmm(l.arrReal)}  ${l.to}${l.arrPlatform ? `  ${s.platform} ${l.arrPlatform}` : ''}`);
  }
  return out.join('\n');
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * You're standing at `station` (from the phone's location): pick the routine that starts there.
 * Today's scheduled routine wins; otherwise any routine leaving from that station.
 */
export function routineForStation(routines: Routine[], station: string, now: number): Routine | null {
  const n = norm(station);
  if (!n) return null;
  const here = routines.filter((r) => r.from && norm(r.from) === n);
  if (!here.length) return null;
  const z = zurich(now);
  return here.find((r) => r.days.includes(z.dow) && inWindow(r, z.minutes))
    ?? here.find((r) => r.days.includes(z.dow))
    ?? here[0];
}
