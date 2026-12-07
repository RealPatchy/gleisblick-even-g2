import {
  AudioInputSource,
  EvenAppBridge,
  OsEventTypeList,
  StartUpPageCreateResult,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk';
import {
  activeRoutine, card, catchable, connKey, details, diffAlert, leaveAt, makeDefaultRoutines, Routine, routineForStation, WEEKDAYS,
} from './commute';
import { altQuery, rideState, rideView } from './ride';
import { Connection, connections, nearbyStations, OfflineError, searchStations, Station, stationboard } from './transit';
import { detectLang, Lang, STRINGS, Strings } from './i18n';
import { Command, parseCommand } from './voice';
import { newVad, vadDone, vadStep } from './audio';
import { hhmm, now as clock, setClockOffset } from './time';

declare const __STT_URL__: string;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

interface Settings {
  lang: Lang;
  home: string;
  homeWalk: number;
  work: string;
  workWalk: number;
  workLabel: string;
  items: string[];
  routines: Routine[];
}

let settings: Settings = {
  lang: detectLang(typeof navigator !== 'undefined' ? navigator.language : 'en'),
  home: '', homeWalk: 5, work: '', workWalk: 5, workLabel: '', items: [], routines: [],
};
const S = (): Strings => STRINGS[settings.lang];

// ---------------------------------------------------------------------------
// Screen model
// ---------------------------------------------------------------------------

type Input = 'click' | 'up' | 'down' | 'double';

interface ListScreen { kind: 'list'; title: string; items: string[]; select: (i: number) => void }
interface TextScreen {
  kind: 'text'; title: string; body: string;
  input?: (i: Input) => boolean;
  /** Called every TICK_MS while visible. */
  tick?: () => void;
  onShow?: () => void;
}
type Screen = ListScreen | TextScreen;

const W = 576;
const H = 288;
const TITLE_H = 40;
const TICK_MS = 15_000;
const REFRESH_MS = 30_000;

let bridge: EvenAppBridge | null = null;
const stack: Screen[] = [];
let started = false;
const log = (...a: unknown[]) => console.log('[GleisBlick]', ...a);

function titleText(title: string) {
  return {
    xPosition: 8, yPosition: 0, width: W - 16, height: TITLE_H,
    containerID: 1, containerName: 'title', zOrderIndex: 1, content: title, isEventCapture: 0,
  };
}

function containersFor(s: Screen) {
  if (s.kind === 'list') {
    return {
      containerTotalNum: 2,
      textObject: [titleText(s.title)],
      listObject: [{
        xPosition: 0, yPosition: TITLE_H, width: W, height: H - TITLE_H,
        containerID: 2, containerName: 'list', zOrderIndex: 2, borderWidth: 0, paddingLength: 4,
        itemContainer: { itemCount: s.items.length, itemWidth: W - 16, isItemSelectBorderEn: 1, itemName: s.items.map((x) => x.slice(0, 64)) },
        isEventCapture: 1,
      }],
    };
  }
  return {
    containerTotalNum: 2,
    textObject: [
      titleText(s.title),
      {
        xPosition: 8, yPosition: TITLE_H, width: W - 16, height: H - TITLE_H,
        containerID: 2, containerName: 'body', zOrderIndex: 2,
        borderWidth: 1, borderColor: 5, borderRadius: 6, paddingLength: 8,
        content: s.body, isEventCapture: 1,
      },
    ],
  };
}

async function render() {
  const s = stack[stack.length - 1];
  if (!s) return;
  mirror(s);
  if (s.kind === 'text') s.onShow?.();
  if (!bridge) return;
  const c = containersFor(s);
  if (!started) {
    const res = await bridge.createStartUpPageContainer(c as any);
    started = res === StartUpPageCreateResult.success;
    log('startup', res);
  } else {
    const ok = await bridge.rebuildPageContainer(c as any);
    if (!ok) log('rebuild failed for', s.title);
  }
}

/** Update title + body of the visible text screen without a rebuild (no flicker). */
async function updateText(s: TextScreen) {
  if (stack[stack.length - 1] !== s) return;
  mirror(s);
  if (!bridge || !started) return;
  await bridge.textContainerUpgrade({ containerID: 2, containerName: 'body', content: s.body } as any);
  if (!titleBusy) await bridge.textContainerUpgrade({ containerID: 1, containerName: 'title', content: s.title } as any);
}

let batching = false;
function push(s: Screen) { stack.push(s); if (!batching) void render(); }

function navigate(build: () => void) {
  stack.length = 0;
  stack.push(startScreen());
  batching = true;
  try { build(); } finally { batching = false; }
  void render();
}

let titleBusy = false;
async function setTitle(text: string) {
  const el = document.getElementById('voice-status');
  if (el) el.textContent = text;
  if (!bridge || !started) return;
  await bridge.textContainerUpgrade({ containerID: 1, containerName: 'title', content: text } as any);
}

async function restoreTitle() {
  titleBusy = false;
  const top = stack[stack.length - 1];
  if (top) await setTitle(top.title);
}

async function flash(msg: string, ms = 2800) {
  titleBusy = true;
  await setTitle(msg);
  setTimeout(() => void restoreTitle(), ms);
}

function back() {
  if (stack.length > 1) { stack.pop(); void render(); return; }
  void bridge?.shutDownPageContainer(1);
}

// ---------------------------------------------------------------------------
// Commute card
// ---------------------------------------------------------------------------

interface Trip extends Routine { scheduled: boolean }

function tripCard(trip: Trip): TextScreen {
  let raw: Connection[] = [];
  let fetchedAt = 0;
  let offlineSince: number | null = null;
  let index = 0;
  let focused: Connection | null = null;
  let alert: string | null = null;
  let alertUntil = 0;
  let loading = false;
  let failed = false;

  const s: TextScreen = { kind: 'text', title: '', body: '' };

  const compose = () => {
    const now = clock();
    const list = catchable(raw, trip.walkMin, now);
    if (index >= list.length) index = Math.max(0, list.length - 1);
    if (alert && now > alertUntil) alert = null;
    if (!raw.length && (loading || !fetchedAt) && !failed) {
      s.title = `${trip.label}  ${trip.from} > ${trip.to}`;
      s.body = S().loading;
      return list;
    }
    Object.assign(s, card({ routine: trip, scheduled: trip.scheduled, conns: list, index, now, offlineSince, alert }, S()));
    if (failed && !raw.length) s.body = `${S().noNet}\n\n${S().hints}`;
    return list;
  };

  const refresh = async () => {
    if (loading) return;
    loading = true;
    try {
      const r = await connections(trip.from, trip.to, { time: clock() + (trip.walkMin - 2) * 60000, limit: 6 });
      const now = clock();
      const before = catchable(raw, trip.walkMin, now)[0] ?? null;
      const a = diffAlert(focused ?? before, r.data, S());
      if (a) { alert = a; alertUntil = now + 120_000; buzz(); }
      raw = r.data;
      fetchedAt = now;
      offlineSince = r.offline ? r.at : null;
      failed = false;
    } catch (e) {
      log('refresh', e);
      failed = true;
      if (raw.length) offlineSince = offlineSince ?? fetchedAt;
      fetchedAt = clock() - REFRESH_MS + 10_000; // retry in ~10 s
      if (!(e instanceof OfflineError)) log('unexpected', e);
    } finally {
      loading = false;
    }
    const list = compose();
    focused = list[index] ?? null;
    void updateText(s);
    if (current) current.conn = focused;
  };

  s.onShow = () => {
    current = { trip, conn: focused };
    if (clock() - fetchedAt > REFRESH_MS) void refresh();
  };
  // Auto on-board mode: the train you were told to leave for has now departed.
  let armed: Connection | null = null;
  let rodeKey = '';
  s.tick = () => {
    const now = clock();
    const first = catchable(raw, trip.walkMin, now)[0];
    if (first && index === 0 && leaveAt(first, trip.walkMin) <= now) armed = first;
    if (armed && now > armed.depReal + 60000 && now < armed.arrReal && connKey(armed) !== rodeKey && trip.scheduled && stack[stack.length - 1] === s) {
      rodeKey = connKey(armed);
      const c = armed;
      armed = null;
      push(rideCard(c, trip));
      return;
    }
    const before = catchable(raw, trip.walkMin, clock()).length;
    if (clock() - fetchedAt > REFRESH_MS || before < 2) { void refresh(); return; }
    compose();
    void updateText(s);
  };
  s.input = (inp) => {
    const list = catchable(raw, trip.walkMin, clock());
    if (inp === 'down' && index < list.length - 1) index++;
    else if (inp === 'up' && index > 0) index--;
    else if (inp === 'click') { menu(trip, list[index] ?? null); return true; }
    else return false;
    focused = list[index] ?? null;
    if (current) current.conn = focused;
    compose();
    void updateText(s);
    return true;
  };
  compose();
  return s;
}

let current: { trip: Trip; conn: Connection | null } | null = null;

// ---------------------------------------------------------------------------
// On-board card
// ---------------------------------------------------------------------------

function rideCard(start: Connection, trip: Trip): TextScreen {
  let conn = start;
  let alt: Connection | null = null;
  let fetchedAt = clock();
  let arrivedAt = 0;
  const s: TextScreen = { kind: 'text', title: '', body: '' };
  const compose = () => {
    Object.assign(s, rideView(conn, clock(), S(), alt));
  };
  const refresh = async () => {
    fetchedAt = clock();
    try {
      // Same connection again, for fresh delays and platforms.
      const r = await connections(conn.from, conn.to, { time: conn.dep - 60000, limit: 3 });
      const same = r.data.find((c) => connKey(c) === connKey(conn));
      if (same) conn = same;
      const q = altQuery(conn, clock());
      if (q) {
        const a = await connections(q.from, conn.to, { time: q.time, limit: 2 });
        alt = a.data.find((c) => !c.cancelled) ?? null;
      } else alt = null;
    } catch (e) { log('ride refresh', e); }
    compose();
    void updateText(s);
  };
  s.onShow = () => { compose(); };
  s.tick = () => {
    const now = clock();
    if (rideState(conn, now).phase === 'arrived') {
      arrivedAt = arrivedAt || now;
      if (now - arrivedAt > 5 * 60000 && stack[stack.length - 1] === s) { back(); return; }
    }
    if (now - fetchedAt > 60_000) { void refresh(); return; }
    compose();
    void updateText(s);
  };
  s.input = (inp) => {
    if (inp === 'click') { push({ kind: 'text', title: `${S().detailsTitle}  ${trip.from} > ${trip.to}`, body: details(conn, S()) }); return true; }
    return false;
  };
  compose();
  void refresh();
  return s;
}

function buzz() {
  // The G2 has no vibration motor; the alert line + title flash is the signal.
  void flash(`! ${S().appTitle}`, 1500);
}

function menu(trip: Trip, conn: Connection | null) {
  const s = S();
  const entries: [string, () => void][] = [];
  if (conn) entries.push([s.rideStart, () => push(rideCard(conn, trip))]);
  if (conn) entries.push([s.menu.details, () => push({ kind: 'text', title: `${s.detailsTitle}  ${hhmm(conn.dep)} ${trip.from} > ${trip.to}`, body: details(conn, s) })]);
  entries.push([s.menu.reverse, () => push(tripCard(reverseTrip(trip)))]);
  if (settings.routines.length > 1) entries.push([s.menu.routines, routineList]);
  entries.push([s.menu.here, () => void boardHere()]);
  entries.push([`${s.menu.board} (${trip.from})`, () => void boardFor(trip.from)]);
  entries.push([s.menu.voice, () => void flash(s.speakNow)]);
  push({ kind: 'list', title: s.menuTitle, items: entries.map((e) => e[0]), select: (i) => entries[i]?.[1]() });
}

function reverseTrip(t: Trip): Trip {
  const walk = walkFor(t.to);
  return { ...t, id: `${t.id}-rev`, label: S().menu.reverse, from: t.to, to: t.from, walkMin: walk, items: [], scheduled: true };
}

function walkFor(station: string): number {
  const n = station.toLowerCase();
  if (n && n === settings.home.toLowerCase()) return settings.homeWalk;
  if (n && n === settings.work.toLowerCase()) return settings.workWalk;
  const r = settings.routines.find((x) => x.from.toLowerCase() === n);
  return r ? r.walkMin : 0;
}

function routineList() {
  const s = S();
  const rs = settings.routines;
  push({
    kind: 'list',
    title: s.routinesTitle,
    items: rs.map((r) => `${r.label}:  ${r.from} > ${r.to}   ${daysLabel(r.days)} ${r.start}-${r.end}`),
    select: (i) => rs[i] && push(tripCard({ ...rs[i], scheduled: true })),
  });
}

function daysLabel(days: number[]): string {
  const d = S().daysShort;
  const sorted = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (sorted.join() === WEEKDAYS.join()) return `${d[1]}-${d[5]}`;
  if (sorted.length === 7) return `${d[1]}-${d[0]}`;
  return sorted.map((x) => d[x]).join(',');
}

// ---------------------------------------------------------------------------
// Departure boards
// ---------------------------------------------------------------------------

async function boardFor(station: string, title?: string) {
  const s = S();
  await flash(s.searching(station), 1500);
  try {
    const r = await stationboard(station, 12);
    const deps = r.data;
    if (!deps.length) { await flash(s.noConn); return; }
    const items = deps.map((d) => {
      const pf = d.platform ? `  ${s.platform} ${d.platform}${d.platformChanged ? '!' : ''}` : '';
      return `${hhmm(d.dep)}${d.delayMin ? ` +${d.delayMin}` : ''}  ${d.line}  ${d.to}${pf}`;
    });
    push({
      kind: 'list',
      title: (title ?? s.boardTitle(station)) + (r.offline ? `  (${s.offline(hhmm(r.at))})` : ''),
      items,
      select: (i) => {
        const d = deps[i];
        if (d) push(tripCard({ id: 'adhoc', label: d.line, from: station, to: d.to, days: [], start: '00:00', end: '24:00', walkMin: walkFor(station), items: [], scheduled: true }));
      },
    });
  } catch (e) {
    log('board', e);
    await flash(s.noNet);
  }
}

async function locate(timeoutMs = 4000): Promise<Station | null> {
  if (!bridge) return null;
  try {
    const loc = await Promise.race([
      bridge.getAppLocation({ timeoutMs } as any),
      new Promise<null>((r) => setTimeout(() => r(null), timeoutMs + 500)),
    ]);
    if (!loc) return null;
    const near = await nearbyStations(loc.latitude, loc.longitude);
    // Prefer a train station within 600 m, otherwise the closest stop.
    return near.find((x) => x.icon === 'train' && (x.distance ?? 9e9) < 600) ?? near[0] ?? null;
  } catch (e) {
    log('location', e);
    return null;
  }
}

async function boardHere() {
  const s = S();
  await setTitle(s.locating);
  const st = await locate();
  if (!st) { await flash(s.noLocation, 3500); return; }
  await boardFor(st.name, `${s.boardTitle(st.name)}  (${st.distance ?? '?'} m)`);
}

// ---------------------------------------------------------------------------
// Start screen
// ---------------------------------------------------------------------------

/** Station you're at, refreshed every few minutes when location is allowed. */
let hereStation: { name: string; at: number } | null = null;
let locationWorks = true;

async function updateHere() {
  if (!locationWorks || !bridge) return;
  const st = await locate(5000);
  if (!st) { if (!hereStation) locationWorks = false; return; }
  // Only count it as "at the station" when it's close.
  hereStation = (st.distance ?? 9e9) <= 400 ? { name: st.name, at: clock() } : null;
}

function pickRoutine(): { routine: Routine; scheduled: boolean; byLocation: boolean } | null {
  const now = clock();
  if (hereStation && now - hereStation.at < 15 * 60000) {
    const r = routineForStation(settings.routines, hereStation.name, now);
    if (r) return { routine: r, scheduled: true, byLocation: true };
  }
  const a = activeRoutine(settings.routines, now);
  return a ? { ...a, byLocation: false } : null;
}

function startScreen(): Screen {
  const a = pickRoutine();
  if (!a) {
    const s = S();
    return {
      kind: 'text', title: s.setupTitle, body: s.setupBody,
      input: (i) => { if (i === 'click') void boardHere(); return i === 'click'; },
    };
  }
  const label = a.byLocation ? `${a.routine.label} (${S().byLocation})` : a.routine.label;
  return tripCard({ ...a.routine, label, scheduled: a.scheduled });
}

/** Re-evaluate the routine (e.g. lunch time switches "to work" -> "home"). */
function maybeSwitchRoutine() {
  if (stack.length !== 1 || recording) return;
  const a = pickRoutine();
  if (!a || !current) return;
  if (current.trip.id !== a.routine.id || current.trip.scheduled !== a.scheduled) {
    stack[0] = startScreen();
    void render();
  }
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

function toInput(t: OsEventTypeList | undefined): Input | null {
  switch (t ?? OsEventTypeList.CLICK_EVENT) {
    case OsEventTypeList.CLICK_EVENT: return 'click';
    case OsEventTypeList.SCROLL_TOP_EVENT: return 'up';
    case OsEventTypeList.SCROLL_BOTTOM_EVENT: return 'down';
    case OsEventTypeList.DOUBLE_CLICK_EVENT: return 'double';
    default: return null;
  }
}

let lastInputAt = 0;

function handleEvent(ev: any) {
  if (ev.audioEvent) { onAudio(ev.audioEvent.audioPcm); return; }
  const any = ev.listEvent ?? ev.textEvent ?? ev.sysEvent;
  if (any?.eventType === OsEventTypeList.LONG_PRESS_EVENT) { void startVoice(); return; }
  if (any?.eventType === OsEventTypeList.LONG_PRESS_RELEASE_EVENT) { onRelease(); return; }
  if (ev.sysEvent?.eventType === OsEventTypeList.FOREGROUND_ENTER_EVENT) { void render(); return; }
  if (ev.sysEvent?.eventType === OsEventTypeList.DOUBLE_CLICK_EVENT) { back(); return; }

  const top = stack[stack.length - 1];
  let src = ev.listEvent ?? ev.textEvent;
  if (!src && ev.sysEvent && top?.kind !== 'list') src = ev.sysEvent; // taps on text arrive as bare sysEvent
  if (!src) return;
  const inp = toInput(src.eventType);
  if (!inp) return;

  const now = clock();
  if (now - lastInputAt < 120) return;
  lastInputAt = now;

  if (recording && inp === 'click') { void stopVoice(); return; }
  if (inp === 'double') { back(); return; }

  if (top.kind === 'list' && ev.listEvent && inp === 'click') {
    let idx = ev.listEvent.currentSelectItemIndex;
    if (idx === undefined || idx === null) {
      const byName = top.items.findIndex((x) => x.slice(0, 64) === ev.listEvent.currentSelectItemName);
      idx = byName >= 0 ? byName : 0;
    }
    top.select(idx);
  } else if (top.kind === 'text' && top.input) {
    top.input(inp);
  }
}

// ---------------------------------------------------------------------------
// Voice: hold the temple / ring, speak, release (or short press = hands-free)
// ---------------------------------------------------------------------------

const STT_URL = new URLSearchParams(location.search).get('stt') || __STT_URL__;
const MAX_RECORD_MS = 7000;
const MAX_BYTES = 16000 * 2 * 7;
const NO_AUDIO_MS = 3000;
const NO_SPEECH_MS = 6000;
let recording = false;
let handsFree = false;
let chunks: Uint8Array[] = [];
let recordTimer: ReturnType<typeof setTimeout> | undefined;
let noAudioTimer: ReturnType<typeof setTimeout> | undefined;
let vad = newVad();
let micT0 = 0;
let peak = 0;

function diag(text: string) {
  const el = document.getElementById('mic-diag');
  if (el) el.textContent = text;
}

function onAudio(pcm: Uint8Array | number[] | undefined) {
  if (!recording || !pcm) return;
  const chunk = pcm instanceof Uint8Array ? pcm : Uint8Array.from(pcm);
  const total = chunks.reduce((n, c) => n + c.length, 0);
  if (total >= MAX_BYTES) { void stopVoice(); return; }
  const first = chunks.length === 0;
  chunks.push(chunk);
  const level = vadStep(vad, chunk);
  peak = Math.max(peak, level);
  diag(`Mic: ${chunks.length} chunks, level ${Math.round(level)} (peak ${Math.round(peak)})${vad.speech ? ', speech' : ''}`);
  if (first) {
    clearTimeout(noAudioTimer);
    void setTitle(handsFree ? S().listening : S().speakNow);
  }
  if (handsFree && vadDone(vad)) void stopVoice();
  else if (handsFree && !vad.speech && vad.elapsedMs > NO_SPEECH_MS) void stopVoice();
}

export function toWav(pcm: Uint8Array, rate = 16000): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) out[o + i] = t.charCodeAt(i); };
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

