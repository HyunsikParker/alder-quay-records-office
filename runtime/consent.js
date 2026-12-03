// consent.js — approval before any contact with a third-party origin (spec 3.2, 5).
//
// By default every contact is asked about, naming the origin and the purpose. "Always for this
// site" is the one relaxation, it is the visitor's own choice, and it lasts for this page load
// and this origin only. Without a way to ask, the answer is no: an interactive runtime that
// cannot show a question must not contact anyone.

export class ConsentBroker {
  constructor({ trace } = {}) {
    this.trace = trace;
    this.ask = null;                 // async (info) => "allow" | "always" | "decline"
    this.remembered = new Set();     // origins the visitor chose "always" for, this session
    this.queue = Promise.resolve();  // one question at a time
  }

  // info: { origin, kind: "network" | "definition" | "mcp-discover" | "mcp-call", purpose, label, request, privateSent, privateWithheld }
  request(info) {
    const decide = async () => {
      if (this.remembered.has(info.origin)) {
        this.trace?.event("consent", { origin: info.origin, kind: info.kind, decision: "allow", remembered: true });
        return "allow";
      }
      let decision = "decline";
      if (typeof this.ask === "function") {
        try { decision = await this.ask({ ...info }); } catch { decision = "decline"; }
      }
      if (decision === "always") { this.remembered.add(info.origin); decision = "allow"; this.trace?.event("consent", { origin: info.origin, kind: info.kind, decision: "allow", remember: true }); }
      else {
        if (decision !== "allow") decision = "decline";
        this.trace?.event("consent", { origin: info.origin, kind: info.kind, decision, asked: typeof this.ask === "function" });
      }
      return decision;
    };
    const pending = this.queue.then(decide, decide);
    this.queue = pending.then(() => undefined, () => undefined);
    return pending;
  }

  forget(origin) {
    if (origin) this.remembered.delete(origin); else this.remembered.clear();
  }
}
