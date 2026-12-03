// private.js — private context (Neuro SAN sly_data) and its boundary rules (spec 2.1, 5).
//
// Private context travels beside a request, never inside prompt text. Across a site boundary
// it is deny-by-default: only the fields a network names in its `allow` block pass, in either
// direction. Both Neuro SAN forms are accepted: a list of keys, or a dictionary whose values
// are true, false or a new key name.

function pairs(rule) {
  if (!rule) return [];
  if (Array.isArray(rule)) return rule.filter(key => typeof key === "string").map(key => [key, key]);
  if (typeof rule === "object") {
    return Object.entries(rule)
      .filter(([, value]) => value === true || (typeof value === "string" && value))
      .map(([key, value]) => [key, value === true ? key : value]);
  }
  return [];
}

// direction: "to_downstream" | "from_downstream" | "to_upstream"
export function allowedFields(agentSpec, direction) {
  return pairs(agentSpec?.allow?.[direction]?.sly_data);
}

export function filterPrivate(data, fieldPairs) {
  const out = {};
  if (!data || typeof data !== "object") return out;
  for (const [from, to] of fieldPairs) {
    if (from === "*") { Object.assign(out, data); continue; }
    if (Object.prototype.hasOwnProperty.call(data, from)) out[to] = data[from];
  }
  return out;
}

// Keys kept, values dropped: what a trace may show about private context.
export function redactPrivate(data) {
  if (!data || typeof data !== "object") return {};
  return Object.fromEntries(Object.keys(data).map(key => [key, "<redacted>"]));
}

function collectStrings(value, path, out, depth = 0) {
  if (depth > 6 || value == null) return;
  if (typeof value === "string") { if (value.trim().length >= 4) out.push([path, value.trim()]); return; }
  if (typeof value === "number") { const text = String(value); if (text.length >= 6) out.push([path, text]); return; }
  if (Array.isArray(value)) { value.forEach((item, i) => collectStrings(item, `${path}[${i}]`, out, depth + 1)); return; }
  if (typeof value === "object") for (const [key, item] of Object.entries(value)) collectStrings(item, path ? `${path}.${key}` : key, out, depth + 1);
}

// Names of private fields whose value appears verbatim in `text`. `exempt` lists top-level
// fields that are allowed to appear (the ones the network may send anyway).
export function findPrivateValues(text, data, exempt = []) {
  const haystack = String(text || "").toLowerCase();
  if (!haystack) return [];
  const found = new Set();
  const entries = [];
  collectStrings(data, "", entries);
  for (const [path, value] of entries) {
    const top = path.split(/[.[]/)[0];
    if (exempt.includes(top)) continue;
    if (haystack.includes(value.toLowerCase())) found.add(path);
  }
  return [...found];
}
