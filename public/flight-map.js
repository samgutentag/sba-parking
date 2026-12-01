// Map view for flight-sky.js: SBA, the airports it flies to, a great-circle route to each, and
// a ✈️ for every flight in the air at the clock's time, moving along its route. Two zooms:
// Nearby (California plus Las Vegas, Salt Lake City and Phoenix, with arrows at the edge
// pointing to everything farther) and All.
// State outlines come from us-states.js; projection is a conic equal-area (Albers), the usual
// projection for US maps.
// Classic script: attaches to globalThis.FlightMap. Needs airports.js and us-states.js.
;(function () {
  'use strict'
  const NS = 'http://www.w3.org/2000/svg'
  const Airports = globalThis.Airports
  const ZOOM_KEY = 'sba-flights-map-zoom'
  const RAD = Math.PI / 180
  // SFO and OAK sit a few miles apart across the bay; their labels go on opposite sides.
  const LABEL_LEFT = new Set(['SFO'])

  // Nearby: California, LAS, SLC and PHX. All: the lower 48.
  const ZOOMS = {
    nearby: { label: 'Nearby', lon0: -118, box: [-124.6, 32.3, -111.0, 42.1] },
    all: { label: 'All', lon0: -98, box: null },
  }

  function svg(tag, attrs = {}) {
    const node = document.createElementNS(NS, tag)
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
    return node
  }

  // Albers equal-area conic, standard parallels 29.5° and 45.5°. Returns [x, y] with y down.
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
    const zoomGroup = document.createElement('div')
    zoomGroup.className = 'seg map-zoom'
    zoomGroup.setAttribute('role', 'group')
    zoomGroup.setAttribute('aria-label', 'Map zoom')
    const canvas = document.createElement('div')
    canvas.className = 'map-canvas'
    root.append(zoomGroup, canvas)

    const s = { zoom: 'nearby', models: [], window: null, width: 0, planes: [], project: null, size: null }
    try { if (localStorage.getItem(ZOOM_KEY) === 'all') s.zoom = 'all' } catch {}

    for (const [key, z] of Object.entries(ZOOMS)) {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = z.label
      b.dataset.zoom = key
      b.addEventListener('click', (ev) => {
        ev.stopPropagation()
        if (s.zoom === key) return
        s.zoom = key
        try { localStorage.setItem(ZOOM_KEY, key) } catch {}
        ctx.hideCallout()
        draw()
        if (s.lastNow !== undefined) position(s.lastNow, s.lastLive)
      })
      zoomGroup.append(b)
    }

    function fit() {
      const z = ZOOMS[s.zoom]
      const raw = albers(z.lon0)
      const pts = []
      if (z.box) {
        const [w, south, e, north] = z.box
        for (let i = 0; i <= 8; i++) {
          const lon = w + ((e - w) * i) / 8
          pts.push(raw(lon, south), raw(lon, north))
        }
        for (let i = 0; i <= 8; i++) {
          const lat = south + ((north - south) * i) / 8
          pts.push(raw(w, lat), raw(e, lat))
        }
      } else {
        for (const ring of globalThis.UsStates) for (let i = 0; i < ring.length; i += 2) pts.push(raw(ring[i], ring[i + 1]))
      }
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
      const pad = 14
      const width = s.width
      const height = Math.round(Math.max(220, Math.min(520, width * ((maxY - minY) / (maxX - minX)))))
      const k = Math.min((width - pad * 2) / (maxX - minX), (height - pad * 2) / (maxY - minY))
      const ox = (width - k * (maxX - minX)) / 2 - k * minX
      const oy = (height - k * (maxY - minY)) / 2 - k * minY
      s.size = { width, height }
      s.project = (lon, lat) => {
        const [px, py] = raw(lon, lat)
        return [ox + k * px, oy + k * py]
      }
    }

    const onMap = ([px, py], inset = 0) => px >= inset && py >= inset && px <= s.size.width - inset && py <= s.size.height - inset

    function draw() {
      for (const b of zoomGroup.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.zoom === s.zoom))
      fit()
      const { width, height } = s.size
      const P = s.project
      const root2 = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, class: 'map-svg', role: 'img', 'aria-label': 'Map of flights in the air between Santa Barbara and the airports it serves. The table below lists the same flights.' })

      // States, as one path.
      let d = ''
      for (const ring of globalThis.UsStates) {
        for (let i = 0; i < ring.length; i += 2) {
          const [px, py] = P(ring[i], ring[i + 1])
          d += `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`
        }
        d += 'Z'
      }
      root2.append(svg('path', { class: 'map-states', d }))

      // One route per airport served today, thicker the more flights it carries.
      const sba = Airports.SBA
      const byCode = new Map()
      for (const m of s.models) {
        if (!m.code || !Airports.get(m.code)) continue
        byCode.set(m.code, (byCode.get(m.code) ?? 0) + 1)
      }
      const routes = svg('g', { class: 'map-routes' })
      const labels = svg('g', { class: 'map-labels' })
      const edges = svg('g', { class: 'map-edges' })
      s.routes = new Map()
      const exits = []
      for (const [code, count] of byCode) {
        const ap = Airports.get(code)
        const line = greatCircle(sba, ap).map(([lon, lat]) => P(lon, lat))
        s.routes.set(code, line)
        routes.append(svg('polyline', { points: line.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' '), 'stroke-width': Math.min(3.5, 0.8 + count * 0.25).toFixed(2) }))
        const end = line[line.length - 1]
        if (onMap(end, 2)) {
          labels.append(svg('circle', { cx: end[0], cy: end[1], r: 3 }))
          // Labels go up and right, except where that would run off the map or onto a neighbor.
          const left = LABEL_LEFT.has(code) || end[0] > s.size.width - 40
          const t = svg('text', { x: end[0] + (left ? -5 : 5), y: end[1] - 5, 'text-anchor': left ? 'end' : 'start' })
          t.textContent = code
          labels.append(t)
        } else {
          // Off this zoom: an arrow where the route leaves the map, pointing toward the airport.
          const i = line.findIndex((p) => !onMap(p, 10))
          if (i <= 0) continue
          const [ax, ay] = line[i - 1], [bx, by] = line[i]
          exits.push({ code, x: ax, y: ay, angle: (Math.atan2(by - ay, bx - ax) * 180) / Math.PI })
        }
      }
      // Routes that leave the map close together (PDX and SEA, DEN and ORD) share one label.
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
        // Keep the label inside the map: below the arrow at the top edge, left of it at the right.
        const atTop = lead.y < 20
        const atRight = lead.x > s.size.width - 60
        const t = svg('text', { x: atRight ? -8 : 8, y: atTop ? 16 : -8, 'text-anchor': atRight ? 'end' : 'start' })
        t.textContent = group.map((e) => e.code).join(' · ')
        g.append(t)
        edges.append(g)
      }
      const [sx, sy] = P(sba.lon, sba.lat)
      const home = svg('g', { class: 'map-home', transform: `translate(${sx.toFixed(1)} ${sy.toFixed(1)})` })
      home.append(svg('circle', { r: 5 }))
      const homeLabel = svg('text', { x: -8, y: 4, 'text-anchor': 'end' })
      homeLabel.textContent = 'SBA'
      home.append(homeLabel)

      const planes = svg('g', { class: 'map-planes' })
      s.planes = []
      for (const m of s.models) {
        const line = s.routes.get(m.code)
        if (!line) continue
        const node = svg('g', { class: `tl-plane map-plane tl-${m.arrival ? 'arrival' : 'departure'}` })
        const bob = svg('g', { class: 'tl-bob' })
        bob.style.animationDelay = `${(-Math.random() * 4).toFixed(2)}s`
        const glyph = svg('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central' })
        glyph.textContent = '✈️'
        bob.append(svg('circle', { r: 14, class: 'tl-hit' }), glyph)
        node.append(bob)
        // Arrivals fly the route backwards: from the far airport to SBA.
        const path = m.arrival ? [...line].reverse() : line
        const plane = { m, path, node, glyph, pos: null }
        node.addEventListener('pointerenter', (ev) => { if (ev.pointerType === 'mouse') ctx.showCallout(m) })
        node.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') ctx.hideCallout() })
        node.addEventListener('click', (ev) => {
          ev.stopPropagation()
          ctx.toggleCallout(m)
        })
        planes.append(node)
        s.planes.push(plane)
      }

      root2.append(routes, edges, labels, home, planes)
      canvas.replaceChildren(root2)
    }

    function along(path, p) {
      const f = p * (path.length - 1)
      const i = Math.min(path.length - 2, Math.floor(f))
      const t = f - i
      const [ax, ay] = path[i], [bx, by] = path[i + 1]
      return { x: ax + (bx - ax) * t, y: ay + (by - ay) * t, angle: (Math.atan2(by - ay, bx - ax) * 180) / Math.PI }
    }

    function position(nowMs, live) {
      s.lastNow = nowMs
      s.lastLive = live
      for (const plane of s.planes) {
        const p = plane.m.progress(nowMs)
        const flying = p > 0 && p < 1
        const pt = flying ? along(plane.path, p) : null
        const visible = !!pt && onMap([pt.x, pt.y])
        plane.node.style.display = visible ? '' : 'none'
        plane.pos = visible ? pt : null
        if (!visible) continue
        plane.node.setAttribute('transform', `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`)
        plane.glyph.setAttribute('transform', `rotate(${(pt.angle + 45).toFixed(1)})`) // ✈️ points up-right
      }
    }

    function render(models, window, width) {
      s.models = models
      s.window = window
      s.width = Math.max(240, width)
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
