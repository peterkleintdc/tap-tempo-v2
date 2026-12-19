/**
 * BPM-per-series graph on a plain <canvas> — deliberately no chart library.
 * The app must stay dependency-free (GitHub Pages, no build step), and the
 * needed drawing (two bands, one line, dots) is simple enough.
 *
 * The same function draws BOTH canvases: the small in-page one and the
 * enlarged full-screen dialog one. All sizes (fonts, line widths, dots,
 * margins) scale with canvas height so the enlarged view stays readable
 * from a distance.
 *
 * The series being tapped appears as the LAST point: hollow and pulsing,
 * visually provisional. The pulse is advanced by the `now` argument, fed
 * from a self-stopping requestAnimationFrame loop in main.js — while
 * nothing is being tapped the canvas is never redrawn (zero animation
 * frames at rest). When the series locks, the caller simply stops passing
 * it as `live` and the point becomes a normal solid dot.
 *
 * The `auto` parameter adds a SECOND line in the same plot: the auto (mic)
 * readings, in their own unmistakable blue, sharing the y axis but with
 * their own left→right sample x-axis. Tap-guided choices ("½ via tap")
 * are drawn hollow. The last auto point pulses while auto runs, exactly
 * like the tap provisional point.
 *
 * No tempo math lives HERE: drawing consumes engine state. The only logic
 * used is rateDeviation(), so the provisional point gets the same verdict
 * color the tap-zone background shows.
 */

import { rateDeviation } from './tempo.js';

const GREEN = '#2ea043';
const YELLOW = '#d29922';
const RED = '#f85149';
const AUTO_BLUE = '#58a6ff'; // the auto (mic) points' own unmistakable color
const AUTO_LINE = 'rgba(88, 166, 255, 0.55)';
const AUTO_DIM = 'rgba(88, 166, 255, 0.35)'; // hollow (tap-guided) points
const MUTED = 'rgba(141, 150, 160, 0.9)';
const LINE = 'rgba(240, 246, 252, 0.85)';
// Neutral tint of the provisional point before a reference exists.
const PROVISIONAL = 'rgba(240, 246, 252, 0.95)';
const GREEN_BAND = 'rgba(46, 160, 67, 0.22)';
const YELLOW_BAND = 'rgba(210, 153, 34, 0.14)';

const RATING_COLORS = { green: GREEN, yellow: YELLOW, red: RED };

/**
 * @param {HTMLCanvasElement} canvas
 * @param {Array<{n: number, bpm: number, deviation: number|null, rating: 'green'|'yellow'|'red'|null}>} series
 *   locked series, oldest first
 * @param {{ greenThreshold: number, yellowThreshold: number }} settings
 * @param {{ bpm: number, deviation: number|null } | null} [live]
 *   the series in progress as a provisional last point, if any
 * @param {number} [now] monotonic ms; advances the provisional pulse
 * @param {{ points: Array<{bpm: number, viaTap: boolean}>,
 *           live: {bpm: number, viaTap: boolean}|null } | null} [auto]
 *   the auto (mic) readings as a SECOND line: committed `points` plus the
 *   current `live` value (the last point, pulsing while auto runs — same
 *   provisional convention as the tap live point). Points carrying
 *   `viaTap` are drawn hollow: the tap tempo steered that choice.
 */
