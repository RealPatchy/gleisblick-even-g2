import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeConnection, normalizeDeparture, lineName, connections, _setFetch, OfflineError } from '../build-test/transit.js';
import { parseApiTime, hhmm, zurich, parseHm } from '../build-test/time.js';

const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));

test('time parsing handles +0100 offsets and Swiss local time', () => {
  const t = parseApiTime('2026-12-07T06:09:00+0100');
  assert.equal(new Date(t).toISOString(), '2026-12-07T05:09:00.000Z');
  assert.equal(hhmm(t), '06:09');
  assert.deepEqual(zurich(t), { dow: 1, minutes: 369, date: '2026-12-07' });
  // summer time
  assert.equal(hhmm(Date.parse('2026-07-01T05:00:00Z')), '07:00');
  assert.equal(parseHm('7:30'), 450);
  assert.equal(parseHm('25:00'), null);
});

test('direct connection with delay and occupancy', () => {
  const c = normalizeConnection(fx('connections-baden-zh.json').connections[0]);
  assert.equal(c.from, 'Baden');
  assert.equal(c.to, 'Zürich HB');
  assert.equal(hhmm(c.dep), '06:08');
  assert.equal(hhmm(c.depReal), '06:09');
  assert.equal(c.delayMin, 1);
  assert.equal(c.platform, '1');
  assert.equal(c.transfers, 0);
  assert.equal(c.durationMin, 15);
  assert.deepEqual(c.products, ['IR 36']);
  assert.equal(c.cap2, 1);
  assert.equal(c.legs.length, 1);
  assert.equal(c.legs[0].line, 'IR 36');
});

test('connection with a change keeps every leg', () => {
  const c = normalizeConnection(fx('connections-transfer.json').connections[1]);
  assert.equal(c.transfers, 1);
  assert.deepEqual(c.legs.map((l) => l.line), ['S19', 'IC']);
  assert.deepEqual(c.products, ['S19', 'IC']);
  assert.equal(c.legs[1].platform, '17');
  assert.equal(c.legs[1].from, 'Zürich HB');
});

test('platform change and cancellation are detected', () => {
  const raw = structuredClone(fx('connections-baden-zh.json').connections[0]);
  raw.from.prognosis.platform = '4!';
  raw.sections[0].journey.cancelled = true;
  const c = normalizeConnection(raw);
  assert.equal(c.platform, '4');
  assert.equal(c.platformChanged, true);
  assert.equal(c.cancelled, true);
});

test('stationboard entries', () => {
  const d = normalizeDeparture(fx('stationboard-baden.json').stationboard[0]);
  assert.equal(d.line, 'S23');
  assert.equal(d.to, 'Langenthal');
  assert.equal(d.platform, '2');
});

test('line names', () => {
  assert.equal(lineName({ category: 'IC', number: '001408' }), 'IC');
  assert.equal(lineName({ category: 'S', number: '12' }), 'S12');
  assert.equal(lineName({ category: 'IR', number: '36' }), 'IR 36');
  assert.equal(lineName({ category: 'B', number: '1' }), 'Bus 1');
  assert.equal(lineName({ category: 'T', number: '4' }), 'Tram 4');
});

test('client caches and falls back to the last answer when offline', async () => {
  let now = 1_000_000;
  let calls = 0;
  let online = true;
  const body = fx('connections-baden-zh.json');
  _setFetch(async () => {
    calls++;
    if (!online) throw new Error('offline');
    return { ok: true, status: 200, json: async () => body };
  }, () => now);
  const a = await connections('Baden', 'Zürich HB');
  assert.equal(a.data.length, body.connections.length);
  await connections('Baden', 'Zürich HB');
  assert.equal(calls, 1, 'second call within 25 s comes from cache');
  now += 30_000;
  online = false;
  const c = await connections('Baden', 'Zürich HB');
  assert.equal(c.offline, true);
  assert.equal(c.at, 1_000_000);
  await assert.rejects(() => connections('Bern', 'Thun'), OfflineError);
});
