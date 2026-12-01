// Timeline view for flight-sky.js: one flat line for the day. Arrivals live above it, gliding
// down from the upper left to touch it at their expected time; departures live below it,
// mirrored, leaving the line at theirs and curving away down and to the right. Path length and
// height scale with distance, so Chicago is a long, deep curve and Los Angeles a short one.
// Planes show 🛫/🛬 near the line and ✈️ at cruise. Landed arrivals fade; departures that
// have left the picture disappear.
// Classic script: attaches to globalThis.FlightTimeline.
;(function () {
  'use strict'
  const NS = 'http://www.w3.org/2000/svg'

  const HEIGHT = 300
  const AXIS_Y = 146
  const PAD_X = 12
  const LABEL_Y = HEIGHT - 4
  const riseFor = (miles) => 26 + Math.min(1, (miles ?? 300) / 1800) * 98

  function svg(tag, attrs = {}) {
    const node = document.createElementNS(NS, tag)
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
    return node
  }

  function bezier([p0, p1, p2, p3], t) {
    const u = 1 - t
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t
    return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y }
  }

  function create(ctx) {
    const root = document.createElement('div')
    root.className = 'sky-view tl-view'
    const s = { planes: [], width: 0, window: null, nowLine: null, nowLabel: null }

    function x(ms) {
      const [start, end] = s.window
      return PAD_X + ((ms - start) / (end - start)) * (s.width - PAD_X * 2)
    }

    // An S-curve: level at cruise height, a smooth descent, and a flat touchdown (arrivals), or
    // a flat roll, a climb and a level-off (departures, mirrored below the line).
    function curveFor(m) {
      const rise = riseFor(m.miles)
      const air = m.arrival ? AXIS_Y - rise : AXIS_Y + rise
      const from = { x: x(m.from), y: m.arrival ? air : AXIS_Y }
      const to = { x: x(m.to), y: m.arrival ? AXIS_Y : air }
      const dx = to.x - from.x
      return [from, { x: from.x + dx * 0.45, y: from.y }, { x: from.x + dx * 0.55, y: to.y }, to]
    }

    function placement(plane, nowMs) {
      const m = plane.m
      const p = m.progress(nowMs)
      const pt = bezier(plane.curve, p)
      const ahead = bezier(plane.curve, Math.min(1, p + 0.02))
      const behind = bezier(plane.curve, Math.max(0, p - 0.02))
      const slope = (Math.atan2(ahead.y - behind.y, ahead.x - behind.x) * 180) / Math.PI
      const landed = m.arrival && p >= 1
      const atGate = !m.arrival && p <= 0
      const gone = !m.arrival && p >= 1
      const waiting = m.arrival && p <= 0
      // Cruise is the level, far-from-SBA part of the curve.
      const cruising = !landed && !atGate && (m.arrival ? p < 0.4 : p > 0.6)
      const state = gone ? 'gone' : waiting ? 'waiting' : landed ? 'landed' : atGate ? 'ground' : 'air'
      let glyph, rotate
      if (cruising || waiting) {
        glyph = '✈️'
        rotate = slope + 45 // ✈️ is drawn pointing up and to the right
      } else {
        glyph = m.arrival ? '🛬' : '🛫'
        // Arrivals tilt a little on top of 🛬's own descent; departures below the line travel
        // downward, which 🛫 can't face, so they stay upright.
        rotate = m.arrival && !landed ? Math.max(-20, Math.min(20, slope - 30)) : 0
      }
      return { x: pt.x, y: pt.y, glyph, rotate, state }
    }

    function render(models, window, width) {
      s.window = window
      s.width = Math.max(240, width)
      const narrow = s.width < 640
      const [start, end] = window
      const root2 = svg('svg', { width: s.width, height: HEIGHT, viewBox: `0 0 ${s.width} ${HEIGHT}`, class: `tl-svg${narrow ? ' is-narrow' : ''}`, role: 'img', 'aria-label': `Timeline of ${models.length} flights. The table below lists the same flights.` })
      const clip = svg('clipPath', { id: 'tl-day' })
      clip.append(svg('rect', { x: PAD_X, y: 0, width: s.width - PAD_X * 2, height: HEIGHT }))
      root2.append(clip)

      const step = narrow ? 6 : 3
      const ticks = svg('g', { class: 'tl-ticks' })
      for (let h = 0; h <= 24; h += step) {
        const ms = start + (h / 24) * (end - start)
        const tx = x(ms)
        ticks.append(svg('line', { x1: tx, x2: tx, y1: 16, y2: LABEL_Y - 12 }))
        if (h > 0 && h < 24) {
          const label = svg('text', { x: tx, y: LABEL_Y, 'text-anchor': 'middle' })
          label.textContent = ctx.hourFmt.format(new Date(ms + 60_000)).replace(' ', '').toLowerCase()
          ticks.append(label)
        }
      }
      const sides = svg('g', { class: 'tl-sides' })
      const arrLabel = svg('text', { x: PAD_X, y: 14 })
      arrLabel.textContent = '🛬 Arrivals'
      const depLabel = svg('text', { x: PAD_X, y: LABEL_Y - 16 })
      depLabel.textContent = '🛫 Departures'
      sides.append(arrLabel, depLabel)
      root2.append(ticks, sides, svg('line', { class: 'tl-axis', x1: PAD_X, x2: s.width - PAD_X, y1: AXIS_Y, y2: AXIS_Y }))

      const paths = svg('g', { class: 'tl-slopes', 'clip-path': 'url(#tl-day)' })
      const planes = svg('g', { class: 'tl-planes' })
      s.planes = []
      const sorted = [...models].sort((a, b) => (b.miles ?? 0) - (a.miles ?? 0)) // short hops on top
      for (const m of sorted) {
        const kind = m.arrival ? 'arrival' : 'departure'
        const curve = curveFor(m)
        const [p0, p1, p2, p3] = curve
        paths.append(svg('path', { class: `tl-slope tl-${kind}`, d: `M${p0.x} ${p0.y} C${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p3.x} ${p3.y}` }))
        const schedMs = Date.parse(m.f.scheduledAt), expMs = Date.parse(m.f.expectedAt)
        if (Math.abs(expMs - schedMs) >= 5 * 60_000) {
          paths.append(svg('line', { class: `tl-slip${expMs > schedMs ? ' is-late' : ''}`, x1: x(schedMs), x2: x(expMs), y1: AXIS_Y, y2: AXIS_Y }))
        }
        const node = svg('g', { class: `tl-plane tl-${kind}${m.f.status === 'Canceled' ? ' is-canceled' : ''}` })
        const bob = svg('g', { class: 'tl-bob' })
        bob.style.animationDelay = `${(-Math.random() * 4).toFixed(2)}s`
        const glyph = svg('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central' })
        bob.append(svg('circle', { r: 14, class: 'tl-hit' }), glyph)
        node.append(bob)
        const plane = { m, curve, node, glyph, pos: null }
        node.addEventListener('pointerenter', (ev) => { if (ev.pointerType === 'mouse') ctx.showCallout(m) })
        node.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') ctx.hideCallout() })
        node.addEventListener('click', (ev) => {
          ev.stopPropagation()
          ctx.toggleCallout(m)
        })
        planes.append(node)
        s.planes.push(plane)
      }

      s.nowLine = svg('g', { class: 'tl-now' })
      s.nowLine.append(svg('line', { x1: 0, x2: 0, y1: 24, y2: LABEL_Y - 12 }))
      s.nowLabel = svg('text', { x: 0, y: 20, 'text-anchor': 'middle' })
      s.nowLine.append(s.nowLabel)
      root2.append(paths, s.nowLine, planes)
      root.replaceChildren(root2)
    }

    function position(nowMs, live) {
      for (const plane of s.planes) {
        const pos = placement(plane, nowMs)
        plane.node.setAttribute('transform', `translate(${pos.x.toFixed(1)} ${pos.y.toFixed(1)})`)
        plane.glyph.setAttribute('transform', `rotate(${pos.rotate.toFixed(1)})`)
        if (plane.glyph.textContent !== pos.glyph) plane.glyph.textContent = pos.glyph
        if (plane.node.dataset.state !== pos.state) plane.node.dataset.state = pos.state
        plane.pos = pos
      }
      const showNow = nowMs >= s.window[0] && nowMs <= s.window[1]
      s.nowLine.style.display = showNow ? '' : 'none'
      if (showNow) s.nowLine.setAttribute('transform', `translate(${x(nowMs).toFixed(1)} 0)`)
      s.nowLabel.textContent = live ? 'Now' : ctx.time.format(new Date(nowMs))
    }

    function anchorFor(m) {
      const plane = s.planes.find((p) => p.m === m)
      return plane?.pos && plane.pos.state !== 'gone' ? { x: plane.pos.x, y: plane.pos.y } : null
    }

    return { el: root, render, position, anchorFor }
  }

  globalThis.FlightTimeline = { create }
})()