export function drawGraph(canvas, series, { greenThreshold, yellowThreshold }, live = null, now = 0, auto = null) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const cssW = canvas.clientWidth;
  const cssH = canvas.clientHeight;
  if (cssW < 40 || cssH < 40) return; // not laid out yet (e.g. dialog closed)

  // Size the backing store in device pixels. Checking before assigning
  // avoids forcing a canvas clear (and GC pressure) on every redraw.
  const dpr = window.devicePixelRatio || 1;
  const bw = Math.round(cssW * dpr);
  const bh = Math.round(cssH * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  // Map drawing units to CSS pixels (reset each call: cheap and bug-proof).
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  // Scale ≈1 at the small in-page canvas (~170px tall), up to ~2.4 in the
  // enlarged dialog — labels/lines/dots grow with the canvas, not fixed.
  const s = Math.max(1, Math.min(2.4, cssH / 320));

  const liveBpm = live ? live.bpm : null;
  const hasAutoData = !!auto && (auto.points.length > 0 || auto.live != null);
  const totalSlots = series.length + (liveBpm == null ? 0 : 1);

  if (totalSlots === 0 && !hasAutoData) {
    hint(ctx, cssW, cssH, 'No series yet — the first one becomes the reference', s);
    return;
  }

  const refBpm = series.length > 0 ? series[0].bpm : null;

  // Y range must fit ALL points AND the full yellow band, so the
  // safe/warning zones are always visible — never clipped off-screen.
  const values = series.map((pt) => pt.bpm);
  if (liveBpm != null) values.push(liveBpm);
  if (auto) {
    for (const pt of auto.points) values.push(pt.bpm);
    if (auto.live != null) values.push(auto.live.bpm);
  }
  // Auto runs but nothing measured yet (or only the empty-list hint path):
  // fall back to a sane neutral window around 120 so the axes still exist.
  let dataMax = values.length > 0 ? Math.max(...values) : 124;
  let dataMin = values.length > 0 ? Math.min(...values) : 116;
  if (refBpm != null) {
    dataMax = Math.max(refBpm + yellowThreshold, dataMax);
    dataMin = Math.min(refBpm - yellowThreshold, dataMin);
  }
  // Enforce a minimum span so 120/120/121 doesn't zoom into a squiggly mess.
  const span = Math.max(dataMax - dataMin, 8);
  const pad = span * 0.15;
  const yTop = dataMax + pad;
  const yBottom = dataMin - pad;

  const marginL = 40 + 14 * s; // room for the y-axis label
  const marginR = 14 * s; // room for the threshold labels
  // Headroom so the pulsing provisional dot never kisses the edge.
  const marginY = 16 * s;
  const plotW = cssW - marginL - marginR;
  const plotH = cssH - marginY * 2;

  // x slots: locked points fill the first slots, the provisional point
  // takes the last. Dividing by totalSlots (not series.length) means the
  // live point "opens" the next slot — and when it locks, nothing moves.
  const xAt = (i) =>
    totalSlots === 1
      ? marginL + plotW / 2 // a single point is centered, not glued to an edge
      : marginL + (i * plotW) / (totalSlots - 1);
  const yAt = (bpm) => marginY + ((yTop - bpm) * plotH) / (yTop - yBottom);

  if (refBpm != null) {
    // Yellow band (outer), then green band (inner) on top.
    band(ctx, marginL, plotW, yAt(refBpm + yellowThreshold), yAt(refBpm - yellowThreshold), YELLOW_BAND);
    band(ctx, marginL, plotW, yAt(refBpm + greenThreshold), yAt(refBpm - greenThreshold), GREEN_BAND);

    // Reference line — the anchor every dot is compared against.
    ctx.strokeStyle = MUTED;
    ctx.lineWidth = 1.5 * s;
    ctx.setLineDash([6 * s, 5 * s]);
    ctx.beginPath();
    ctx.moveTo(marginL, yAt(refBpm));
    ctx.lineTo(marginL + plotW, yAt(refBpm));
    ctx.stroke();
    ctx.setLineDash([]);
    label(ctx, String(refBpm), marginL - 6, yAt(refBpm), 'right', MUTED, s);

    // Threshold labels at the band edges (right-hand side).
    label(ctx, `+${greenThreshold}`, marginL + plotW + 2, yAt(refBpm + greenThreshold), 'left', MUTED, s);
    label(ctx, `−${greenThreshold}`, marginL + plotW + 2, yAt(refBpm - greenThreshold), 'left', MUTED, s);
    label(ctx, `+${yellowThreshold}`, marginL + plotW + 2, yAt(refBpm + yellowThreshold), 'left', YELLOW, s);
    label(ctx, `−${yellowThreshold}`, marginL + plotW + 2, yAt(refBpm - yellowThreshold), 'left', YELLOW, s);
  }

  // Dashed connector from the last locked point to the provisional one.
  if (series.length > 0 && liveBpm != null) {
    const lastLocked = series[series.length - 1];
    ctx.strokeStyle = 'rgba(240, 246, 252, 0.45)';
    ctx.lineWidth = 2 * s;
    ctx.setLineDash([4 * s, 4 * s]);
    ctx.beginPath();
    ctx.moveTo(xAt(series.length - 1), yAt(lastLocked.bpm));
    ctx.lineTo(xAt(series.length), yAt(liveBpm));
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Series polyline + dots.
  if (series.length > 1) {
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 2 * s;
    ctx.beginPath();
    series.forEach((pt, i) => {
      const x = xAt(i);
      const y = yAt(pt.bpm);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
  series.forEach((pt, i) => {
    ctx.beginPath();
    ctx.arc(xAt(i), yAt(pt.bpm), 5 * s, 0, Math.PI * 2);
    ctx.fillStyle = pt.rating ?? LINE; // the reference series has no rating
    ctx.fill();
  });

  // Provisional point: hollow, pulsing, tinted by the live verdict.
  // Deviation null = first series (no reference yet) → neutral tint.
  if (liveBpm != null) {
    const lx = xAt(series.length);
    const ly = yAt(liveBpm);
    const pulse = 1 + 0.15 * Math.sin(now / 170);
    ctx.beginPath();
    ctx.arc(lx, ly, 5 * s * pulse, 0, Math.PI * 2);
    ctx.lineWidth = 2.5 * s;
    ctx.strokeStyle = live.deviation == null
      ? PROVISIONAL
      : RATING_COLORS[rateDeviation(Math.abs(live.deviation), { greenThreshold, yellowThreshold })];
    ctx.stroke();
    label(ctx, `#${series.length + 1}`, lx, cssH - 2, 'center', MUTED, s, 0.65);
  }

  // X axis: series numbers under each point (rehearsal-distance readable).
  series.forEach((pt, i) => {
    label(ctx, `#${pt.n}`, xAt(i), cssH - 2, 'center', MUTED, s);
  });

  // ---- Auto (mic) layer: its OWN blue line with the same x span as the
  // plot, sharing the y axis. Two axes over one plot is a deliberate
  // trade (tap = per-series slots, auto = per-reading samples); the line
  // colors + the legend in the history bar keep the layers apart.
  if (hasAutoData) {
    const autoPts = [...auto.points];
    if (auto.live != null) autoPts.push({ ...auto.live, isLive: true });
    const n = autoPts.length;
    const axAt = (i) =>
      n === 1
        ? marginL + plotW / 2 // a single reading is centered, like a lone tap point
        : marginL + (i * plotW) / (n - 1);

    if (n > 1) {
      ctx.strokeStyle = AUTO_LINE;
      ctx.lineWidth = 2 * s;
      ctx.beginPath();
      autoPts.forEach((pt, i) => {
        if (i === 0) ctx.moveTo(axAt(i), yAt(pt.bpm));
        else ctx.lineTo(axAt(i), yAt(pt.bpm));
      });
      ctx.stroke();
    }

    autoPts.forEach((pt, i) => {
      const isLive = pt.isLive === true;
      const pulse = isLive ? 1 + 0.15 * Math.sin(now / 170) : 1;
      ctx.beginPath();
      ctx.arc(axAt(i), yAt(pt.bpm), 4.5 * s * pulse, 0, Math.PI * 2);
      if (pt.viaTap) {
        // Hollow = the tap tempo steered this choice (see auto bar chip).
        ctx.strokeStyle = isLive ? AUTO_BLUE : AUTO_DIM;
        ctx.lineWidth = 2 * s;
        ctx.stroke();
      } else {
        ctx.fillStyle = AUTO_BLUE;
        ctx.fill();
      }
    });
  }
}

function band(ctx, x, w, yHigh, yLow, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, yHigh, w, yLow - yHigh);
}

function label(ctx, text, x, y, align, color, s = 1, alpha = 1) {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.font = `${Math.round(11 * s)}px system-ui, sans-serif`;
  ctx.textAlign = align;
  // Clamp into the canvas vertically so edge labels never vanish halfway.
  const cy = Math.min(Math.max(y, 10 * s), ctx.canvas.clientHeight - 4);
  ctx.fillText(text, x, cy + 3);
  ctx.globalAlpha = 1;
}

function hint(ctx, w, h, text, s) {
  ctx.fillStyle = MUTED;
  ctx.font = `${Math.round(14 * s)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText(text, w / 2, h / 2);
}
