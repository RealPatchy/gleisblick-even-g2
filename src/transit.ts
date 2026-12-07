// Swiss public transport data via transport.opendata.ch (free, no key).
// Timetable data: opentransportdata.swiss. Fair use: we cache every query
// and never poll faster than CACHE_MS.

import { parseApiTime } from './time';

export const API = 'https://transport.opendata.ch/v1';
export const CACHE_MS = 25_000;

export interface Station { id: string; name: string; lat?: number; lon?: number; distance?: number; icon?: string }

export interface Leg {
  line: string;          // "IR 36", "S12", "Bus 1", "Walk"
  walk: boolean;
  from: string;
  to: string;
  dep: number;           // planned departure (ms)
  depReal: number;       // expected departure incl. delay (ms)
  arr: number;
  arrReal: number;
  platform: string;      // expected platform ("" if none)
  platformChanged: boolean;
  arrPlatform: string;
  direction: string;     // final destination of the vehicle
}

export interface Connection {
  from: string;
  to: string;
  dep: number;
  depReal: number;
  delayMin: number;
  arr: number;
  arrReal: number;
  platform: string;
  platformChanged: boolean;
  durationMin: number;
  transfers: number;
  products: string[];
  cap1: number | null;   // 1 low, 2 medium, 3 high
  cap2: number | null;
  legs: Leg[];
  cancelled: boolean;
}

export interface Departure {
  line: string;
  to: string;
  dep: number;
  depReal: number;
  delayMin: number;
  platform: string;
  platformChanged: boolean;
  cap2: number | null;
}

// ---------------------------------------------------------------------------
// Normalisation (pure, tested against real API fixtures)
// ---------------------------------------------------------------------------

const cleanPlatform = (p: unknown) => (typeof p === 'string' ? p.replace(/!$/, '').trim() : '');

function stopTimes(stop: any, kind: 'departure' | 'arrival') {
  const planned = parseApiTime(stop?.[kind]) ?? (stop?.[`${kind}Timestamp`] ? stop[`${kind}Timestamp`] * 1000 : 0);
  const prog = parseApiTime(stop?.prognosis?.[kind]);
  let real = prog ?? planned;
  if (prog === null && typeof stop?.delay === 'number' && stop.delay > 0) real = planned + stop.delay * 60000;
  const planPf = cleanPlatform(stop?.platform);
  const progPf = cleanPlatform(stop?.prognosis?.platform);
  return {
    planned,
    real,
    platform: progPf || planPf,
    platformChanged: !!progPf && !!planPf && progPf !== planPf,
  };
}

/** "IR 36", "S12", "Bus 1", "IC" — short label for a journey. */
export function lineName(j: any): string {
  if (!j) return '';
  const cat = String(j.category ?? '').trim();
  const num = String(j.number ?? '').trim();
  // Long-distance trains carry their train number (e.g. IC 001408): show category only.
  if (/^\d{4,}$/.test(num)) return cat;
  if (/^(B|BUS|NFB|KB)$/i.test(cat)) return `Bus ${num}`.trim();
  if (/^(T|TRAM|NFT)$/i.test(cat)) return `Tram ${num}`.trim();
  if (/^(S|SN|R|RE|IR|IC|ICE|EC|EN|TGV|RJX|PE)$/i.test(cat) && num && num.length <= 3) {
    return cat.length === 1 ? `${cat}${num}` : `${cat} ${num}`;
  }
  return [cat, num].filter(Boolean).join(' ');
}

const parseDuration = (d: string | null | undefined) => {
  const m = /(\d+)d(\d+):(\d+):(\d+)/.exec(d ?? '');
  return m ? Number(m[1]) * 1440 + Number(m[2]) * 60 + Number(m[3]) : 0;
};

