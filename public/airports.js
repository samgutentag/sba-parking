// Airports SBA flies to, keyed by IATA code, with the city name exactly as the airport's board
// spells it. Two uses: search can match "SFO" even on a row that came without a code, and the
// timeline scales each flight's slope by its straight-line distance from SBA. Coordinates are
// the airports' published reference points. A code missing here still works everywhere; it
// just gets no distance. Classic script: attaches to globalThis.Airports.
;(function () {
  'use strict'

  const SBA = { code: 'SBA', lat: 34.4262, lon: -119.8404 }

  // The first 13 are the airport's official nonstop destinations
  // (flysba.santabarbaraca.gov/flights-and-airlines, checked 2026-12-01). The map always marks
  // these and draws a route only for ones with a flight that day.
  const LIST = [
    ['SFO', 'San Francisco', 37.6213, -122.379],
    ['PHX', 'Phoenix', 33.4342, -112.0116],
    ['DEN', 'Denver', 39.8561, -104.6737],
    ['SLC', 'Salt Lake City', 40.7899, -111.9791],
    ['SAN', 'San Diego', 32.7338, -117.1933],
    ['LAS', 'Las Vegas', 36.084, -115.1537],
    ['SEA', 'Seattle', 47.4502, -122.3088],
    ['LAX', 'Los Angeles', 33.9416, -118.4085],
    ['PDX', 'Portland, OR', 45.5898, -122.5951],
    ['SMF', 'Sacramento', 38.6954, -121.5908],
    ['ORD', 'Chicago-O`Hare', 41.9742, -87.9073],
    ['DFW', 'Dallas - DFW', 32.8998, -97.0403],
    ['OAK', 'Oakland', 37.7126, -122.2197],
    // Not on the airport's destination list; kept so the 2 Newark flights in Oct 2026 history
    // still get a code and distance. Gets a map marker only on a day it has a flight.
    ['EWR', 'Newark', 40.6895, -74.1745, 'occasional'],
  ]

  const byCode = new Map(LIST.map(([code, city, lat, lon, kind]) => [code, { code, city, lat, lon, occasional: kind === 'occasional' }]))
  const byCity = new Map(LIST.map(([code, city]) => [city.toLowerCase(), code]))

  // Great-circle distance in statute miles.
  function milesBetween(a, b) {
    const rad = Math.PI / 180
    const dLat = (b.lat - a.lat) * rad
    const dLon = (b.lon - a.lon) * rad
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2
    return 2 * 3958.8 * Math.asin(Math.sqrt(h))
  }

  function codeFor(flight) {
    return flight.cityCode || byCity.get(String(flight.city ?? '').toLowerCase()) || ''
  }

  // Straight-line miles from SBA, or null for an airport not in the table.
  function milesFromSba(code) {
    const ap = byCode.get(code)
    return ap ? Math.round(milesBetween(SBA, ap)) : null
  }

  globalThis.Airports = { SBA, codeFor, milesFromSba, get: (code) => byCode.get(code) ?? null, all: () => [...byCode.values()] }
})()
