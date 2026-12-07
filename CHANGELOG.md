# Changelog

## 1.1.0 – 2026-12-07
- **On-board mode.** Once your train has left, GleisBlick shows:
  - where to get off, with a countdown and the platform you arrive on
  - your connecting train, with its platform and how many minutes you have to change
  - a warning with the next alternative if a delay makes the change tight
  - "CHANGE NOW" at the change station
  - It starts automatically on the commute and can also be started from the menu. Live data refreshes every minute.
- **Direction by location.** At your work station the way home appears even in the morning (optional, needs location).
- **Better voice recognition.** The station names from your routines are sent to the speech service as a hint.
- The "then" line no longer lists the same train twice.
- English occupancy labels: "2nd / 1st".
- Demo mode for the simulator: `?demo=ride&from=…&to=…&min=…`
- 55 unit tests (was 47).

## 1.0.0 – 2026-12-07
- First release:
  - leave countdown including walk and live delays
  - weekly routines
  - live alerts
  - voice search (DE/EN)
  - trip details and occupancy
  - departure boards
  - bring list
  - offline fallback
