import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rideState, rideView, slackAfter, altQuery } from '../build-test/ride.js';
import { normalizeConnection } from '../build-test/transit.js';
import { routineForStation, makeDefaultRoutines } from '../build-test/commute.js';
import { STRINGS } from '../build-test/i18n.js';

const de = STRINGS.de;
const en = STRINGS.en;
const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
// Wettingen 06:26 (+1) S19 -> Zürich HB 06:45 (Gl 34), IC 06:49 (Gl 17) -> Bern 07:50
const conn = normalizeConnection(fx('connections-transfer.json').connections[1]);
const at = (hm) => Date.parse(`2026-12-07T${hm}:00+01:00`);

test('phases along the trip', () => {
  assert.equal(rideState(conn, at('06:20')).phase, 'before');
  const r = rideState(conn, at('06:35'));
  assert.equal(r.phase, 'riding');
  assert.equal(r.leg, 0);
  assert.equal(r.next, 1);
  assert.equal(rideState(conn, at('06:47')).phase, 'changing');
  assert.equal(rideState(conn, at('07:10')).phase, 'riding');
  assert.equal(rideState(conn, at('07:10')).next, null);
  assert.equal(rideState(conn, at('08:00')).phase, 'arrived');
});

test('change time uses live arrival', () => {
  assert.deepEqual(slackAfter(conn, 0), { next: 1, slackMin: 4 });
  const late = structuredClone(conn);
  late.legs[0].arrReal += 3 * 60000; // S19 arrives 06:48
  assert.equal(slackAfter(late, 0).slackMin, 1);
});

test('riding view: where to get off and where to change', () => {
  const { title, body } = rideView(conn, at('06:39'), de);
  assert.equal(title, 'Unterwegs  Wettingen > Bern');
  assert.match(body, /S19 nach Pfäffikon ZH/);
  assert.match(body, /Aussteigen: Zürich HB  06:45  in 6'/);
  assert.match(body, /Ankunft auf Gleis 34/);
  assert.match(body, /Umsteigen: IC  Gleis 17  ab 06:49/);
  assert.match(body, /4 Min Umsteigezeit/);
  assert.match(body, /Ziel: Bern  07:50/);
});

test('tight connection shows warning and alternative', () => {
  const late = structuredClone(conn);
  late.legs[0].arrReal += 3 * 60000;
  const alt = normalizeConnection(fx('connections-baden-zh.json').connections[1]);
  const q = altQuery(late, at('06:40'));
  assert.equal(q.from, 'Zürich HB');
  const { body } = rideView(late, at('06:40'), de, alt);
  assert.match(body, /! Anschluss knapp: nur 1 Min/);
  assert.match(body, /Alternative: /);
  assert.equal(altQuery(conn, at('06:40')), null, 'no alternative needed with 4 min');
});

test('changing and arrived views (English)', () => {
  assert.match(rideView(conn, at('06:47'), en).body, /^CHANGE NOW at Zürich HB/);
  assert.match(rideView(conn, at('08:00'), en).body, /^Arrived in Bern/);
});

test('missed connection', () => {
  const late = structuredClone(conn);
  late.legs[0].arrReal += 6 * 60000;
  assert.match(rideView(late, at('06:40'), de).body, /! Anschluss wird nicht erreicht/);
});

test('location picks the routine that starts at your station', () => {
  const rs = makeDefaultRoutines('Wettingen', 'Baden', 5, 3, de);
  const morning = at('08:00');
  assert.equal(routineForStation(rs, 'Baden', morning).id, 'to-home', 'at work in the morning -> way home');
  assert.equal(routineForStation(rs, 'wettingen', morning).id, 'to-work');
  assert.equal(routineForStation(rs, 'Zürich HB', morning), null);
  assert.equal(routineForStation(rs, 'Zurich HB', morning), null);
  const rs2 = [{ ...rs[0], from: 'Zürich HB' }];
  assert.equal(routineForStation(rs2, 'Zurich HB', morning).from, 'Zürich HB', 'accents ignored');
});
