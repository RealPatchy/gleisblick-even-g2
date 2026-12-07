// En-route mode: once you're on the train, show where to get off, where to change,
// how much time the change leaves you, and an alternative when a connection gets tight.

import { Connection, Leg } from './transit';
import { hhmm, minutesUntil } from './time';
import { Strings } from './i18n';

/** Minimum time (minutes) we consider a safe change between two vehicles. */
export const SAFE_CHANGE_MIN = 2;

export type RidePhase = 'before' | 'riding' | 'changing' | 'arrived';

export interface RideState {
  phase: RidePhase;
  /** Index into conn.legs of the leg you're on (riding) or about to board (changing/before). */
  leg: number;
  /** Next leg with a vehicle after the current one (the connection you must catch). */
  next: number | null;
  /** Minutes between arriving and the next vehicle leaving, walking legs subtracted. */
  slackMin: number | null;
}

const rides = (c: Connection) => c.legs.map((l, i) => ({ l, i })).filter((x) => !x.l.walk);

function walkBetween(c: Connection, a: number, b: number): number {
  let m = 0;
  for (let i = a + 1; i < b; i++) if (c.legs[i].walk) m += Math.max(1, Math.round((c.legs[i].arr - c.legs[i].dep) / 60000));
  return m;
}

/** Change time after ride leg `i` to the next ride leg, live delays included. */
export function slackAfter(c: Connection, i: number): { next: number; slackMin: number } | null {
  const rs = rides(c);
  const k = rs.findIndex((x) => x.i === i);
  const nxt = rs[k + 1];
  if (!nxt) return null;
  const slack = (nxt.l.depReal - c.legs[i].arrReal) / 60000 - walkBetween(c, i, nxt.i);
  return { next: nxt.i, slackMin: Math.floor(slack) };
}

export function rideState(c: Connection, now: number): RideState {
  const rs = rides(c);
  if (!rs.length) return { phase: 'arrived', leg: 0, next: null, slackMin: null };
  if (now < rs[0].l.depReal) return { phase: 'before', leg: rs[0].i, next: null, slackMin: null };
  for (let k = 0; k < rs.length; k++) {
    const { l, i } = rs[k];
    if (now < l.depReal) {
      // Between the previous vehicle's arrival and this one's departure: changing.
      const prev = rs[k - 1];
      const sl = prev ? slackAfter(c, prev.i) : null;
      return { phase: 'changing', leg: i, next: i, slackMin: sl ? sl.slackMin : null };
    }
    if (now < l.arrReal) {
      const sl = slackAfter(c, i);
      return { phase: 'riding', leg: i, next: sl?.next ?? null, slackMin: sl?.slackMin ?? null };
    }
  }
  return { phase: 'arrived', leg: rs[rs.length - 1].i, next: null, slackMin: null };
}

const pfLabel = (l: Leg, s: Strings) => (/^(Bus|Tram)\b/.test(l.line) ? s.stop : s.platform);
const delayTag = (planned: number, real: number) => {
  const d = Math.round((real - planned) / 60000);
  return d > 0 ? ` (+${d})` : '';
};
const inMin = (t: number, now: number, s: Strings) => {
  const m = minutesUntil(t, now);
  return m <= 0 ? s.now : s.in(m);
};

/** Title + body for the en-route card. `alt` is a fallback connection if the change is tight. */
export function rideView(c: Connection, now: number, s: Strings, alt: Connection | null = null): { title: string; body: string } {
  const st = rideState(c, now);
  const title = `${s.rideTitle}  ${c.from} > ${c.to}`;
  const lines: string[] = [];
  const leg = c.legs[st.leg];

  if (st.phase === 'arrived') {
    lines.push(s.arrived(c.to));
    lines.push(`${s.arrival} ${hhmm(c.arrReal)}${delayTag(c.arr, c.arrReal)}`);
    return { title, body: lines.join('\n') };
  }

  if (st.phase === 'before') {
    lines.push(`${leg.line} ${s.to} ${leg.direction}`);
    lines.push(`${s.departs} ${hhmm(leg.depReal)}${delayTag(leg.dep, leg.depReal)}  ${inMin(leg.depReal, now, s)}  ${leg.platform ? `${pfLabel(leg, s)} ${leg.platform}` : ''}`.trim());
  } else if (st.phase === 'riding') {
    const last = st.next === null;
    lines.push(`${leg.line} ${s.to} ${leg.direction}`);
    lines.push(`${last ? s.destination : s.getOff}: ${leg.to}  ${hhmm(leg.arrReal)}  ${inMin(leg.arrReal, now, s)}`);
    if (leg.arrPlatform) lines.push(`${s.arrivesOn} ${pfLabel(leg, s)} ${leg.arrPlatform}`);
  } else {
    lines.push(`${s.changeNow} ${c.legs[st.leg].from}`);
  }

  if (st.next !== null && st.phase !== 'before') {
    const n = c.legs[st.next];
    const pf = n.platform ? `  ${pfLabel(n, s)} ${n.platform}${n.platformChanged ? '!' : ''}` : '';
    lines.push(`${s.change}: ${n.line}${pf}  ${s.at} ${hhmm(n.depReal)}${delayTag(n.dep, n.depReal)}`);
    if (st.slackMin !== null) {
      if (st.slackMin < 0) lines.push(`! ${s.connLost}`);
      else if (st.slackMin < SAFE_CHANGE_MIN) lines.push(`! ${s.tight(st.slackMin)}`);
      else lines.push(s.changeTime(st.slackMin));
    }
    if (alt && (st.slackMin ?? 99) < SAFE_CHANGE_MIN) {
      lines.push(`${s.alternative}: ${hhmm(alt.dep)} ${alt.legs.find((l) => !l.walk)?.line ?? ''}${alt.platform ? ` ${s.platform} ${alt.platform}` : ''}  ${s.arrival} ${hhmm(alt.arrReal)}`);
    }
  }
  if (st.phase !== 'riding' || st.next !== null) {
    lines.push(`${s.destination}: ${c.to}  ${hhmm(c.arrReal)}${delayTag(c.arr, c.arrReal)}`);
  }
  return { title, body: lines.slice(0, 7).join('\n') };
}

/** Where to look for an alternative if the change is tight: from the change station onwards. */
export function altQuery(c: Connection, now: number): { from: string; time: number } | null {
  const st = rideState(c, now);
  if (st.next === null || st.slackMin === null || st.slackMin >= SAFE_CHANGE_MIN) return null;
  const from = c.legs[st.next].from;
  const arr = st.phase === 'riding' ? c.legs[st.leg].arrReal : now;
  return { from, time: arr + SAFE_CHANGE_MIN * 60000 };
}
