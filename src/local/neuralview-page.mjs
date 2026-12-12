// The /brain view page: Omni's brain as a live 3D neural network. Ported from
// DariusAI's neural view (C:\.dariusai-harness, MIT, same author): the
// procedural brain mesh with electricity crawling over it while Omni thinks,
// the orbit camera, the jagged pulses that carry energy node to node in both
// directions, the in-use glow, and the little sparking brain icon.
//
// One self-contained page: inline CSS and JS, no fonts, libraries or CDN.
// Brain text is only ever drawn on the canvas or set with textContent, never
// parsed as HTML. The page's script avoids backticks and "${" so it can live
// in this template string untouched.

export const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Omni brain</title>
<style>
  html, body { margin: 0; height: 100%; background: #05060f; color: #dfe6ff; overflow: hidden;
    font: 13px -apple-system, "Segoe UI", system-ui, sans-serif; }
  #view { position: fixed; inset: 0; }
  canvas { display: block; cursor: grab; }
  canvas.dragging { cursor: grabbing; }
  .bar { position: fixed; top: 10px; left: 12px; right: 12px; display: flex; align-items: center; gap: 10px; pointer-events: none; }
  .bar > * { pointer-events: auto; }
  .title { font-weight: 600; font-size: 15px; letter-spacing: .02em; }
  .live { width: 8px; height: 8px; border-radius: 50%; background: #f87171; flex: none; }
  .counts { color: #8b93b8; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #search { margin-left: auto; width: 220px; background: rgba(20,24,48,.8); color: #dfe6ff; border: 1px solid #2a3160;
    border-radius: 6px; padding: 5px 8px; outline: none; }
  #search:focus { border-color: #7dd3fc; }
  .foot { position: fixed; left: 12px; bottom: 10px; max-width: 46vw; color: #8b93b8; font-size: 12px; line-height: 1.5; pointer-events: none; }
  .foot div { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .foot div:last-child { color: #dfe6ff; }
  .hint { position: fixed; right: 12px; bottom: 10px; color: #4b5280; font-size: 11px; pointer-events: none; }
  #panel { position: fixed; top: 52px; right: 12px; width: min(360px, 40vw); max-height: calc(100vh - 90px); overflow: auto;
    background: rgba(12,15,34,.92); border: 1px solid #2a3160; border-radius: 8px; padding: 12px 14px; display: none; }
  #panel h2 { margin: 0 0 4px; font-size: 14px; }
  #panel .meta { color: #8b93b8; font-size: 11px; margin-bottom: 8px; }
  #panel pre { white-space: pre-wrap; word-break: break-word; font: 12px ui-monospace, Consolas, monospace; margin: 0; color: #c9d1f5; }
  #panel .x { float: right; cursor: pointer; color: #8b93b8; }
  #banner { position: fixed; top: 50%; left: 50%; transform: translate(-50%,-50%); background: rgba(12,15,34,.95);
    border: 1px solid #2a3160; border-radius: 8px; padding: 14px 18px; display: none; text-align: center; }

  /* ---- brain icon: dim at rest, flickers with lightning when the brain fires */
  .dbrain { display: inline-block; width: 28px; height: 28px; flex: none; vertical-align: middle; }
  .dbrain svg { width: 100%; height: 100%; overflow: visible; }
  .dbrain .br-body { fill: #f4bec9; stroke: #b0607a; stroke-width: 1; opacity: 0.5; transition: opacity 0.3s; }
  .dbrain .br-fold { fill: none; stroke: #b0607a; stroke-width: 1.1; stroke-linecap: round; opacity: 0.6; }
  .dbrain .br-bolt { fill: #e0f2fe; stroke: #7dd3fc; stroke-width: 0.9; opacity: 0; }
  .dbrain.zap .br-body, .dbrain.hot .br-body { opacity: 1; fill: #ffd3e0; }
  .dbrain.zap svg { animation: br-flick 0.9s steps(1) 1; }
  .dbrain.zap .br-bolt { animation: br-bolt 0.9s steps(1) 1; }
  .dbrain.hot .br-bolt { animation: br-bolt 0.75s steps(1) infinite; }
  .dbrain.hot .br-bolt:nth-of-type(2) { animation-duration: 0.93s; animation-delay: 0.2s; }
  .dbrain.hot .br-bolt:nth-of-type(3) { animation-duration: 1.17s; animation-delay: 0.45s; }
  .dbrain.hot svg { animation: br-flick 1.3s steps(1) infinite; }
  @keyframes br-flick { 0% { opacity: 1; } 10% { opacity: 0.55; } 20% { opacity: 1; } 35% { opacity: 0.7; } 50% { opacity: 1; } 70% { opacity: 0.8; } }
  @keyframes br-bolt { 0%, 30%, 60% { opacity: 0; } 10%, 40% { opacity: 1; } 75% { opacity: 0.7; } }
  @media (prefers-reduced-motion: reduce) { .dbrain *, .dbrain svg { animation: none !important; } }
</style>
</head>
<body>
<div id="view"></div>
<div class="bar">
  <span class="dbrain" id="icon" title="Lights up when Omni thinks, reads or writes its brain"><svg viewBox="0 0 32 32" aria-hidden="true">
    <path class="br-body" d="M16 5.5c-1.6-1.6-4.6-1.8-6.3-.2-2.4-.4-4.6 1.6-4.4 4-1.9 1-2.6 3.4-1.6 5.2-1.2 1.7-.9 4.2.8 5.4-.1 2.4 2 4.4 4.4 4.2 1.3 1.8 4 2.3 5.8 1.1l1.3-.8 1.3.8c1.8 1.2 4.5.7 5.8-1.1 2.4.2 4.5-1.8 4.4-4.2 1.7-1.2 2-3.7.8-5.4 1-1.8.3-4.2-1.6-5.2.2-2.4-2-4.4-4.4-4-1.7-1.6-4.7-1.4-6.3.2z"/>
    <path class="br-fold" d="M16 6v19.5M10 10c2 .6 2.6 2.4 2 4M8 16.5c2-.4 3.6.6 4 2.4M22 10c-2 .6-2.6 2.4-2 4M24 16.5c-2-.4-3.6.6-4 2.4M11 22c1.2-1.2 3-1.4 4.4-.6M21 22c-1.2-1.2-3-1.4-4.4-.6"/>
    <path class="br-bolt" d="M6 2 l3.5 4.2 -2 .5 3 4.3 -5.2-4.6 2.2-.4z"/>
    <path class="br-bolt" d="M27 3 l-2.6 4.8 2 .2 -3.6 4 4.2-5.4 -2-.2z"/>
    <path class="br-bolt" d="M17 27 l-1.4 4 2-.8 -1 3.6 2.6-4.4 -2 .6z"/>
  </svg></span>
  <span class="title">Omni brain</span>
  <span class="live" id="live" title="live"></span>
  <span class="counts" id="counts"></span>
  <input id="search" type="text" placeholder="search nodes…" autocomplete="off">
</div>
<div class="foot" id="log"></div>
<div class="hint">drag: turn · shift/right-drag: pan · wheel: zoom · click: details</div>
<div id="panel"><span class="x" id="panelX">✕</span><h2 id="pTitle"></h2><div class="meta" id="pMeta"></div><pre id="pBody"></pre></div>
<div id="banner"></div>
<script>
(function () {
  "use strict";
  var KEY = new URLSearchParams(location.search).get("k") || "";
  function api(p) { return p + (p.indexOf("?") < 0 ? "?" : "&") + "k=" + encodeURIComponent(KEY); }
  var REDUCED = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---- icon -----------------------------------------------------------
  var icon = document.getElementById("icon"), zapT = null;
  function zap() {
    icon.classList.remove("zap"); void icon.offsetWidth; icon.classList.add("zap");
    clearTimeout(zapT); zapT = setTimeout(function () { icon.classList.remove("zap"); }, 950);
  }
  function hot(on) { icon.classList.toggle("hot", !!on); }

  // ---- canvas ---------------------------------------------------------
  var view = document.getElementById("view");
  var canvas = document.createElement("canvas");
  view.appendChild(canvas);
  var ctx = canvas.getContext("2d");
  var W = 1, H = 1, DPR = 1;
  function resize() {
    W = Math.max(1, innerWidth); H = Math.max(1, innerHeight);
    DPR = Math.min(1.5, Math.max(1, devicePixelRatio || 1));
    canvas.width = W * DPR; canvas.height = H * DPR;
    canvas.style.width = W + "px"; canvas.style.height = H + "px";
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    brainCache.key = "";
    if (typeof layout === "function" && nodes.length) layout();
  }

  // ---- 3D orbit camera ------------------------------------------------
  var FOCAL = 640, NEAR = 30;
  var cam = { yaw: 0.5, pitch: 0.3, dist: 1100, tx: 0, ty: 0, tz: 0 };
  var userMoved = false;
  function rotate(x, y, z) {
    var cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    var x1 = x * cy - z * sy, z1 = x * sy + z * cy;
    var cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
  }
  function invRotate(x, y, z) {
    var cp = Math.cos(-cam.pitch), sp = Math.sin(-cam.pitch);
    var y1 = y * cp - z * sp, z1 = y * sp + z * cp;
    var cy = Math.cos(-cam.yaw), sy = Math.sin(-cam.yaw);
    return [x * cy - z1 * sy, y1, x * sy + z1 * cy];
  }
  function project(x, y, z) {
    var r = rotate(x - cam.tx, y - cam.ty, z - cam.tz);
    var depth = r[2] + cam.dist;
    if (depth < NEAR) return null;
    var f = FOCAL / depth;
    return { sx: W / 2 + r[0] * f, sy: (H + 40) / 2 + r[1] * f, scale: f, depth: depth };
  }

  // ---- the central brain: procedural mesh (from Darius) ---------------
  var BRAIN_RADIUS = 78;
  function buildBrainMesh(lonSteps, latSteps) {
    var verts = [], faces = [], i, j;
    for (i = 0; i <= latSteps; i++) {
      var phi = (i / latSteps) * Math.PI;
      for (j = 0; j <= lonSteps; j++) {
        var theta = (j / lonSteps) * Math.PI * 2;
        var sp = Math.sin(phi), cp = Math.cos(phi), st = Math.sin(theta), ct = Math.cos(theta);
        var rad = 1 + 0.055 * Math.sin(9 * theta + 2.5 * phi) + 0.040 * Math.sin(13 * phi + 1.7)
                    + 0.028 * Math.sin(17 * theta - 3.1 * phi) + 0.020 * Math.sin(23 * phi + 5 * theta);
        var x = sp * ct, y = cp, z = sp * st;
        rad -= Math.exp(-Math.pow(x * 6.5, 2)) * Math.max(0, y) * 0.30;                       // fissure
        rad += 0.17 * Math.exp(-Math.pow((y + 0.35) * 2.6, 2)) * Math.exp(-Math.pow(z * 1.1, 2)) * Math.abs(x); // temporal lobes
        rad *= 1 - 0.10 * Math.max(0, -z) * Math.max(0, y);
        rad *= 1 + 0.06 * Math.max(0, z);
        if (y < -0.55) rad *= 1 - 0.22 * (Math.abs(y) - 0.55);
        verts.push([x * rad * 0.80, y * rad * 0.74, z * rad * 1.06]);
      }
    }
    var stride = lonSteps + 1;
    for (i = 0; i < latSteps; i++) for (j = 0; j < lonSteps; j++) {
      var i0 = i * stride + j;
      faces.push([i0, i0 + 1, i0 + stride + 1, i0 + stride]);
    }
    var base = verts.length, cl = 10, cn = 16;                                                 // cerebellum
    for (i = 0; i <= cl; i++) {
      var cphi = (i / cl) * Math.PI;
      for (j = 0; j <= cn; j++) {
        var cth = (j / cn) * Math.PI * 2, cr = 0.40 + 0.055 * Math.sin(22 * cphi) + 0.02 * Math.sin(9 * cth);
        verts.push([Math.sin(cphi) * Math.cos(cth) * cr * 0.92, Math.cos(cphi) * cr * 0.48 - 0.46, Math.sin(cphi) * Math.sin(cth) * cr * 0.78 + 0.62]);
      }
    }
    var cs = cn + 1;
    for (i = 0; i < cl; i++) for (j = 0; j < cn; j++) {
      var k0 = base + i * cs + j;
      faces.push([k0, k0 + 1, k0 + cs + 1, k0 + cs]);
    }
    return { verts: verts, faces: faces };
  }
  var BRAIN_MESH = buildBrainMesh(40, 28);
  var brainCache = { key: "", canvas: document.createElement("canvas"), half: 0, rel: [] };

  function paintBrainMesh(g, mesh, centre, energy) {
    var n = mesh.verts.length, pts = new Array(n), c3 = new Array(n), i;
    for (i = 0; i < n; i++) {
      var v = mesh.verts[i];
      var wx = centre.x + v[0] * BRAIN_RADIUS, wy = centre.y + v[1] * BRAIN_RADIUS, wz = centre.z + v[2] * BRAIN_RADIUS;
      c3[i] = rotate(wx - cam.tx, wy - cam.ty, wz - cam.tz);
      pts[i] = project(wx, wy, wz);
    }
    var LX = -0.45, LY = -0.78, LZ = -0.44, list = [];
    for (i = 0; i < mesh.faces.length; i++) {
      var f = mesh.faces[i], a = pts[f[0]], b = pts[f[1]], c = pts[f[2]], d = pts[f[3]];
      if (!a || !b || !c || !d) continue;
      if ((b.sx - a.sx) * (c.sy - a.sy) - (b.sy - a.sy) * (c.sx - a.sx) <= 0) continue;
      var A = c3[f[0]], B = c3[f[1]], C = c3[f[2]];
      var ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
      var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      list.push({ a: a, b: b, c: c, d: d, depth: (a.depth + b.depth + c.depth + d.depth) / 4,
        lambert: Math.max(0, nx * LX + ny * LY + nz * LZ), rim: Math.pow(1 - Math.abs(nz), 2.2) });
    }
    list.sort(function (p, q) { return q.depth - p.depth; });
    g.strokeStyle = "rgba(38,22,32,0.5)"; g.lineWidth = 0.6;
    for (i = 0; i < list.length; i++) {
      var t = list[i], shade = 0.20 + 0.80 * t.lambert;
      var rr = 60 + 175 * shade + 42 * t.rim, gg = 48 + 118 * shade + 24 * t.rim, bb = 60 + 126 * shade + 66 * t.rim;
      if (energy > 0) { rr *= 1 - 0.18 * energy; gg = gg * (1 - 0.05 * energy) + 14 * energy; bb = bb * (1 - 0.02 * energy) + 46 * energy; }
      g.fillStyle = "rgb(" + (rr | 0) + "," + (gg | 0) + "," + (bb | 0) + ")";
      g.beginPath(); g.moveTo(t.a.sx, t.a.sy); g.lineTo(t.b.sx, t.b.sy); g.lineTo(t.c.sx, t.c.sy); g.lineTo(t.d.sx, t.d.sy);
      g.closePath(); g.fill();
      if (t.lambert < 0.30) g.stroke();
    }
    return pts;
  }

  function drawElectricSegment(pa, pb, color, width, segments) {
    var dx = pb.sx - pa.sx, dy = pb.sy - pa.sy, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
    ctx.strokeStyle = color; ctx.lineWidth = width;
    ctx.beginPath(); ctx.moveTo(pa.sx, pa.sy);
    for (var i = 1; i < segments; i++) {
      var t = i / segments, jit = (Math.random() - 0.5) * Math.min(14, len * 0.18);
      ctx.lineTo(pa.sx + dx * t + nx * jit, pa.sy + dy * t + ny * jit);
    }
    ctx.lineTo(pb.sx, pb.sy); ctx.stroke();
  }

  function drawBrain(centre, now, energy) {
    var pc = project(centre.x, centre.y, centre.z);
    if (!pc) return;
    var key = [cam.yaw.toFixed(3), cam.pitch.toFixed(3), Math.round(pc.scale * 200), Math.round(energy * 10), DPR, W, H].join("|");
    var bc = brainCache;
    if (key !== bc.key) {
      bc.key = key;
      bc.half = Math.ceil(BRAIN_RADIUS * 1.6 * pc.scale) + 4;
      var px = Math.ceil(bc.half * 2 * DPR);
      if (bc.canvas.width !== px) { bc.canvas.width = px; bc.canvas.height = px; }
      var g = bc.canvas.getContext("2d");
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, px, px);
      g.setTransform(DPR, 0, 0, DPR, (bc.half - pc.sx) * DPR, (bc.half - pc.sy) * DPR);
      var pts = paintBrainMesh(g, BRAIN_MESH, centre, Math.round(energy * 10) / 10);
      bc.rel = pts.map(function (q) { return q ? [q.sx - pc.sx, q.sy - pc.sy] : null; });
    }
    ctx.drawImage(bc.canvas, pc.sx - bc.half, pc.sy - bc.half, bc.half * 2, bc.half * 2);
    // Electricity across the surface while Omni works: energy is 0 idle, 1 thinking.
    if (energy > 0.01 && !REDUCED && bc.rel.length) {
      var arcs = Math.round(2 + energy * 6);
      ctx.lineCap = "round";
      for (var s = 0; s < arcs; s++) {
        var seed = Math.floor(now / 90) * 31 + s * 977;
        var i1 = (seed * 1103515245 + 12345) >>> 0, i2 = (i1 * 1103515245 + 12345) >>> 0;
        var r1 = bc.rel[i1 % bc.rel.length], r2 = bc.rel[i2 % bc.rel.length];
        if (!r1 || !r2 || Math.hypot(r2[0] - r1[0], r2[1] - r1[1]) > 130 * pc.scale * 1.6) continue;
        var p1 = { sx: pc.sx + r1[0], sy: pc.sy + r1[1] }, p2 = { sx: pc.sx + r2[0], sy: pc.sy + r2[1] };
        var a0 = 0.55 + 0.45 * Math.sin(now / 70 + s);
        ctx.globalAlpha = a0 * 0.35; drawElectricSegment(p1, p2, "#7dd3fc", 4, 4);
        ctx.globalAlpha = a0; drawElectricSegment(p1, p2, s % 3 === 0 ? "#eaf4ff" : "#7dd3fc", 1.3, 4);
      }
      ctx.globalAlpha = 1;
    }
  }

  // ---- stars ----------------------------------------------------------
  var stars = [];
  for (var si = 0; si < 360; si++) {
    var sa = Math.random() * Math.PI * 2, sb = Math.acos(Math.random() * 2 - 1), sr = 2400 + Math.random() * 2000;
    stars.push({ x: sr * Math.sin(sb) * Math.cos(sa), y: sr * Math.sin(sb) * Math.sin(sa), z: sr * Math.cos(sb), r: Math.random() * 1.2 + 0.6, band: si % 3 });
  }
  function drawStars() {
    var A = [0.25, 0.45, 0.7];
    for (var band = 0; band < 3; band++) {
      ctx.fillStyle = "rgba(223,230,255," + A[band] + ")"; ctx.beginPath();
      for (var i = band; i < stars.length; i += 3) {
        var s = stars[i], p = project(s.x, s.y, s.z);
        if (p && p.sx > -2 && p.sx < W + 2 && p.sy > -2 && p.sy < H + 2) ctx.rect(p.sx, p.sy, s.r, s.r);
      }
      ctx.fill();
    }
  }

  // ---- graph ----------------------------------------------------------
  var COLORS = { brain: "#eaf2ff", hub: "#c4b5fd", memory: "#f0abfc", summary: "#fbbf24", plan: "#6ee7b7",
    todo: "#4fd1ff", session: "#fb7185", project: "#f97316", tool: "#6ea8ff", file: "#38bdf8" };
  function hashHue(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 360; }
  function colorOf(n) { return COLORS[n.category] || ("hsl(" + hashHue(n.category || "x") + ",70%,62%)"); }
  function radiusOf(n) {
    if (n.id === COORD) return 22;
    if (n.category === "hub") return 9;
    return Math.min(9, 4 + Math.sqrt(n.deg || 0) * 1.2);
  }
  function rgba(color, a) {
    if (color.charAt(0) === "#") { var v = parseInt(color.slice(1), 16); return "rgba(" + ((v >> 16) & 255) + "," + ((v >> 8) & 255) + "," + (v & 255) + "," + a + ")"; }
    if (color.indexOf("hsl(") === 0) return color.replace("hsl(", "hsla(").replace(")", "," + a + ")");
    return color;
  }

  var COORD = "sys-coordinator";
  var nodes = [], edges = [], byId = new Map(), edgeKeys = new Set();
  var searchTerm = "";

  function addNode(n) {
    var have = byId.get(n.id);
    if (have) { if (n.label) have.label = n.label; return have; }
    var nd = { id: n.id, label: n.label || n.id, category: n.category || "live", live: !!n.live, deg: 0,
      x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 0, placed: false };
    nodes.push(nd); byId.set(nd.id, nd);
    return nd;
  }
  function addEdge(s, t, kind) {
    if (!s || !t || s === t || !byId.has(s) || !byId.has(t)) return false;
    var k = s < t ? s + "|" + t : t + "|" + s;
    if (edgeKeys.has(k)) return false;
    edgeKeys.add(k); edges.push({ source: s, target: t, kind: kind || "" });
    byId.get(s).deg++; byId.get(t).deg++;
    return true;
  }

  // Layout: a tree grown out of the brain. Hubs sit on a sphere around it;
  // each node's children fan out on a shell around their parent, pushed
  // outward, so the network reads as branches leaving the brain. Cheap and
  // stable: no force simulation, positions ease toward their targets.
  function fib(i, n) {
    var y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(Math.max(0, 1 - y * y)), th = i * 2.399963229728653;
    return [Math.cos(th) * r, y, Math.sin(th) * r];
  }
  function layout() {
    var adj = new Map();
    edges.forEach(function (e) {
      if (!adj.has(e.source)) adj.set(e.source, []);
      if (!adj.has(e.target)) adj.set(e.target, []);
      adj.get(e.source).push(e.target); adj.get(e.target).push(e.source);
    });
    var parent = new Map(), kids = new Map(), depth = new Map([[COORD, 0]]), queue = [COORD];
    while (queue.length) {
      var id = queue.shift(), list = (adj.get(id) || []).slice().sort();
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        if (depth.has(c)) continue;
        depth.set(c, depth.get(id) + 1); parent.set(c, id);
        if (!kids.has(id)) kids.set(id, []);
        kids.get(id).push(c); queue.push(c);
      }
    }
    var orphans = nodes.filter(function (n) { return !depth.has(n.id); }).map(function (n) { return n.id; });
    if (orphans.length) { kids.set(COORD, (kids.get(COORD) || []).concat(orphans)); orphans.forEach(function (o) { depth.set(o, 1); parent.set(o, COORD); }); }
    var root = byId.get(COORD);
    if (root) { root.tx = root.ty = root.tz = 0; }
    var stack = [COORD];
    while (stack.length) {
      var pid = stack.pop(), p = byId.get(pid), ch = kids.get(pid) || [];
      if (!p || !ch.length) continue;
      var out = pid === COORD ? null : [p.tx, p.ty, p.tz], ol = out ? Math.hypot(out[0], out[1], out[2]) || 1 : 1;
      var shell = pid === COORD ? 230 : 46 + 9 * Math.sqrt(ch.length);
      for (var k = 0; k < ch.length; k++) {
        var n = byId.get(ch[k]), d = fib(k, ch.length);
        if (out) { d = [d[0] + 1.3 * out[0] / ol, d[1] + 1.3 * out[1] / ol, d[2] + 1.3 * out[2] / ol]; var dl = Math.hypot(d[0], d[1], d[2]) || 1; d = [d[0] / dl, d[1] / dl, d[2] / dl]; }
        n.tx = p.tx + d[0] * shell; n.ty = p.ty + d[1] * shell; n.tz = p.tz + d[2] * shell;
        if (!n.placed) { n.x = p.x; n.y = p.y; n.z = p.z; n.placed = true; }  // grow out of the parent
        stack.push(n.id);
      }
    }
    if (root && !root.placed) root.placed = true;
    // Frame it: back far enough that the 90th-percentile node fits the
    // window (one far-flung node must not shrink everything to a speck).
    var radii = nodes.map(function (n) { return Math.hypot(n.tx, n.ty, n.tz); }).sort(function (a, b) { return a - b; });
    var r90 = radii.length ? radii[Math.floor(radii.length * 0.9)] : 300;
    frameDist = Math.max(420, Math.min(4000, (r90 + 90) * FOCAL / (0.55 * Math.min(W, H - 40))));
  }
  var frameDist = 1100;
  var layoutDirty = false;
  function relayoutSoon() { layoutDirty = true; }

  // ---- live activity: pulses, flashes, in-use glow ---------------------
  var pulses = [], flashes = new Map(), inUseUntil = new Map(), thinking = false;
  function pulse(from, to, color, dur) {
    if (REDUCED || !byId.has(from) || !byId.has(to) || pulses.length > 400) return;
    pulses.push({ from: from, to: to, start: performance.now(), dur: dur || 700, color: color || "#eaf2ff" });
  }
  function walk(path, color, step) {
    path = path.filter(function (id) { return byId.has(id); });
    for (var i = 0; i + 1 < path.length; i++) (function (a, b, d) { setTimeout(function () { pulse(a, b, color, step); }, d); })(path[i], path[i + 1], i * step * 0.8);
  }
  function flash(id, color, dur, sustain) {
    flashes.set(id, { start: performance.now(), dur: dur || 900, color: color || "#eaf2ff" });
    if (sustain !== false) inUseUntil.set(id, performance.now() + 6000);
  }

  var logEl = document.getElementById("log"), logLines = [];
  function log(text) {
    logLines.push(text); if (logLines.length > 6) logLines.shift();
    logEl.textContent = "";
    logLines.forEach(function (l) { var d = document.createElement("div"); d.textContent = l; logEl.appendChild(d); });
  }

  function handle(ev) {
    if (ev.kind === "_replay_end") return;
    if (ev.kind === "_shutdown") { showBanner(ev.reason === "restart" ? "Omni is restarting the view…" : "Omni closed. This page reconnects when /brain view runs again."); return; }
    if (ev.replay) { if (ev.kind === "thinking") { thinking = ev.phase === "start"; hot(thinking); } return; }
    if (ev.kind === "thinking") {
      thinking = ev.phase === "start"; hot(thinking);
      if (thinking) { log("thinking…"); flash(COORD, "#eaf2ff", 900, false); }
    } else if (ev.kind === "tool_call") {
      var route = byId.has(ev.route) ? ev.route : COORD;
      if (ev.phase === "start") {
        log("▶ " + (ev.tool || "tool"));
        pulse(COORD, route, "#6ea8ff", 500); flash(route, "#6ea8ff", 700);
      } else {
        var ok = ev.ok !== false, col = ok ? "#6ee7b7" : "#f87171";
        log((ok ? "✓ " : "✗ ") + (ev.tool || "tool"));
        var tc = ev.callId ? "tc-" + ev.callId : null;
        if (tc && byId.has(tc)) { pulse(tc, route, col, 450); flash(tc, col, 700); setTimeout(function () { pulse(route, COORD, col, 500); }, 360); }
        else pulse(route, COORD, col, 500);
        flash(route, col, 700);
      }
    } else if (ev.kind === "live_node") {
      if (byId.has(ev.nodeId)) return;
      addNode({ id: ev.nodeId, label: ev.label, category: ev.nodeKind === "tool-call" ? "tool" : ev.nodeKind, live: true });
      var par = ev.parent === "sys-sessions" ? "cat-session" : ev.parent;
      addEdge(par, ev.nodeId, "live"); relayoutSoon();
      setTimeout(function () { pulse(par, ev.nodeId, "#6ea8ff", 450); flash(ev.nodeId, "#6ea8ff", 700); }, 60);
    } else if (ev.kind === "live_edge") {
      if (addEdge(ev.source, ev.target, ev.edgeKind)) relayoutSoon();
    } else if (ev.kind === "brain_write") {
      zap();
      var hub = "cat-" + ev.category, isNew = !byId.has(ev.id);
      addNode({ id: ev.id, label: ev.label, category: ev.category });
      addEdge(hub, ev.id, "in");
      (ev.links || []).forEach(function (t) { addEdge(ev.id, t, "link"); });
      if (isNew) relayoutSoon();
      log((ev.op === "add" ? "learned " : "updated ") + ev.category + ": " + (ev.label || ev.id));
      setTimeout(function () {
        walk([COORD, hub, ev.id], COLORS[ev.category] || "#eaf2ff", 380);
        flash(ev.id, COLORS[ev.category] || "#eaf2ff", 1100);
        (ev.links || []).forEach(function (t, i) { setTimeout(function () { pulse(ev.id, t, "#c4b5fd", 500); }, 700 + i * 80); });
      }, 80);
    } else if (ev.kind === "brain_read") {
      zap();
      log("recalled " + (ev.ids || []).length + " for: " + (ev.query || ""));
      (ev.ids || []).forEach(function (id, i) {
        setTimeout(function () {
          if (!byId.has(id)) return;
          flash(id, "#fbbf24", 900);
          var n = byId.get(id), hubId = "cat-" + n.category;
          walk(byId.has(hubId) ? [id, hubId, COORD] : [id, COORD], "#fbbf24", 360);
        }, i * 90);
      });
    } else if (ev.kind === "brain_link") {
      if (addEdge(ev.source, ev.target, ev.edgeKind)) relayoutSoon();
      pulse(ev.source, ev.target, "#c4b5fd", 600);
    }
  }

  // ---- input ----------------------------------------------------------
  var drag = null, hoverNode = null, selected = null, lastProj = new Map();
  canvas.addEventListener("contextmenu", function (e) { e.preventDefault(); });
  canvas.addEventListener("mousedown", function (e) {
    drag = { x: e.clientX, y: e.clientY, pan: e.shiftKey || e.button === 2, moved: false };
    canvas.classList.add("dragging");
  });
  addEventListener("mouseup", function (e) {
    canvas.classList.remove("dragging");
    if (drag && !drag.moved && e.target === canvas) select(pick(e.clientX, e.clientY));
    drag = null;
  });
  addEventListener("mousemove", function (e) {
    if (!drag) { hoverNode = pick(e.clientX, e.clientY); return; }
    var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    drag.x = e.clientX; drag.y = e.clientY;
    userMoved = true;
    if (drag.pan) {
      var f = cam.dist / FOCAL, w = invRotate(-dx * f, -dy * f, 0);
      cam.tx += w[0]; cam.ty += w[1]; cam.tz += w[2];
    } else {
      cam.yaw += dx * 0.006;
      cam.pitch = Math.max(-1.45, Math.min(1.45, cam.pitch + dy * 0.006));
    }
  });
  canvas.addEventListener("wheel", function (e) {
    e.preventDefault(); userMoved = true;
    cam.dist = Math.max(160, Math.min(5000, cam.dist * Math.exp(e.deltaY * 0.001)));
  }, { passive: false });
  function pick(x, y) {
    var best = null, bd = 1e9;
    lastProj.forEach(function (p, id) {
      var n = byId.get(id), r = Math.max(8, radiusOf(n) * p.scale * 1.4) + (id === COORD ? 40 * p.scale : 0);
      var d = Math.hypot(p.sx - x, p.sy - y);
      if (d < r && p.depth < bd + 400 && d < bd) { bd = d; best = n; }
    });
    return best;
  }
  var panel = document.getElementById("panel");
  document.getElementById("panelX").onclick = function () { select(null); };
  function select(n) {
    selected = n;
    if (!n) { panel.style.display = "none"; return; }
    panel.style.display = "block";
    document.getElementById("pTitle").textContent = n.label;
    document.getElementById("pMeta").textContent = n.category + " · " + n.id + " · " + n.deg + " links";
    document.getElementById("pBody").textContent = "";
    if (n.live || n.category === "hub" || n.id === COORD) return;
    fetch(api("/api/node?id=" + encodeURIComponent(n.id)), { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d || selected !== n) return;
      document.getElementById("pMeta").textContent = d.category + " · " + d.id + " · updated " + String(d.updated || "").replace("T", " ").slice(0, 16);
      document.getElementById("pBody").textContent = d.body || "";
    }).catch(function () {});
  }
  document.getElementById("search").addEventListener("input", function (e) { searchTerm = e.target.value.trim().toLowerCase(); });
  function matches(n) { return !searchTerm || n.label.toLowerCase().indexOf(searchTerm) >= 0 || n.category.indexOf(searchTerm) === 0; }

  // ---- draw -----------------------------------------------------------
  function draw(now) {
    if (layoutDirty) { layoutDirty = false; layout(); }
    if (!userMoved) { cam.dist += (frameDist - cam.dist) * 0.05; if (!REDUCED) cam.yaw += 0.0012; }
    for (var m = 0; m < nodes.length; m++) {
      var nn = nodes[m];
      nn.x += (nn.tx - nn.x) * 0.08; nn.y += (nn.ty - nn.y) * 0.08; nn.z += (nn.tz - nn.z) * 0.08;
    }
    ctx.fillStyle = "#05060f"; ctx.fillRect(0, 0, W, H);
    drawStars();
    var proj = [];
    lastProj = new Map();
    for (var i = 0; i < nodes.length; i++) {
      var p0 = project(nodes[i].x, nodes[i].y, nodes[i].z);
      if (!p0) continue;
      lastProj.set(nodes[i].id, p0); proj.push({ n: nodes[i], p: p0 });
    }
    proj.sort(function (a, b) { return b.p.depth - a.p.depth; });
    var active = 0;
    inUseUntil.forEach(function (u, id) { if (u > now) active++; else inUseUntil.delete(id); });

    // wires: faint, with a slow charge riding the hub branches
    ctx.lineWidth = 1; ctx.strokeStyle = "rgba(120,140,220,0.16)"; ctx.beginPath();
    var hot = [];
    for (var e = 0; e < edges.length; e++) {
      var ed = edges[e], pa = lastProj.get(ed.source), pb = lastProj.get(ed.target);
      if (!pa || !pb) continue;
      var a = byId.get(ed.source), b = byId.get(ed.target);
      if (searchTerm && !(matches(a) && matches(b))) continue;
      if ((inUseUntil.get(ed.source) > now) || (inUseUntil.get(ed.target) > now)) { hot.push([pa, pb]); continue; }
      ctx.moveTo(pa.sx, pa.sy); ctx.lineTo(pb.sx, pb.sy);
      if (!REDUCED && ed.kind === "hub") {
        var ph = ((now / 2200) + e * 0.137) % 1;
        ctx.stroke(); ctx.fillStyle = "rgba(196,181,253,0.55)"; ctx.fillRect(pa.sx + (pb.sx - pa.sx) * ph - 1, pa.sy + (pb.sy - pa.sy) * ph - 1, 2.2, 2.2); ctx.beginPath();
      }
    }
    ctx.stroke();
    for (var h = 0; h < hot.length; h++) {
      ctx.globalAlpha = 0.8; drawElectricSegment(hot[h][0], hot[h][1], "rgba(125,211,252,0.75)", 1.3, 4);
    }
    ctx.globalAlpha = 1;

    var labels = [];
    for (var q = 0; q < proj.length; q++) {
      var nd = proj[q].n, p = proj[q].p, isBrain = nd.id === COORD, dim = searchTerm && !matches(nd);
      var r = radiusOf(nd) * (isBrain ? 1 + Math.sin(now / 900) * 0.12 : 1) * Math.min(2.2, Math.max(0.35, p.scale * 1.15));
      var col = colorOf(nd), inUse = inUseUntil.get(nd.id) > now;
      if (isBrain) {
        var energy = thinking ? 1 : (inUse ? 0.55 : (active ? 0.35 : 0));
        var aura = ctx.createRadialGradient(p.sx, p.sy, r * 0.5, p.sx, p.sy, r * 4.2);
        aura.addColorStop(0, "rgba(244,190,205," + (0.20 + 0.22 * energy) + ")");
        aura.addColorStop(0.5, "rgba(180,140,255,0.08)"); aura.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = aura; ctx.beginPath(); ctx.arc(p.sx, p.sy, r * 4.2, 0, Math.PI * 2); ctx.fill();
        drawBrain(nd, now, energy);
        labels.push({ text: "Omni brain", x: p.sx, y: p.sy - r * 2.4, size: 12, pr: 100, alpha: 0.9, color: "#f2d7de" });
        continue;
      }
      ctx.globalAlpha = dim ? 0.12 : 1;
      if (inUse && !REDUCED) {
        ctx.globalAlpha = 0.3 + 0.15 * Math.sin(now / 260); ctx.strokeStyle = col; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(p.sx, p.sy, r + 6 + Math.sin(now / 260) * 2, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = dim ? 0.12 : 1;
      }
      var g = ctx.createRadialGradient(p.sx, p.sy, 0, p.sx, p.sy, r * 2.4);
      g.addColorStop(0, rgba(col, 0.95)); g.addColorStop(0.35, rgba(col, 0.55)); g.addColorStop(1, rgba(col, 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.sx, p.sy, r * 2.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#ffffff"; ctx.globalAlpha *= 0.85; ctx.beginPath(); ctx.arc(p.sx, p.sy, Math.max(1, r * 0.35), 0, Math.PI * 2); ctx.fill();
      if (nd.category === "hub" && !dim) {
        ctx.globalAlpha = 0.35; ctx.strokeStyle = col; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.ellipse(p.sx, p.sy, r * 1.9, r * 1.9 * 0.4, now / 2600 + hashHue(nd.id) / 57, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (nd === hoverNode || nd === selected) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(p.sx, p.sy, r + 3, 0, Math.PI * 2); ctx.stroke(); }
      var fl = flashes.get(nd.id);
      if (fl) {
        var ft = (now - fl.start) / fl.dur;
        if (ft >= 1) flashes.delete(nd.id);
        else { ctx.globalAlpha = 1 - ft; ctx.strokeStyle = fl.color; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p.sx, p.sy, r + 4 + ft * 18, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1; }
      }
      var big = nd.category === "hub" || nd === hoverNode || nd === selected || inUse || (searchTerm && !dim) || p.scale > 0.95;
      if (big) labels.push({ text: nd.label, x: p.sx, y: p.sy - r - 7, size: nd.category === "hub" ? 12 : 11, alpha: dim ? 0.2 : 0.85,
        pr: (nd === hoverNode || nd === selected) ? 99 : (inUse ? 50 : (nd.category === "hub" ? 40 : p.scale)), color: "#dfe6ff" });
    }

    // labels: most important first, skipping any that would overlap
    labels.sort(function (a, b) { return b.pr - a.pr; });
    if (labels.length > 80) labels.length = 80;
    ctx.textAlign = "center";
    var placed = [];
    for (var l = 0; l < labels.length; l++) {
      var lb = labels[l], text = lb.text.length > 48 ? lb.text.slice(0, 47) + "…" : lb.text;
      ctx.font = lb.size + "px -apple-system, Segoe UI, system-ui, sans-serif";
      var hw = ctx.measureText(text).width / 2 + 3, hh = lb.size * 0.75;
      var bx = { l: lb.x - hw, r: lb.x + hw, t: lb.y - hh, b: lb.y + hh * 0.4 }, hit = false;
      for (var pj = 0; pj < placed.length; pj++) { var o = placed[pj]; if (bx.l < o.r && bx.r > o.l && bx.t < o.b && bx.b > o.t) { hit = true; break; } }
      if (hit) continue;
      placed.push(bx);
      ctx.globalAlpha = lb.alpha; ctx.fillStyle = "rgba(5,6,15,0.6)"; ctx.fillText(text, lb.x + 1, lb.y + 1);
      ctx.fillStyle = lb.color; ctx.fillText(text, lb.x, lb.y);
    }
    ctx.globalAlpha = 1;

    // pulses: a jagged bolt with a bright head travelling from one node to the next
    for (var pi = pulses.length - 1; pi >= 0; pi--) {
      var pu = pulses[pi], t = (now - pu.start) / pu.dur;
      if (t >= 1) { pulses.splice(pi, 1); continue; }
      if (t < 0) continue;
      var pf = lastProj.get(pu.from), pt = lastProj.get(pu.to);
      if (!pf || !pt) continue;
      ctx.globalAlpha = Math.sin(Math.PI * Math.min(1, t * 1.1));
      drawElectricSegment(pf, pt, pu.color, 2, 5);
      var hx = pf.sx + (pt.sx - pf.sx) * t, hy = pf.sy + (pt.sy - pf.sy) * t, rad = 8 * Math.max(0.5, (pf.scale + pt.scale) / 2);
      var pg = ctx.createRadialGradient(hx, hy, 0, hx, hy, rad);
      pg.addColorStop(0, pu.color); pg.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = pg; ctx.beginPath(); ctx.arc(hx, hy, rad, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
    }
    requestAnimationFrame(draw);
  }

  // ---- data -----------------------------------------------------------
  var countsEl = document.getElementById("counts");
  function showCounts(c) {
    if (!c) return;
    var parts = [];
    var PLURAL = { memory: "memories", summary: "summaries" };
    Object.keys(c).forEach(function (k) { if (c[k]) parts.push(c[k] + " " + (c[k] === 1 ? k : (PLURAL[k] || k + "s"))); });
    countsEl.textContent = parts.join(" · ") || "empty brain: memories, summaries, plans and sessions appear here as Omni works";
  }
  function loadGraph() {
    return fetch(api("/api/graph"), { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error(r.status === 403 ? "This page needs the link /brain view prints." : "HTTP " + r.status);
      return r.json();
    }).then(function (g) {
      COORD = g.coordinator || COORD;
      var old = byId;
      nodes = []; edges = []; byId = new Map(); edgeKeys = new Set();
      g.nodes.forEach(function (n) {
        var nd = addNode(n), prev = old.get(n.id);
        if (prev) { nd.x = prev.x; nd.y = prev.y; nd.z = prev.z; nd.placed = true; }
      });
      g.edges.forEach(function (e) { addEdge(e.source, e.target, e.kind); });
      layout();
      showCounts(g.counts);
      hideBanner();
    }).catch(function (e) { showBanner(String(e.message || e)); });
  }
  var banner = document.getElementById("banner");
  function showBanner(t) { banner.textContent = t; banner.style.display = "block"; }
  function hideBanner() { banner.style.display = "none"; }

  var liveEl = document.getElementById("live"), wasClosed = false;
  function connect() {
    var es = new EventSource(api("/api/events"));
    es.onopen = function () { liveEl.style.background = "#6ee7b7"; if (wasClosed) { wasClosed = false; loadGraph(); } };
    es.onerror = function () { liveEl.style.background = "#f87171"; wasClosed = true; };
    es.onmessage = function (m) { try { handle(JSON.parse(m.data)); } catch (e) { /* one bad event must not stop the stream */ } };
  }
  // Counts drift as Omni writes; refresh them now and then without moving anything.
  setInterval(function () {
    if (document.hidden) return;
    fetch(api("/api/graph"), { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (g) { if (g) showCounts(g.counts); }).catch(function () {});
  }, 30000);

  addEventListener("resize", resize);
  resize();
  loadGraph().then(function () { connect(); requestAnimationFrame(draw); });
})();
</script>
</body>
</html>
`;
