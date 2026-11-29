// record.js - draws the city as a vinyl record: the sun behind it, the areas, live buses,
// metro lines and trains, ripples where notes play, and the tonearm resting on your area.
//
// Positions are kilometres from Majestic (the spindle), scaled to fit the screen.
import { toKm } from './areas.js';

const CITY_RADIUS_KM = 21.5;
const RIPPLE_S = 1.8;
const LABEL_S = 2.8;
const LENS_ZOOM = 3.5;
const NEEDLE_MS = 650; // the tonearm's lift, swing and drop
const FLIP_MS = 500;
const TINTS = ['--gulal', '--haldi', '--neeli-2', '--sindoor', '--tota', '--zari'];
const RIM_TEXT = ' NAMMA OORU  •  {areas} AREAS  •  BMTC LIVE  •  3 METRO LINES  •  {side}  •  33⅓ RPM  •  ಊರು ರಾಗ  •';

const clamp01 = (t) => Math.max(0, Math.min(1, t));
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const smooth = (t) => clamp01(t) ** 2 * (3 - 2 * clamp01(t));

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export class Record {
  constructor(canvas, { metro, areas }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.metro = metro;
    this.areas = areas;
    this.selected = null;
    this.side = { side: 'Side A', name: 'Carnatic' };
    this.buses = [];
    this.ripples = [];
    this.labels = [];
    this.arm = null; // the tonearm's current angle, length and lift, and the move it is making
    this.needleDown = false; // parked off the record until music plays
    this.onNeedleDown = null; // called when the needle lands on an area
    this.flipOnSide = false; // turn the record over when the side changes (phones; see explore.js)
    this.flip = null;
    this.nextSide = null; // the side to show once the record is edge-on
    this.showTag = true;
    const still = matchMedia('(prefers-reduced-motion: reduce)');
    this.reduceMotion = still.matches;
    still.addEventListener?.('change', () => (this.reduceMotion = still.matches));
    this.lineKm = metro.lines.map((l) => l.path.map(([lat, lon]) => toKm(lat, lon)));
    this.lineCum = metro.lines.map((l) => l.path.map((p) => p[2]));
    this.stationKm = metro.stations.map((s) => toKm(s.lat, s.lon));
    this.staticLayer = document.createElement('canvas');
    this.busLayer = document.createElement('canvas');
    // The lens draws from these shapes, kept in km so they never need rebuilding.
    const shape = (pts, close) => {
      const path = new Path2D();
      pts.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
      if (close) path.closePath();
      return path;
    };
    const spikes = 40;
    this.kmShapes = {
      areas: areas.list.map((a) => shape(a.poly, true)),
      city: shape(areas.city, true),
      lines: this.lineKm.map((pts) => shape(pts, false)),
      sun: shape(Array.from({ length: spikes * 2 }, (_, i) => {
        const a = (i / (spikes * 2)) * Math.PI * 2;
        const r = CITY_RADIUS_KM * (i % 2 ? 1.055 : 1.12);
        return [Math.cos(a) * r, Math.sin(a) * r];
      }), true),
    };
    this.readColours();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  readColours() {
    this.lensNameCache = null; // also called once the fonts load, when names change width
    this.c = {
      ink: css('--ink'),
      record: css('--record'),
      cream: css('--cream'),
      haldi: css('--haldi'),
      gulal: css('--gulal'),
      tota: css('--tota'),
      sindoor: css('--sindoor'),
      lines: this.metro.lines.map((l) => css(`--line-${l.id.toLowerCase()}`) || l.color),
      tints: TINTS.map(css),
    };
  }

  resize() {
    // Not getBoundingClientRect: while the record flips, that would measure it edge-on.
    const { clientWidth, clientHeight } = this.canvas;
    if (!clientWidth || !clientHeight) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = clientWidth;
    this.h = clientHeight;
    for (const c of [this.canvas, this.staticLayer, this.busLayer]) {
      c.width = Math.round(this.w * this.dpr);
      c.height = Math.round(this.h * this.dpr);
    }
    this.compact = this.w < 600;
    this.cx = this.w / 2;
    this.cy = this.h / 2;
    this.R = Math.min(this.w, this.h) * (this.compact ? 0.44 : 0.43);
    this.k = this.R / CITY_RADIUS_KM;
    this.linePx = this.lineKm.map((pts) => pts.map((p) => this.px(p)));
    this.arm = null;
    this.renderStatic();
    this.renderBuses();
  }

  px([x, y]) {
    return [this.cx + x * this.k, this.cy + y * this.k];
  }

  km(px, py) {
    return [(px - this.cx) / this.k, (py - this.cy) / this.k];
  }

  /** Screen position of a point `d` km along metro line `li`. */
  pointAt(li, d) {
    const cum = this.lineCum[li];
    const pts = this.linePx[li];
    if (d <= cum[0]) return pts[0];
    if (d >= cum[cum.length - 1]) return pts[pts.length - 1];
    let lo = 0;
    let hi = cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= d) lo = mid;
      else hi = mid;
    }
    const f = (d - cum[lo]) / (cum[hi] - cum[lo] || 1);
    return [pts[lo][0] + (pts[hi][0] - pts[lo][0]) * f, pts[lo][1] + (pts[hi][1] - pts[lo][1]) * f];
  }

  setSelected(area) {
    this.selected = area;
    this.renderStatic();
    this.renderBuses();
  }

  /** Side A (Carnatic) or Side B (Carnatic jazz): changes the rim text and the colour of the sun. */
  setSide(side) {
    const turn = this.flipOnSide && !this.reduceMotion && this.w && (this.flip || side.side !== this.side.side);
    if (!turn) {
      this.nextSide = null;
      this.side = side;
      this.renderStatic();
      return;
    }
    // The new side is printed while the record is edge-on (see #stepFlip). If it is already on its
    // way back from a flip, it turns again when it lands.
    this.nextSide = side;
    if (!this.flip) this.flip = { start: null, swapped: false };
  }

  get flipping() {
    return !!this.flip;
  }

  /** Music playing: the needle swings onto the chosen area. Paused: it goes back to its rest. */
  setPlaying(on) {
    this.needleDown = on;
  }

  /** Live positions are old (feed paused): draw them faintly. */
  setBusesFaded(faded) {
    if (this.busesFaded === faded) return;
    this.busesFaded = faded;
    this.renderBuses();
  }

  setBuses(buses) {
    this.buses = buses;
    this.renderBuses();
  }

  areaAt(px, py) {
    const [x, y] = this.km(px, py);
    if (Math.hypot(px - this.cx, py - this.cy) > this.R) return null;
    return this.areas.at(x, y);
  }

  /** The area under a point or, for a tap in a gap or just off the edge, the nearest centre within `reach` px. */
  areaNear(px, py, reach) {
    const inside = this.areaAt(px, py);
    if (inside) return inside;
    let best = null;
    let bestD = reach;
    for (const a of this.areas.list) {
      const [x, y] = this.px(a.centre);
      const d = Math.hypot(px - x, py - y);
      if (d < bestD) {
        bestD = d;
        best = a;
      }
    }
    return best;
  }

  #path(c, pts) {
    c.beginPath();
    pts.forEach((p, i) => {
      const [x, y] = this.px(p);
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
    });
    c.closePath();
  }

  renderStatic() {
    if (!this.w) return;
    const c = this.staticLayer.getContext('2d');
    const { cx, cy, R } = this;
    const col = this.c;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.w, this.h);

    // The sun behind the record.
    c.beginPath();
    const spikes = 40;
    for (let i = 0; i <= spikes * 2; i++) {
      const a = (i / (spikes * 2)) * Math.PI * 2;
      const r = R * (i % 2 ? 1.055 : 1.12);
      c.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    c.fillStyle = this.side.side === 'Side B' ? col.gulal : col.haldi;
    c.fill();
    c.lineWidth = 2;
    c.strokeStyle = col.ink;
    c.stroke();

    // The record, its grooves and a sheen of light.
    c.beginPath();
    c.arc(cx, cy, R, 0, Math.PI * 2);
    c.fillStyle = col.record;
    c.fill();
    c.stroke();
    c.save();
    c.beginPath();
    c.arc(cx, cy, R - 2, 0, Math.PI * 2);
    c.clip();
    for (let r = 8; r < R; r += 3) {
      c.beginPath();
      c.arc(cx, cy, r, 0, Math.PI * 2);
      c.strokeStyle = r % 9 ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.05)';
      c.lineWidth = 1;
      c.stroke();
    }
    if (c.createConicGradient) {
      const sheen = c.createConicGradient(-0.6, cx, cy);
      [[0, 0], [0.08, 0.1], [0.16, 0], [0.5, 0], [0.58, 0.08], [0.66, 0], [1, 0]].forEach(([at, a]) => sheen.addColorStop(at, `rgba(255,255,255,${a})`));
      c.fillStyle = sheen;
      c.fillRect(0, 0, this.w, this.h);
    }

    // Areas: a faint tint each, and the chosen one in parrot green.
    for (const a of this.areas.list) {
      const on = a === this.selected;
      this.#path(c, a.poly);
      c.globalAlpha = on ? 1 : 0.1;
      c.fillStyle = on ? col.tota : col.tints[a.index % col.tints.length];
      c.fill();
      c.globalAlpha = 1;
      c.lineWidth = on ? 2.5 : 0.8;
      c.strokeStyle = on ? col.ink : 'rgba(251,243,226,0.22)';
      c.stroke();
    }
    this.#path(c, this.areas.city);
    c.lineWidth = 1.2;
    c.strokeStyle = 'rgba(251,243,226,0.4)';
    c.setLineDash([3, 3]);
    c.stroke();
    c.setLineDash([]);

    // Metro lines and stations.
    this.metro.lines.forEach((l, li) => {
      c.beginPath();
      this.linePx[li].forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.lineWidth = 6;
      c.strokeStyle = col.record;
      c.stroke();
      c.lineWidth = 3;
      c.strokeStyle = col.lines[li];
      c.stroke();
    });
    this.metro.stations.forEach((s, si) => {
      const [x, y] = this.px(this.stationKm[si]);
      const big = s.lines.length > 1;
      c.beginPath();
      c.arc(x, y, big ? 4 : 2.2, 0, Math.PI * 2);
      c.fillStyle = col.cream;
      c.fill();
      if (big) {
        c.lineWidth = 1.5;
        c.strokeStyle = col.record;
        c.stroke();
      }
    });

    // Area names (a few on phones).
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = `500 ${this.compact ? 9 : 11}px Oswald, "Arial Narrow", sans-serif`;
    for (const a of this.areas.list) {
      if (a === this.selected) continue;
      if (this.compact ? a.areaKm2 < 45 : !a.featured && a.areaKm2 < 40) continue; // featured areas and the big outer ones
      const [x, y] = this.px(a.centre);
      const t = a.name.toUpperCase();
      c.lineWidth = 3;
      c.strokeStyle = col.record;
      c.strokeText(t, x, y - 9);
      c.fillStyle = 'rgba(251,243,226,0.85)';
      c.fillText(t, x, y - 9);
    }
    c.restore();

    // Text running round the rim.
    c.save();
    c.translate(cx, cy);
    c.font = `600 ${this.compact ? 9 : 12}px Doto, ui-monospace, monospace`;
    c.fillStyle = 'rgba(251,243,226,0.55)';
    c.textAlign = 'center';
    let ang = -Math.PI * 0.86;
    const rr = R - (this.compact ? 10 : 14);
    for (const ch of RIM_TEXT.replace('{areas}', this.areas.list.length).replace('{side}', `${this.side.side} · ${this.side.name}`.toUpperCase())) {
      const w = c.measureText(ch).width;
      ang += w / 2 / rr;
      c.save();
      c.rotate(ang);
      c.translate(0, -rr);
      c.fillText(ch, 0, 0);
      c.restore();
      ang += w / 2 / rr + 0.004;
    }
    c.restore();

    // The spindle, at Majestic.
    c.beginPath();
    c.arc(cx, cy, 9, 0, Math.PI * 2);
    c.fillStyle = col.sindoor;
    c.fill();
    c.lineWidth = 2;
    c.strokeStyle = col.record;
    c.stroke();
    c.beginPath();
    c.arc(cx, cy, 3, 0, Math.PI * 2);
    c.fillStyle = '#d8d2c6';
    c.fill();

    // A tag naming the chosen area (phones name it in the bar under the record instead).
    if (this.selected && this.showTag) {
      const [ax, ay] = this.px(this.selected.centre);
      c.font = `800 ${this.compact ? 14 : 19}px "Anek Kannada", sans-serif`;
      const tag = `${this.selected.kn}  ${this.selected.name.toUpperCase()}`;
      const tw = c.measureText(tag).width + 20;
      const left = ax > cx ? ax + 26 : ax - tw - 26;
      const tx = Math.max(8, Math.min(this.w - tw - 8, left));
      const ty = Math.max(20, Math.min(this.h - 20, ay + 30));
      c.fillStyle = col.tota;
      c.fillRect(tx, ty - 15, tw, 30);
      c.lineWidth = 2;
      c.strokeStyle = col.ink;
      c.strokeRect(tx, ty - 15, tw, 30);
      c.beginPath();
      c.moveTo(ax > cx ? tx : tx + tw, ty);
      c.lineTo(ax, ay + 4);
      c.stroke();
      c.fillStyle = col.ink;
      c.textAlign = 'left';
      c.fillText(tag, tx + 10, ty + 2);
    }
  }

  renderBuses() {
    if (!this.w) return;
    const c = this.busLayer.getContext('2d');
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.w, this.h);
    c.save();
    c.beginPath();
    c.arc(this.cx, this.cy, this.R - 2, 0, Math.PI * 2);
    c.clip();
    const sel = this.selected ? this.selected.index : -1;
    c.fillStyle = this.busesFaded ? 'rgba(245,179,1,0.2)' : 'rgba(245,179,1,0.62)';
    for (const b of this.buses) {
      if (b.area === sel) continue;
      const [x, y] = this.px([b.x, b.y]);
      c.fillRect(x - 1.1, y - 1.1, 2.2, 2.2);
    }
    c.fillStyle = this.c.ink;
    c.globalAlpha = this.busesFaded ? 0.3 : 1;
    for (const b of this.buses) {
      if (b.area !== sel) continue;
      const [x, y] = this.px([b.x, b.y]);
      c.beginPath();
      c.arc(x, y, 2.3, 0, Math.PI * 2);
      c.fill();
    }
    c.globalAlpha = 1;
    c.restore();
  }

  /** Which names fit in the lens at scale `s` (px per km). Worked out for the whole city at once,
      so names don't come and go as the lens slides. */
  #lensNames(c, s, area) {
    const key = `${s}:${area ? area.index : -1}`;
    if (this.lensNameCache?.key === key) return this.lensNameCache.items;
    const items = [];
    const order = [area, this.selected, ...this.areas.list].filter((a, i, all) => a && all.indexOf(a) === i);
    for (const a of order) {
      const text = a.name.toUpperCase();
      const item = { a, text, x: a.centre[0] * s, y: a.centre[1] * s - 14, half: c.measureText(text).width / 2 + 3 };
      const hit = items.some((o) => Math.abs(o.y - item.y) < 16 && Math.abs(o.x - item.x) < o.half + item.half);
      if (!hit) items.push(item);
    }
    this.lensNameCache = { key, items };
    return items;
  }

  /**
   * Draws a magnified view of the record into a square `canvas`, `size` px wide, centred on the
   * point (px, py) of the record, with `area` picked out. It draws the shapes afresh each time:
   * only what is in view costs anything, and it needs no big offscreen canvas (iOS limits those).
   */
  drawLens(canvas, size, px, py, area) {
    if (!this.w) return;
    const { dpr } = this;
    const col = this.c;
    const side = Math.round(size * dpr);
    if (canvas.width !== side || canvas.height !== side) canvas.width = canvas.height = side;
    const c = canvas.getContext('2d');
    const s = this.k * LENS_ZOOM; // px per km
    const [kx, ky] = this.km(px, py);
    const half = size / 2;
    const reach = half / s; // km from the middle of the lens to its edge
    const inView = (x, y, margin) => Math.abs(x - kx) < reach + margin / s && Math.abs(y - ky) < reach + margin / s;
    const at = ([x, y]) => [(x - kx) * s + half, (y - ky) * s + half];
    const disc = () => {
      c.beginPath();
      c.arc(0, 0, CITY_RADIUS_KM, 0, Math.PI * 2);
    };
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, side, side);

    // In km: the sun, the record, its grooves, the areas and the metro lines.
    c.save();
    c.setTransform(dpr * s, 0, 0, dpr * s, dpr * (half - kx * s), dpr * (half - ky * s));
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.lineWidth = 3 / s;
    c.strokeStyle = col.ink;
    c.fillStyle = this.side.side === 'Side B' ? col.gulal : col.haldi;
    c.fill(this.kmShapes.sun);
    c.stroke(this.kmShapes.sun);
    disc();
    c.fillStyle = col.record;
    c.fill();
    c.stroke();
    disc();
    c.clip();
    const groove = 3 / this.k;
    const middle = Math.hypot(kx, ky);
    c.beginPath();
    for (let r = Math.max(1, Math.ceil((middle - reach * 1.5) / groove)) * groove; r < Math.min(CITY_RADIUS_KM, middle + reach * 1.5); r += groove) {
      c.moveTo(r, 0);
      c.arc(0, 0, r, 0, Math.PI * 2);
    }
    c.lineWidth = 1.5 / s;
    c.strokeStyle = 'rgba(255,255,255,0.035)';
    c.stroke();
    for (const a of this.areas.list) {
      const [x0, y0, x1, y1] = a.box;
      if (x1 < kx - reach || x0 > kx + reach || y1 < ky - reach || y0 > ky + reach) continue;
      const on = a === this.selected;
      c.globalAlpha = on ? 1 : 0.14;
      c.fillStyle = on ? col.tota : col.tints[a.index % col.tints.length];
      c.fill(this.kmShapes.areas[a.index]);
      c.globalAlpha = 1;
      c.lineWidth = 1.4 / s;
      c.strokeStyle = 'rgba(251,243,226,0.32)';
      c.stroke(this.kmShapes.areas[a.index]);
    }
    c.lineWidth = 2 / s;
    c.strokeStyle = 'rgba(251,243,226,0.45)';
    c.setLineDash([6 / s, 6 / s]);
    c.stroke(this.kmShapes.city);
    c.setLineDash([]);
    if (area) {
      const path = this.kmShapes.areas[area.index];
      if (area !== this.selected) {
        c.globalAlpha = 0.3;
        c.fillStyle = col.tota;
        c.fill(path);
        c.globalAlpha = 1;
      }
      c.lineWidth = 3.5 / s;
      c.strokeStyle = area === this.selected ? col.cream : col.tota;
      c.stroke(path);
    }
    this.kmShapes.lines.forEach((path, li) => {
      c.lineWidth = 11 / s;
      c.strokeStyle = col.record;
      c.stroke(path);
      c.lineWidth = 6 / s;
      c.strokeStyle = col.lines[li];
      c.stroke(path);
    });

    // In px: buses, stations, the spindle and names.
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const sel = this.selected ? this.selected.index : -1;
    for (const b of this.buses) {
      if (!inView(b.x, b.y, 4)) continue;
      const [x, y] = at([b.x, b.y]);
      if (b.area === sel) {
        c.globalAlpha = this.busesFaded ? 0.3 : 1;
        c.fillStyle = col.ink;
        c.beginPath();
        c.arc(x, y, 3.2, 0, Math.PI * 2);
        c.fill();
        c.globalAlpha = 1;
      } else {
        c.fillStyle = this.busesFaded ? 'rgba(245,179,1,0.25)' : 'rgba(245,179,1,0.7)';
        c.fillRect(x - 1.8, y - 1.8, 3.6, 3.6);
      }
    }
    this.metro.stations.forEach((st, si) => {
      const p = this.stationKm[si];
      if (!inView(p[0], p[1], 8)) return;
      const big = st.lines.length > 1;
      const [x, y] = at(p);
      c.beginPath();
      c.arc(x, y, big ? 7 : 4, 0, Math.PI * 2);
      c.fillStyle = col.cream;
      c.fill();
      if (!big) return;
      c.lineWidth = 2.5;
      c.strokeStyle = col.record;
      c.stroke();
    });
    if (inView(0, 0, 18)) {
      const [x, y] = at([0, 0]);
      c.beginPath();
      c.arc(x, y, 15, 0, Math.PI * 2);
      c.fillStyle = col.sindoor;
      c.fill();
      c.lineWidth = 3;
      c.strokeStyle = col.record;
      c.stroke();
      c.beginPath();
      c.arc(x, y, 5, 0, Math.PI * 2);
      c.fillStyle = '#d8d2c6';
      c.fill();
    }
    c.font = '500 13px Oswald, "Arial Narrow", sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineJoin = 'round';
    for (const n of this.#lensNames(c, s, area)) {
      const x = n.x - kx * s + half;
      const y = n.y - ky * s + half;
      if (x < -n.half || x > size + n.half || y < -10 || y > size + 10) continue;
      const onGreen = n.a === this.selected;
      c.lineWidth = 4;
      c.strokeStyle = onGreen ? col.tota : col.record;
      c.strokeText(n.text, x, y);
      c.fillStyle = onGreen ? col.ink : n.a === area ? col.cream : 'rgba(251,243,226,0.78)';
      c.fillText(n.text, x, y);
    }
    c.restore();

    // The point the finger is on, which the finger itself hides.
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.beginPath();
    c.arc(half, half, 6, 0, Math.PI * 2);
    c.lineWidth = 5;
    c.strokeStyle = col.ink;
    c.stroke();
    c.lineWidth = 2.5;
    c.strokeStyle = col.cream;
    c.stroke();
  }

  /** A note just played at a point (km). */
  pulse(at, colour, text, now) {
    this.ripples.push({ at, colour, start: now });
    if (this.ripples.length > 40) this.ripples.shift();
    if (text) {
      this.labels.push({ at, text, start: now });
      if (this.labels.length > (this.compact ? 2 : 4)) this.labels.shift();
    }
  }

  draw(trains, now) {
    if (!this.w) return;
    this.#stepFlip(now);
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    c.drawImage(this.staticLayer, 0, 0);
    c.drawImage(this.busLayer, 0, 0);
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const col = this.c;

    // Trains.
    for (const t of trains) {
      const [x, y] = this.pointAt(t.line, t.dist);
      c.beginPath();
      c.arc(x, y, 4.2, 0, Math.PI * 2);
      c.fillStyle = col.lines[t.line];
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = col.record;
      c.stroke();
      c.beginPath();
      c.arc(x, y, 1.4, 0, Math.PI * 2);
      c.fillStyle = col.cream;
      c.fill();
    }

    // Ripples where notes play.
    this.ripples = this.ripples.filter((r) => (now - r.start) / 1000 < RIPPLE_S);
    for (const r of this.ripples) {
      const age = (now - r.start) / 1000 / RIPPLE_S;
      const [x, y] = this.px(r.at);
      c.globalAlpha = (1 - age) * 0.9;
      c.strokeStyle = r.colour;
      c.lineWidth = 2;
      c.beginPath();
      c.arc(x, y, this.reduceMotion ? 8 : 4 + 24 * (1 - (1 - age) ** 3), 0, Math.PI * 2);
      c.stroke();
    }
    c.globalAlpha = 1;

    // Little tags saying what just played.
    this.labels = this.labels.filter((l) => (now - l.start) / 1000 < LABEL_S);
    c.font = `600 ${this.compact ? 10.5 : 12}px "IBM Plex Sans", system-ui, sans-serif`;
    c.textBaseline = 'middle';
    c.textAlign = 'left';
    const placed = [];
    for (const l of this.labels) {
      const age = (now - l.start) / 1000 / LABEL_S;
      const [x, y] = this.px(l.at);
      const w = c.measureText(l.text).width + 12;
      const tx = Math.max(6, Math.min(this.w - w - 6, x + 10));
      let ty = Math.max(14, Math.min(this.h - 14, y - 14));
      // Step down past any label already showing, so busy areas don't pile text up.
      for (let tries = 0; tries < 6; tries++) {
        const hit = placed.find((p) => tx < p.x + p.w && tx + w > p.x && Math.abs(ty - p.y) < 22);
        if (!hit) break;
        ty = hit.y + 23;
      }
      ty = Math.min(this.h - 14, ty);
      placed.push({ x: tx, y: ty, w });
      c.globalAlpha = Math.min(1, (1 - age) * 2.5);
      c.fillStyle = col.cream;
      c.fillRect(tx, ty - 10, w, 20);
      c.lineWidth = 1.5;
      c.strokeStyle = col.ink;
      c.strokeRect(tx, ty - 10, w, 20);
      c.fillStyle = col.ink;
      c.fillText(l.text, tx + 6, ty + 1);
    }
    c.globalAlpha = 1;

    this.#drawArm(now);
  }

  /** Turns the record over: round to edge-on, print the new side, and back from the other edge,
      so the map is never seen from behind. Driven by the clock, not by transition events. */
  #stepFlip(now) {
    const f = this.flip;
    if (!f) return;
    const { style } = this.canvas;
    if (f.start === null) {
      f.start = now;
      style.willChange = 'transform';
    }
    const t = clamp01((now - f.start) / FLIP_MS);
    const turned = easeInOut(t);
    if (turned >= 0.5 && !f.swapped) {
      f.swapped = true;
      if (this.nextSide) this.side = this.nextSide;
      this.nextSide = null;
      this.renderStatic();
      // The arm (out of sight by now) comes back in from its rest and drops the needle on the new side.
      if (this.arm) this.arm = { ...this.#armPose(null), lift: 0, key: 'parked', move: null };
    }
    if (t < 1) {
      const deg = turned * 180 - (f.swapped ? 180 : 0);
      f.armAlpha = clamp01(1 - Math.abs(Math.sin((deg * Math.PI) / 180)) * 2.5);
      style.transform = `perspective(1000px) rotateY(${deg.toFixed(2)}deg)`;
      return;
    }
    const again = this.nextSide && this.nextSide.side !== this.side.side;
    this.flip = again ? { start: now, swapped: false } : null;
    if (again) return;
    this.nextSide = null;
    style.transform = '';
    style.willChange = '';
  }

  /** The tonearm's angle and length with the needle on an area, or (null) at rest beside the record. */
  #armPose(area) {
    const { cx, cy, R } = this;
    const [tx, ty] = area ? this.px(area.centre) : [cx + R * 1.07, cy - R * 0.34];
    const dx = tx - (cx + R * 0.98);
    const dy = ty - (cy - R * 0.98);
    let a = Math.atan2(dy, dx);
    if (a < -Math.PI / 2) a += Math.PI * 2; // never swing the long way round
    return { a, l: Math.hypot(dx, dy) };
  }

  #moveArm(now) {
    const area = this.needleDown ? this.selected : null;
    const key = area ? area.id : 'parked';
    const to = this.#armPose(area);
    if (!this.arm || this.reduceMotion) {
      const landed = this.arm && this.arm.key !== key && area;
      this.arm = { ...to, lift: 0, key, move: null };
      if (landed) this.onNeedleDown?.();
      return;
    }
    const arm = this.arm;
    if (arm.key !== key) {
      arm.key = key;
      arm.move = { a: arm.a, l: arm.l, lift: arm.lift, start: now };
    }
    if (!arm.move) return;
    // Lift, swing, drop.
    const from = arm.move;
    const t = clamp01((now - from.start) / NEEDLE_MS);
    const swung = easeInOut(clamp01((t - 0.1) / 0.76));
    arm.a = from.a + (to.a - from.a) * swung;
    arm.l = from.l + (to.l - from.l) * swung;
    arm.lift = Math.max(from.lift, smooth(t / 0.2)) * smooth((1 - t) / 0.2);
    if (t < 1) return;
    arm.move = null;
    if (area) this.onNeedleDown?.();
  }

  #drawArm(now) {
    const { cx, cy, R } = this;
    const px0 = cx + R * 0.98;
    const py0 = cy - R * 0.98;
    this.#moveArm(now);
    const alpha = this.flip?.armAlpha ?? 1; // the arm keeps out of the way while the record turns
    if (!alpha) return;
    const { lift } = this.arm;
    const length = this.arm.l * (1 - 0.03 * lift); // a raised arm looks a little shorter
    const c = this.ctx;
    const metal = (x0, y0, x1, y1) => {
      const g = c.createLinearGradient(x0, y0, x1, y1);
      g.addColorStop(0, '#f4f1ea');
      g.addColorStop(0.5, '#9d978c');
      g.addColorStop(1, '#e9e5dc');
      return g;
    };
    const base = this.compact ? 18 : 28;
    c.globalAlpha = alpha;
    if (lift > 0.01) {
      c.save();
      c.translate(px0 + 4 * lift, py0 + 10 * lift);
      c.rotate(this.arm.a);
      c.fillStyle = 'rgba(0,0,0,0.32)';
      c.fillRect(0, -3.5, length - 34, 7);
      c.translate(length - 28, 0);
      c.rotate(0.35);
      c.fillRect(-12, -10, 34, 20);
      c.restore();
    }
    c.lineWidth = 2;
    c.strokeStyle = this.c.ink;
    c.beginPath();
    c.arc(px0, py0, base, 0, Math.PI * 2);
    c.fillStyle = metal(px0 - base, py0 - base, px0 + base, py0 + base);
    c.fill();
    c.stroke();
    c.save();
    c.translate(px0, py0);
    c.rotate(this.arm.a);
    c.lineWidth = 1.5;
    c.fillStyle = metal(0, -6, 0, 6);
    c.fillRect(-44, -5, 38, 10);
    c.strokeRect(-44, -5, 38, 10);
    c.beginPath();
    c.rect(0, -3.5, length - 34, 7);
    c.fillStyle = metal(0, -4, 0, 4);
    c.fill();
    c.stroke();
    c.translate(length - 28, 0);
    c.rotate(0.35);
    c.scale(1 + 0.12 * lift, 1 + 0.12 * lift);
    c.fillStyle = this.c.ink;
    c.fillRect(-12, -10, 34, 20);
    c.fillStyle = this.c.sindoor;
    c.fillRect(-6, -5, 9, 10);
    c.restore();
    c.beginPath();
    c.arc(px0, py0, 6, 0, Math.PI * 2);
    c.fillStyle = this.c.ink;
    c.fill();
    c.globalAlpha = 1;
  }
}
