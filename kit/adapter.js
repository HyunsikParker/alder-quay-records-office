// adapter.js — binds the catalog's site actions to a real page, and turns signals into a proposal.
//
// The page_adapter network answers with one JSON object. The runtime, not the model, turns it
// into a change_display action, so the visitor always reviews it before anything moves. With no
// model set up, the same published policy runs here as plain code and the proposal says so.

import { ACTIONS, DISPLAY_SCHEMA } from "./catalog.js";
import { readFieldHelp, readSection } from "./lookup.js";

// Slow local models can take several passes on a field that needs another site.
export const LOCAL_TIMEOUTS = {
  networkSeconds: { page_adapter: 120, service_page: 300 },
  modelMs: 120_000,
};

const text = el => (el?.textContent || "").replace(/\s+/g, " ").trim();

function publishedSection(section) {
  const copy = section.querySelector(".part-text")?.cloneNode(true);
  // The Apply section contains its form. Do not read back notes or its changing status message.
  for (const element of copy?.querySelectorAll(".notes, #form-result") || []) element.remove();
  return text(copy);
}

/** Read the page as data: sections and fields, from the DOM the council published. */
export function readPage(doc = document, display) {
  const sections = [...doc.querySelectorAll("[data-section]")].map(el => ({
    id: el.dataset.section, title: text(el.querySelector("h2")), text: publishedSection(el),
  }));
  const fields = [...doc.querySelectorAll("[data-field]")].map(el => ({
    id: el.dataset.field, label: text(el.querySelector("label")), help: el.dataset.help || "",
  }));
  return { title: text(doc.querySelector("h1")), settings: display.settings(), sections, fields };
}

export function registerPageActions(runtime, { display, notes, doc = document }) {
  const page = () => readPage(doc, display);
  const handlers = {
    read_page: () => { const p = page(); return { title: p.title, settings: p.settings, sections: p.sections.map(({ id, title }) => ({ id, title })), fields: p.fields.map(({ id, label }) => ({ id, label })) }; },
    // An id, a title or a label all work; see lookup.js.
    read_section: ({ section }) => readSection(page().sections, section),
    read_field_help: ({ field }) => readFieldHelp(page().fields, field),
    change_display: args => {
      const p = page();
      const ids = new Set(p.sections.map(s => s.id));
      if (args.lead_section && !ids.has(args.lead_section)) return { ok: false, reason: `This page has no section '${args.lead_section}'.` };
      const summarise = args.summarise || [];
      if (summarise.some(id => !ids.has(id))) return { ok: false, reason: "This page has no section with one of the requested IDs." };
      if (args.explain_field && !p.fields.some(f => f.id === args.explain_field)) return { ok: false, reason: "This page has no field with the requested ID." };
      // A request for help is not an applied note. The page runs and reviews that work separately.
      return { applied: display.apply(args), summarise, explainField: args.explain_field ?? null };
    },
    add_note: args => {
      const ok = notes.add(args);
      return ok ? { added: args.target } : { ok: false, reason: `Nothing on this page has the id '${args.target}'.` };
    },
    reset_display: () => { display.reset(); notes.clear(); return { reset: true }; },
  };
  for (const definition of ACTIONS) runtime.actions.register({ ...definition, handler: handlers[definition.name] });
}

/** The adapter's published policy as code. Used only when no model is set up. */
export function policyChange(signals, settings) {
  const change = {};
  const want = (key, value) => { if (settings[key] !== value) change[key] = value; };
  const p = signals.pointer || {};
  if ((p.missed_taps || 0) >= 3 || (p.repeated_taps_same_spot || 0) >= 3) want("target_size", "large");
  const zoom = signals.zoom || {};
  if ((zoom.page_zoom_percent || 0) >= 175) want("text_size", "largest");
  else if ((zoom.page_zoom_percent || 0) >= 125 || zoom.text_enlarged) want("text_size", "larger");
  if (signals.preferences?.reduced_motion) want("motion", "reduced");
  if (signals.preferences?.more_contrast) want("contrast", "high");
  if ((signals.scrolling?.direction_changes || 0) >= 6) want("layout", "steps");
  const revisited = (signals.reading || []).find(r => r.visits >= 3);
  if (revisited && settings.lead_section !== revisited.section) change.lead_section = revisited.section;
  if (!Object.keys(change).length) return null;
  return { reason: sentence(change), ...change };
}

const LABELS = {
  text_size: v => (v === "normal" ? "Standard text size" : v === "largest" ? "Much larger text" : "Larger text"),
  target_size: v => (v === "large" ? "Bigger buttons and boxes" : "Standard buttons"),
  spacing: v => (v === "roomy" ? "More space between lines" : "Standard spacing"),
  contrast: v => (v === "high" ? "Stronger contrast" : "Standard contrast"),
  motion: v => (v === "reduced" ? "No moving effects" : "Standard effects"),
  layout: v => (v === "steps" ? "One part at a time" : "Every part on one page"),
};

/** Short labels for what a change does, in the page's own words. */
export function describeChange(args, page) {
  const title = id => page?.sections.find(s => s.id === id)?.title || id;
  const label = id => page?.fields.find(f => f.id === id)?.label || id;
  const out = [];
  for (const key of Object.keys(LABELS)) if (args[key]) out.push(LABELS[key](args[key]));
  if (args.lead_section) out.push(`“${title(args.lead_section)}” moves to the top`);
  for (const id of args.summarise || []) out.push(`Short version of “${title(id)}”`);
  if (args.explain_field) out.push(`Help with “${label(args.explain_field)}”`);
  return out;
}

// The chips under the title already list each change, so the title says why, in page terms.
function sentence(change) {
  if (change.target_size && !change.layout) return "Buttons and boxes can be bigger and easier to hit.";
  if (change.layout === "steps") return "This page can show one part at a time, so it is easier to keep your place.";
  if (change.text_size) return "The text on this page can be larger.";
  return "This page can change how it looks to be easier to use.";
}

/** Keep only what change_display accepts. The runtime validates the rest before review. */
export function toDisplayArgs(structure) {
  if (!structure || typeof structure !== "object" || structure.change === false || typeof structure.reason !== "string") return null;
  const out = {};
  for (const key of Object.keys(DISPLAY_SCHEMA.properties)) if (structure[key] !== undefined && structure[key] !== null) out[key] = structure[key];
  return Object.keys(out).length > 1 ? out : null;
}

/**
 * Ask for a change and send it through review. Returns { source, receipt } or { source, nothing }.
 * source is "assistant" when the page_adapter network answered, "scripted_preview" for page rules.
 */
export async function proposeChange(runtime, { signals, request = "", page }) {
  const observation = { ...signals, ...(request ? { visitor_request: request.slice(0, 300) } : {}) };
  const message = `Signals: ${JSON.stringify(observation)} Page: ${JSON.stringify({ settings: page.settings, sections: page.sections.map(({ id, title }) => ({ id, title })), fields: page.fields.map(({ id, label }) => ({ id, label })) })}`;
  let args = null;
  let source = "assistant";
  try {
    const result = await runtime.run(message, { network: "page_adapter" });
    args = toDisplayArgs(result.structure);
    if (!args) return { source, nothing: true };
  } catch (error) {
    if (error?.name !== "SetupError") throw error;
    if (request) throw error;   // the visitor's own words need the assistant
    args = policyChange(signals, page.settings);
    source = "scripted_preview";
    if (!args) return { source, nothing: true };
  }
  const receipt = await runtime.actions.invoke("change_display", args, { requestedBy: source === "assistant" ? "page_adapter" : source });
  return { source, receipt };
}