async function startVoice() {
  if (recording || !bridge) return;
  recording = true;
  titleBusy = true;
  handsFree = false;
  chunks = [];
  vad = newVad();
  peak = 0;
  micT0 = Date.now();
  diag('Mic: starting...');
  await setTitle(S().micStarting);
  try { await bridge.audioControl(true, AudioInputSource.Glasses); } catch (e) { log('mic', e); diag(`Mic error: ${e}`); }
  recordTimer = setTimeout(() => void stopVoice(), MAX_RECORD_MS);
  noAudioTimer = setTimeout(() => {
    if (recording && chunks.length === 0) { diag('Mic: no audio at all.'); void stopVoice(); }
  }, NO_AUDIO_MS);
}

function onRelease() {
  if (!recording) return;
  if (Date.now() - micT0 < 1200 || !vad.speech) {
    handsFree = true;
    if (chunks.length) void setTitle(S().listening);
    return;
  }
  void stopVoice();
}

/** Station names the recogniser should expect (helps Whisper with Swiss names). */
function sttPrompt(): string {
  const names = new Set<string>();
  for (const r of settings.routines) { names.add(r.from); names.add(r.to); }
  const base = settings.lang === 'de'
    ? 'Nächster Zug nach Zürich HB. Nach Hause. Zur Arbeit. Abfahrten hier. Gegenrichtung.'
    : 'Next train to Zurich HB. Home. To work. Departures here. Opposite direction.';
  return `${base} ${[...names].join(', ')}`.slice(0, 240);
}

