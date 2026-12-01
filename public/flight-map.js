// Map view for flight-sky.js: SBA, the airports it flies to, a great-circle route to each, and
// a ✈️ for every flight in the air at the clock's time, moving along its route. Opens framed on
// the nearby airports (California, Las Vegas, Salt Lake City, Phoenix); scroll, pinch or the
// +/- buttons zoom, dragging pans, and the reset button goes back to the opening view. Airports
// off the visible area get an arrow at the edge pointing toward them.
//
// State outlines and routes are drawn once in "world" coordinates (the lower 48 fit to the
// card) and moved with one transform; dots, labels, arrows and planes are placed in screen
// coordinates on each pan or zoom so they stay the same size at every zoom.
// Classic script: attaches to globalThis.FlightMap. Needs airports.js and us-states.js.
;(function () {
  'use strict'
  const NS = 'http://www.w3.org/2000/svg'
  const Airports = globalThis.Airports
  const RAD = Math.PI / 180
  // The opening frame: California, LAS, SLC and PHX.
  const NEARBY_BOX = [-124.6, 32.3, -111.0, 42.1]
  const MAX_ZOOM = 14
  const WHEEL_SPEED = 0.0018
  const DRAG_SLOP_PX = 5
  // SFO and OAK sit a few miles apart across the bay; their labels go on opposite sides.
  const LABEL_LEFT = new Set(['SFO'])

  function svg(tag, attrs = {}) {
    const node = document.createElementNS(NS, tag)
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
    return node
  }

  // Albers equal-area conic, standard parallels 29.5° and 45.5°: the usual projection for US
  // maps. Returns [x, y] with y down.
  function albers(lon0) {
    const p1 = 29.5 * RAD, p2 = 45.5 * RAD, lat0 = 37.5 * RAD
    const n = (Math.sin(p1) + Math.sin(p2)) / 2
    const C = Math.cos(p1) ** 2 + 2 * n * Math.sin(p1)
    const rho0 = Math.sqrt(C - 2 * n * Math.sin(lat0)) / n
    return (lon, lat) => {
      const rho = Math.sqrt(C - 2 * n * Math.sin(lat * RAD)) / n
      const theta = n * (lon - lon0) * RAD
      return [rho * Math.sin(theta), -(rho0 - rho * Math.cos(theta))]
    }
  }

  // Points along the great circle from a to b ({lat, lon}), as [lon, lat] pairs.
  function greatCircle(a, b, steps = 48) {
    const toVec = ({ lat, lon }) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)]
    const va = toVec(a), vb = toVec(b)
    const omega = Math.acos(Math.min(1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]))
    const out = []
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const ka = omega ? Math.sin((1 - t) * omega) / Math.sin(omega) : 1 - t
      const kb = omega ? Math.sin(t * omega) / Math.sin(omega) : t
      const v = [ka * va[0] + kb * vb[0], ka * va[1] + kb * vb[1], ka * va[2] + kb * vb[2]]
      out.push([Math.atan2(v[1], v[0]) / RAD, Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD])
    }
    return out
  }

  function create(ctx) {
    const root = document.createElement('div')
    root.className = 'sky-view map-view'
    const canvas = document.createElement('div')
    canvas.className = 'map-canvas'
    const controls = document.createElement('div')
    controls.className = 'map-controls'
    const button = (label, aria, onClick) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = label
      b.setAttribute('aria-label', aria)
      b.addEventListener('click', (ev) => {
        ev.stopPropagation()
        onClick()
      })
      controls.append(b)
      return b
    }
    root.append(canvas, controls)

    const s = {
      models: [], width: 0, height: 0, planes: [], routes: new Map(), airports: [],
      project: null, view: { k: 1, tx: 0, ty: 0 }, homeWorld: [0, 0], userMoved: false,
      lastNow: Date.now(), lastLive: true,
    }

    const toScreen = ([wx, wy]) => [wx * s.view.k + s.view.tx, wy * s.view.k + s.view.ty]
    const onScreen = ([px, py], inset = 0) => px >= inset && py >= inset && px <= s.width - inset && py <= s.height - inset

    // World coordinates: the lower 48 fit to the card. Zoom 1 is that whole view.
    function fitWorld() {
      const raw = albers(-98)
      const pts = []
      for (const ring of globalThis.UsStates) for (let i = 0; i < ring.length; i += 2) pts.push(raw(ring[i], ring[i + 1]))
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
      const pad = 12
      // Side-by-side desktop layout hands over the card's height; otherwise size from width.
      s.height = s.fillHeight > 0 ? Math.round(s.fillHeight) : Math.round(Math.max(260, Math.min(Math.max(520, globalThis.innerHeight * 0.65), s.width * 0.72)))
      const k = Math.min((s.width - pad * 2) / (maxX - minX), (s.height - pad * 2) / (maxY - minY))
      const ox = (s.width - k * (maxX - minX)) / 2 - k * minX
      const oy = (s.height - k * (maxY - minY)) / 2 - k * minY
      s.project = (lon, lat) => {
        const [px, py] = raw(lon, lat)
        return [ox + k * px, oy + k * py]
      }
    }

    // The view that frames the nearby box.
    function nearbyView() {
      const [w, south, e, north] = NEARBY_BOX
      const pts = []
      for (let i = 0; i <= 8; i++) {
        const lon = w + ((e - w) * i) / 8, lat = south + ((north - south) * i) / 8
        pts.push(s.project(lon, south), s.project(lon, north), s.project(w, lat), s.project(e, lat))
      }
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
      const k = Math.min(s.width / (maxX - minX), s.height / (maxY - minY))
      return { k, tx: (s.width - k * (maxX + minX)) / 2, ty: (s.height - k * (maxY + minY)) / 2 }
    }

    // Keeps the zoom between "whole country" and MAX_ZOOM, and keeps some map on screen.
    function clampView(v) {
      const k = Math.max(1, Math.min(MAX_ZOOM, v.k))
      const slack = 0.5
      const minTx = s.width * (1 - k) - s.width * slack, maxTx = s.width * slack
      const minTy = s.height * (1 - k) - s.height * slack, maxTy = s.height * slack
      return { k, tx: Math.max(minTx, Math.min(maxTx, v.tx)), ty: Math.max(minTy, Math.min(maxTy, v.ty)) }
    }

    // Zoom by `factor` keeping the screen point (cx, cy) fixed.
    function zoomAt(factor, cx, cy) {
      const v = s.view
      const k = Math.max(1, Math.min(MAX_ZOOM, v.k * factor))
      const f = k / v.k
      setViewport({ k, tx: cx - (cx - v.tx) * f, ty: cy - (cy - v.ty) * f })
    }

    function setViewport(v) {
      s.view = clampView(v)
      s.userMoved = true
      applyView()
    }

    // ---- Drawing ----
    let worldG = null, edgesG, labelsG, homeG, planesG
    function draw() {
      fitWorld()
      const P = s.project
      const root2 = svg('svg', { width: s.width, height: s.height, viewBox: `0 0 ${s.width} ${s.height}`, class: 'map-svg', role: 'img', 'aria-label': 'Map of flights in the air between Santa Barbara and the airports it serves. The table below lists the same flights.' })
      worldG = svg('g', { class: 'map-world' })

      let d = ''
      for (const ring of globalThis.UsStates) {
        for (let i = 0; i < ring.length; i += 2) {
          const [px, py] = P(ring[i], ring[i + 1])
          d += `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`
        }
        d += 'Z'
      }
      const statesPath = svg('path', { class: 'map-states', d })

      // A marker for every airport SBA serves, always. A route line only where the shown day
      // has flights, thicker the more it carries, so a day with nothing posted yet is a quiet
      // map rather than a missing one.
      const sba = Airports.SBA
      const byCode = new Map()
      for (const m of s.models) {
        if (m.code && Airports.get(m.code)) byCode.set(m.code, (byCode.get(m.code) ?? 0) + 1)
      }
      const routesG = svg('g', { class: 'map-routes' })
      s.routes = new Map()
      s.airports = []
      // Occasional airports (Newark) only get a marker on a day they actually have a flight.
      for (const ap of Airports.all().filter((a) => !a.occasional || byCode.has(a.code))) {
        const line = greatCircle(sba, ap).map(([lon, lat]) => P(lon, lat))
        s.airports.push({ code: ap.code, world: line[line.length - 1], line })
        const count = byCode.get(ap.code)
        if (!count) continue
        s.routes.set(ap.code, line)
        routesG.append(svg('polyline', {
          points: line.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' '),
          'stroke-width': Math.min(3.5, 0.8 + count * 0.25).toFixed(2),
          'vector-effect': 'non-scaling-stroke',
        }))
      }
      worldG.append(statesPath, routesG)

      const overlay = svg('g', { class: 'map-overlay' })
      edgesG = svg('g', { class: 'map-edges' })
      labelsG = svg('g', { class: 'map-labels' })
      homeG = svg('g', { class: 'map-home' })
      homeG.append(svg('circle', { r: 5 }))
      const homeLabel = svg('text', { x: -8, y: 4, 'text-anchor': 'end' })
      homeLabel.textContent = 'SBA'
      homeG.append(homeLabel)
      s.homeWorld = P(sba.lon, sba.lat)

      planesG = svg('g', { class: 'map-planes' })
      s.planes = []
      for (const m of s.models) {
        const line = s.routes.get(m.code)
        if (!line) continue
        const node = svg('g', { class: 'tl-plane map-plane' })
        const bob = svg('g', { class: 'tl-bob' })
        bob.style.animationDelay = `${(-Math.random() * 4).toFixed(2)}s`
        const glyph = svg('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central' })
        glyph.textContent = '✈️'
        bob.append(svg('circle', { r: 14, class: 'tl-hit' }), glyph)
        node.append(bob)
        // Arrivals fly the route backwards: from the far airport to SBA.
        const plane = { m, path: m.arrival ? [...line].reverse() : line, node, glyph, pos: null }
        node.addEventListener('pointerenter', (ev) => { if (ev.pointerType === 'mouse' && !gesture.pointers.size) ctx.showCallout(m) })
        node.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') ctx.hideCallout() })
        node.addEventListener('click', (ev) => {
          ev.stopPropagation()
          if (!gesture.moved) ctx.toggleCallout(m)
        })
        planesG.append(node)
        s.planes.push(plane)
      }
      overlay.append(edgesG, labelsG, homeG, planesG)
      root2.append(worldG, overlay)
      canvas.replaceChildren(root2)

      s.view = clampView(s.userMoved ? s.view : nearbyView())
      applyView()
    }

    // Airport dots and labels, or edge arrows for the ones off screen, at the current view.
    function placeAirports() {
      labelsG.replaceChildren()
      edgesG.replaceChildren()
      const exits = []
      for (const ap of s.airports) {
        const end = toScreen(ap.world)
        if (onScreen(end, 2)) {
          labelsG.append(svg('circle', { cx: end[0].toFixed(1), cy: end[1].toFixed(1), r: 3 }))
          const left = LABEL_LEFT.has(ap.code) || end[0] > s.width - 40
          const t = svg('text', { x: (end[0] + (left ? -5 : 5)).toFixed(1), y: (end[1] - 5).toFixed(1), 'text-anchor': left ? 'end' : 'start' })
          t.textContent = ap.code
          labelsG.append(t)
          continue
        }
        // Off screen: an arrow where its route leaves the view, pointing toward the airport.
        // Only when the route starts on screen, so a zoomed-in view far from SBA stays quiet.
        const line = ap.line.map(toScreen)
        if (!onScreen(line[0])) continue
        const i = line.findIndex((p) => !onScreen(p, 10))
        if (i <= 0) continue
        const [ax, ay] = line[i - 1], [bx, by] = line[i]
        exits.push({ code: ap.code, x: ax, y: ay, angle: (Math.atan2(by - ay, bx - ax) * 180) / Math.PI })
      }
      // Routes that leave the view close together (PDX and SEA, DEN and ORD) share one label.
      const groups = []
      for (const e of exits.sort((a, b) => a.y - b.y || a.x - b.x)) {
        const near = groups.find((g) => Math.hypot(g[0].x - e.x, g[0].y - e.y) < 28)
        if (near) near.push(e)
        else groups.push([e])
      }
      for (const group of groups) {
        const lead = group[0]
        const g = svg('g', { transform: `translate(${lead.x.toFixed(1)} ${lead.y.toFixed(1)})` })
        for (const e of group) {
          g.append(svg('path', { d: 'M-6 -4 L2 0 L-6 4 Z', transform: `translate(${(e.x - lead.x).toFixed(1)} ${(e.y - lead.y).toFixed(1)}) rotate(${e.angle.toFixed(1)})` }))
        }
        const atTop = lead.y < 20, atRight = lead.x > s.width - 60
        const t = svg('text', { x: atRight ? -8 : 8, y: atTop ? 16 : -8, 'text-anchor': atRight ? 'end' : 'start' })
        t.textContent = group.map((e) => e.code).join(' · ')
        g.append(t)
        edgesG.append(g)
      }
    }

    function applyView() {
      if (!worldG) return
      const { k, tx, ty } = s.view
      worldG.setAttribute('transform', `translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${k.toFixed(4)})`)
      const [hx, hy] = toScreen(s.homeWorld)
      homeG.setAttribute('transform', `translate(${hx.toFixed(1)} ${hy.toFixed(1)})`)
      placeAirports()
      position(s.lastNow, s.lastLive)
      resetBtn.disabled = !s.userMoved
      ctx.placeCallout()
    }

    function along(path, p) {
      const f = p * (path.length - 1)
      const i = Math.min(path.length - 2, Math.floor(f))
      const t = f - i
      const a = toScreen(path[i]), b = toScreen(path[i + 1])
      return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, angle: (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI }
    }

    function position(nowMs, live) {
      s.lastNow = nowMs
      s.lastLive = live
      for (const plane of s.planes) {
        const p = plane.m.progress(nowMs)
        const pt = p > 0 && p < 1 ? along(plane.path, p) : null
        const visible = !!pt && onScreen([pt.x, pt.y])
        plane.node.style.display = visible ? '' : 'none'
        plane.pos = visible ? pt : null
        if (!visible) continue
        plane.node.setAttribute('transform', `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`)
        plane.glyph.setAttribute('transform', `rotate(${(pt.angle + 45).toFixed(1)})`) // ✈️ points up-right
      }
    }

    // ---- Zoom and pan ----
    button('+', 'Zoom in', () => zoomAt(1.6, s.width / 2, s.height / 2))
    button('−', 'Zoom out', () => zoomAt(1 / 1.6, s.width / 2, s.height / 2))
    const resetBtn = button('⟲', 'Back to nearby airports', () => {
      s.userMoved = false
      s.view = clampView(nearbyView())
      applyView()
    })

    const localPoint = (ev) => {
      const r = canvas.getBoundingClientRect()
      return [ev.clientX - r.left, ev.clientY - r.top]
    }

    canvas.addEventListener('wheel', (ev) => {
      ev.preventDefault()
      const [cx, cy] = localPoint(ev)
      // Trackpad pinches arrive as wheel events with ctrlKey and small deltas; same math.
      zoomAt(Math.exp(-ev.deltaY * WHEEL_SPEED * (ev.ctrlKey ? 4 : 1)), cx, cy)
    }, { passive: false })

    // Pointer gestures: one pointer drags, two pinch. On touch, CSS leaves vertical one-finger
    // swipes to the page (touch-action: pan-y) so the map never traps scrolling; the map takes
    // sideways drags and two-finger pinches.
    const gesture = { pointers: new Map(), start: null, moved: false }
    function snapshot() {
      const pts = [...gesture.pointers.values()]
      const mid = pts.length === 2 ? [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2] : pts[0]
      const dist = pts.length === 2 ? Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]) : 0
      return { view: { ...s.view }, mid, dist, count: pts.length }
    }
    canvas.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return
      gesture.pointers.set(ev.pointerId, localPoint(ev))
      if (gesture.pointers.size === 1) gesture.moved = false
      gesture.start = snapshot()
    })
    canvas.addEventListener('pointermove', (ev) => {
      if (!gesture.pointers.has(ev.pointerId)) return
      gesture.pointers.set(ev.pointerId, localPoint(ev))
      const now = snapshot(), start = gesture.start
      if (!start || now.count !== start.count) return
      if (!gesture.moved) {
        if (now.count === 1 && Math.hypot(now.mid[0] - start.mid[0], now.mid[1] - start.mid[1]) < DRAG_SLOP_PX) return
        gesture.moved = true
        ctx.hideCallout()
        try { canvas.setPointerCapture(ev.pointerId) } catch {}
      }
      const v = start.view
      if (now.count === 2 && start.dist > 0) {
        const k = Math.max(1, Math.min(MAX_ZOOM, v.k * (now.dist / start.dist)))
        const f = k / v.k
        setViewport({ k, tx: now.mid[0] - (start.mid[0] - v.tx) * f, ty: now.mid[1] - (start.mid[1] - v.ty) * f })
      } else {
        setViewport({ k: v.k, tx: v.tx + now.mid[0] - start.mid[0], ty: v.ty + now.mid[1] - start.mid[1] })
      }
    })
    const endPointer = (ev) => {
      if (!gesture.pointers.delete(ev.pointerId)) return
      // Lifting one finger of a pinch carries on as a drag from where the other one is.
      gesture.start = gesture.pointers.size ? snapshot() : null
    }
    canvas.addEventListener('pointerup', endPointer)
    canvas.addEventListener('pointercancel', endPointer)
    canvas.addEventListener('dblclick', (ev) => {
      const [cx, cy] = localPoint(ev)
      zoomAt(ev.shiftKey ? 1 / 2 : 2, cx, cy)
    })

    function render(models, window, width, height) {
      s.models = models
      s.width = Math.max(240, width)
      s.fillHeight = Math.max(0, height ?? 0)
      draw()
    }

    function anchorFor(m) {
      const plane = s.planes.find((p) => p.m === m)
      return plane?.pos ? { x: plane.pos.x, y: plane.pos.y } : null
    }

    return { el: root, render, position, anchorFor }
  }

  globalThis.FlightMap = { create }
})()
