/**
 * UI rendering: turns engine state + settings into DOM and canvases.
 *
 * Kept strictly one-directional (state → DOM, no DOM event listeners in
 * here) so the same state could later feed a different surface — e.g. a
 * future metronome panel — without touching this module's logic.
 *
 * Responsibilities come in two speeds:
 * - render(): full DOM update (texts, list, verdict color) + a graph
 *   repaint. Runs on taps, locks and settings changes.
 * - drawGraphs(): repaints both canvases only. Separated so the pulse
 *   animation can run at 60 fps without rebuilding the DOM list.
 *
 * Per the agreed adjustment: whenever a deviation vs the reference is shown
 * (arrow up/down), the ENTIRE tap-zone background turns green/yellow/red,
 * not just the arrow — the old v1 background feedback worked well at a
 * distance and was requested to return.
 */

import { rateDeviation } from './tempo.js';
import { drawGraph } from './graph.js';

export function initUi() {
  const els = {
    tapZone: document.getElementById('tap-zone'),
    status: document.getElementById('status'),
    reference: document.getElementById('reference'),
    arrow: document.getElementById('arrow'),
    bpm: document.getElementById('bpm'),
    deviation: document.getElementById('deviation'),
    seriesList: document.getElementById('series-list'),
    graph: document.getElementById('graph'),
    graphLarge: document.getElementById('graph-large'),
    graphDialog: document.getElementById('graph-dialog'),
  };

  // Tracks the locked-series count between renders: the series list scrolls
  // internally now, and it should snap to the top only when a NEW series
  // appears — not on every tap-render while the user may be reading it.
  let lastSeriesCount = 0;

  const BG_CLASSES = ['bg-green', 'bg-yellow', 'bg-red'];
  const TEXT_CLASSES = ['text-green', 'text-yellow', 'text-red'];

  function setExclusiveClass(el, classes, active) {
    classes.forEach((c) => el.classList.toggle(c, c === active));
  }

  /** +3 / −2 / ±0 (U+2212 minus: wider, easier to read at a distance). */
  function fmtDeviation(dev) {
    if (dev > 0) return `+${dev}`;
    if (dev < 0) return `−${Math.abs(dev)}`;
    return '±0';
  }

  function arrowFor(dev) {
    return dev > 0 ? '↑' : dev < 0 ? '↓' : '';
  }

  /** "+3 BPM ↑" — normalized so a zero deviation leaves no stray space. */
  function devString(dev) {
    return `${fmtDeviation(dev)} BPM ${arrowFor(dev)}`.trim();
  }

  /**
   * Render one full frame from an engine state snapshot.
   * Cheap enough to call on every tap, tick and setting change.
   */
  function render(state, settings) {
    const last = state.lastSeries;
    const thresholds = {
      greenThreshold: settings.greenThreshold,
      yellowThreshold: settings.yellowThreshold,
    };

    // ---- Which deviation (if any) to show *right now*?
    // While tapping a comparison series we rate the LIVE deviation (the
    // engine rounds it exactly like the display) so the color reacts as
    // you tap; when locked we rate the frozen series BPM.
    let dev = null;
    if (state.referenceBpm != null) {
      if (state.phase === 'tapping') {
        dev = state.liveDeviation;
      } else if (state.phase === 'locked' && last && last.deviation != null) {
        dev = last.deviation;
      }
    }
    const rating = dev == null ? null : rateDeviation(Math.abs(dev), thresholds);

    // ---- Big number: live while tapping, otherwise the locked series BPM.
    const bpmText =
      state.phase === 'tapping'
        ? state.liveBpm != null
          ? String(Math.round(state.liveBpm))
          : '—'
        : last
          ? String(last.bpm)
          : '—';

    // ---- Texts per phase. Status answers "what is happening"; deviation
    // answers "how close am I" (or teaches the very first gesture).
    let statusText;
    let deviationText;
    let deviationRating = rating;

    if (state.phase === 'idle') {
      statusText = 'Tap to start';
      deviationText = 'Tap here or press → (right pedal)';
    } else if (state.phase === 'tapping') {
      statusText = `Tapping — series ${state.series.length + 1}`;
      deviationText =
        state.referenceBpm == null
          ? 'This series becomes the reference'
          : dev != null
            ? devString(dev)
            : 'Keep tapping…';
    } else if (last && last.deviation == null) {
      // Locked series #1: it IS the reference now.
      statusText = `Reference locked: ${last.bpm} BPM`;
      deviationText = 'This series is the reference — tap to compare';
      deviationRating = null;
    } else {
      statusText = `Series ${last.n} locked — tap to start the next`;
      deviationText = devString(dev);
    }

    els.status.textContent = statusText;
    els.reference.textContent = state.referenceBpm != null ? `Ref: ${state.referenceBpm} BPM` : '';
    els.bpm.textContent = bpmText;
    els.deviation.textContent = deviationText;

    // ---- Big arrow + whole-background color (the agreed behavior).
    els.arrow.textContent = arrowFor(dev);
    els.arrow.hidden = dev == null || dev === 0;
    setExclusiveClass(els.arrow, TEXT_CLASSES, rating ? `text-${rating}` : '');

    setExclusiveClass(els.tapZone, BG_CLASSES, rating ? `bg-${rating}` : '');
    setExclusiveClass(els.deviation, TEXT_CLASSES, rating ? `text-${rating}` : '');

    // ---- Series list, newest first (the row you care about is the last
    // thing you tapped, so it goes on top).
    els.seriesList.replaceChildren();
    if (state.series.length === 0) {
      const li = document.createElement('li');
      li.className = 'series-empty';
      li.textContent = 'No series yet';
      els.seriesList.appendChild(li);
    } else {
      for (const s of [...state.series].reverse()) {
        const li = document.createElement('li');
        li.className = 'series-row';

        const idx = document.createElement('span');
        idx.className = 'series-idx';
        idx.textContent = `#${s.n}`;

        const bpm = document.createElement('span');
        bpm.className = 'series-bpm';
        bpm.textContent = `${s.bpm} BPM`;

        const devChip = document.createElement('span');
        if (s.deviation == null) {
          devChip.className = 'series-dev text-reference';
          devChip.textContent = 'reference';
        } else {
          const r = s.rating;
          devChip.className = `series-dev text-${r}`;
          devChip.textContent = `${fmtDeviation(s.deviation)} ${arrowFor(s.deviation)}`.trim();
        }

        li.append(idx, bpm, devChip);
        els.seriesList.appendChild(li);
      }
    }

    if (state.series.length !== lastSeriesCount) {
      els.seriesList.scrollTop = 0; // newest series is on top — show it
      lastSeriesCount = state.series.length;
    }

    drawGraphs(state, settings);
  }

  /**
   * Draw both canvases (in-page + enlarged dialog) from engine state.
   * Split from render() so the pulse animation can refresh the canvases at
   * 60 fps WITHOUT rebuilding the DOM list/text at that rate.
   * @param {object} state engine state snapshot
   * @param {{ greenThreshold: number, yellowThreshold: number }} settings
   * @param {number} [now] monotonic ms — advances the provisional pulse
   */
  function drawGraphs(state, settings, now = 0) {
    const live =
      state.phase === 'tapping' && state.liveBpm != null
        ? { bpm: Math.round(state.liveBpm), deviation: state.liveDeviation }
        : null;
    const thresholds = {
      greenThreshold: settings.greenThreshold,
      yellowThreshold: settings.yellowThreshold,
    };
    drawGraph(els.graph, state.series, thresholds, live, now);
    // Enlarged view: keep updating live while it is open, never otherwise.
    if (els.graphDialog.open) {
      drawGraph(els.graphLarge, state.series, thresholds, live, now);
    }
  }

  return { render, drawGraphs, canvases: { main: els.graph, large: els.graphLarge } };
}
