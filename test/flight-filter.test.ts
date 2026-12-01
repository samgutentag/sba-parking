import { test } from 'node:test'
import assert from 'node:assert/strict'

await import('../public/airports.js')
await import('../public/flight-filter.js')
const FF = (globalThis as any).FlightFilter

const flight = (airline: string, airlineCode: string, flightNumber: string, city: string, cityCode: string, type = 'departure', status = 'On time') =>
  ({ airline, airlineCode, flightNumber, city, cityCode, type, status })

const UA123 = flight('United', 'UA', '123', 'San Francisco', 'SFO')
const UA1234 = flight('United', 'UA', '1234', 'Denver', 'DEN', 'arrival')
const WN55 = flight('Southwest', 'WN', '55', 'Las Vegas', 'LAS')
const AA9 = flight('American', 'AA', '9', 'Phoenix', 'PHX', 'arrival', 'Delayed')
const DL7 = flight('Delta', 'DL', '7', 'Salt Lake City', 'SLC')
const AS3 = flight('Alaska', 'AS', '3', 'Portland, OR', 'PDX')
const ORD = flight('United', 'UA', '600', 'Chicago-O`Hare', 'ORD')
const ALL = [UA123, UA1234, WN55, AA9, DL7, AS3, ORD]

const hits = (q: string) => ALL.filter((f) => FF.matchesQuery(f, q))

test('empty query matches everything', () => {
  assert.equal(hits('').length, ALL.length)
  assert.equal(hits('   ').length, ALL.length)
})

test('"united UA123" finds UA 123, and UA 1234 since numbers match by prefix', () => {
  assert.deepEqual(hits('united UA123'), [UA123, UA1234])
})

test('code and number in any spelling', () => {
  for (const q of ['ua 123', 'UA-123', 'ua123', 'ual123', 'united123']) assert.ok(hits(q).includes(UA123), q)
})

test('every word has to match', () => {
  assert.deepEqual(hits('united denver'), [UA1234])
  assert.deepEqual(hits('southwest denver'), [])
})

test('aliases', () => {
  assert.deepEqual(hits('sf'), [UA123])
  assert.deepEqual(hits('vegas'), [WN55])
  assert.deepEqual(hits('ohare'), [ORD])
  assert.ok(hits('sw').includes(WN55))
})

test('airport codes come from the table when the row has none', () => {
  const noCode = flight('United', 'UA', '42', 'San Francisco', '')
  assert.ok(FF.matchesQuery(noCode, 'sfo'))
  assert.equal(FF.cityKey(noCode), 'SFO')
})

test('city codes and status words', () => {
  assert.deepEqual(hits('phx'), [AA9])
  assert.deepEqual(hits('delayed'), [AA9])
})

test('typos', () => {
  assert.deepEqual(hits('pheonix'), [AA9])
  assert.ok(hits('unted').includes(UA123))
  assert.ok(hits('southwset').includes(WN55))
  assert.deepEqual(hits('pheon'), [AA9])
})

test('short words get no typo tolerance', () => {
  assert.deepEqual(hits('qx'), [])
})

test('applyFilters combines search with the modal lists', () => {
  const f = { q: 'united', airlines: null, cities: new Set(['DEN']), dirs: new Set(['A']) }
  assert.deepEqual(FF.applyFilters(ALL, f), [UA1234])
  assert.deepEqual(FF.applyFilters(ALL, FF.emptyFilters()), ALL)
})

test('URL round trip keeps other params', () => {
  const f = { q: 'ua 123', airlines: new Set(['UA', 'WN']), cities: new Set(['PHX']), dirs: new Set(['D']) }
  const s = FF.serializeFilterParams(f, '?keep=1')
  assert.equal(s, '?keep=1&q=ua+123&airline=UA%2CWN&city=PHX&dir=D')
  const back = FF.parseFilterParams(s)
  assert.equal(back.q, 'ua 123')
  assert.deepEqual([...back.airlines], ['UA', 'WN'])
  assert.deepEqual([...back.cities], ['PHX'])
  assert.deepEqual([...back.dirs], ['D'])
  assert.equal(FF.serializeFilterParams(FF.emptyFilters(), '?keep=1'), '?keep=1')
})

test('unknown URL values are kept but match nothing; bad dir values are dropped', () => {
  const f = FF.parseFilterParams('?airline=ZZ&dir=X')
  assert.deepEqual([...f.airlines], ['ZZ'])
  assert.equal(f.dirs, null)
  assert.deepEqual(FF.applyFilters(ALL, f), [])
})

test('status search uses the status the board shows, British spelling too', () => {
  const canceled = flight('Southwest', 'WN', '3809', 'Las Vegas', 'LAS', 'departure', 'Canceled')
  const gone = { ...flight('United', 'UA', '5740', 'San Francisco', 'SFO', 'arrival', 'On time'), stale: true }
  const rows = [...ALL, canceled, gone]
  assert.deepEqual(rows.filter((f) => FF.matchesQuery(f, 'cancelled')), [canceled])
  assert.deepEqual(rows.filter((f) => FF.matchesQuery(f, 'landed')), [gone])
  assert.equal(FF.displayStatus(gone), 'Landed')
})

test('status filter round-trips through the URL', () => {
  const f = { ...FF.emptyFilters(), statuses: new Set(['Delayed']) }
  assert.deepEqual(FF.applyFilters(ALL, f), [AA9])
  const s = FF.serializeFilterParams(f, '')
  assert.equal(s, '?status=Delayed')
  assert.deepEqual([...FF.parseFilterParams(s).statuses], ['Delayed'])
})
