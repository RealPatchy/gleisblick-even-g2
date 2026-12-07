# GleisBlick – Swiss commute assistant for Even G2

**When do I have to leave? Which platform? Is my train late?** GleisBlick answers that in your glasses, with no taps needed.

Built for the Even Hub challenge *Create with Even Hub: Daily Utility* (Transit · Routines).

## What it does

- **Leave countdown.** "LOS IN 4 MIN" counts down to when you must leave the door. It includes your walking time and the live delay, and skips trains you can no longer catch.
- **Routines by weekly plan.** In the morning it shows the way to work or school, from noon the way home. Days and times are configurable, for example school on Monday and work Tuesday to Friday.
- **Live alerts.** Delays, platform changes ("NEU Gleis 7") and cancellations appear with a `!` and the title flashes.
- **Voice.** Hold the touchpad or R1 ring and say:
  - "Nächster Zug nach Bern", "Next train to Lausanne", "von Baden nach Brugg"
  - "Nach Hause", "Zur Arbeit", "Abfahrten hier", "Gegenrichtung"
  - A short press switches to hands-free listening, which stops when you pause.
- **Details.** Every leg of a trip with platforms and changes, plus occupancy for 1st and 2nd class.
- **Departure boards.** For your start station, or for the nearest stop via location (optional).
- **Bring list.** Shows up to 10 minutes before you have to leave, for example "Abo, Badge, Laptop".
- **Offline fallback.** Shows the last known data, marked "offline – Stand 06:12", while the countdown keeps running.
- **Languages.** German (Swiss spelling) and English.

## Controls

| Gesture | Action |
|---|---|
| Swipe | next / previous connection |
| Tap | menu: details, opposite direction, routines, departures here |
| Double-tap | back |
| Hold | voice command |

## Data & privacy

- Timetable data: **opentransportdata.swiss** via [transport.opendata.ch](https://transport.opendata.ch). It is free, needs no key, and every query is cached for 25 s (fair use).
- Your settings stay on the phone (Even Hub local storage).
- Voice clips go to a Cloudflare Worker (Whisper) only for recognition and are never stored. The code is in `worker/`.
- Location is optional, used only to find the nearest stop, and never stored.

## Develop

```bash
npm install
npm test            # 47 unit tests (parsers, routines, countdown, real API fixtures)
npm run dev         # http://localhost:5173
npx evenhub-simulator "http://localhost:5173/?home=Wettingen&work=Baden&lang=de"
npm run pack        # GleisBlick.ehpk
```

To use your own speech worker, run `STT_URL=https://your-worker.workers.dev/stt node build.mjs`.

## License

MIT © Patchy
