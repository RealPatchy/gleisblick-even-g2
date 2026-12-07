import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { activeRoutine, catchable, leaveLabel, diffAlert, card, details, makeDefaultRoutines } from '../build-test/commute.js';
import { normalizeConnection } from '../build-test/transit.js';
import { STRINGS } from '../build-test/i18n.js';

const de = STRINGS.de;
const en = STRINGS.en;
const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
const conns = fx('connections-baden-zh.json').connections.map(normalizeConnection);
const at = (iso) => Date.parse(iso);
const routines = makeDefaultRoutines('Wettingen', 'Baden', 6, 3, de);

test('morning on a weekday picks the way to work', () => {
  const r = activeRoutine(routines, at('2026-12-07T06:30:00+01:00')); // Monday
  assert.equal(r.routine.id, 'to-work');
  assert.equal(r.scheduled, true);
});

test('evening picks the way home, Saturday is off schedule', () => {
  assert.equal(activeRoutine(routines, at('2026-12-07T17:10:00+01:00')).routine.id, 'to-home');
  const sat = activeRoutine(routines, at('2026-12-12T09:00:00+01:00'));
  assert.equal(sat.scheduled, false);
  assert.equal(sat.routine.id, 'to-work');
});

test('custom days: school only on Monday', () => {
  const rs = [
    { id: 'school', label: 'Schule', from: 'Wettingen', to: 'Baden', days: [1], start: '06:00', end: '10:00', walkMin: 5, items: [] },
    { id: 'abb', label: 'ABB', from: 'Wettingen', to: 'Baden', days: [2, 3, 4, 5], start: '06:00', end: '10:00', walkMin: 5, items: [] },
  ];
  assert.equal(activeRoutine(rs, at('2026-12-07T07:00:00+01:00')).routine.id, 'school');
  assert.equal(activeRoutine(rs, at('2026-12-08T07:00:00+01:00')).routine.id, 'abb');
});

test('night shift window wrapping past midnight', () => {
  const rs = [{ id: 'n', label: 'Nacht', from: 'A', to: 'B', days: [1], start: '22:00', end: '02:00', walkMin: 0, items: [] }];
  assert.equal(activeRoutine(rs, at('2026-12-07T23:30:00+01:00')).scheduled, true);
});

test('no routines without stations', () => {
  assert.equal(activeRoutine([], Date.now()), null);
  assert.deepEqual(makeDefaultRoutines('', 'Baden', 1, 1, de), []);
});

test('leave countdown subtracts the walk', () => {
  const c = conns[0]; // 06:08 +1 -> 06:09
  assert.equal(leaveLabel(c, 5, at('2026-12-07T05:58:00+01:00'), de), 'LOS IN 6 MIN');
  assert.equal(leaveLabel(c, 5, at('2026-12-07T06:04:10+01:00'), de), 'JETZT LOS!');
  assert.equal(leaveLabel(c, 5, at('2026-12-07T04:30:00+01:00'), en), 'Leave at 06:04');
});

test('trains you cannot reach any more are skipped', () => {
  const now = at('2026-12-07T06:06:00+01:00');
  const ok = catchable(conns, 5, now);
  assert.ok(!ok.includes(conns[0]), 'leave time 06:04 is over');
  assert.ok(ok.length >= 1);
});

test('alerts for delay, platform change and cancellation', () => {
  const prev = conns[0];
  const later = { ...prev, delayMin: prev.delayMin + 4 };
  assert.equal(diffAlert(prev, [later], de), 'Verspätung jetzt +5 Min');
  const moved = { ...prev, platform: '7', platformChanged: true };
  assert.equal(diffAlert(prev, [moved], de), 'Gleiswechsel: jetzt Gleis 7');
  const gone = { ...prev, cancelled: true };
  assert.equal(diffAlert(prev, [gone], en), 'Train cancelled - next connection');
  assert.equal(diffAlert(prev, [prev], de), null);
  assert.equal(diffAlert(null, [prev], de), null);
});

test('card shows countdown, train, arrival, bring list and offline state', () => {
  const r = { ...routines[0], from: 'Baden', to: 'Zürich HB', walkMin: 5, items: ['Abo', 'Laptop'] };
  const now = at('2026-12-07T06:00:00+01:00');
  const { title, body } = card({ routine: r, scheduled: true, conns, index: 0, now, offlineSince: now - 120000, alert: null }, de);
  assert.match(title, /Zur Arbeit  Baden > Zürich HB/);
  const lines = body.split('\n');
  assert.match(lines[0], /^LOS IN 4 MIN/);
  assert.match(lines[0], /\(5 Min zu Fuss\)/);
  assert.match(lines[1], /^06:08  IR 36  Gleis 1  \+1$/);
  assert.match(lines[2], /^an 06:24/);
  assert.match(body, /Auslastung 2\. Kl: tief/);
  assert.match(body, /Mitnehmen: Abo, Laptop/);
  assert.match(body, /offline - Stand 05:58/);
  assert.ok(lines.length <= 7);
});

test('card without connections', () => {
  const { body } = card({ routine: routines[0], scheduled: true, conns: [], index: 0, now: 0, offlineSince: null, alert: null }, en);
  assert.match(body, /No connection found/);
});

test('details list every leg with platforms', () => {
  const c = normalizeConnection(fx('connections-transfer.json').connections[1]);
  const d = details(c, de);
  assert.match(d, /06:26 \+1  Wettingen  Gleis 4/);
  assert.match(d, /S19 nach Pfäffikon ZH/);
  assert.match(d, /06:45  Zürich HB  Gleis 34/);
  assert.match(d, /06:49  Zürich HB  Gleis 17/);
});

test('buses show their line and stop letter', async () => {
  const { connLine } = await import('../build-test/commute.js');
  const raw = fx('connections-bus.json').connections;
  const bus = raw.map(normalizeConnection).find((c) => c.legs[0]?.line.startsWith('Bus'));
  assert.ok(bus, 'fixture contains a bus');
  const line = connLine(bus, de);
  assert.match(line, /Bus \d+/);
  if (bus.platform) assert.match(line, /Kante \w+/);
});

test('"then" skips the same train listed twice and English occupancy labels', () => {
  const base = conns[0];
  const dup = { ...base, transfers: 1 };
  const later = conns[1];
  const r = { ...routines[0], walkMin: 0 };
  const { body } = card({ routine: r, scheduled: true, conns: [base, dup, later], index: 0, now: base.dep - 600000, offlineSince: null, alert: null }, en);
  const thenLine = body.split('\n').find((l) => l.startsWith('then:'));
  assert.ok(!thenLine.includes(`IR 36  -`) || thenLine.split('IR 36').length === 2, thenLine);
  assert.match(body, /Occupancy 2nd: low/);
});
