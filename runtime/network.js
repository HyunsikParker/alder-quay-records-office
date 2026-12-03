// network.js — the portable agent network: resolve and validate a published definition.
//
// The published form is the Neuro SAN agent-network data model serialized as JSON
// (spec section 2). This module does what a runtime must do before any model call
// (spec 3.1, "Parse and validate"): reject a malformed network, duplicate or missing
// agent references, an invalid front agent and executable definitions it cannot run.
// It executes nothing and fetches nothing.

import { clone } from "./schema.js";

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
// Top-level settings that Neuro SAN pushes down to each agent that does not set its own.
const DEFAULT_KEYS = ["llm_config", "max_steps", "max_iterations", "max_execution_seconds", "max_attempts"];

export class NetworkError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.name = "NetworkError";
    this.code = "INVALID_NETWORK";
    this.problems = problems;
  }
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// How an entry of an agent's `tools` list is to be reached.
// "agent"  another agent in the same network
// "peer"   a published network at a URL (or "/name" on the same site)
// "mcp"    an MCP server: a descriptor object, or a URL with an mcp host label or path segment
// "link"   a symbolic name that links.json or the visitor binds to a peer URL
// "missing" none of these
export function classifyRef(ref, agentNames, linkNames = new Set()) {
  if (isObject(ref)) return typeof ref.url === "string" ? "mcp" : "missing";
  if (typeof ref !== "string" || !ref) return "missing";
  if (agentNames.has(ref)) return "agent";
  if (/^https?:\/\//i.test(ref)) {
    try {
      const url = new URL(ref);
      const labels = url.hostname.toLowerCase().split(".");
      const segments = url.pathname.toLowerCase().split("/").filter(Boolean);
      return labels.includes("mcp") || segments.includes("mcp") ? "mcp" : "peer";
    } catch { return "missing"; }
  }
  if (ref.startsWith("/") && ref.length > 1) return "peer";
  if (linkNames.has(ref)) return "link";
  return "missing";
}

// Expand commondefs replacement strings and values, then push network defaults down to agents.
function resolve(config) {
  const strings = config.commondefs?.replacement_strings || {};
  const values = config.commondefs?.replacement_values || {};
  const walk = (value, depth = 0) => {
    if (Array.isArray(value)) return value.map(v => walk(v, depth));
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, depth)]));
    if (typeof value !== "string") return value;
    if (Object.prototype.hasOwnProperty.call(values, value)) return clone(values[value]);
    let out = value;
    // A replacement string may itself hold tokens; four passes bound the expansion.
    for (let pass = 0; pass < 4; pass++) {
      const next = out.replace(/\{([A-Za-z0-9_]+)\}/g, (match, key) =>
        Object.prototype.hasOwnProperty.call(strings, key) && typeof strings[key] === "string" ? strings[key] : match);
      if (next === out) break;
      out = next;
    }
    return out;
  };
  const resolved = { ...config, tools: walk(config.tools) };
  for (const agent of resolved.tools) {
    if (!isObject(agent)) continue;
    for (const key of DEFAULT_KEYS) {
      if (!(key in config)) continue;
      if (isObject(config[key]) && isObject(agent[key])) agent[key] = { ...config[key], ...agent[key] };
      else if (!(key in agent)) agent[key] = clone(config[key]);
    }
    if (typeof agent.name === "string") agent.name = agent.name.trim();
  }
  return resolved;
}

// Neuro SAN's rule for the front agent: the first agent that has instructions and is neither a
// coded tool nor a toolbox entry; else the first entry.
export function findFrontAgent(config) {
  const tools = Array.isArray(config?.tools) ? config.tools : [];
  for (const agent of tools) {
    if (isObject(agent) && agent.instructions && !agent.class && !agent.toolbox) return agent.name ?? null;
  }
  return isObject(tools[0]) ? tools[0].name ?? null : null;
}

