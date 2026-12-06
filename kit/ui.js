// ui.js — the parts of the page that speak for the runtime: review, consent, notes, activity,
// model settings and short messages. The visitor reviews proposed writes and chooses whether
// to contact a peer; manual page settings are direct controls.

import { providerAddressError } from "../runtime/settings.js";
import { selectRouter } from "../runtime/index.js";
import { describeChange } from "./adapter.js";

const h = (tag, props = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) el.append(child.nodeType ? child : String(child));
  return el;
};
export { h };

const PRIVATE_NAMES = { language: "your language", reading_level: "your reading level", signals: "how you use this page", form: "what you typed in the form" };
const nameOf = field => PRIVATE_NAMES[field] || field.replace(/_/g, " ");
const hostOf = url => { try { return new URL(url).host; } catch { return String(url); } };

/** Plain text to paragraphs and simple lists. The text is never parsed as HTML. */
export function paragraphs(text, labels = []) {
  const out = [];
  let list = null;
  for (const raw of String(text || "").replace(/\*\*/g, "").split(/\n/)) {
    const line = raw.trim();
    if (/^[-*•]\s+/.test(line)) { list ||= h("ul"); list.append(h("li", {}, line.replace(/^[-*•]\s+/, ""))); continue; }
    if (list) { out.push(list); list = null; }
    if (line) out.push(h("p", labels.includes(line) ? { class: "note-source" } : {}, line));
  }
  if (list) out.push(list);
  return out;
}

export function describeError(error) {
  if (error?.name === "SetupError") return { text: error.message, setup: true };
  if (error?.code === "OVER_BUDGET") return { text: "The assistant reached its limit for one question and stopped. Ask something shorter." };
  if (error?.name === "AbortError") return { text: "Stopped." };
  return { text: String(error?.message || error || "Something went wrong.").slice(0, 300) };
}

// ---- review ------------------------------------------------------------------------------

export class ReviewSheet {
  constructor(el, { pageInfo, siteName }) {
    this.el = el;
    this.pageInfo = pageInfo;
    this.siteName = siteName;
    this.queue = Promise.resolve();
  }

  ask(proposal) {
    const pending = this.queue.then(() => this.show(proposal));
    this.queue = pending.catch(() => false);
    return pending;
  }

  show(proposal) {
    const args = proposal.arguments || {};
    const page = this.pageInfo();
    const labels = args.source?.split("\n") || [];
    const byAssistant = proposal.requestedBy !== "page" && proposal.requestedBy !== "scripted_preview";
    let title; let items = []; let yes = "Change the page"; let content = null;
    if (proposal.action === "change_display") { title = args.reason; items = describeChange(args, page); }
    else if (proposal.action === "add_note") {
      const target = page.sections.find(s => s.id === args.target)?.title || page.fields.find(f => f.id === args.target)?.label || args.target;
      title = `Add a note next to “${target}”`;
      content = h("div", { class: "disclosure-text", tabindex: 0, "aria-label": "Full note" }, paragraphs(args.text, labels));
      yes = "Add the note";
    } else if (proposal.action === "reset_display") { title = "Put the page back the way it was published"; yes = "Put it back"; }
    else {
      title = `Run “${proposal.action}” on this page`;
      content = h("div", { class: "disclosure-text", tabindex: 0, "aria-label": "Action arguments" }, JSON.stringify(args, null, 2));
    }
    const hasSourceLabels = content?.querySelector(".note-source");

    return new Promise(resolve => {
      const returnFocus = document.activeElement;
      const done = answer => {
        this.el.hidden = true;
        this.el.replaceChildren();
        document.removeEventListener("keydown", onKey);
        if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
        resolve(answer);
      };
      const onKey = event => { if (event.key === "Escape") done(false); };
      const titleEl = h("h2", { class: "sheet-title", id: "sheet-title", tabindex: -1 }, title);
      this.el.replaceChildren(
        h("div", { class: "sheet-inner" },
          h("p", { class: "sheet-from" }, proposal.requestedBy === "scripted_preview" ? "Scripted preview · no model" :
            byAssistant ? "The page assistant suggests" : `${this.siteName} suggests`),
          titleEl,
          items.length ? h("ul", { class: "chips" }, items.map(item => h("li", {}, item))) : null,
          content,
          !hasSourceLabels && args.source ? h("p", { class: "sheet-note" }, `Source: ${args.source.replaceAll("\n", " · ")}`) :
            !hasSourceLabels && proposal.afterThirdParty?.length ? h("p", { class: "sheet-note" }, `This follows an answer from ${proposal.afterThirdParty.join(", ")}.`) : null,
          h("p", { class: "sheet-where" }, `Changes only this page, ${hostOf(proposal.origin)}.`,
            proposal.action === "add_note" ? " Use Remove note to clear it." :
              proposal.action === "change_display" ? " Undo restores the previous display settings." : ""),
          h("div", { class: "sheet-actions" },
            h("button", { class: "btn btn-go", type: "button", onclick: () => done(true) }, yes),
            h("button", { class: "btn btn-quiet", type: "button", onclick: () => done(false) }, "Not now")),
        ),
      );
      this.el.setAttribute("aria-labelledby", "sheet-title");
      this.el.hidden = false;
      document.addEventListener("keydown", onKey);
      titleEl.focus({ preventScroll: true });
    });
  }
}

