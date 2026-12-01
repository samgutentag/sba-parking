// The flights page's day timeline: one flat line for the day, every flight a 🛬 or 🛫 on its
// own curved path. Arrivals glide down from the upper left and touch the line at their expected
// time; departures leave the line at theirs and climb away to the right. Path length and height
// scale with the straight-line distance to the other airport (airports.js), so a Chicago flight
// is a long, high arc and a Los Angeles hop is a short, low one. Only the times on the line are
// real; where a plane sits along its path between those is an estimate from distance.
//
// A scrubber under the timeline moves "now" through the day; Play runs the whole day in about
// half a minute. Live snaps back to the real time.
// Classic script: attaches to globalThis.FlightTimeline. Needs airports.js and flight-filter.js.
;(function () {
  'use strict'
  const FF = globalThis.FlightFilter
  const Airports = globalThis.Airports
  const NS = 'http://www.w3.org/2000/svg'

  const HEIGHT = 230
  const AXIS_Y = 196
  const PAD_X = 18
  const MIN_WIDTH = 1080 // ~44 px an hour; narrower screens scroll the timeline sideways
  const TICK_MS = 30_000
  const PLAY_DAY_MS = 30_000 // Play runs a whole day in this long
  // Block time from distance: ~30 min of taxi, climb and descent plus ~450 mph in cruise.
  // Only used to draw the path, never shown as a time.
  const minutesFor = (miles) => (miles === null ? 60 : 30 + miles / 7.5)
  const riseFor = (miles) => 38 + Math.min(1, (miles ?? 300) / 1800) * 128

  function svg(tag, attrs = {}) {
    const node = document.createElementNS(NS, tag)
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
    return node
  }
  function el(tag, cls, text) {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text !== undefined) node.textContent = text
    return node
  }

  // Point on a cubic Bézier at t in [0, 1].
  function bezier([p0, p1, p2, p3], t) {
    const u = 1 - t
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t
    return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y }
  }

  function mount(section, opts) {
    const time = new Intl.DateTimeFormat('en-US', { timeZone: opts.timeZone, hour: 'numeric', minute: '2-digit' })
    const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: opts.timeZone, hour: 'numeric' })
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')

    // ---- DOM ----
    const sub = el('p', 'sub')
    const scroller = el('div', 'tl-scroll')
    const callout = el('div', 'tl-callout')
    callout.hidden = true
    const wrap = el('div', 'tl-wrap')
    wrap.append(scroller, callout)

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

    const head = el('div', 'card-head')
    const titles = el('div')
    titles.append(el('h2', null, 'The day in the air'), sub)
    head.append(titles)
    section.replaceChildren(head, wrap, scrub)

    // viewMs null means live: follow the real clock.
    const s = { rows: [], window: null, planes: [], scrolledToNow: false, width: 0, active: null, viewMs: null, playing: false, raf: 0 }

    const viewNow = () => s.viewMs ?? Date.now()
    const inDay = (ms) => s.window && ms >= s.window[0] && ms <= s.window[1]

    function x(ms) {
      const [start, end] = s.window
      return PAD_X + ((ms - start) / (end - start)) * (s.width - PAD_X * 2)
    }

    function geometry(f) {
      const code = FF.cityCodeOf(f)
      const miles = code ? Airports.milesFromSba(code) : null
      const t = Date.parse(f.expectedAt)
      const dur = minutesFor(miles) * 60_000
      const rise = riseFor(miles)
      const arrival = f.type === 'arrival'
      const from = arrival ? { t: t - dur, y: AXIS_Y - rise } : { t, y: AXIS_Y }
      const to = arrival ? { t, y: AXIS_Y } : { t: t + dur, y: AXIS_Y - rise }
      return { f, code, miles, arrival, from, to }
    }

    // Control points for an S-curve: level at cruise height, then a smooth descent that meets
    // the line flat (arrivals), or a flat takeoff roll that climbs and levels off (departures).
    function curveFor(g) {
      const x0 = x(g.from.t), x1 = x(g.to.t), dx = x1 - x0
      return [
        { x: x0, y: g.from.y },
        { x: x0 + dx * 0.45, y: g.from.y },
        { x: x0 + dx * 0.55, y: g.to.y },
        { x: x1, y: g.to.y },
      ]
    }

    function placement(plane, nowMs) {
      const g = plane.g
      const p = Math.max(0, Math.min(1, (nowMs - g.from.t) / (g.to.t - g.from.t)))
      const pt = bezier(plane.curve, p)
      // Tilt the glyph a little with the curve's slope at this point, on top of the angle the
      // 🛬/🛫 glyph is already drawn at.
      const ahead = bezier(plane.curve, Math.min(1, p + 0.02))
      const behind = bezier(plane.curve, Math.max(0, p - 0.02))
      const slope = (Math.atan2(ahead.y - behind.y, ahead.x - behind.x) * 180) / Math.PI
      const baked = g.arrival ? 30 : -30
      const onGround = (g.arrival && p >= 1) || (!g.arrival && p <= 0)
      const gone = !g.arrival && p >= 1
      const waiting = g.arrival && p <= 0
      return {
        px: pt.x,
        py: pt.y,
        rotate: onGround || gone || waiting ? 0 : Math.max(-25, Math.min(25, slope - baked)),
        state: gone ? 'gone' : waiting ? 'waiting' : onGround ? 'ground' : 'air',
      }
    }

    function showCallout(plane) {
      const { f, code, miles, arrival } = plane.g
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
      const left = plane.pos.px - scroller.scrollLeft
      const maxLeft = wrap.clientWidth - callout.offsetWidth - 4
      callout.style.left = `${Math.max(4, Math.min(maxLeft, left - callout.offsetWidth / 2))}px`
      callout.style.top = `${Math.max(4, plane.pos.py - callout.offsetHeight - 16)}px`
      s.active = plane
    }
    function hideCallout() {
      callout.hidden = true
      s.active = null
    }

    function renderScrub() {
      const [start, end] = s.window
      const nowMs = viewNow()
      range.max = String(Math.round((end - start) / 60_000))
      range.value = String(Math.round((Math.max(start, Math.min(end, nowMs)) - start) / 60_000))
      clock.textContent = time.format(new Date(Math.max(start, Math.min(end, nowMs))))
      const live = s.viewMs === null
      liveBtn.disabled = live || !inDay(Date.now())
      liveBtn.setAttribute('aria-pressed', String(live && inDay(Date.now())))
      playBtn.textContent = s.playing ? '❚❚' : '▶'
      playBtn.setAttribute('aria-label', s.playing ? 'Pause' : 'Play the day')
      // Colors the track up to the thumb.
      range.style.setProperty('--fill', `${(Number(range.value) / Number(range.max)) * 100}%`)
    }

    function positionPlanes() {
      const nowMs = viewNow()
      let inAir = 0
      for (const plane of s.planes) {
        const pos = placement(plane, nowMs)
        plane.node.setAttribute('transform', `translate(${pos.px.toFixed(1)} ${pos.py.toFixed(1)})`)
        plane.glyph.setAttribute('transform', `rotate(${pos.rotate.toFixed(1)})`)
        if (plane.node.dataset.state !== pos.state) plane.node.dataset.state = pos.state
        plane.pos = pos
        if (pos.state === 'air') inAir++
      }
      const showNow = inDay(nowMs)
      s.nowLine.style.display = showNow ? '' : 'none'
      if (showNow) s.nowLine.setAttribute('transform', `translate(${x(nowMs).toFixed(1)} 0)`)
      s.nowLabel.textContent = s.viewMs === null ? 'Now' : time.format(new Date(nowMs))
      const n = s.rows.length
      const when = s.viewMs === null ? 'now' : `at ${time.format(new Date(nowMs))}`
      sub.textContent = `${n} flight${n === 1 ? '' : 's'}${inAir ? `, about ${inAir} in the air ${when}` : ''}. Tap a plane for details.`
      if (s.active) showCallout(s.active)
      renderScrub()
    }

    // Keeps the "now" line in view while scrubbing or playing on a narrow screen.
    function followNow() {
      if (scroller.scrollWidth <= scroller.clientWidth) return
      const nowX = x(viewNow())
      const left = scroller.scrollLeft, right = left + scroller.clientWidth
      if (nowX < left + 40 || nowX > right - 40) scroller.scrollLeft = Math.max(0, nowX - scroller.clientWidth / 3)
    }

    function setView(ms) {
      s.viewMs = ms
      positionPlanes()
      followNow()
    }

    function stop() {
      s.playing = false
      cancelAnimationFrame(s.raf)
      renderScrub()
    }

    function play() {
      const [start, end] = s.window
      // From the end, Play starts the day over.
      if (viewNow() >= end - 60_000) s.viewMs = start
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

    function render() {
      hideCallout()
      if (!s.window || !s.rows.length) {
        section.hidden = true
        stop()
        return
      }
      section.hidden = false
      s.width = Math.max(MIN_WIDTH, scroller.clientWidth || MIN_WIDTH)
      const [start, end] = s.window
      const root = svg('svg', { width: s.width, height: HEIGHT, viewBox: `0 0 ${s.width} ${HEIGHT}`, class: 'tl-svg', role: 'img', 'aria-label': `Timeline of ${s.rows.length} flights. The table below lists the same flights.` })
      const clip = svg('clipPath', { id: 'tl-day' })
      clip.append(svg('rect', { x: PAD_X, y: 0, width: s.width - PAD_X * 2, height: HEIGHT }))
      root.append(clip)

      // Hour ticks every 3 hours, labeled under the line.
      const ticks = svg('g', { class: 'tl-ticks' })
      for (let h = 0; h <= 24; h += 3) {
        const ms = start + (h / 24) * (end - start)
        const tx = x(ms)
        ticks.append(svg('line', { x1: tx, x2: tx, y1: AXIS_Y, y2: AXIS_Y + 5 }))
        if (h < 24) {
          const label = svg('text', { x: tx, y: AXIS_Y + 18, 'text-anchor': h === 0 ? 'start' : 'middle' })
          label.textContent = hourFmt.format(new Date(ms + 60_000)).replace(' ', '').toLowerCase()
          ticks.append(label)
        }
      }
      root.append(ticks, svg('line', { class: 'tl-axis', x1: PAD_X, x2: s.width - PAD_X, y1: AXIS_Y, y2: AXIS_Y }))

      const paths = svg('g', { class: 'tl-slopes', 'clip-path': 'url(#tl-day)' })
      const planes = svg('g', { class: 'tl-planes' })
      s.planes = []
      const geos = s.rows.map(geometry).sort((a, b) => (b.miles ?? 0) - (a.miles ?? 0)) // short hops on top
      for (const g of geos) {
        const kind = g.arrival ? 'arrival' : 'departure'
        const curve = curveFor(g)
        const [p0, p1, p2, p3] = curve
        paths.append(svg('path', { class: `tl-slope tl-${kind}`, d: `M${p0.x} ${p0.y} C${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p3.x} ${p3.y}` }))
        // A late or early flight: a short bar on the line back to its scheduled time.
        const schedMs = Date.parse(g.f.scheduledAt), expMs = Date.parse(g.f.expectedAt)
        if (Math.abs(expMs - schedMs) >= 5 * 60_000) {
          paths.append(svg('line', { class: `tl-slip${expMs > schedMs ? ' is-late' : ''}`, x1: x(schedMs), x2: x(expMs), y1: AXIS_Y, y2: AXIS_Y }))
        }
        const node = svg('g', { class: `tl-plane tl-${kind}${g.f.status === 'Canceled' ? ' is-canceled' : ''}` })
        const bob = svg('g', { class: 'tl-bob' })
        bob.style.animationDelay = `${(-Math.random() * 4).toFixed(2)}s`
        const glyph = svg('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central' })
        glyph.textContent = g.arrival ? '🛬' : '🛫'
        // A bigger, invisible hit target than the glyph itself, for fingers.
        bob.append(svg('circle', { r: 14, class: 'tl-hit' }), glyph)
        node.append(bob)
        const plane = { g, curve, node, glyph, pos: null }
        node.addEventListener('pointerenter', (ev) => { if (ev.pointerType === 'mouse') showCallout(plane) })
        node.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') hideCallout() })
        node.addEventListener('click', (ev) => {
          ev.stopPropagation()
          if (s.active === plane) hideCallout()
          else showCallout(plane)
        })
        planes.append(node)
        s.planes.push(plane)
      }

      s.nowLine = svg('g', { class: 'tl-now' })
      s.nowLine.append(svg('line', { x1: 0, x2: 0, y1: 14, y2: AXIS_Y + 6 }))
      s.nowLabel = svg('text', { x: 0, y: 10, 'text-anchor': 'middle' })
      s.nowLine.append(s.nowLabel)

      root.append(paths, s.nowLine, planes)
      scroller.replaceChildren(root)
      positionPlanes()

      // Open on "now" the first time, so a phone lands on the part of the day that matters.
      if (!s.scrolledToNow && scroller.scrollWidth > scroller.clientWidth) {
        scroller.scrollLeft = Math.max(0, x(viewNow()) - scroller.clientWidth / 3)
        s.scrolledToNow = true
      }
    }

    // ---- Events ----
    range.addEventListener('input', () => {
      // Read before stop(): it re-renders the slider from the current view time.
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
    scroller.addEventListener('scroll', () => { if (s.active) showCallout(s.active) })
    let resizeTimer
    new ResizeObserver(() => {
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => { if (scroller.clientWidth && Math.max(MIN_WIDTH, scroller.clientWidth) !== s.width) render() }, 120)
    }).observe(wrap)
    setInterval(() => {
      if (document.visibilityState === 'visible' && s.planes.length && s.viewMs === null) positionPlanes()
    }, TICK_MS)
    reduceMotion.addEventListener?.('change', render)

    return {
      update({ rows, window }) {
        const dayChanged = !s.window || s.window[0] !== window[0]
        s.rows = rows
        s.window = window
        if (dayChanged) {
          stop()
          // Today follows the clock; another day starts at its first minute.
          s.viewMs = inDay(Date.now()) ? null : window[0]
          s.scrolledToNow = false
        }
        render()
      },
    }
  }

  globalThis.FlightTimeline = { mount }
})()