async function stopVoice() {
  if (!recording) return;
  recording = false;
  clearTimeout(recordTimer);
  clearTimeout(noAudioTimer);
  try { await bridge?.audioControl(false); } catch { /* ignore */ }
  const total = chunks.reduce((n, c) => n + c.length, 0);
  if (total < 3200) { await flash(S().noAudio); return; }
  if (!vad.speech) { await flash(S().nothingHeard); return; }
  const pcm = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { pcm.set(c, o); o += c.length; }
  await setTitle(S().recognising);
  try {
    const url = `${STT_URL}?app=gleisblick&lang=${settings.lang}&prompt=${encodeURIComponent(sttPrompt())}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav', 'X-App': 'benchmate' },
      body: new Blob([toWav(pcm) as BlobPart], { type: 'audio/wav' }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.status);
    titleBusy = false;
    await runCommand(String(data.text || ''));
  } catch (e) {
    log('stt', e);
    await flash(S().needNet);
  }
}

// ---------------------------------------------------------------------------
// Commands (voice or typed on the phone)
// ---------------------------------------------------------------------------

async function resolveStation(name: string): Promise<string | null> {
  const known = [settings.home, settings.work, ...settings.routines.flatMap((r) => [r.from, r.to])].filter(Boolean);
  const exact = known.find((k) => k.toLowerCase() === name.toLowerCase());
  if (exact) return exact;
  const found = await searchStations(name);
  return found[0]?.name ?? null;
}

async function origin(): Promise<string | null> {
  const here = await locate(2500);
  if (here) return here.name;
  const a = activeRoutine(settings.routines, clock());
  return a?.routine.from ?? (settings.home || null);
}

function findRoutine(which: 'work' | 'home'): Routine | undefined {
  const rs = settings.routines;
  if (which === 'home') return rs.find((r) => r.id === 'to-home') ?? rs.find((r) => r.to === settings.home) ?? rs[rs.length - 1];
  return rs.find((r) => r.id === 'to-work') ?? rs.find((r) => r.to === settings.work) ?? rs[0];
}

export async function runCommand(text: string) {
  const s = S();
  const heard = document.getElementById('heard');
  if (heard) heard.textContent = text ? `"${text}"` : '';
  const c: Command = parseCommand(text);
  log('command', text, c);
  switch (c.type) {
    case 'routine': {
      const r = findRoutine(c.which);
      if (!r) { await flash(s.setupTitle); return; }
      navigate(() => push(tripCard({ ...r, scheduled: true })));
      return;
    }
    case 'to': {
      await setTitle(s.searching(c.dest));
      try {
        const [dest, from] = await Promise.all([
          resolveStation(c.dest),
          c.from ? resolveStation(c.from) : origin(),
        ]);
        if (!dest) { await flash(s.unknownStation(c.dest)); return; }
        if (!from) { await flash(s.setupTitle); return; }
        const label = `${s.to[0].toUpperCase()}${s.to.slice(1)} ${dest}`;
        navigate(() => push(tripCard({
          id: 'voice', label, from, to: dest, days: [], start: '00:00', end: '24:00',
          walkMin: walkFor(from), items: [], scheduled: true,
        })));
      } catch (e) {
        log('to', e);
        await flash(s.noNet);
      }
      return;
    }
    case 'board':
      if (c.station) {
        const st = await resolveStation(c.station).catch(() => null);
        if (st) { navigate(() => {}); await boardFor(st); } else await flash(s.unknownStation(c.station));
      } else {
        navigate(() => {});
        await boardHere();
      }
      return;
    case 'reverse':
      if (current) navigate(() => push(tripCard(reverseTrip(current!.trip))));
      return;
    case 'start':
      navigate(() => {});
      return;
    default:
      await flash(text ? s.notUnderstood(text.slice(0, 36)) : s.nothingHeard);
  }
}

// ---------------------------------------------------------------------------
// Phone page
// ---------------------------------------------------------------------------

function mirror(s: Screen) {
  const el = document.getElementById('mirror');
  if (!el) return;
  const body = s.kind === 'list' ? s.items.map((x) => `• ${x}`).join('\n') : s.body;
  el.textContent = `${s.title}\n${'─'.repeat(30)}\n${body}`;
}

async function loadSettings() {
  let raw = '';
  try { raw = bridge ? await bridge.getLocalStorage('settings') : localStorage.getItem('gleisblick') ?? ''; } catch { /* ignore */ }
  if (!raw) { try { raw = localStorage.getItem('gleisblick') ?? ''; } catch { /* ignore */ } }
  if (raw) {
    try { settings = { ...settings, ...JSON.parse(raw) }; } catch { /* ignore */ }
  }
  const q = new URLSearchParams(location.search);
  if (q.get('lang') === 'de' || q.get('lang') === 'en') settings.lang = q.get('lang') as Lang;
  // Developer / demo shortcut: ?home=Wettingen&work=Baden
  if (q.get('home') && q.get('work') && !settings.routines.length) {
    settings.home = q.get('home')!; settings.work = q.get('work')!;
    settings.routines = makeDefaultRoutines(settings.home, settings.work, settings.homeWalk, settings.workWalk, S());
  }
}

async function saveSettings() {
  const raw = JSON.stringify(settings);
  try { if (bridge) await bridge.setLocalStorage('settings', raw); } catch { /* ignore */ }
  try { localStorage.setItem('gleisblick', raw); } catch { /* ignore */ }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

function applyLang() {
  document.documentElement.lang = settings.lang;
  document.querySelectorAll<HTMLElement>('[data-de]').forEach((el) => {
    el.innerHTML = el.dataset[settings.lang] ?? el.innerHTML;
  });
  document.querySelectorAll<HTMLInputElement>('[data-ph-de]').forEach((el) => {
    el.placeholder = (settings.lang === 'de' ? el.dataset.phDe : el.dataset.phEn) ?? '';
  });
  const sel = $<HTMLSelectElement>('lang');
  if (sel) sel.value = settings.lang;
}

function fillForm() {
  const v = (id: string, val: string | number) => { const el = $<HTMLInputElement>(id); if (el) el.value = String(val); };
  v('home', settings.home); v('homeWalk', settings.homeWalk);
  v('work', settings.work); v('workWalk', settings.workWalk);
  v('workLabel', settings.workLabel);
  v('items', settings.items.join(', '));
  renderRoutines();
}

function renderRoutines() {
  const box = $('routines');
  if (!box) return;
  const s = S();
  box.innerHTML = '';
  settings.routines.forEach((r, i) => {
    const el = document.createElement('div');
    el.className = 'routine';
    const days = [1, 2, 3, 4, 5, 6, 0].map((d) =>
      `<label class="day"><input type="checkbox" data-day="${d}" ${r.days.includes(d) ? 'checked' : ''}>${s.daysShort[d]}</label>`).join('');
    el.innerHTML = `
      <div class="row"><input data-f="label" value="${esc(r.label)}" class="grow"><button class="del" data-del="${i}">✕</button></div>
      <div class="row"><input data-f="from" value="${esc(r.from)}" list="stations" class="grow"><span>›</span><input data-f="to" value="${esc(r.to)}" list="stations" class="grow"></div>
      <div class="row days">${days}</div>
      <div class="row"><input data-f="start" type="time" value="${r.start}"><span>–</span><input data-f="end" type="time" value="${r.end === '24:00' ? '23:59' : r.end}">
        <input data-f="walkMin" type="number" min="0" max="60" value="${r.walkMin}" class="num"><span>min</span></div>
      <div class="row"><input data-f="items" value="${esc(r.items.join(', '))}" class="grow" placeholder="${settings.lang === 'de' ? 'Mitnehmen: Abo, Laptop' : 'Bring: pass, laptop'}"></div>`;
    el.addEventListener('change', (e) => {
      const t = e.target as HTMLInputElement;
      if (t.dataset.day !== undefined) {
        const d = Number(t.dataset.day);
        r.days = t.checked ? [...new Set([...r.days, d])] : r.days.filter((x) => x !== d);
      } else if (t.dataset.f === 'walkMin') r.walkMin = Math.max(0, Math.min(60, Number(t.value) || 0));
      else if (t.dataset.f === 'items') r.items = splitList(t.value);
      else if (t.dataset.f) (r as any)[t.dataset.f] = t.value.trim();
      void persist();
    });
    el.querySelector('[data-del]')?.addEventListener('click', () => {
      settings.routines.splice(i, 1);
      renderRoutines();
      void persist();
    });
    box.appendChild(el);
  });
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const splitList = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 8);

async function persist(msg = true) {
  await saveSettings();
  if (msg) { const st = $('saved'); if (st) { st.textContent = settings.lang === 'de' ? 'Gespeichert' : 'Saved'; setTimeout(() => (st.textContent = ''), 1800); } }
  navigate(() => {});
}

async function quickSetup() {
  const g = (id: string) => ($<HTMLInputElement>(id)?.value ?? '').trim();
  const out = $('setup-msg');
  const s = S();
  if (out) out.textContent = settings.lang === 'de' ? 'Prüfe Stationen...' : 'Checking stations...';
  try {
    const [home, work] = await Promise.all([resolveStation(g('home')), resolveStation(g('work'))]);
    if (!home || !work) {
      if (out) out.textContent = s.unknownStation(!home ? g('home') : g('work'));
      return;
    }
    settings.home = home;
    settings.work = work;
    settings.homeWalk = Math.max(0, Math.min(60, Number(g('homeWalk')) || 0));
    settings.workWalk = Math.max(0, Math.min(60, Number(g('workWalk')) || 0));
    settings.workLabel = g('workLabel');
    settings.items = splitList(g('items'));
    settings.routines = makeDefaultRoutines(home, work, settings.homeWalk, settings.workWalk, s);
    if (settings.workLabel) settings.routines[0].label = settings.workLabel;
    settings.routines[0].items = settings.items;
    fillForm();
    if (out) out.textContent = `✓ ${home} ⇄ ${work}`;
    await persist(false);
  } catch {
    if (out) out.textContent = s.noNet;
  }
}

let suggestTimer: ReturnType<typeof setTimeout> | undefined;
function wireAutocomplete() {
  const dl = $('stations');
  document.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.getAttribute('list') !== 'stations' || t.value.trim().length < 2) return;
    clearTimeout(suggestTimer);
    suggestTimer = setTimeout(async () => {
      try {
        const found = await searchStations(t.value);
        if (dl) dl.innerHTML = found.slice(0, 8).map((x) => `<option value="${esc(x.name)}">`).join('');
      } catch { /* offline: no suggestions */ }
    }, 350);
  });
}

function wirePhoneUi() {
  const cmd = $<HTMLInputElement>('cmd');
  const go = () => { if (cmd && cmd.value.trim()) { void runCommand(cmd.value.trim()); cmd.value = ''; } };
  $('go')?.addEventListener('click', go);
  cmd?.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  $('quick')?.addEventListener('click', () => void quickSetup());
  $('add')?.addEventListener('click', () => {
    settings.routines.push({
      id: `r${clock().toString(36)}`, label: settings.lang === 'de' ? 'Neue Routine' : 'New routine',
      from: settings.home, to: settings.work, days: [...WEEKDAYS], start: '07:00', end: '09:00', walkMin: settings.homeWalk, items: [],
    });
    renderRoutines();
    void persist();
  });
  $<HTMLSelectElement>('lang')?.addEventListener('change', (e) => {
    settings.lang = (e.target as HTMLSelectElement).value as Lang;
    applyLang();
    fillForm();
    void persist(false);
  });
  wireAutocomplete();
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function main() {
  wirePhoneUi();
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), 4000));
  bridge = await Promise.race([waitForEvenAppBridge(), timeout]);
  await loadSettings();
  applyLang();
  fillForm();
  const status = $('status');
  if (status) {
    status.textContent = bridge
      ? (settings.lang === 'de' ? 'Läuft auf deiner Even G2' : 'Running on your Even G2')
      : (settings.lang === 'de' ? 'Nicht verbunden - in der Even App öffnen (Vorschau unten)' : 'Not connected - open inside the Even app (preview below)');
  }
  if (bridge) bridge.onEvenHubEvent(handleEvent);
  stack.push(startScreen());
  await render();
  // Demo for screenshots/videos: ?demo=ride&from=Wettingen&to=Bern&min=12
  const q = new URLSearchParams(location.search);
  if (q.get('demo') === 'ride' && q.get('from') && q.get('to')) {
    try {
      const r = await connections(q.get('from')!, q.get('to')!, { limit: 4 });
      const c = r.data.find((x) => x.transfers > 0) ?? r.data[0];
      if (c) {
        setClockOffset(c.depReal + Number(q.get('min') || 10) * 60000 - Date.now());
        push(rideCard(c, { id: 'demo', label: 'Demo', from: c.from, to: c.to, days: [], start: '00:00', end: '24:00', walkMin: 0, items: [], scheduled: true }));
      }
    } catch (e) { log('demo', e); }
  } else {
    // Location (optional): which station am I at? Runs in the background.
    void updateHere().then(maybeSwitchRoutine);
    setInterval(() => void updateHere().then(maybeSwitchRoutine), 3 * 60_000);
  }
  setInterval(() => {
    const top = stack[stack.length - 1];
    if (top?.kind === 'text' && top.tick && !recording && !titleBusy) top.tick();
    maybeSwitchRoutine();
  }, TICK_MS);
}

void main();
