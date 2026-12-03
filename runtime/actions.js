// actions.js — local site actions (spec 1.2, 3.1, 5 "User-owned writes").
//
// A site action is a capability the page owns and registers: name, purpose, input schema,
// effect and handler. An agent can only propose a call. The registry validates the arguments,
// shows the visitor the destination and arguments before any write, runs the page's handler,
// and returns a receipt bound to exactly what was reviewed. A write that fails or times out
// after it began is reported as "unknown" and is never run again by the runtime.

import { validate, clone } from "./schema.js";

const NAME = /^[a-z][a-z0-9_]{0,48}$/;
const EFFECTS = new Set(["read", "write", "irreversible"]);

export class ActionError extends Error {
  constructor(message, code = "ACTION") { super(message); this.name = "ActionError"; this.code = code; }
}

function deepFreeze(value) {
  if (value && typeof value === "object") { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
}

function newRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class ActionRegistry {
  constructor({ origin = "", trace, defaultTimeoutMs = 15000 } = {}) {
    this.origin = origin;            // the site that owns these actions: the destination shown to the visitor
    this.trace = trace;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.entries = new Map();
    this.unknown = new Set();        // request ids whose write may or may not have happened
    this.confirm = null;             // async (proposal) => true | false   (the page's review UI)
  }

  // definition: { name, description, inputSchema, effect, handler, agents?, timeoutMs? }
  register(definition) {
    const { name, description, inputSchema, effect, handler } = definition || {};
    if (!NAME.test(String(name || ""))) throw new ActionError(`Action name '${name}' must be lower-case letters, digits and '_'.`, "BAD_DEFINITION");
    if (this.entries.has(name)) throw new ActionError(`Action '${name}' is already registered.`, "BAD_DEFINITION");
    if (typeof description !== "string" || !description.trim()) throw new ActionError(`Action '${name}' needs a description of its purpose.`, "BAD_DEFINITION");
    if (!inputSchema || typeof inputSchema !== "object" || inputSchema.type !== "object") throw new ActionError(`Action '${name}' needs an object input schema.`, "BAD_DEFINITION");
    if (!EFFECTS.has(effect)) throw new ActionError(`Action '${name}' needs an effect: read, write or irreversible.`, "BAD_DEFINITION");
    if (typeof handler !== "function") throw new ActionError(`Action '${name}' needs a handler.`, "BAD_DEFINITION");
    const entry = { name, description: description.trim(), inputSchema: clone(inputSchema), effect, handler,
      agents: Array.isArray(definition.agents) ? [...definition.agents] : null, timeoutMs: definition.timeoutMs || this.defaultTimeoutMs };
    this.entries.set(name, entry);
    return name;
  }

  // The public catalog: what an agent or a person may know about the actions. No handlers.
  catalog(agentName) {
    return [...this.entries.values()]
      .filter(entry => !agentName || !entry.agents || entry.agents.includes(agentName))
      .map(({ name, description, inputSchema, effect }) => ({ name, description, inputSchema: clone(inputSchema), effect }));
  }

  // Validate, review when it writes, run, and return a receipt. Never throws for a refused or
  // failed action: the receipt says what happened, so the caller cannot mistake it for success.
  async invoke(name, args, { requestedBy = "page", afterThirdParty = [], privateContext, manual = false, beforeStart } = {}) {
    const entry = this.entries.get(name);
    const requestId = newRequestId();
    const base = { requestId, action: name, origin: this.origin, requestedBy, manual };
    if (!entry) return this.finish({ ...base, status: "rejected", message: `No action named '${name}' is registered on this page.` });
    const reviewed = deepFreeze(clone(args ?? {}));
    const problems = validate(entry.inputSchema, reviewed);
    if (problems.length) {
      return this.finish({ ...base, effect: entry.effect, status: "rejected", message: `The arguments are not valid: ${problems.join("; ")}. Nothing was started.` });
    }
    const proposal = deepFreeze({ ...base, effect: entry.effect, description: entry.description, arguments: reviewed, afterThirdParty: [...afterThirdParty] });
    if (entry.effect !== "read" && !(manual && entry.effect === "write")) {
      // The runtime owns confirmation (spec 5): a model cannot skip it, and no review UI means no write.
      let approved = false;
      if (typeof this.confirm === "function") {
        try { approved = (await this.confirm(proposal)) === true; } catch { approved = false; }
      }
      this.trace?.event("review", { requestId, action: name, origin: this.origin, effect: entry.effect, decision: approved ? "confirmed" : "declined", afterThirdParty });
      if (!approved) return this.finish({ ...base, effect: entry.effect, arguments: reviewed, status: "declined", message: "The visitor did not confirm. Nothing was changed." });
    }
    try { beforeStart?.(); } catch (error) {
      return this.finish({ ...base, effect: entry.effect, arguments: reviewed, status: "failed", code: error.code, message: error.message });
    }
    const startedAt = Date.now();
    let timer;
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new ActionError("timed out", "TIMEOUT")), entry.timeoutMs); });
      const result = await Promise.race([Promise.resolve().then(() => entry.handler(reviewed, { requestId, privateContext })), timeout]);
      if (result && typeof result === "object" && result.ok === false) {
        return this.finish({ ...base, effect: entry.effect, arguments: reviewed, status: "refused", message: String(result.reason || "The page refused this request. Nothing was changed."), startedAt });
      }
      return this.finish({ ...base, effect: entry.effect, arguments: reviewed, status: "succeeded", result: clone(result ?? null), startedAt });
    } catch (error) {
      const reason = error?.code === "TIMEOUT" ? `no answer within ${Math.round(entry.timeoutMs / 1000)} seconds` : String(error?.message || error);
      if (entry.effect === "read") {
        return this.finish({ ...base, effect: entry.effect, arguments: reviewed, status: "failed", message: `The page could not read this (${reason}).`, startedAt });
      }
      // The write began. Whether it took effect is not known, so it is not reported as failed and not repeated.
      this.unknown.add(requestId);
      return this.finish({ ...base, effect: entry.effect, arguments: reviewed, status: "unknown", message: `The outcome is unknown (${reason}). Check the page before trying again; the runtime will not repeat it.`, startedAt });
    } finally { clearTimeout(timer); }
  }

  finish(receipt) {
    const done = { ...receipt, finishedAt: Date.now() };
    this.trace?.event("receipt", { requestId: done.requestId, action: done.action, origin: done.origin, effect: done.effect,
      requestedBy: done.requestedBy, manual: done.manual, status: done.status, message: done.message,
      applied: done.action === "change_display" ? done.result?.applied : undefined });
    return done;
  }
}
