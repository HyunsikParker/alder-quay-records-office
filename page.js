// page.js — the Records Office page: its own records desk, run in the visitor's browser.
import { Runtime } from "./runtime/index.js";
import { ActivityLog, ModelPanel, toast, paragraphs, describeError, h } from "./kit/ui.js";

const $ = id => document.getElementById(id);
const toasts = $("toasts");
const pageOrigin = $("page-origin");
if (!pageOrigin.textContent) pageOrigin.textContent = location.origin;
const base = new URL(".", location.href).href;
const runtime = new Runtime({ siteUrl: base });
runtime.consent.ask = async () => "decline";   // this office's network calls no other site
new ActivityLog($("activity-list"), runtime.trace, { onCount: n => { $("activity-count").textContent = n; } });
const model = new ModelPanel($("model"), runtime, {
  onChange: s => toast(toasts, s.ready ? `The records desk will use ${s.host}.` : `The records desk needs a key for ${s.host}.`),
});

const networkUrl = `${base}document_help`;
$("network-url").textContent = networkUrl;
$("copy-url").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(networkUrl); toast(toasts, "Address copied."); }
  catch { toast(toasts, "Copy did not work here. Select the address and copy it."); }
});

async function ask(question) {
  const out = $("answer");
  const button = $("ask-form").querySelector("button");
  button.disabled = true;
  out.replaceChildren(h("p", { class: "from" }, "Checking the office’s published facts…"));
  try {
    const result = await runtime.run(question, { network: "document_help" });
    out.replaceChildren(...paragraphs(result.text));
  } catch (error) {
    const d = describeError(error);
    out.replaceChildren(h("p", { class: "problem" }, d.text),
      d.setup ? h("button", { class: "link-btn", type: "button", onclick: () => model.open() }, "Open model settings") : null);
  } finally { button.disabled = false; }
}
$("ask-form").addEventListener("submit", event => { event.preventDefault(); const q = $("ask-input").value.trim(); if (q) ask(q); });
$("open-model").addEventListener("click", () => model.open());
const drawer = $("activity");
const setDrawer = open => { drawer.hidden = !open; $("open-activity").setAttribute("aria-expanded", String(open)); if (open) $("close-activity").focus(); };
$("open-activity").addEventListener("click", () => setDrawer(drawer.hidden));
$("close-activity").addEventListener("click", () => { setDrawer(false); $("open-activity").focus(); });

try {
  await runtime.load();
  const tries = runtime.manifest.networks[0]?.sample_queries?.slice(0, 2) || [];
  $("ask-try").replaceChildren(...tries.map(q => h("li", {}, h("button", { type: "button", onclick: () => { $("ask-input").value = q; ask(q); } }, q))));
} catch (error) {
  toast(toasts, `The records desk could not start: ${describeError(error).text}`, { tone: "bad" });
}
