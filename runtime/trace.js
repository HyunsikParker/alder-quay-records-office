// trace.js — observable execution without secrets (spec 5, "Observable execution").
//
// Every router choice, contacted origin, agent and tool call, consent decision, error and
// action receipt becomes one event. Registered secrets (the visitor's model key) are scrubbed
// from every event before it is stored or delivered, so a trace can be shown or copied.

export class Trace {
  constructor({ limit = 500, now = () => Date.now() } = {}) {
    this.events = [];
    this.limit = limit;
    this.now = now;
    this.secrets = new Set();
    this.listeners = new Set();
    this.sequence = 0;
  }

  addSecret(value) {
    if (typeof value === "string" && value.length >= 6) this.secrets.add(value);
  }

  scrub(value) {
    if (typeof value === "string") {
      let out = value;
      for (const secret of this.secrets) if (out.includes(secret)) out = out.split(secret).join("[key removed]");
      return out;
    }
    if (Array.isArray(value)) return value.map(item => this.scrub(item));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.scrub(v)]));
    return value;
  }

  event(type, data = {}) {
    const entry = this.scrub({ id: ++this.sequence, at: this.now(), type, ...data });
    this.events.push(entry);
    if (this.events.length > this.limit) this.events.splice(0, this.events.length - this.limit);
    for (const listener of this.listeners) { try { listener(entry); } catch { /* a viewer must not break a run */ } }
    return entry;
  }

  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }

  ofType(type) { return this.events.filter(event => event.type === type); }

  // Origins other than the visitor's own site that were contacted, in order of first contact.
  contactedOrigins() {
    return [...new Set(this.events.filter(event => event.type === "contact").map(event => event.origin))];
  }
}
