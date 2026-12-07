import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from '../build-test/voice.js';

const cases = [
  ['Nächster Zug nach Zürich.', { type: 'to', dest: 'Zürich' }],
  ['Wann fährt der nächste Zug nach Bern?', { type: 'to', dest: 'Bern' }],
  ['Next train to Lausanne.', { type: 'to', dest: 'Lausanne' }],
  ['Verbindung nach Wettingen', { type: 'to', dest: 'Wettingen' }],
  ['Zug nach Zürich HB bitte', { type: 'to', dest: 'Zürich HB' }],
  ['Von Baden nach Brugg', { type: 'to', from: 'Baden', dest: 'Brugg' }],
  ['from Bern to Thun', { type: 'to', from: 'Bern', dest: 'Thun' }],
  ['Wie komme ich nach Aarau?', { type: 'to', dest: 'Aarau' }],
  ['How do I get to Basel SBB', { type: 'to', dest: 'Basel SBB' }],
  ['Bern', { type: 'to', dest: 'Bern' }],
  ['Nach Hause.', { type: 'routine', which: 'home' }],
  ['Dachhauser.', { type: 'routine', which: 'home' }],
  ['Go home', { type: 'routine', which: 'home' }],
  ['HAUSE', { type: 'routine', which: 'home' }],
  ['Zug nach Hause', { type: 'routine', which: 'home' }],
  ['Zur Arbeit', { type: 'routine', which: 'work' }],
  ['Zur Schule', { type: 'routine', which: 'work' }],
  ['Next train to work', { type: 'routine', which: 'work' }],
  ['Abfahrten', { type: 'board' }],
  ['Abfahrten hier', { type: 'board' }],
  ['Departures from Olten', { type: 'board', station: 'Olten' }],
  ['Gegenrichtung', { type: 'reverse' }],
  ['Rückweg', { type: 'reverse' }],
  ['Übersicht', { type: 'start' }],
  ['Öster Zug nach Zürich.', { type: 'to', dest: 'Zürich' }],
  ['und dann nach Hause', { type: 'routine', which: 'home' }],
  ['Mhm, the train to Geneva', { type: 'to', dest: 'Geneva' }],
];

for (const [input, want] of cases) {
  test(`parse: ${input}`, () => assert.deepEqual(parseCommand(input), want));
}

test('noise and long chatter are not commands', () => {
  for (const s of ['Danke.', 'Thank you for watching!', '', 'Ich habe heute keine Lust auf gar nichts mehr ehrlich']) {
    assert.equal(parseCommand(s).type, 'unknown', s);
  }
});
