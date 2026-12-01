// Search and filter logic for the flight board. Pure functions, no DOM, so the parking page,
// the flights page and the Node tests all load the same file. A classic script, not a module:
// it attaches to globalThis.FlightFilter so app.js (also a classic script) can call it.
;(function () {
  'use strict'

  // IATA (what the feed sends) to ICAO, so "ual123" finds UA 123. Same table the FlightAware
  // links use; an airline missing here just can't be searched by its ICAO code.
  const AIRLINE_ICAO = {
    AS: 'ASA', // Alaska
    AA: 'AAL', // American
    DL: 'DAL', // Delta
    UA: 'UAL', // United
    WN: 'SWA', // Southwest
    XP: 'VXP', // Avelo
    G4: 'AAY', // Allegiant
  }

  // Extra spellings people type. Each key also gets tried as itself, so these only add
  // matches, never remove them. Keys and values are already normalized. Values are substring
  // matched, so keep them long enough not to hit unrelated names ("las" is inside "alaska").
  const ALIASES = {
    sf: ['sanfrancisco', 'sfo'],
    la: ['losangeles', 'lax'],
    vegas: ['lasvegas'],
    dallas: ['dfw'],
    slc: ['saltlakecity'],
    pdx: ['portland'],
    phx: ['phoenix'],
    den: ['denver'],
    sea: ['seattle'],
    sw: ['southwest', 'wn'],
    swa: ['southwest'],
    cancelled: ['canceled'],
    cancel: ['canceled'],
  }

  function normalize(s) {
    return String(s ?? '')
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
  }

  // Splits on whitespace and drops anything that normalizes to nothing ("-", "&").
  function tokenize(query) {
    return String(query ?? '').split(/\s+/).map(normalize).filter(Boolean)
  }

  // Optimal string alignment distance (Levenshtein plus adjacent swaps), with an early exit
  // once every cell in a row is past `max`.
  function editDistance(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1
    let prev2 = null
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
    for (let i = 1; i <= a.length; i++) {
      const cur = [i]
      let rowMin = i
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1
        let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
        if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1)
        cur.push(v)
        if (v < rowMin) rowMin = v
      }
      if (rowMin > max) return max + 1
      prev2 = prev
      prev = cur
    }
    return prev[b.length]
  }

  function typoBudget(token) {
    if (token.length >= 7) return 2
    if (token.length >= 4) return 1
    return 0
  }

  // Everything a word could match on one flight, normalized once per flight.
  function haystackFor(f) {
    const code = normalize(f.airlineCode)
    const icao = normalize(AIRLINE_ICAO[f.airlineCode] ?? '')
    const num = normalize(f.flightNumber)
    const airline = normalize(f.airline)
    const city = normalize(f.city)
    const fields = [airline, code, icao, num, code + num, icao && icao + num, city, normalize(cityCodeOf(f)), normalize(displayStatus(f))]
      .filter(Boolean)
    // Words for typo matching: each word of the airline and city names, plus the full names.
    const words = new Set([airline, city])
    for (const part of `${f.airline ?? ''} ${f.city ?? ''}`.split(/[^A-Za-z]+/)) {
      const w = normalize(part)
      if (w.length >= 3) words.add(w)
    }
    words.delete('')
    return { fields, words: [...words], code, icao, num, airline }
  }

  function matchesCandidate(c, h) {
    if (h.fields.some((field) => field.includes(c))) return true
    // "united123", "ual12": letters name the airline, digits start the flight number.
    const split = /^([a-z]+)(\d+)$/.exec(c)
    if (split) {
      const [, letters, digits] = split
      const airlineHit = letters === h.code || letters === h.icao || (letters.length >= 3 && h.airline.startsWith(letters))
      if (airlineHit && h.num.startsWith(digits)) return true
    }
    // Typos: compare against each name word, and against its start so a half-typed,
    // misspelled word ("pheon") still counts.
    const budget = typoBudget(c)
    if (budget && /^[a-z]+$/.test(c)) {
      for (const w of h.words) {
        if (editDistance(c, w, budget) <= budget) return true
        if (w.length > c.length && editDistance(c, w.slice(0, c.length), budget) <= budget) return true
      }
    }
    return false
  }

  function tokenMatches(token, h) {
    return [token, ...(ALIASES[token] ?? [])].some((c) => matchesCandidate(c, h))
  }

  // Every word has to match something on the flight. An empty query matches everything.
  function matchesQuery(flight, query) {
    const tokens = Array.isArray(query) ? query : tokenize(query)
    if (!tokens.length) return true
    const h = haystackFor(flight)
    return tokens.every((t) => tokenMatches(t, h))
  }

  // The airport code: from the feed when it sends one, else looked up by city name
  // (airports.js), so "SFO" finds San Francisco rows either way.
  function cityCodeOf(f) {
    return globalThis.Airports?.codeFor(f) || f.cityCode || ''
  }
  // What the City filter keys on: the airport code, else the name.
  function cityKey(f) {
    return cityCodeOf(f) || f.city || ''
  }
  function dirKey(f) {
    return f.type === 'arrival' ? 'A' : 'D'
  }

  // The status the board shows. A flight the airport has finished with shows its outcome: the
  // board's own Arrived/Departed/Canceled when it posted one, or Landed/Departed when the board
  // dropped it past its expected time (`stale`, which is how most flights end).
  function displayStatus(f) {
    if (f.status === 'Canceled') return 'Canceled'
    if (f.status === 'Arrived') return 'Landed'
    if (f.status === 'Departed') return 'Departed'
    if (f.stale) return f.type === 'arrival' ? 'Landed' : 'Departed'
    return f.status || ''
  }
  function isFinished(f) {
    const st = displayStatus(f)
    return st === 'Landed' || st === 'Departed'
  }

  // `null` in any set means "all", which is also what an absent URL param means.
  function emptyFilters() {
    return { q: '', airlines: null, cities: null, dirs: null, statuses: null }
  }

  function isNarrowed(filters) {
    return !!(tokenize(filters.q).length || filters.airlines || filters.cities || filters.dirs || filters.statuses)
  }

  function applyFilters(flights, filters) {
    const tokens = tokenize(filters.q)
    return flights.filter((f) =>
      (!filters.airlines || filters.airlines.has(f.airlineCode)) &&
      (!filters.cities || filters.cities.has(cityKey(f))) &&
      (!filters.dirs || filters.dirs.has(dirKey(f))) &&
      (!filters.statuses || filters.statuses.has(displayStatus(f))) &&
      matchesQuery(f, tokens))
  }

  function listParam(params, name) {
    const raw = params.get(name)
    if (raw === null) return null
    const values = raw.split(',').map((v) => v.trim()).filter(Boolean)
    return values.length ? new Set(values) : null
  }

  function parseFilterParams(search) {
    const params = new URLSearchParams(search)
    const dirs = listParam(params, 'dir')
    if (dirs) for (const d of dirs) if (d !== 'A' && d !== 'D') dirs.delete(d)
    return {
      q: params.get('q') ?? '',
      airlines: listParam(params, 'airline'),
      cities: listParam(params, 'city'),
      dirs: dirs && dirs.size ? dirs : null,
      statuses: listParam(params, 'status'),
    }
  }

  // Rewrites only the board's own params, keeping anything else already in the query string.
  function serializeFilterParams(filters, search = '') {
    const params = new URLSearchParams(search)
    const set = (name, value) => (value ? params.set(name, value) : params.delete(name))
    set('q', filters.q.trim())
    set('airline', filters.airlines ? [...filters.airlines].join(',') : '')
    set('city', filters.cities ? [...filters.cities].join(',') : '')
    set('dir', filters.dirs ? [...filters.dirs].join(',') : '')
    set('status', filters.statuses ? [...filters.statuses].join(',') : '')
    const out = params.toString()
    return out ? `?${out}` : ''
  }

  globalThis.FlightFilter = {
    AIRLINE_ICAO,
    normalize,
    tokenize,
    editDistance,
    matchesQuery,
    cityKey,
    cityCodeOf,
    dirKey,
    displayStatus,
    isFinished,
    emptyFilters,
    isNarrowed,
    applyFilters,
    parseFilterParams,
    serializeFilterParams,
  }
})()
