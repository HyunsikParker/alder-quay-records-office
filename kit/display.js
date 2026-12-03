// display.js — how the page is shown, as one small state object that can always be undone.
//
// Settings live as data attributes on <html>, so the stylesheet does the visual work and a
// change never rewrites the council's text. Section order and the one-step-at-a-time view are
// the only DOM changes, and both are restored by undo() and reset().

export const SETTING_KEYS = ["text_size", "target_size", "spacing", "contrast", "motion", "layout"];
export const PUBLISHED = Object.freeze({
  text_size: "normal", target_size: "normal", spacing: "normal", contrast: "normal", motion: "normal", layout: "full", lead_section: null,
});

const attr = key => `data-${key.replace(/_/g, "-")}`;

export class Display {
  /**
   * :param parts: the element whose children are the page's parts, each with data-section.
   * :param onChange: called with (settings, appliedKeys, canUndo) after every change.
   * :param onStep: called with (index, count, id) when the step view moves.
   */
  constructor({ root = document.documentElement, parts, onChange = () => {}, onStep = () => {} } = {}) {
    this.root = root;
    this.parts = parts;
    this.onChange = onChange;
    this.onStep = onStep;
    this.original = [...parts.children].map(el => el.dataset.section).filter(Boolean);
    this.state = { ...PUBLISHED };
    this.history = [];
    this.step = 0;
    this.render([]);
  }

  settings() { return { ...this.state }; }

  get changed() {
    return SETTING_KEYS.some(key => this.state[key] !== PUBLISHED[key]) || this.state.lead_section !== null;
  }

  /** Apply the display keys of a change. Returns the keys that actually changed. */
  apply(change) {
    const next = { ...this.state };
    const applied = [];
    for (const key of SETTING_KEYS) {
      if (typeof change[key] === "string" && change[key] !== this.state[key]) { next[key] = change[key]; applied.push(key); }
    }
    if (typeof change.lead_section === "string" && change.lead_section !== this.state.lead_section && this.original.includes(change.lead_section)) {
      next.lead_section = change.lead_section;
      applied.push("lead_section");
    }
    if (!applied.length) return [];
    this.history.push(this.state);
    this.state = next;
    if (applied.includes("layout") || applied.includes("lead_section")) this.step = 0;
    this.render(applied);
    return applied;
  }

  undo() {
    const previous = this.history.pop();
    if (!previous) return false;
    this.state = previous;
    this.render(["undo"]);
    return true;
  }

  reset() {
    this.history = [];
    this.state = { ...PUBLISHED };
    this.step = 0;
    this.render(["reset"]);
  }

  order() {
    const ids = [...this.original];
    const lead = this.state.lead_section;
    if (lead && ids.includes(lead)) { ids.splice(ids.indexOf(lead), 1); ids.unshift(lead); }
    return ids;
  }

  showStep(index) {
    const ids = this.order();
    this.step = Math.max(0, Math.min(index, ids.length - 1));
    const steps = this.state.layout === "steps";
    for (const el of this.parts.children) {
      if (el.dataset.section) el.hidden = steps && el.dataset.section !== ids[this.step];
    }
    this.onStep(this.step, ids.length, ids[this.step], steps);
  }

  /** Move the step view to the part that holds an element, so a link or a note is never hidden. */
  reveal(id) {
    const index = this.order().indexOf(id);
    if (index >= 0 && this.state.layout === "steps") this.showStep(index);
  }

  render(applied) {
    for (const key of SETTING_KEYS) this.root.setAttribute(attr(key), this.state[key]);
    for (const id of this.order()) {
      const el = this.parts.querySelector(`:scope > [data-section="${CSS.escape(id)}"]`);
      if (el) this.parts.appendChild(el);
    }
    this.showStep(this.step);
    this.onChange(this.settings(), applied, this.history.length > 0);
  }
}
