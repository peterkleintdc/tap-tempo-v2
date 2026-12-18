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
 * it as `live` and the point becomes a normal filled dot.
 *
 * No tempo math lives HERE: drawing consumes engine state. The only logic
 * used is rateDeviation(), so the provisional point gets the same verdict
 * color the tap-zone background shows.
 */

import { rateDeviation } from './tempo.js';

const GREEN = '#2ea043';
const YELLOW = '#d29922';
const RED = '#f85149';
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
 */
export function drawGraph(canvas, series, { greenThreshold, yellowThreshold }, live = null, now = 0) {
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
  const totalSlots = series.length + (liveBpm == null ? 0 : 1);

  if (totalSlots === 0) {
    hint(ctx, cssW, cssH, 'No series yet — the first one becomes the reference', s);
    return;
  }

  const refBpm = series.length > 0 ? series[0].bpm : null;

  // Y range must fit ALL points AND the full yellow band, so the
  // safe/warning zones are always visible — never clipped off-screen.
  const values = series.map((pt) => pt.bpm);
  if (liveBpm != null) values.push(liveBpm);
  let dataMax = Math.max(...values);
  let dataMin = Math.min(...values);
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