// Returns { errors, warnings }. Errors stop the network from running.
export function validateNetwork(config, { frontMan, linkNames } = {}) {
  const errors = []; const warnings = [];
  if (!isObject(config)) return { errors: ["The network definition is not a JSON object."], warnings };
  if (!Array.isArray(config.tools)) return { errors: ["The network has no 'tools' array."], warnings };
  if (!config.tools.length) return { errors: ["The network's 'tools' array is empty."], warnings };
  const text = JSON.stringify(config);
  if (/\$\{[^}]*\}/.test(text)) errors.push("The definition still contains ${...} substitutions. A published network must be fully resolved.");
  if (isObject(config) && ("include" in config || "includes" in config)) errors.push("The definition refers to include files. A published network must be fully resolved.");

  const names = new Set(); const seen = new Set();
  config.tools.forEach((agent, index) => {
    if (!isObject(agent)) { errors.push(`Entry ${index} of 'tools' is not an object.`); return; }
    if (typeof agent.name !== "string" || !agent.name.trim()) { errors.push(`Entry ${index} of 'tools' has no name.`); return; }
    const name = agent.name.trim();
    if (!NAME.test(name)) errors.push(`Agent name '${name}' has characters other than letters, digits, '-' and '_'.`);
    if (seen.has(name)) errors.push(`Agent name '${name}' is used more than once.`);
    seen.add(name); names.add(name);
  });
  const links = new Set([...(linkNames || []), ...Object.keys(config.link_slots || {}), ...Object.keys(config.links || {})]);

  for (const agent of config.tools) {
    if (!isObject(agent) || typeof agent.name !== "string") continue;
    const name = agent.name.trim();
    // Executable definitions this runtime does not run. Coded tools and toolbox entries are outside
    // the minimum portable data profile (spec 2.2); refusing them here keeps a later call from
    // failing half way through a request.
    if (agent.class) errors.push(`Agent '${name}' is a coded tool (class '${agent.class}'). This runtime does not execute publisher code.`);
    else if (agent.toolbox) errors.push(`Agent '${name}' is a toolbox entry ('${agent.toolbox}'). This runtime has no toolbox.`);
    else if (typeof agent.instructions !== "string" || !agent.instructions.trim()) errors.push(`Agent '${name}' has no instructions.`);
    const description = agent.function?.description ?? agent.description;
    if (typeof description !== "string" || !description.trim()) warnings.push(`Agent '${name}' has no function description.`);
    if (agent.function?.parameters !== undefined && !isObject(agent.function.parameters)) errors.push(`Agent '${name}' has an invocation schema that is not an object.`);
    if (agent.tools !== undefined && !Array.isArray(agent.tools)) { errors.push(`Agent '${name}' has a 'tools' value that is not a list.`); continue; }
    for (const ref of agent.tools || []) {
      const kind = classifyRef(ref, names, links);
      if (kind === "missing") errors.push(`Agent '${name}' refers to '${isObject(ref) ? JSON.stringify(ref) : ref}', which is not an agent, a network URL, an MCP server or a named link.`);
      if (kind === "mcp" && isObject(ref) && ref.tools !== undefined && !Array.isArray(ref.tools)) errors.push(`Agent '${name}' has an MCP descriptor whose 'tools' value is not a list.`);
    }
  }

  const front = findFrontAgent(config);
  if (!front) errors.push("The network has no front agent.");
  if (frontMan !== undefined && frontMan !== null) {
    const declared = config.tools.find(agent => isObject(agent) && agent.name === frontMan);
    if (!declared) errors.push(`The manifest names front agent '${frontMan}', which the network does not define.`);
    else if (declared.class || declared.toolbox || !declared.instructions) errors.push(`The manifest names front agent '${frontMan}', which is not a model-driven agent.`);
  }
  if (!isObject(config.metadata) || typeof config.metadata.description !== "string" || !config.metadata.description.trim()) warnings.push("The network has no metadata.description.");
  return { errors, warnings };
}

// A validated, resolved network ready to run. Throws NetworkError when it must not run.
export class AgentNetwork {
  constructor(config, { name, frontMan, links = {}, base = "" } = {}) {
    const { errors, warnings } = validateNetwork(config, { frontMan, linkNames: Object.keys(links) });
    if (errors.length) throw new NetworkError(`Network '${name || "unnamed"}' is not valid: ${errors.join(" ")}`, errors);
    this.name = name || "unnamed";
    this.base = base;
    this.warnings = warnings;
    this.config = resolve(config);
    this.agents = new Map(this.config.tools.map(agent => [agent.name, agent]));
    this.front = frontMan || findFrontAgent(this.config);
    this.links = { ...(this.config.links || {}), ...links };
    this.linkLabels = { ...(this.config.link_labels || {}) };
  }

  agent(name) { return this.agents.get(name) || null; }

  classify(ref) { return classifyRef(ref, new Set(this.agents.keys()), new Set(Object.keys(this.links))); }

  description() { return this.config.metadata?.description || this.agent(this.front)?.function?.description || this.name; }
}