// ---- consent -----------------------------------------------------------------------------

export class ConsentCard {
  constructor(dialog) { this.dialog = dialog; }

  ask(info) {
    const what = info.kind === "network" ? `Ask ${info.label || hostOf(info.origin)}?`
      : info.kind === "definition" ? `Read a file from ${hostOf(info.origin)}?`
      : `Use a tool at ${hostOf(info.origin)}?`;
    const sent = (info.privateSent || []).map(nameOf);
    const kept = (info.privateWithheld || []).map(nameOf);
    return new Promise(resolve => {
      const finish = answer => {
        this.dialog.removeEventListener("cancel", onCancel);
        this.dialog.close();
        resolve(answer);
      };
      const onCancel = event => { event.preventDefault(); finish("decline"); };
      this.dialog.replaceChildren(
        h("form", { method: "dialog", class: "consent" },
          h("h2", { tabindex: -1, autofocus: true }, what),
          h("dl", { class: "facts" },
            h("dt", {}, "Site"), h("dd", { class: "mono" }, info.origin),
            info.purpose ? [h("dt", {}, "Why"), h("dd", {}, info.purpose)] : null,
            info.request ? [h("dt", {}, info.kind === "definition" ? "File" : "Request"),
              h("dd", {}, h("div", { class: "disclosure-text", tabindex: 0, "aria-label": "Full request" }, info.request))] : null,
            sent.length ? [h("dt", {}, "Also used"), h("dd", { class: "also" }, sent.join(", "))] : null,
            kept.length ? [h("dt", {}, "Stays here"), h("dd", {}, kept.join(", "))] : null,
          ),
          h("div", { class: "consent-actions" },
            h("button", { class: "btn btn-go", type: "button", onclick: () => finish("allow") }, "Ask once"),
            h("button", { class: "btn btn-line", type: "button", onclick: () => finish("always") }, "Allow until I leave"),
            h("button", { class: "btn btn-quiet", type: "button", onclick: () => finish("decline") }, "Don’t contact"),
          ),
        ),
      );
      this.dialog.addEventListener("cancel", onCancel, { once: true });
      this.dialog.showModal();
    });
  }
}

// ---- notes ---------------------------------------------------------------------------------

export class Notes {
  constructor(doc = document, { onRemove = () => {} } = {}) { this.doc = doc; this.onRemove = onRemove; }

  add({ kind, target, text, source }) {
    const host = kind === "hint"
      ? this.doc.querySelector(`[data-field="${CSS.escape(target)}"] .notes`)
      : this.doc.querySelector(`[data-section="${CSS.escape(target)}"] .notes`);
    if (!host) return false;
    host.querySelector(`.note[data-kind="${kind}"]`)?.remove();
    const labels = source?.split("\n") || [];
    const body = paragraphs(text, labels);
    const note = h("div", { class: `note note-${kind}`, "data-kind": kind, role: "note" },
      h("p", { class: "note-head" }, kind === "hint" ? "What this needs" : "In short"),
      body,
      source && !body.some(element => element.classList.contains("note-source")) ? h("p", { class: "note-source" }, `From ${source}`) : null,
      h("button", { class: "link-btn", type: "button", onclick: () => { note.remove(); this.onRemove(target); } }, "Remove note"),
    );
    host.append(note);
    return true;
  }

  clear() { for (const note of this.doc.querySelectorAll(".note")) note.remove(); }
}

// ---- activity ------------------------------------------------------------------------------

const NETWORK_NAMES = { service_page: "Page assistant", page_adapter: "Page fit", document_help: "Records desk" };
const clock = ms => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function sayEvent(e) {
  const net = NETWORK_NAMES[e.network] || e.network;
  const status = e.status === "succeeded" ? "succeeded" : e.status === "partial" ? "returned with errors" : e.status;
  switch (e.type) {
    case "run": return `${net} started`;
    case "done": return e.failed || e.empty ? `${net}: no answer` :
      `${net}: answer returned${e.errors ? " with errors" : ""} in ${e.seconds?.toFixed?.(1) ?? "?"} s`;
    case "consent": return `${hostOf(e.origin)}: ${e.decision === "allow" ? (e.remembered ? "allowed earlier" : "you allowed contact") : "contact declined"}`;
    case "contact": return `${hostOf(e.origin)}: contact (${e.purpose}) ${status}`;
    case "remote_answer": return `${hostOf(e.origin)}: answer ${status}`;
    case "review": return `${e.action.replace(/_/g, " ")}: ${e.decision === "confirmed" ? "you said yes" : "you said not now"}`;
    case "receipt":
      if (e.action === "add_note") return `Note application: ${status}`;
      if (e.action === "change_display") {
        if (e.status === "succeeded" && e.applied?.length === 0) return "No display settings changed";
        const by = e.manual ? "Manual display change" : e.requestedBy === "scripted_preview" ? "Scripted display change" : "Display proposal";
        return `${by}: ${status}`;
      }
      return `${e.action.replace(/_/g, " ")}: ${status}`;
    case "note_skipped": return "Note application: not started (no answer)";
    case "display_undo": return "Previous display settings restored";
    case "error": return `Stopped: ${String(e.message || e.code).slice(0, 120)}`;
    case "network": return e.peer ? null : `Loaded ${net}`;
    case "router": return e.host ? `Model settings: ${e.host}` : null;
    default: return null;
  }
}

