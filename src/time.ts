// Time helpers. All schedule logic runs in Swiss local time (Europe/Zurich),
// independent of the phone's or simulator's time zone.

export const TZ = 'Europe/Zurich';

/** Parse an API time like "2026-12-07T06:09:00+0100" (offset without colon). */
export function parseApiTime(s: string | null | undefined): number | null {
  if (!s) return null;
  const fixed = s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const t = Date.parse(fixed);
  return Number.isFinite(t) ? t : null;
}

const hmFmt = new Intl.DateTimeFormat('de-CH', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
const partsFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  year: 'numeric', month: '2-digit', day: '2-digit',
});
const DOW: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 0 };

/** "06:09" in Swiss time. */
export function hhmm(ms: number): string {
  return hmFmt.format(new Date(ms));
}

/** Swiss local weekday (0 = Sunday), minutes since midnight and ISO date. */
export function zurich(ms: number): { dow: number; minutes: number; date: string } {
  const p: Record<string, string> = {};
  for (const x of partsFmt.formatToParts(new Date(ms))) p[x.type] = x.value;
  const hour = Number(p.hour) % 24;
  return {
    dow: DOW[p.weekday] ?? 0,
    minutes: hour * 60 + Number(p.minute),
    date: `${p.year}-${p.month}-${p.day}`,
  };
}

/** "07:30" -> 450. Returns null for invalid input. */
export function parseHm(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min > 0)) return null;
  return h * 60 + min;
}

/** Whole minutes from now until t, rounded down (0 = less than a minute left). */
export function minutesUntil(t: number, now: number): number {
  return Math.floor((t - now) / 60000);
}

// App clock. Normally real time; the demo mode (?demo=ride) shifts it so the
// on-board view can be shown in the simulator without sitting on a train.
let offsetMs = 0;
export const now = () => Date.now() + offsetMs;
export function setClockOffset(ms: number) { offsetMs = ms; }
