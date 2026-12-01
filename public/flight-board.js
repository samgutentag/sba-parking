// The flight board: one day's arrivals and departures, a search box, and a Filters modal.
// Shared by the parking page (where the When picker sets the day) and the flights page (which
// shows its own day picker). Self-contained on purpose: it brings its own time helpers and
// talks to the API only through `api/flights`, so it can move to its own repo unchanged.
// Needs flight-filter.js loaded first.
;(function () {
  'use strict'
  const FF = globalThis.FlightFilter

  const DAYS = 7
  // The airport's board lists tomorrow's flights starting mid-afternoon the day before (2 to
  // 3 PM in our stored history) and never anything further out, so the flights page only
  // offers Today and Tomorrow.
  const PICKER_DAYS = 2
  // Flights stay on the board all day, so the evening board still shows the whole day. A flight
  // the airport has finished with shows its outcome: the board's own Arrived/Departed/Canceled
  // when it posted one, or, when the board just dropped it past its expected time (`stale`, how
  // most flights end), Landed or Departed.
  function finalStatus(f) {
    if (f.status === 'Canceled') return 'Canceled'
    if (f.status === 'Arrived') return 'Landed'
    if (f.status === 'Departed') return 'Departed'
    if (f.stale) return f.type === 'arrival' ? 'Landed' : 'Departed'
    return null
  }
  const STATUS_CLASS = { Delayed: 'status-delayed', Early: 'status-early', Canceled: 'status-canceled' }
  const SEARCH_DEBOUNCE_MS = 150

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue
      if (k === 'class') node.className = v
      else if (k === 'text') node.textContent = v
      else node.setAttribute(k, v === true ? '' : v)
    }
    node.append(...children)
    return node
  }

  // Paper plane rotated to read as landing or taking off, colored with the same tokens as the
  // chart's (currently disabled) flight markers.
  function iconSvg(kind) {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 14, height: 14, class: 'flight-icon', 'aria-hidden': 'true' })) svg.setAttribute(k, v)
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', 'M2 21l21-9L2 3v7l15 2-15 2z')
    path.setAttribute('fill', kind === 'arrival' ? 'var(--flight-arrival)' : 'var(--flight-departure)')
    path.setAttribute('transform', `rotate(${kind === 'arrival' ? 45 : -45} 12 12)`)
    svg.append(path)
    return svg
  }

  function flightAwareUrl(airlineCode, flightNumber) {
    const icao = FF.AIRLINE_ICAO[airlineCode]
    return icao ? `https://www.flightaware.com/live/flight/${icao}${flightNumber}` : null
  }

  function timeHelpers(timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    const partsOf = (ms) => Object.fromEntries(parts.formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
    const offsetMs = (utcMs) => {
      const p = partsOf(utcMs)
      return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(utcMs / 1000) * 1000
    }
    // Local midnight on or after the given instant.
    const nextMidnight = (utcMs) => {
      const p = partsOf(utcMs)
      let guess = Date.UTC(+p.year, +p.month - 1, +p.day)
      guess -= offsetMs(guess)
      if (guess < utcMs) {
        guess = Date.UTC(+p.year, +p.month - 1, +p.day + 1)
        guess -= offsetMs(guess)
      }
      return guess
    }
    // [start, end] of the local day `index` days from today. Walks midnight to midnight so a
    // 23- or 25-hour DST day still lands on the right boundaries.
    const dayWindow = (index, nowMs = Date.now()) => {
      let start = nextMidnight(nowMs - 86400_000 + 1)
      for (let i = 0; i < index; i++) start = nextMidnight(start + 1000)
      return [start, nextMidnight(start + 1000)]
    }
    return {
      dayWindow,
      time: new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }),
      dayLong: new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' }),
      dayShort: new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }),
    }
  }

  function dayLabel(t, index, nowMs = Date.now()) {
    const [start] = t.dayWindow(index, nowMs)
    const noon = new Date(start + 12 * 3600_000)
    if (index === 0) return `Today, ${t.dayShort.format(noon)}`
    if (index === 1) return `Tomorrow, ${t.dayShort.format(noon)}`
    return t.dayLong.format(noon)
  }

  // Options for one modal group: what's on the shown day, plus anything already selected
  // (from a shared link, say) that isn't flying that day, so it can still be unchecked.
  function optionsFor(rows, keyOf, labelOf, selected) {
    const map = new Map()
    for (const f of rows) {
      const key = keyOf(f)
      if (key && !map.has(key)) map.set(key, labelOf(f))
    }
    if (selected) for (const key of selected) if (!map.has(key)) map.set(key, `${key} (not on this day)`)
    return [...map].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label))
  }

  const GROUPS = [
    { id: 'dirs', title: 'Direction', chip: (n) => `${n} only`, keyOf: FF.dirKey, labelOf: (f) => (f.type === 'arrival' ? 'Arrivals' : 'Departures') },
    { id: 'airlines', title: 'Airlines', chip: (n) => `Airlines: ${n}`, keyOf: (f) => f.airlineCode, labelOf: (f) => `${f.airline} (${f.airlineCode})` },
    { id: 'cities', title: 'Cities', chip: (n) => `Cities: ${n}`, keyOf: FF.cityKey, labelOf: (f) => (FF.cityCodeOf(f) ? `${f.city} (${FF.cityCodeOf(f)})` : f.city) },
  ]

  function mount(section, opts) {
    const t = timeHelpers(opts.timeZone)
    const getJson = opts.getJson
    const s = { dayIndex: 0, data: null, filters: FF.parseFilterParams(location.search), seq: 0, error: null }

    // ---- DOM ----
    const sub = el('p', { class: 'sub', 'aria-live': 'polite', text: 'Loading…' })
    const head = el('div', { class: 'card-head' }, el('div', {}, el('h2', { text: 'Flight board' }), sub))
    let dayGroup = null
    if (opts.dayPicker) {
      dayGroup = el('div', { class: 'seg fb-days', role: 'group', 'aria-label': 'Day' })
      for (let i = 0; i < PICKER_DAYS; i++) {
        const b = el('button', { type: 'button', 'data-day': String(i), text: i === 0 ? 'Today' : 'Tomorrow' })
        b.addEventListener('click', () => api.setDay(i))
        dayGroup.append(b)
      }
      head.append(dayGroup)
    }

    const search = el('input', { type: 'search', name: 'q', class: 'fb-search-input', placeholder: 'Search airline, flight, city', 'aria-label': 'Search flights', autocomplete: 'off', spellcheck: 'false' })
    search.value = s.filters.q
    const clearBtn = el('button', { type: 'button', class: 'fb-clear', 'aria-label': 'Clear search', text: '×' })
    const badge = el('span', { class: 'fb-badge', hidden: true })
    const filtersBtn = el('button', { type: 'button', class: 'fb-filters-btn', 'aria-haspopup': 'dialog' }, 'Filters', badge)
    const tools = el('div', { class: 'fb-tools' }, el('div', { class: 'fb-search' }, search, clearBtn), filtersBtn)
    const chips = el('div', { class: 'fb-chips', hidden: true })

    const cols = {}
    const colsWrap = el('div', { class: 'flights-cols', 'data-show': 'arrival' })
    // Phones get a tab bar and one column at a time; wider screens show both side by side and
    // CSS hides the bar.
    const dirTabs = el('div', { class: 'seg fb-dir-tabs', role: 'group', 'aria-label': 'Arrivals or departures' })
    for (const kind of ['arrival', 'departure']) {
      const label = kind === 'arrival' ? 'Arrivals' : 'Departures'
      const heading = el('h3', { id: `fb-${kind}-heading` })
      const table = el('table', { class: 'flights-table', 'aria-labelledby': heading.id })
      const empty = el('p', { class: 'empty', hidden: true })
      const col = el('div', { class: 'flights-col' }, heading, el('div', { class: 'table-wrap' }, table), empty)
      col.dataset.kind = kind
      const tab = el('button', { type: 'button', 'data-kind': kind })
      tab.addEventListener('click', () => {
        colsWrap.dataset.show = kind
        render()
      })
      dirTabs.append(tab)
      cols[kind] = { kind, label, heading, table, empty, col, tab }
      colsWrap.append(col)
    }

    const dialogBody = el('div', { class: 'fb-dialog-body' })
    const resetBtn = el('button', { type: 'button', class: 'fb-reset', text: 'Reset' })
    const doneBtn = el('button', { type: 'submit', class: 'fb-done', text: 'Done' })
    const dialog = el('dialog', { class: 'fb-dialog', 'aria-labelledby': 'fb-dialog-title' },
      el('form', { method: 'dialog' },
        el('h3', { id: 'fb-dialog-title', text: 'Filter flights' }),
        dialogBody,
        el('div', { class: 'fb-dialog-actions' }, resetBtn, doneBtn)))

    section.replaceChildren(head, tools, chips, dirTabs, colsWrap, dialog)

    // ---- State helpers ----
    function visibleRows() {
      if (!s.data) return []
      return s.data.flights
    }

    function writeUrl() {
      const next = location.pathname + FF.serializeFilterParams(s.filters, location.search) + location.hash
      if (next !== location.pathname + location.search + location.hash) history.replaceState(history.state, '', next)
    }

    function setGroup(id, value) {
      s.filters = { ...s.filters, [id]: value }
      writeUrl()
      render()
    }

    // ---- Rendering ----
    function renderColumn(c, rows, { notPosted, narrowed }) {
      c.heading.replaceChildren(iconSvg(c.kind), document.createTextNode(` ${c.label} (${rows.length})`))
      c.table.replaceChildren()
      if (!rows.length) {
        c.empty.hidden = false
        c.empty.replaceChildren()
        if (notPosted) c.empty.textContent = 'None posted yet.'
        else if (narrowed) {
          const clear = el('button', { type: 'button', class: 'linkish', text: 'Clear filters' })
          clear.addEventListener('click', clearAll)
          c.empty.append('No flights match these filters. ', clear)
        } else c.empty.textContent = `No ${c.label.toLowerCase()} ${s.dayIndex === 0 ? 'today' : 'on this day'}.`
        return
      }
      c.empty.hidden = true
      const hr = el('tr')
      for (const col of ['Time', 'Flight', 'City', 'Gate', 'Status']) hr.append(el('th', { scope: 'col', text: col }))
      const tbody = el('tbody')
      for (const f of rows) {
        // Expected time first: that's when the plane actually shows up. The scheduled time
        // rides along underneath whenever the board has revised it.
        const timeTd = el('td', { text: t.time.format(new Date(f.expectedAt)) })
        if (Math.abs(Date.parse(f.expectedAt) - Date.parse(f.scheduledAt)) >= 60_000) {
          timeTd.append(el('span', { class: 'sched', text: `sched ${t.time.format(new Date(f.scheduledAt))}` }))
        }
        const flightLabel = `${f.airline} ${f.flightNumber}`
        const url = flightAwareUrl(f.airlineCode, f.flightNumber)
        const flightTd = el('td', {}, url ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: flightLabel }) : flightLabel)
        const done = finalStatus(f)
        const shownStatus = done ?? f.status
        const statusTd = el('td', { class: STATUS_CLASS[shownStatus] ?? null, text: shownStatus || '–' })
        const code = FF.cityCodeOf(f)
        const cityTd = el('td', { class: 'fb-city' }, f.city, code ? el('span', { class: 'fb-code', text: ` ${code}` }) : '')
        // "Gate" is spelled out only in the two-line phone layout, where the column header is hidden.
        const gateTd = el('td', { class: 'fb-gate' }, el('span', { class: 'fb-gate-label', text: 'Gate ' }), f.gate || '–')
        timeTd.className = 'fb-time'
        flightTd.className = 'fb-flight'
        statusTd.classList.add('fb-status')
        tbody.append(el('tr', { class: done && done !== 'Canceled' ? 'fb-row-done' : null }, timeTd, flightTd, cityTd, gateTd, statusTd))
      }
      c.table.append(el('thead', {}, hr), tbody)
    }

    function renderChips(rows) {
      chips.replaceChildren()
      let count = 0
      for (const g of GROUPS) {
        const sel = s.filters[g.id]
        if (!sel) continue
        count++
        const names = optionsFor(rows, g.keyOf, g.labelOf, sel).filter((o) => sel.has(o.key)).map((o) => o.label.replace(/ \(.*\)$/, ''))
        const text = g.chip(names.length ? names.join(', ') : 'none')
        const chip = el('button', { type: 'button', class: 'fb-chip', 'aria-label': `Remove filter ${text}` }, text, el('span', { 'aria-hidden': 'true', text: ' ×' }))
        chip.addEventListener('click', () => setGroup(g.id, null))
        chips.append(chip)
      }
      if (count > 1 || (count && FF.tokenize(s.filters.q).length)) {
        const all = el('button', { type: 'button', class: 'linkish', text: 'Clear all' })
        all.addEventListener('click', clearAll)
        chips.append(all)
      }
      chips.hidden = !chips.childElementCount
      badge.hidden = !count
      badge.textContent = count ? String(count) : ''
    }

    function renderDialog(rows) {
      dialogBody.replaceChildren()
      for (const g of GROUPS) {
        const sel = s.filters[g.id]
        const options = optionsFor(rows, g.keyOf, g.labelOf, sel)
        if (g.id === 'dirs') {
          for (const k of ['A', 'D']) if (!options.some((o) => o.key === k)) options.push({ key: k, label: k === 'A' ? 'Arrivals' : 'Departures' })
          options.sort((a, b) => a.key.localeCompare(b.key))
        }
        const isOn = (key) => !sel || sel.has(key)
        const allBox = el('input', { type: 'checkbox', name: `${g.id}-all` })
        allBox.checked = options.every((o) => isOn(o.key))
        allBox.indeterminate = !allBox.checked && options.some((o) => isOn(o.key))
        allBox.addEventListener('change', () => setGroup(g.id, allBox.checked ? null : new Set()))
        const list = el('div', { class: 'fb-options' })
        for (const o of options) {
          const box = el('input', { type: 'checkbox', name: g.id, value: o.key })
          box.checked = isOn(o.key)
          box.addEventListener('change', () => {
            const next = new Set(sel ?? options.map((x) => x.key))
            if (box.checked) next.add(o.key)
            else next.delete(o.key)
            // Everything checked is the same as no filter, and keeps the URL clean.
            setGroup(g.id, options.every((x) => next.has(x.key)) ? null : next)
          })
          list.append(el('label', {}, box, ` ${o.label}`))
        }
        dialogBody.append(el('fieldset', {}, el('legend', {}, el('label', { class: 'fb-all' }, allBox, ` ${g.title}`)), list))
      }
    }

    function render() {
      const rows = visibleRows()
      const narrowed = FF.isNarrowed(s.filters)
      const notPosted = !!s.data && s.dayIndex > 0 && s.data.flights.length === 0
      const shown = FF.applyFilters(rows, s.filters)
        .sort((a, b) => Date.parse(a.expectedAt) - Date.parse(b.expectedAt))

      if (s.error) sub.textContent = `Could not load flights (${s.error})`
      else if (!s.data) sub.textContent = 'Loading…'
      else if (notPosted) {
        sub.textContent = s.dayIndex === 1
          ? "Tomorrow's flights aren't posted yet. The airport usually starts listing them around 2 to 3 PM."
          : `Flights for ${dayLabel(t, s.dayIndex)} aren't posted yet. The airport lists each day's flights starting the afternoon before.`
      }
      else if (narrowed) sub.textContent = `${shown.length} of ${rows.length} flight${rows.length === 1 ? '' : 's'} match.`
      // No plain flight count; the subtitle only appears when it has something to say.
      else sub.textContent = ''

      sub.hidden = !sub.textContent
      const dirs = s.filters.dirs
      for (const c of Object.values(cols)) {
        const key = c.kind === 'arrival' ? 'A' : 'D'
        c.col.hidden = !!dirs && !dirs.has(key) && dirs.size > 0
        c.tab.hidden = c.col.hidden
        if (!s.data) continue
        const colRows = shown.filter((f) => f.type === c.kind)
        renderColumn(c, colRows, { notPosted, narrowed })
        c.tab.replaceChildren(iconSvg(c.kind), document.createTextNode(` ${c.label} (${colRows.length})`))
      }
      // If the Direction filter hid the tab that was showing, switch to the one that's left.
      if (cols[colsWrap.dataset.show].col.hidden) {
        const other = Object.values(cols).find((c) => !c.col.hidden)
        if (other) colsWrap.dataset.show = other.kind
      }
      for (const c of Object.values(cols)) c.tab.setAttribute('aria-pressed', String(colsWrap.dataset.show === c.kind))
      clearBtn.hidden = !search.value
      renderChips(rows)
      // The whole day, filtered the same way, for views that also want flights already done.
      opts.onRender?.({
        rows: s.data && !notPosted ? FF.applyFilters(s.data.flights, s.filters) : [],
        window: t.dayWindow(s.dayIndex),
        dayIndex: s.dayIndex,
      })
      if (dialog.open) renderDialog(rows)
    }

    function clearAll() {
      s.filters = FF.emptyFilters()
      search.value = ''
      writeUrl()
      render()
    }

    function fillDays() {
      if (!dayGroup) return
      for (const b of dayGroup.querySelectorAll('button')) {
        const i = Number(b.dataset.day)
        b.setAttribute('aria-pressed', String(i === s.dayIndex))
        b.title = dayLabel(t, i)
      }
    }

    async function load() {
      const seq = ++s.seq
      const [since, until] = t.dayWindow(s.dayIndex)
      try {
        const data = await getJson(`api/flights?since=${Math.floor(since / 1000)}&until=${Math.floor(until / 1000)}`)
        if (seq !== s.seq) return
        s.data = data
        s.error = null
        opts.onData?.(data, s.dayIndex)
      } catch (err) {
        if (seq !== s.seq) return
        s.error = err.message
      }
      fillDays()
      render()
    }

    // ---- Events ----
    let searchTimer
    search.addEventListener('input', () => {
      clearBtn.hidden = !search.value
      clearTimeout(searchTimer)
      searchTimer = setTimeout(() => {
        s.filters = { ...s.filters, q: search.value }
        writeUrl()
        render()
      }, SEARCH_DEBOUNCE_MS)
    })
    clearBtn.addEventListener('click', () => {
      search.value = ''
      s.filters = { ...s.filters, q: '' }
      writeUrl()
      render()
      search.focus()
    })
    filtersBtn.addEventListener('click', () => {
      renderDialog(visibleRows())
      dialog.showModal()
    })
    resetBtn.addEventListener('click', () => {
      s.filters = { ...FF.emptyFilters(), q: s.filters.q }
      writeUrl()
      render()
    })
    // A click on the backdrop lands on the dialog element itself.
    dialog.addEventListener('click', (ev) => { if (ev.target === dialog) dialog.close() })

    const api = {
      setDay(index) {
        const next = Math.max(0, Math.min(DAYS - 1, Number(index) || 0))
        if (next === s.dayIndex) return
        s.dayIndex = next
        s.data = null
        s.error = null
        fillDays()
        render()
        load()
      },
      refresh: load,
      get dayIndex() { return s.dayIndex },
    }
    fillDays()
    render()
    load()
    return api
  }

  globalThis.FlightBoard = { mount, DAYS }
})()
