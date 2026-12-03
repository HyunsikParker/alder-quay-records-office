// catalog.js — the site actions an adaptive page registers, as data.
//
// Each entry has what the spec asks of a site action: a name, a purpose, an input schema and
// an effect. Handlers are bound by the page (kit/adapter.js), so this file can be read by a
// test, a build step or a person without loading a page. `agents` names the agents of the
// site's networks that may call the action; an action without it is for the page itself.

export const DISPLAY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["reason"],
  properties: {
    reason: { type: "string", minLength: 8, maxLength: 240, description: "One plain sentence for the visitor: what will change on the page. Do not mention health, age or ability." },
    text_size: { type: "string", enum: ["normal", "larger", "largest"], description: "Size of all text." },
    target_size: { type: "string", enum: ["normal", "large"], description: "Size of buttons, links and form controls." },
    spacing: { type: "string", enum: ["normal", "roomy"], description: "Space between lines and between controls." },
    contrast: { type: "string", enum: ["normal", "high"], description: "Contrast of text and borders." },
    motion: { type: "string", enum: ["normal", "reduced"], description: "Animations and transitions." },
    layout: { type: "string", enum: ["full", "steps"], description: "full shows every section; steps shows one section at a time." },
    lead_section: { type: "string", description: "Id of the section to move to the top." },
    summarise: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 3, description: "Ids of sections to give a short plain-language summary." },
    explain_field: { type: "string", description: "Id of the form field to explain next to the field." },
  },
};

export const ACTIONS = [
  {
    name: "read_page",
    effect: "read",
    agents: ["page_guide"],
    description: "Read this page's outline: its sections with their ids and titles, its form fields with their ids and labels, and the current display settings. Returns no text the visitor typed.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "read_section",
    effect: "read",
    agents: ["plain_writer"],
    description: "Read the full text of one section of this page, exactly as the council published it. If the section is not found, the result says found: false and lists the ids to ask for instead.",
    inputSchema: { type: "object", additionalProperties: false, required: ["section"], properties: { section: { type: "string", description: "The section id, as read_page lists it. The section's title also works." } } },
  },
  {
    name: "read_field_help",
    effect: "read",
    agents: ["field_guide"],
    description: "Read the label and the council's help text for one form field. Returns nothing the visitor typed. If the field is not found, the result says found: false and lists the ids to ask for instead.",
    inputSchema: { type: "object", additionalProperties: false, required: ["field"], properties: { field: { type: "string", description: "The field id, as read_page lists it. The field's label also works." } } },
  },
  {
    name: "change_display",
    effect: "write",
    description: "Change how this page is displayed: text size, control size, spacing, contrast, motion, one section at a time, which section comes first, and which sections or fields get a plain-language note. The visitor sees the proposal first and can undo it.",
    inputSchema: DISPLAY_SCHEMA,
  },
  {
    name: "add_note",
    effect: "write",
    description: "Add a plain-language note to this page, next to a section or a form field. The original text stays in place and the note can be removed.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["kind", "target", "text"],
      properties: {
        kind: { type: "string", enum: ["summary", "hint"], description: "summary sits above a section; hint sits under a form field." },
        target: { type: "string", description: "The section id or field id." },
        text: { type: "string", minLength: 1, maxLength: 6000, description: "The full note, in plain language." },
        source: { type: "string", maxLength: 1500, description: "Where the information in the note came from." },
      },
    },
  },
  {
    name: "reset_display",
    effect: "write",
    description: "Put the page back to the way the council published it and remove every note.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
];

export function publicCatalog() {
  return { version: 1, note: "Site actions this page registers with its browser runtime. Handlers run in the page and are not published.",
    actions: ACTIONS.map(({ name, description, effect, inputSchema, agents }) => ({ name, description, effect, inputSchema, ...(agents ? { agents } : {}) })) };
}