export class ActivityLog {
  constructor(list, trace, { onCount = () => {} } = {}) {
    this.list = list;
    this.count = 0;
    this.onCount = onCount;
    for (const event of trace.events) this.add(event);
    trace.subscribe(event => this.add(event));
  }

  add(event) {
    const said = sayEvent(event);
    if (!said) return;
    const tone = event.type === "error" || event.failed || event.status === "failed" || event.status === "unknown" ? "bad"
      : event.decision === "decline" || event.decision === "declined" || event.status === "declined" || event.status === "rejected" ? "held" : "";
    this.list.prepend(h("li", { class: tone }, h("time", {}, clock(event.at)), h("span", {}, said)));
    while (this.list.children.length > 80) this.list.lastElementChild.remove();
    this.count += 1;
    this.onCount(this.count);
  }
}

// ---- model settings -------------------------------------------------------------------------

export class ModelPanel {
  constructor(dialog, runtime, { onChange = () => {} } = {}) {
    this.dialog = dialog;
    this.runtime = runtime;
    this.onChange = onChange;
  }

  status() {
    const router = selectRouter(this.runtime.manifest, this.runtime.settings.get());
    const ready = !providerAddressError(router.baseUrl) && (!router.requiresKey || Boolean(router.key));
    return { ready, host: hostOf(router.baseUrl), model: router.model, keyNeeded: router.requiresKey, hasKey: Boolean(router.key) };
  }

  open() {
    const saved = this.runtime.settings.get() || {};
    const localModelUrl = this.dialog.dataset.localModelUrl;
    const field = (id, label, props) => h("p", { class: "field-row" }, h("label", { for: id }, label), h("input", { id, ...props }));
    const message = h("p", { class: "form-message", role: "status" }, providerAddressError(saved.baseUrl));
    const form = h("form", { class: "model-form", method: "dialog" },
      h("h2", {}, "Model for the page assistant"),
      h("p", { class: "muted" }, "The agent network runs in this tab; model requests and your key go to the provider below. This demo supplies no key or inference credits."),
      field("m-base", "Provider address", { type: "url", value: saved.baseUrl || "", placeholder: this.runtime.manifest?.llm_router?.byok_router || "https://", autocomplete: "off", spellcheck: "false" }),
      field("m-model", "Model", { type: "text", value: saved.model || "", autocomplete: "off", spellcheck: "false" }),
      field("m-key", "Key", { type: "password", value: saved.key || "", autocomplete: "off" }),
      message,
      h("div", { class: "consent-actions" },
        h("button", { class: "btn btn-go", type: "submit", value: "save" }, "Save"),
        localModelUrl ? h("button", { class: "btn btn-line", type: "button", onclick: () => {
          form.querySelector("#m-base").value = localModelUrl;
          form.querySelector("#m-model").value = "qwen3:4b-instruct-2507-q4_K_M";
          form.querySelector("#m-key").value = "";
        } }, "Use a model on this computer") : null,
        h("button", { class: "btn btn-quiet", type: "button", onclick: () => { this.runtime.settings.clear(); this.dialog.close(); this.onChange(this.status()); } }, "Forget my settings"),
      ),
    );
    form.addEventListener("submit", event => {
      event.preventDefault();
      try {
        this.runtime.settings.save({ baseUrl: form.querySelector("#m-base").value, model: form.querySelector("#m-model").value, key: form.querySelector("#m-key").value });
        this.dialog.close();
        this.onChange(this.status());
      } catch (error) { message.textContent = error.message; }
    });
    this.dialog.replaceChildren(form);
    this.dialog.showModal();
  }
}

// ---- short messages -------------------------------------------------------------------------

export function toast(region, text, { action, onAction, tone = "" } = {}) {
  const item = h("div", { class: `toast ${tone}` }, h("span", {}, text),
    action ? h("button", { class: "link-btn", type: "button", onclick: () => { item.remove(); onAction(); } }, action) : null);
  region.replaceChildren(item);
  setTimeout(() => item.remove(), 9000);
}