export function normalizeConnection(c: any): Connection {
  const legs: Leg[] = (c.sections ?? []).map((s: any) => {
    const d = stopTimes(s.departure, 'departure');
    const a = stopTimes(s.arrival, 'arrival');
    const walk = !!s.walk && !s.journey;
    return {
      line: walk ? 'Walk' : lineName(s.journey),
      walk,
      from: s.departure?.station?.name ?? '',
      to: s.arrival?.station?.name ?? '',
      dep: d.planned, depReal: d.real,
      arr: a.planned, arrReal: a.real,
      platform: d.platform, platformChanged: d.platformChanged,
      arrPlatform: a.platform,
      direction: s.journey?.to ?? '',
    };
  });
  const d = stopTimes(c.from, 'departure');
  const a = stopTimes(c.to, 'arrival');
  const firstRide = legs.find((l) => !l.walk);
  return {
    from: c.from?.station?.name ?? '',
    to: c.to?.station?.name ?? '',
    dep: d.planned,
    depReal: d.real,
    delayMin: Math.max(0, Math.round((d.real - d.planned) / 60000)),
    arr: a.planned,
    arrReal: a.real,
    platform: d.platform || firstRide?.platform || '',
    platformChanged: d.platformChanged || !!firstRide?.platformChanged,
    durationMin: parseDuration(c.duration) || Math.round((a.real - d.real) / 60000),
    transfers: Number(c.transfers ?? 0),
    products: (c.products ?? []).map((p: string) => p.replace(/^(IC|EC|ICE)\s*0*\d{4,}$/, '$1')),
    cap1: c.capacity1st ?? null,
    cap2: c.capacity2nd ?? null,
    legs,
    cancelled: !!(c.sections ?? []).some((s: any) => s.journey?.cancelled || s.departure?.prognosis?.cancelled),
  };
}

export function normalizeDeparture(e: any): Departure {
  const s = stopTimes(e.stop, 'departure');
  return {
    line: lineName(e),
    to: e.to ?? '',
    dep: s.planned,
    depReal: s.real,
    delayMin: Math.max(0, Math.round((s.real - s.planned) / 60000)),
    platform: s.platform,
    platformChanged: s.platformChanged,
    cap2: e.capacity2nd ?? e.stop?.prognosis?.capacity2nd ?? null,
  };
}

export function normalizeStation(s: any): Station {
  return {
    id: String(s.id ?? ''),
    name: s.name ?? '',
    lat: s.coordinate?.x ?? undefined,
    lon: s.coordinate?.y ?? undefined,
    distance: s.distance ?? undefined,
    icon: s.icon ?? undefined,
  };
}

// ---------------------------------------------------------------------------
// HTTP client with cache + offline fallback
// ---------------------------------------------------------------------------

interface CacheEntry { at: number; data: any }
const cache = new Map<string, CacheEntry>();

export interface Fetched<T> { data: T; at: number; offline: boolean }

export class OfflineError extends Error {}

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchFn = (u, i) => fetch(u, i);
let clock = () => Date.now();
/** For tests. */
export function _setFetch(f: FetchFn, now?: () => number) { fetchImpl = f; if (now) clock = now; cache.clear(); }

async function getJson(path: string, params: Record<string, string | number | undefined>, maxAge = CACHE_MS): Promise<Fetched<any>> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.append(k, String(v));
  const url = `${API}${path}?${q}`;
  const hit = cache.get(url);
  const now = clock();
  if (hit && now - hit.at < maxAge) return { data: hit.data, at: hit.at, offline: false };
  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl?.abort(), 9000);
    const res = await fetchImpl(url, ctrl ? { signal: ctrl.signal } : undefined);
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    cache.set(url, { at: now, data });
    if (cache.size > 60) cache.delete(cache.keys().next().value as string);
    return { data, at: now, offline: false };
  } catch (e) {
    if (hit) return { data: hit.data, at: hit.at, offline: true };
    throw new OfflineError(String(e));
  }
}

export async function connections(from: string, to: string, opts: { time?: number; limit?: number } = {}): Promise<Fetched<Connection[]>> {
  let date: string | undefined;
  let time: string | undefined;
  if (opts.time) {
    const d = new Date(opts.time);
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    const p: Record<string, string> = {};
    for (const x of f.formatToParts(d)) p[x.type] = x.value;
    date = `${p.year}-${p.month}-${p.day}`;
    time = `${String(Number(p.hour) % 24).padStart(2, '0')}:${p.minute}`;
  }
  const r = await getJson('/connections', { from, to, date, time, limit: opts.limit ?? 4 });
  return { ...r, data: (r.data?.connections ?? []).map(normalizeConnection) };
}

export async function stationboard(station: string, limit = 8): Promise<Fetched<Departure[]>> {
  const r = await getJson('/stationboard', { station, limit });
  return { ...r, data: (r.data?.stationboard ?? []).map(normalizeDeparture) };
}

export async function searchStations(query: string): Promise<Station[]> {
  if (!query.trim()) return [];
  const r = await getJson('/locations', { query, type: 'station' }, 10 * 60_000);
  return (r.data?.stations ?? []).filter((s: any) => s.id).map(normalizeStation);
}

export async function nearbyStations(lat: number, lon: number): Promise<Station[]> {
  const r = await getJson('/locations', { x: lat.toFixed(5), y: lon.toFixed(5), type: 'station' }, 60_000);
  return (r.data?.stations ?? []).filter((s: any) => s.id).map(normalizeStation);
}
