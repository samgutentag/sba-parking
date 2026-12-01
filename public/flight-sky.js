// The flights page's "in the air" card: Map and Timeline tabs over one shared clock. A slider
// moves that clock through the day, Play runs the day in about 30 seconds, and Live snaps back
// to the real time. Each tab is a view (flight-map.js, flight-timeline.js) that draws the same
// flights for whatever time the clock is on.
//
// Only the times at SBA are real. How long each flight is in the air comes from straight-line
// distance (airports.js), so where a plane sits between its two airports is an estimate.
// Classic script: attaches to globalThis.FlightSky. Needs airports.js, flight-filter.js and the
// two view scripts.
;(function () {
  'use strict'
  const FF = globalThis.FlightFilter
  const Airports = globalThis.Airports

  const TICK_MS = 30_000
  const PLAY_DAY_MS = 30_000
  const TAB_KEY = 'sba-flights-sky-tab'
  // Timeline tab hidden for now: the map reads better. Flip this back on to bring back the
  // Map/Timeline tabs; the timeline view itself is untouched.
  const TIMELINE_ENABLED = false
  // Block time from distance: ~30 min of taxi, climb and descent plus ~450 mph in cruise.
  const minutesFor = (miles) => (miles === null ? 60 : 30 + miles / 7.5)

  function el(tag, cls, text) {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text !== undefined) node.textContent = text
    return node
  }

  // One flight, with the stretch of time it's in the air.
  function modelFor(f) {
    const code = FF.cityCodeOf(f)
    const miles = code ? Airports.milesFromSba(code) : null
    const t = Date.parse(f.expectedAt)
    const dur = minutesFor(miles) * 60_000
    const arrival = f.type === 'arrival'
    const from = arrival ? t - dur : t
    const to = arrival ? t : t + dur
    return {
      f, code, miles, arrival, from, to,
      // 0 before it leaves, 1 once it's down, in between while it's flying.
      progress: (nowMs) => Math.max(0, Math.min(1, (nowMs - from) / (to - from))),
    }
  }

  function mount(section, opts) {
    const time = new Intl.DateTimeFormat('en-US', { timeZone: opts.timeZone, hour: 'numeric', minute: '2-digit' })
    const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: opts.timeZone, hour: 'numeric' })

    // ---- DOM ----
    const sub = el('p', 'sub')
    const tabs = el('div', 'seg sky-tabs')
    tabs.setAttribute('role', 'group')
    tabs.setAttribute('aria-label', 'View')
    const head = el('div', 'card-head')
    const titles = el('div')
    titles.append(el('h2', null, 'In the air'), sub)
    // Today / Tomorrow lives here, on the card people look at first. The airport lists
    // tomorrow's flights from mid-afternoon on and nothing further out.
    const dayGroup = el('div', 'seg sky-days')
    dayGroup.setAttribute('role', 'group')
    dayGroup.setAttribute('aria-label', 'Day')
    for (const [i, label] of [[0, 'Today'], [1, 'Tomorrow']]) {
      const b = el('button', null, label)
      b.type = 'button'
      b.dataset.day = String(i)
      b.addEventListener('click', () => opts.onDay?.(i))
      dayGroup.append(b)
    }
    dayGroup.hidden = !opts.onDay
    const headRight = el('div', 'sky-head-right')
    headRight.append(dayGroup, tabs)
    // No title or flight count: the map speaks for itself. The header only shows up when it
    // has controls in it (the day toggle or the Map/Timeline tabs).
    head.append(headRight)

    const stage = el('div', 'sky-stage')
    const callout = el('div', 'tl-callout')
    callout.hidden = true

    const playBtn = el('button', 'tl-play')
    playBtn.type = 'button'
    const range = el('input', 'tl-range')
    Object.assign(range, { type: 'range', min: '0', step: '1', name: 'time' })
    range.setAttribute('aria-label', 'Time of day')
    const clock = el('output', 'tl-clock')
    const liveBtn = el('button', 'tl-live', 'Live')
    liveBtn.type = 'button'
    const scrub = el('div', 'tl-scrub')
    scrub.append(playBtn, range, clock, liveBtn)

    section.replaceChildren(head, stage, scrub)

    // viewMs null means live: follow the real clock.
    const s = { models: [], window: null, dayIndex: 0, viewMs: null, playing: false, raf: 0, active: null, tab: 'map' }
    try { s.tab = TIMELINE_ENABLED && localStorage.getItem(TAB_KEY) === 'timeline' ? 'timeline' : 'map' } catch {}
    tabs.hidden = !TIMELINE_ENABLED
    head.hidden = dayGroup.hidden && tabs.hidden

    const viewNow = () => s.viewMs ?? Date.now()
    const inDay = (ms) => !!s.window && ms >= s.window[0] && ms <= s.window[1]

    // ---- Callout, shared by both views ----
    function placeCallout() {
      if (!s.active) return
      const view = views[s.tab]
      const at = view.anchorFor(s.active)
      if (!at) return hideCallout()
      const stageBox = stage.getBoundingClientRect()
      const viewBox = view.el.getBoundingClientRect()
      const left = at.x + viewBox.left - stageBox.left
      const top = at.y + viewBox.top - stageBox.top
      const maxLeft = stage.clientWidth - callout.offsetWidth - 4
      callout.style.left = `${Math.max(4, Math.min(maxLeft, left - callout.offsetWidth / 2))}px`
      callout.style.top = `${Math.max(4, top - callout.offsetHeight - 16)}px`
    }
    function showCallout(m) {
      const { f, code, miles, arrival } = m
      const exp = time.format(new Date(f.expectedAt))
      const sched = time.format(new Date(f.scheduledAt))
      callout.replaceChildren(
        el('strong', null, `${arrival ? '🛬' : '🛫'} ${f.airline} ${f.flightNumber}`),
        el('div', null, `${arrival ? 'from' : 'to'} ${f.city}${code ? ` (${code})` : ''}`),
        el('div', null, `${arrival ? 'Arrives' : 'Departs'} ${exp}${exp !== sched ? ` (sched ${sched})` : ''}`),
        el('div', `tl-callout-status${f.status === 'Delayed' ? ' is-delayed' : f.status === 'Canceled' ? ' is-canceled' : ''}`, f.status || ''),
        miles !== null ? el('div', 'tl-callout-miles', `${miles.toLocaleString()} mi straight line`) : '',
      )
      callout.hidden = false
      s.active = m
      placeCallout()
    }
    function hideCallout() {
      callout.hidden = true
      s.active = null
    }
    function toggleCallout(m) {
      if (s.active === m) hideCallout()
      else showCallout(m)
    }

    const ctx = { time, hourFmt, showCallout, hideCallout, toggleCallout, placeCallout }
    const views = {
      map: globalThis.FlightMap.create(ctx),
      timeline: globalThis.FlightTimeline.create(ctx),
    }
    stage.append(views.map.el, views.timeline.el, callout)

    for (const [key, label] of [['map', 'Map'], ['timeline', 'Timeline']]) {
      const b = el('button', null, label)
      b.type = 'button'
      b.dataset.tab = key
      b.addEventListener('click', () => setTab(key))
      tabs.append(b)
    }

    // ---- Clock ----
    function renderScrub() {
      const [start, end] = s.window
      const nowMs = Math.max(start, Math.min(end, viewNow()))
      range.max = String(Math.round((end - start) / 60_000))
      range.value = String(Math.round((nowMs - start) / 60_000))
      clock.textContent = time.format(new Date(nowMs))
      const live = s.viewMs === null
      liveBtn.disabled = live || !inDay(Date.now())
      liveBtn.setAttribute('aria-pressed', String(live && inDay(Date.now())))
      // Only touch the button when its state flips. Rewriting its text every animation frame
      // swaps the node under the pointer mid-press, and the browser then drops the click,
      // which is why Pause didn't respond while playing.
      const playLabel = s.playing ? '❚❚' : '▶'
      if (playBtn.textContent !== playLabel) {
        playBtn.textContent = playLabel
        playBtn.setAttribute('aria-label', s.playing ? 'Pause' : 'Play the day')
      }
      range.style.setProperty('--fill', `${(Number(range.value) / Number(range.max)) * 100}%`)
    }

    function position() {
      const nowMs = viewNow()
      const inAir = s.models.filter((m) => { const p = m.progress(nowMs); return p > 0 && p < 1 }).length
      views[s.tab].position(nowMs, s.viewMs === null)
      const n = s.models.length
      const when = s.viewMs === null ? 'now' : `at ${time.format(new Date(nowMs))}`
      const day = s.dayIndex === 0 ? 'today' : 'tomorrow'
      if (!n) {
        sub.textContent = s.dayIndex === 0
          ? 'No flights on the board today.'
          : "Tomorrow's flights aren't posted yet. The airport usually starts listing them around 2 to 3 PM."
      } else {
        sub.textContent = `${n} flight${n === 1 ? '' : 's'} ${day}${inAir ? `, about ${inAir} in the air ${when}` : `, none in the air ${when}`}.`
      }
      placeCallout()
      renderScrub()
    }

    function render() {
      hideCallout()
      if (!s.window) {
        section.hidden = true
        stop()
        return
      }
      section.hidden = false
      for (const b of dayGroup.querySelectorAll('button')) b.setAttribute('aria-pressed', String(Number(b.dataset.day) === s.dayIndex))
      for (const b of tabs.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.tab === s.tab))
      for (const [key, view] of Object.entries(views)) view.el.hidden = key !== s.tab
      // On wide screens the card fills the window (CSS sets --sky-fill), so the map takes the
      // stage's height instead of picking one from its width.
      const fill = getComputedStyle(section).getPropertyValue('--sky-fill').trim() === '1'
      views[s.tab].render(s.models, s.window, stage.clientWidth || 600, fill ? stage.clientHeight : 0)
      position()
    }

    function setTab(key) {
      if (key === s.tab) return
      s.tab = key
      try { localStorage.setItem(TAB_KEY, key) } catch {}
      render()
    }

    function setView(ms) {
      s.viewMs = ms
      position()
    }
    function stop() {
      s.playing = false
      cancelAnimationFrame(s.raf)
      if (s.window) renderScrub()
    }
    function play() {
      const [start, end] = s.window
      if (viewNow() >= end - 60_000) s.viewMs = start // from the end, Play starts the day over
      s.playing = true
      let last = performance.now()
      const stepMs = (end - start) / PLAY_DAY_MS
      const frame = (t) => {
        if (!s.playing) return
        const next = Math.min(end, viewNow() + (t - last) * stepMs)
        last = t
        setView(next)
        if (next >= end) return stop()
        s.raf = requestAnimationFrame(frame)
      }
      s.raf = requestAnimationFrame(frame)
      renderScrub()
    }

    // ---- Events ----
    range.addEventListener('input', () => {
      // Read before stop(): it re-renders the slider from the current clock.
      const ms = s.window[0] + Number(range.value) * 60_000
      stop()
      setView(ms)
    })
    playBtn.addEventListener('click', () => (s.playing ? stop() : play()))
    liveBtn.addEventListener('click', () => {
      stop()
      setView(null)
    })
    document.addEventListener('click', (ev) => { if (s.active && !callout.contains(ev.target)) hideCallout() })
    let resizeTimer
    let lastSize = ''
    new ResizeObserver(() => {
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => {
        const size = `${stage.clientWidth}x${stage.clientHeight}`
        if (stage.clientWidth && size !== lastSize) {
          lastSize = size
          if (s.window) render()
        }
      }, 120)
    }).observe(stage)
    setInterval(() => {
      if (document.visibilityState === 'visible' && s.window && s.viewMs === null) position()
    }, TICK_MS)

    return {
      update({ rows, window, dayIndex }) {
        const dayChanged = !s.window || s.window[0] !== window[0]
        s.models = rows.map(modelFor)
        s.window = window
        s.dayIndex = dayIndex ?? 0
        if (dayChanged) {
          stop()
          // Today follows the clock; another day starts at its first minute.
          s.viewMs = inDay(Date.now()) ? null : window[0]
        }
        render()
      },
    }
  }

  globalThis.FlightSky = { mount }
})()
