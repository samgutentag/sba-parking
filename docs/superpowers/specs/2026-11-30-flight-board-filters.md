# Flight board: follow the When day, plus search and filters

Status: draft, waiting on review. 2026-11-30.

## Goal

The flight board shows the day picked in the When picker, and you can narrow it with one search box
and a Filters modal (airlines, cities, arrivals/departures). Everything is shown by default.

## Decisions already made

| Topic | Decision |
|---|---|
| Future days | Real data or nothing. No "usual schedule", no borrowing last week's flights. |
| Hour picker | Does not touch the board. The board follows the day only. |
| Multi-word search | Every word must match (AND), with fuzzy matching that leans toward more results. |
| Origin vs destination | One City list. It applies to both columns. |
| Persistence | URL query string only. No localStorage. |

## 1. Board follows the When day

- **Now / today:** unchanged. Live board for today's local calendar day, done flights drop 30 minutes
  after their expected time.
- **A future day:** fetch `api/flights?since=<local midnight>&until=<next local midnight>` for that
  day. If stored rows exist (the airport sometimes posts early), show them as-is. If there are none,
  both columns show one line: "Flights for Tue, Dec 2 aren't posted yet. The airport's board only
  lists today's flights." No placeholder rows, no estimates.
- The 30-minute drop rule applies only to today.
- Changing the hour does not refetch or re-render the board.
- The board fetch moves out of `loadHistory()` (`public/app.js:1370`) into its own `loadFlightsBoard(day)`
  so a chart range change no longer refetches flights and a day change no longer refetches history.
  The chart overlay keeps its own today-window fetch.

## 2. Search box

One text input above the board, with a clear (x) button. Filters as you type (debounced ~150 ms).

**Matching rules.** Split the query on whitespace. A flight is shown only if every word matches it.
Each word is normalized (lowercase, accents stripped, anything not a letter or digit removed) and
counts as a match if any of these hit:

1. **Substring** of any normalized field: airline name, airline code (`UA`), ICAO code (`UAL`),
   flight number, airline code + number (`ua123`), city, city code, status (`delayed`, `canceled`).
2. **Letters + digits split:** `ua123`, `UA-123`, `ual123` split into a code part and a number part.
   Matches when the code part matches the airline code or ICAO code and the number part is a prefix of
   the flight number. So `ua123` matches `UA 123` and `UA 1234`.
3. **Aliases:** a small table, e.g. `united`/`ua`, `southwest`/`wn`/`sw`, `sf`/`sfo`, `la`/`lax`,
   `vegas`/`las`, `slc`, `ohare`/`ord`, `dfw`, `phx`. Built from the cities and airlines the feed
   actually sends today; unknown words just fall through to the other rules.
4. **Typo tolerance:** words of 4+ characters may be 1 edit off a word in the airline or city name
   (`unted`, `pheonix`); 7+ characters may be 2 edits off.

Example: `united UA123` matches United flight 123: `united` by substring, `UA123` by the split rule.

## 3. Filters modal

- A **Filters** button next to the search box, with a count badge when anything is narrowed.
- Opens a native `<dialog>` with three groups of checkboxes, all checked by default:
  - **Direction:** Arrivals, Departures (unchecking one hides that column).
  - **Airlines:** each airline on the shown day, plus any airline in the URL that isn't there that day.
  - **Cities:** same rule. One list covers both origins (arrivals) and destinations (departures).
- Each group has an "All" toggle. The modal has **Reset** and **Done**. Changes apply live.
- Applied filters show as removable chips under the search box. Search and modal filters combine with AND.
- The board subtitle reads "12 of 62 flights match" while anything is narrowed.
- No match: "No flights match these filters." with a Clear filters link.

## 4. URL state

- Params: `q` (search text), `airline` (codes, comma-separated), `city` (city codes), `dir`
  (`A` or `D`). Absent param means "all".
- Example: `?q=ua123` or `?airline=UA,WN&city=PHX&dir=D`.
- Written with `history.replaceState` (no back-button spam). Read once on load.
- Unknown values are kept (so a shared link still works on a day that flight isn't flying) but match nothing.
- The When day stays out of the URL for now (it isn't there today either).

## 5. Data and API

- `/api/flights` gains `cityCode` (already stored as `city_code`). Additive, internal endpoint,
  not the public v1 API, so no v1 contract change.
- No schema change, no new poller work.

## 6. Code layout and tests

- `public/flight-filter.js`: pure functions (`normalize`, `matchesQuery`, `applyFilters`,
  `parseFilterParams`, `serializeFilterParams`). Attaches to `globalThis.FlightFilter` so the classic
  `app.js` script and a Node test can both load it.
- `test/flight-filter.test.ts` run by Node's built-in `node --test`. New `"test"` script in
  `package.json`. No new dependencies.
- Test cases include: `united UA123`, `ua 123`, `ual123`, `pheonix`, `sf`, `vegas delta`, empty query,
  URL round-trip, unknown URL values.

## Out of scope

- Filtering the board by hour or time window.
- Any estimated or "usual" schedule.
- Flight markers on the chart (still disabled).
- Putting the When day in the URL.

## Rough effort

About 1.5 to 2 hours: matcher + tests (~45 min), day-following fetch (~20 min), search box, modal,
chips and URL (~45 min), browser check at phone width (~15 min).
