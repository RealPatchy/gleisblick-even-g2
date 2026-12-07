// Turns a transcript (German or English) into a GleisBlick command.

export type Command =
  | { type: 'to'; dest: string; from?: string }
  | { type: 'routine'; which: 'work' | 'home' }
  | { type: 'board'; station?: string }
  | { type: 'reverse' }
  | { type: 'start' }
  | { type: 'unknown'; text: string };

// Whisper sometimes "hears" these in silence or adds them as politeness.
const NOISE = /^(?:danke(?: schön| fürs zuschauen)?|vielen dank|thank you(?: for watching)?|thanks|untertitel.*|okay|ok|ja|nein|hmm+|äh+|you)$/;

function clean(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFC')
    .replace(/[“”"'„.,!?;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:(?:ok|okay|hey|hallo|also|so|bitte|please|äh|ähm|uh|um)\s+)+/, '')
    .replace(/(?:\s+(?:bitte|please|danke|thanks|thank you))+$/, '')
    .trim();
}

/** Capitalise station words the way the API likes them ("zürich hb" -> "Zürich HB"). */
export function stationCase(s: string): string {
  return s
    .split(' ')
    .map((w) => (/^(hb|sbb|ch)$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ')
    .trim();
}

const HOME = /^(?:(?:ich will |i want to |take me |bring mich )?(?:nach hause|nachhause|heim(?:weg|fahrt)?|go home|home|zuhause|zu hause|dachhauser?|nach hauser?|na hause|hause|hauser|house))$/;
const WORK = /^(?:(?:ich will |i want to |take me |bring mich )?(?:zur arbeit|zum geschäft|zur schule|zum job|ins büro|to work|to school|to the office|work|arbeit|schule))$/;
const REVERSE = /^(?:gegenrichtung|andere richtung|rückweg|rückfahrt|zurück|other direction|opposite direction|return(?: trip)?|way back)$/;
const START = /^(?:start|übersicht|hauptseite|pendeln|meine routine|routine|overview|main|commute|my commute)$/;
const BOARD = /^(?:abfahrten|abfahrt|abfahrtstafel|anzeigetafel|departures?|departure board|what leaves here|was fährt hier|was fährt ab)(?:\s+(?:hier|here|ab|in|von|from|at)\s*(.*))?$/;

// "nächster zug nach X", "next train to X", "wie komme ich nach X", "von A nach B", ...
const VEHICLE = '(?:zug|bus|tram|s-bahn|verbindung|zugverbindung|train|connection|ride|way)';
const TO_PATTERNS: RegExp[] = [
  /^(?:von|ab)\s+(.+?)\s+nach\s+(.+)$/,
  /^from\s+(.+?)\s+to\s+(.+)$/,
];
const DEST_PATTERNS: RegExp[] = [
  new RegExp(`^(?:wann fährt |wann geht )?(?:der |die |das )?(?:nächste[rns]? |erste[rns]? |letzte[rns]? )?${VEHICLE}\\s+(?:nach|zum|zur|in die|richtung)\\s+(.+)$`),
  /^(?:wie komme ich|wie kommt man|ich will|ich muss|fahre|fahren)\s+(?:nach|zum|zur)\s+(.+?)(?:\s+(?:fahren|kommen))?$/,
  new RegExp(`^(?:when is |when's )?(?:the )?(?:next |first |last )?${VEHICLE}\\s+(?:to|for|towards)\\s+(.+)$`),
  /^(?:how do i get|how to get|get me|take me|i need to get|i want to go|go|going)\s+to\s+(.+)$/,
  /^(?:nach|richtung|to)\s+(.+)$/,
];

export function parseCommand(raw: string): Command {
  const t = clean(raw);
  if (!t || NOISE.test(t)) return { type: 'unknown', text: raw.trim() };
  if (HOME.test(t)) return { type: 'routine', which: 'home' };
  if (WORK.test(t)) return { type: 'routine', which: 'work' };
  if (REVERSE.test(t)) return { type: 'reverse' };
  if (START.test(t)) return { type: 'start' };
  const b = BOARD.exec(t);
  if (b) {
    const st = (b[1] ?? '').replace(/^(?:hier|here)$/, '').trim();
    return st ? { type: 'board', station: stationCase(st) } : { type: 'board' };
  }
  for (const re of TO_PATTERNS) {
    const m = re.exec(t);
    if (m) return { type: 'to', from: stationCase(m[1]), dest: stationCase(m[2]) };
  }
  for (const re of DEST_PATTERNS) {
    const m = re.exec(t);
    if (m) {
      const dest = m[1].trim();
      if (HOME.test(dest) || /^(?:hause|home)$/.test(dest)) return { type: 'routine', which: 'home' };
      if (/^(?:arbeit|schule|work|school|büro|office)$/.test(dest)) return { type: 'routine', which: 'work' };
      return { type: 'to', dest: stationCase(dest) };
    }
  }
  // Lenient fallback: first word clipped or extra words in front ("öster zug nach zürich").
  const loose = new RegExp(`(?:^|\\s)(?:${VEHICLE}\\s+)?(?:nach|to|richtung|towards)\\s+(.+)$`).exec(t);
  if (loose && loose[1].split(' ').length <= 4) {
    const dest = loose[1].trim();
    if (/^(?:hause|home|house)$/.test(dest)) return { type: 'routine', which: 'home' };
    if (/^(?:arbeit|schule|work|school)$/.test(dest)) return { type: 'routine', which: 'work' };
    return { type: 'to', dest: stationCase(dest) };
  }
  // A bare place name ("Bern", "Zürich HB") is a destination.
  const words = t.split(' ');
  if (words.length <= 3 && /^[a-zà-ÿ0-9 .\-]+$/i.test(t) && !/^(?:und|and|the|der|die|das)$/.test(t)) {
    return { type: 'to', dest: stationCase(t) };
  }
  return { type: 'unknown', text: raw.trim() };
}
