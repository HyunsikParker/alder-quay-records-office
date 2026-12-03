// signals.js — records coarse counts in this tab. The adapter can send the summary to the model.
//
// The last tap position is used to count repeat taps. No coordinate history, keystroke log
// or typed form values are collected here.

const CONTROLS = "a[href],button,input,select,textarea,summary,label,[role=button],[tabindex]:not([tabindex='-1'])";
const NEAR_PX = 28;           // a tap this close to a control, but not on it, is a miss
const SAME_SPOT_MS = 700;
const SCROLL_TURN_PX = 60;    // travel needed before a change of direction counts
const WINDOW_MS = 90_000;     // scroll turns older than this are forgotten
const IDLE_FIELD_S = 20;

export const THRESHOLDS = Object.freeze({
  missed_taps: 3, repeated_taps_same_spot: 3, page_zoom_percent: 125, direction_changes: 6,
  reading_seconds: 60, reading_visits: 3, field_idle_seconds: IDLE_FIELD_S,
});

export class SignalCollector {
  constructor({ parts, form, win = window } = {}) {
    this.win = win;
    this.parts = parts;
    this.form = form;
    this.pointer = { missed_taps: 0, repeated_taps_same_spot: 0, smallest_target_missed_px: null };
    this.turns = [];
    this.reading = new Map();      // section id -> { seconds, visits }
    this.current = null;
    this.idle = new Map();         // field id -> seconds focused without typing (longest)
    this.focus = null;             // { field, since }
    this.lastTap = null;
    this.lastScroll = { y: win.scrollY, dir: 0, travelled: 0 };
    this.baseRatio = win.devicePixelRatio || 1;
    this.listeners = [];
  }

  start() {
    const on = (target, type, fn, options) => { target.addEventListener(type, fn, options); this.listeners.push(() => target.removeEventListener(type, fn, options)); };
    on(this.win.document, "pointerdown", event => this.onPointer(event), true);
    on(this.win, "scroll", () => this.onScroll(), { passive: true });
    if (this.form) {
      on(this.form, "focusin", event => { const field = event.target.closest("[data-field]")?.dataset.field; this.focus = field ? { field, since: Date.now() } : null; });
      on(this.form, "input", () => { if (this.focus) this.focus.since = Date.now(); });
      on(this.form, "focusout", () => { this.focus = null; });
    }
    if ("IntersectionObserver" in this.win && this.parts) {
      this.observer = new this.win.IntersectionObserver(entries => {
        for (const entry of entries) {
          const id = entry.target.dataset.section;
          if (entry.isIntersecting && id !== this.current) {
            const row = this.reading.get(id) || { seconds: 0, visits: 0 };
            row.visits += 1;
            this.reading.set(id, row);
            this.current = id;
          }
        }
      }, { threshold: 0.55 });
      for (const el of this.parts.children) if (el.dataset.section) this.observer.observe(el);
    }
    this.timer = this.win.setInterval(() => this.tick(), 1000);
    return this;
  }

  stop() {
    for (const off of this.listeners) off();
    this.listeners = [];
    this.observer?.disconnect();
    this.win.clearInterval(this.timer);
  }

  tick() {
    if (this.win.document.visibilityState !== "visible") return;
    if (this.current) this.reading.get(this.current).seconds += 1;
    if (this.focus) {
      const seconds = Math.round((Date.now() - this.focus.since) / 1000);
      if (seconds > (this.idle.get(this.focus.field) || 0)) this.idle.set(this.focus.field, seconds);
    }
  }

  onPointer(event) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const now = performance.now();
    const last = this.lastTap;
    if (last && now - last.t < SAME_SPOT_MS && Math.hypot(event.clientX - last.x, event.clientY - last.y) < 12) this.pointer.repeated_taps_same_spot += 1;
    this.lastTap = { t: now, x: event.clientX, y: event.clientY };
    if (event.target.closest?.(CONTROLS) || event.target.closest?.("[data-signals-ignore]")) return;
    const near = this.nearestControl(event.clientX, event.clientY);
    if (!near) return;
    this.pointer.missed_taps += 1;
    const size = Math.round(Math.min(near.width, near.height));
    this.pointer.smallest_target_missed_px = Math.min(this.pointer.smallest_target_missed_px ?? size, size);
  }

  nearestControl(x, y) {
    let best = null;
    for (const el of this.win.document.querySelectorAll(CONTROLS)) {
      if (el.closest("[inert]")) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > this.win.innerHeight) continue;
      const dx = Math.max(r.left - x, 0, x - r.right);
      const dy = Math.max(r.top - y, 0, y - r.bottom);
      const d = Math.hypot(dx, dy);
      if (d <= NEAR_PX && (!best || d < best.d)) best = { d, width: r.width, height: r.height };
    }
    return best;
  }

  onScroll() {
    const y = this.win.scrollY;
    const s = this.lastScroll;
    const dir = Math.sign(y - s.y);
    if (dir && dir === s.dir) s.travelled += Math.abs(y - s.y);
    else if (dir) {
      if (s.dir && s.travelled >= SCROLL_TURN_PX) this.turns.push(Date.now());
      s.dir = dir; s.travelled = Math.abs(y - s.y);
    }
    s.y = y;
  }

  zoomPercent() {
    const pinch = this.win.visualViewport?.scale || 1;
    const browser = (this.win.devicePixelRatio || 1) / this.baseRatio;
    return Math.round(Math.max(pinch, browser) * 100);
  }

  /** The coarse picture the adapter network is told about. Counts and section ids only. */
  summary() {
    const now = Date.now();
    this.turns = this.turns.filter(t => now - t < WINDOW_MS);
    const media = query => { try { return this.win.matchMedia(query).matches; } catch { return false; } };
    const rootPx = parseFloat(this.win.getComputedStyle(this.win.document.documentElement).fontSize) || 16;
    const reading = [...this.reading].map(([section, r]) => ({ section, seconds: r.seconds, visits: r.visits }))
      .filter(r => r.seconds >= 20 || r.visits >= 2).sort((a, b) => b.seconds - a.seconds).slice(0, 3);
    const fields = [...this.idle].filter(([, s]) => s >= 10).map(([field, s]) => ({ field, seconds_without_typing: s })).slice(0, 3);
    return {
      pointer: { ...this.pointer },
      zoom: { page_zoom_percent: this.zoomPercent(), text_enlarged: rootPx >= 19 },
      preferences: { reduced_motion: media("(prefers-reduced-motion: reduce)"), more_contrast: media("(prefers-contrast: more)") },
      scrolling: { direction_changes: this.turns.length },
      reading,
      fields,
    };
  }

  /** Which kinds of signal are past the published thresholds. Preferences alone never trigger. */
  crossed(summary = this.summary()) {
    const out = [];
    if (summary.pointer.missed_taps >= THRESHOLDS.missed_taps || summary.pointer.repeated_taps_same_spot >= THRESHOLDS.repeated_taps_same_spot) out.push("pointer");
    if (summary.zoom.page_zoom_percent >= THRESHOLDS.page_zoom_percent || summary.zoom.text_enlarged) out.push("zoom");
    if (summary.scrolling.direction_changes >= THRESHOLDS.direction_changes) out.push("scrolling");
    for (const r of summary.reading) if (r.seconds >= THRESHOLDS.reading_seconds || r.visits >= THRESHOLDS.reading_visits) out.push(`reading:${r.section}`);
    for (const f of summary.fields) if (f.seconds_without_typing >= THRESHOLDS.field_idle_seconds) out.push(`field:${f.field}`);
    return out;
  }
}
