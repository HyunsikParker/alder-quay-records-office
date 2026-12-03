// schema.js — a small JSON Schema checker for tool, action and proposal arguments.
//
// It covers the subset this runtime needs: type, properties, required, additionalProperties,
// enum, const, string lengths, number bounds, array items and lengths. Unknown keywords are
// ignored, so a schema written for a full validator still loads. It returns a list of plain
// messages; an empty list means the value is valid.

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (Number.isInteger(value)) return "integer";
  return typeof value;
}

function matchesType(expected, value) {
  const actual = typeOf(value);
  if (expected === "number") return actual === "number" || actual === "integer";
  return actual === expected;
}

export function validate(schema, value, path = "$") {
  if (!schema || typeof schema !== "object") return [];
  const errors = [];
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some(t => matchesType(t, value))) return [`${path}: expected ${types.join(" or ")}, got ${typeOf(value)}`];
  }
  if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) errors.push(`${path}: must equal ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some(v => JSON.stringify(v) === JSON.stringify(value))) errors.push(`${path}: must be one of ${schema.enum.map(v => JSON.stringify(v)).join(", ")}`);
  const actual = typeOf(value);
  if (actual === "string") {
    if (schema.minLength != null && value.length < schema.minLength) errors.push(`${path}: shorter than ${schema.minLength} characters`);
    if (schema.maxLength != null && value.length > schema.maxLength) errors.push(`${path}: longer than ${schema.maxLength} characters`);
  }
  if (actual === "number" || actual === "integer") {
    if (schema.minimum != null && value < schema.minimum) errors.push(`${path}: below ${schema.minimum}`);
    if (schema.maximum != null && value > schema.maximum) errors.push(`${path}: above ${schema.maximum}`);
  }
  if (actual === "array") {
    if (schema.minItems != null && value.length < schema.minItems) errors.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems != null && value.length > schema.maxItems) errors.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((item, i) => errors.push(...validate(schema.items, item, `${path}[${i}]`)));
  }
  if (actual === "object") {
    for (const name of schema.required || []) {
      if (!Object.prototype.hasOwnProperty.call(value, name)) errors.push(`${path}.${name}: required`);
    }
    const properties = schema.properties || {};
    for (const [name, item] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(properties, name)) errors.push(...validate(properties[name], item, `${path}.${name}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${name}: not an accepted field`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === "object") errors.push(...validate(schema.additionalProperties, item, `${path}.${name}`));
    }
  }
  return errors;
}

// The first top-level JSON object found in a text, with the text that remains around it.
// Used for an agent's declared structured output (Neuro SAN `structure_formats: ["json"]`).
export function extractJsonObject(text) {
  const source = String(text || "");
  for (let start = source.indexOf("{"); start >= 0; start = source.indexOf("{", start + 1)) {
    let depth = 0; let inString = false; let escaped = false;
    for (let i = start; i < source.length; i++) {
      const ch = source[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            const structure = JSON.parse(source.slice(start, i + 1));
            const rest = (source.slice(0, start) + source.slice(i + 1)).replace(/```(?:json)?\s*```/g, "").trim();
            return { structure, rest };
          } catch { break; }
        }
      }
    }
  }
  return null;
}

export function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}
