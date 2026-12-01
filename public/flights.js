// Boot for the flights-only page (/sba-flights/): the shared flight board with its own day
// picker, plus a one-line poller status in the header.
'use strict'

const TIME_ZONE = 'America/Los_Angeles'
const REFRESH_MS = 60_000
// "Checked N min ago" sits at the right of the flight board's header.
const sourceLine = document.createElement('p')
sourceLine.className = 'fb-checked'
sourceLine.setAttribute('aria-live', 'polite')
sourceLine.textContent = 'Loading…'
const sourceLines = [sourceLine]

async function getJson(url) {
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) {
    const detail = await res.json().then((b) => b?.error, () => null)
    throw new Error(detail || `${url} -> HTTP ${res.status}`)
  }
  return res.json()
}

function ago(iso) {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  return `${Math.round(m / 60)} h ago`
}

function renderSource(poller) {
  const when = poller?.lastPollAt && `Checked ${ago(poller.lastPollAt)}`
  const text = !when
    ? 'Waiting for the first check of the airport board.'
    : poller.lastPollOk ? when : `${when}, but the airport board didn't answer. Showing the last good copy.`
  for (const line of sourceLines) line.textContent = text
}

// Today only for now. Passing onDay (e.g. `onDay: (i) => board.setDay(i)`) brings back the
// Today/Tomorrow toggle on the map card.
const sky = FlightSky.mount(document.getElementById('sky'), { timeZone: TIME_ZONE })
const board = FlightBoard.mount(document.getElementById('flights-board'), {
  timeZone: TIME_ZONE,
  getJson,
  onData: (data) => renderSource(data.poller),
  onRender: (view) => sky.update(view),
})
document.querySelector('#flights-board .card-head')?.append(sourceLine)

setInterval(() => {
  if (document.visibilityState === 'visible') board.refresh()
}, REFRESH_MS)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') board.refresh()
})

// "About the data" opens a dialog; a click on the backdrop closes it too.
const aboutDialog = document.getElementById('about-dialog')
document.getElementById('about-open')?.addEventListener('click', () => aboutDialog?.showModal())
aboutDialog?.addEventListener('click', (ev) => { if (ev.target === aboutDialog) aboutDialog.close() })
