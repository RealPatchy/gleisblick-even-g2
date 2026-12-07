# GleisBlick – Swiss commute assistant for Even G2

**When do I have to leave? Which platform? Is my train late?** GleisBlick answers that in your glasses, with no taps needed.

Built for the Even Hub challenge *Create with Even Hub: Daily Utility* (Transit · Routines).

![GleisBlick demo in the Even Hub simulator](store/demo.gif)

## What it does

- **Leave countdown.** "LOS IN 4 MIN" counts down to when you must leave the door. It includes your walking time and the live delay, and skips trains you can no longer catch.
- **Routines by weekly plan.** In the morning it shows the way to work or school, from noon the way home. Days and times are configurable, for example school on Monday and work Tuesday to Friday.
- **Live alerts.** Delays, platform changes ("NEU Gleis 7") and cancellations appear with a `!` and the title flashes.
- **Voice.** Your own station names are sent along as a hint, so Swiss names are recognised reliably ("Wettingen", not "Metzingen"). Hold the touchpad or R1 ring and say:
  - "Nächster Zug nach Bern", "Next train to Lausanne", "von Baden nach Brugg"
  - "Nach Hause", "Zur Arbeit", "Abfahrten hier", "Gegenrichtung"
  - A short press switches to hands-free listening, which stops when you pause.
- **On-board mode (new in 1.1).** Once your train leaves, the card switches by itself. It shows where to get off ("Get off: Olten 18:24 in 6'"), the platform you arrive on, and your connecting train with its platform and how many minutes you have to change.
  - If a delay makes the change tight, a warning appears with the next alternative.
  - At the change station it says "CHANGE NOW" with the platform.
  - You can also start it from the menu ("I'm on the train").
- **Direction by location (new in 1.1).** If you're standing at your work station, the way home shows up even in the morning. This needs location, which is optional; otherwise the time of day decides.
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
npm test            # 55 unit tests (parsers, routines, countdown, real API fixtures)
npm run dev         # http://localhost:5173
npx evenhub-simulator "http://localhost:5173/?home=Wettingen&work=Baden&lang=de"
npm run pack        # GleisBlick.ehpk
```

Demo of the on-board mode in the simulator (shifts the app clock into a real trip):

```bash
npx evenhub-simulator "http://localhost:5173/?demo=ride&from=Wettingen&to=Bern&min=12&lang=en"
```

To use your own speech worker, run `STT_URL=https://your-worker.workers.dev/stt node build.mjs`.

## License

MIT © Patchy
