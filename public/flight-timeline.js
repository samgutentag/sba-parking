// The flights page's day timeline: one flat line for the day, every flight a ✈️ on its own
// slope. Arrivals come down from the upper left and touch the line at their expected time;
// departures leave the line at theirs and climb to the right. Slope length and height scale
// with the straight-line distance to the other airport (airports.js), so a Chicago flight is
// a long, high arc and a Los Angeles hop is a short, low one. Only the times on the line are
// real; where a plane sits along its slope between those is an estimate from distance.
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
  // Block time from distance: ~30 min of taxi, climb and descent plus ~450 mph in cruise.
  // Only used to draw the slope, never shown as a time.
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

  function mount(section, opts) {
    const time = new Intl.DateTimeFormat('en-US', { timeZone: opts.timeZone, hour: 'numeric', minute: '2-digit' })
    const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: opts.timeZone, hour: 'numeric' })
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')

    const sub = el('p', 'sub')
    const scroller = el('div', 'tl-scroll')
    const callout = el('div', 'tl-callout')
    callout.hidden = true
    const wrap = el('div', 'tl-wrap')
    wrap.append(scroller, callout)
    const head = el('div', 'card-head')
    const titles = el('div')
    titles.append(el('h2', null, 'The day in the air'), sub)
    head.append(titles)
    section.replaceChildren(head, wrap)

    const s = { rows: [], window: null, planes: [], scrolledToNow: false, width: 0, active: null }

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
      // Ground point and air point, in time and height.
      const from = arrival ? { t: t - dur, y: AXIS_Y - rise } : { t, y: AXIS_Y }
      const to = arrival ? { t, y: AXIS_Y } : { t: t + dur, y: AXIS_Y - rise }
      return { f, code, miles, arrival, from, to }
    }

    // Where the plane is now along its slope (0 = start, 1 = end), and its screen point.
    function placement(g, nowMs) {
      const p = Math.max(0, Math.min(1, (nowMs - g.from.t) / (g.to.t - g.from.t)))
      const x0 = x(g.from.t), x1 = x(g.to.t)
      const angle = (Math.atan2(g.to.y - g.from.y, x1 - x0) * 180) / Math.PI
      const onGround = (g.arrival && p >= 1) || (!g.arrival && p <= 0)
      const gone = !g.arrival && p >= 1
      const waiting = g.arrival && p <= 0
      return {
        px: x0 + (x1 - x0) * p,
        py: g.from.y + (g.to.y - g.from.y) * p,
        // The ✈️ glyph points up and to the right (-45°); turn it to face along the slope,
        // or straight along the line once it's on the ground.
        rotate: (onGround ? 0 : angle) + 45,
        state: gone ? 'gone' : waiting ? 'waiting' : onGround ? 'ground' : 'air',
      }
    }

    function showCallout(plane, anchorX, anchorY) {
      const { f, code, miles, arrival } = plane.g
      const exp = time.format(new Date(f.expectedAt))
      const sched = time.format(new Date(f.scheduledAt))
      callout.replaceChildren(
        el('strong', null, `${f.airline} ${f.flightNumber}`),
        el('div', null, `${arrival ? 'from' : 'to'} ${f.city}${code ? ` (${code})` : ''}`),
        el('div', null, `${arrival ? 'Arrives' : 'Departs'} ${exp}${exp !== sched ? ` (sched ${sched})` : ''}`),
        el('div', `tl-callout-status${f.status === 'Delayed' ? ' is-delayed' : f.status === 'Canceled' ? ' is-canceled' : ''}`, f.status || ''),
        miles !== null ? el('div', 'tl-callout-miles', `${miles.toLocaleString()} mi straight line`) : '',
      )
      callout.hidden = false
      const left = anchorX - scroller.scrollLeft
      const maxLeft = wrap.clientWidth - callout.offsetWidth - 4
      callout.style.left = `${Math.max(4, Math.min(maxLeft, left - callout.offsetWidth / 2))}px`
      callout.style.top = `${Math.max(4, anchorY - callout.offsetHeight - 14)}px`
      s.active = plane
    }
    function hideCallout() {
      callout.hidden = true
      s.active = null
    }

    function positionPlanes() {
      const nowMs = Date.now()
      for (const plane of s.planes) {
        const pos = placement(plane.g, nowMs)
        plane.node.setAttribute('transform', `translate(${pos.px.toFixed(1)} ${pos.py.toFixed(1)})`)
        plane.glyph.setAttribute('transform', `rotate(${pos.rotate.toFixed(1)})`)
        plane.node.dataset.state = pos.state
        plane.pos = pos
      }
      if (s.nowLine) {
        const inDay = nowMs >= s.window[0] && nowMs <= s.window[1]
        s.nowLine.style.display = inDay ? '' : 'none'
        if (inDay) s.nowLine.setAttribute('transform', `translate(${x(nowMs).toFixed(1)} 0)`)
      }
      if (s.active) showCallout(s.active, s.active.pos.px, s.active.pos.py)
    }

    function render() {
      hideCallout()
      if (!s.window || !s.rows.length) {
        section.hidden = true
        return
      }
      section.hidden = false
      s.width = Math.max(MIN_WIDTH, scroller.clientWidth || MIN_WIDTH)
      const [start, end] = s.window
      const root = svg('svg', { width: s.width, height: HEIGHT, viewBox: `0 0 ${s.width} ${HEIGHT}`, class: 'tl-svg', role: 'img', 'aria-label': `Timeline of ${s.rows.length} flights. The table below lists the same flights.` })
      root.append(svg('clipPath', { id: 'tl-day' }))
      root.lastChild.append(svg('rect', { x: PAD_X, y: 0, width: s.width - PAD_X * 2, height: HEIGHT }))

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

      const slopes = svg('g', { class: 'tl-slopes', 'clip-path': 'url(#tl-day)' })
      const planes = svg('g', { class: 'tl-planes' })
      s.planes = []
      const geos = s.rows.map(geometry).sort((a, b) => (b.miles ?? 0) - (a.miles ?? 0)) // short hops drawn last, on top
      for (const g of geos) {
        const kind = g.arrival ? 'arrival' : 'departure'
        slopes.append(svg('line', { class: `tl-slope tl-${kind}`, x1: x(g.from.t), y1: g.from.y, x2: x(g.to.t), y2: g.to.y }))
        // A late or early flight: a short tick on the line back to its scheduled time.
        const schedMs = Date.parse(g.f.scheduledAt), expMs = Date.parse(g.f.expectedAt)
        if (Math.abs(expMs - schedMs) >= 5 * 60_000) {
          slopes.append(svg('line', { class: `tl-slip${expMs > schedMs ? ' is-late' : ''}`, x1: x(schedMs), x2: x(expMs), y1: AXIS_Y, y2: AXIS_Y }))
        }
        const node = svg('g', { class: `tl-plane tl-${kind}${g.f.status === 'Canceled' ? ' is-canceled' : ''}` })
        const bob = svg('g', { class: 'tl-bob' })
        bob.style.animationDelay = `${(-Math.random() * 4).toFixed(2)}s`
        const glyph = svg('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central' })
        glyph.textContent = '✈️'
        // A bigger, invisible hit target than the glyph itself, for fingers.
        bob.append(svg('circle', { r: 14, class: 'tl-hit' }), glyph)
        node.append(bob)
        const plane = { g, node, glyph, pos: null }
        node.addEventListener('pointerenter', (ev) => { if (ev.pointerType === 'mouse') showCallout(plane, plane.pos.px, plane.pos.py) })
        node.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') hideCallout() })
        node.addEventListener('click', (ev) => {
          ev.stopPropagation()
          if (s.active === plane) hideCallout()
          else showCallout(plane, plane.pos.px, plane.pos.py)
        })
        planes.append(node)
        s.planes.push(plane)
      }

      const nowLine = svg('g', { class: 'tl-now' })
      nowLine.append(svg('line', { x1: 0, x2: 0, y1: 14, y2: AXIS_Y + 6 }))
      const nowLabel = svg('text', { x: 0, y: 10, 'text-anchor': 'middle' })
      nowLabel.textContent = 'Now'
      nowLine.append(nowLabel)
      s.nowLine = nowLine

      root.append(slopes, nowLine, planes)
      scroller.replaceChildren(root)
      positionPlanes()

      const inAir = s.planes.filter((p) => p.pos.state === 'air').length
      sub.textContent = `${s.rows.length} flight${s.rows.length === 1 ? '' : 's'}${inAir ? `, about ${inAir} in the air now` : ''}. Tap a plane for details.`

      // Open on "now" the first time, so a phone lands on the part of the day that matters.
      if (!s.scrolledToNow && scroller.scrollWidth > scroller.clientWidth) {
        const nowX = x(Date.now())
        scroller.scrollLeft = Math.max(0, nowX - scroller.clientWidth / 3)
        s.scrolledToNow = true
      }
    }

    document.addEventListener('click', (ev) => { if (s.active && !callout.contains(ev.target)) hideCallout() })
    scroller.addEventListener('scroll', () => { if (s.active) showCallout(s.active, s.active.pos.px, s.active.pos.py) })
    let resizeTimer
    new ResizeObserver(() => {
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => { if (scroller.clientWidth && Math.max(MIN_WIDTH, scroller.clientWidth) !== s.width) render() }, 120)
    }).observe(wrap)
    setInterval(() => { if (document.visibilityState === 'visible' && s.planes.length) positionPlanes() }, TICK_MS)
    reduceMotion.addEventListener?.('change', render)

    return {
      update({ rows, window }) {
        s.rows = rows
        s.window = window
        render()
      },
    }
  }

  globalThis.FlightTimeline = { mount }
})()
