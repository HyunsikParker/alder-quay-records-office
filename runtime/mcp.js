// mcp.js — a minimal MCP client for tools (spec 3.1, "Use grounded capabilities").
//
// JSON-RPC 2.0 over HTTP POST: initialize, notifications/initialized, tools/list, tools/call.
// The server may answer with JSON or with an event stream. The browser enforces CORS; this
// client adds nothing that would work around it. Headers for one server come only from the
// private-context entry for that server's URL and are sent to that URL alone.

import { assertDirectResponse, assertTransport, boundedRead, FetchError } from "./manifest.js";

const PROTOCOL = "2025-06-18";

function parseBody(text, id) {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  let fallback = null;
  for (const line of trimmed.split("\n")) {
    if (!line.trim().startsWith("data:")) continue;
    const payload = line.trim().slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    let json; try { json = JSON.parse(payload); } catch { continue; }
    if (!("result" in json) && !("error" in json)) continue;
    if (json.id === id) return json;
    fallback ||= json;
  }
  if (fallback) return fallback;
  throw new FetchError("The MCP server sent an answer this client could not read.", "MCP_PARSE");
}

export class McpClient {
  constructor({ url, fetch: fetchImpl = globalThis.fetch, headers = {}, timeoutMs = 20000 } = {}) {
    this.url = assertTransport(url).href;
    this.fetch = fetchImpl;
    this.headers = headers;
    this.timeoutMs = timeoutMs;
    this.session = null;
    this.ready = null;
    this.sequence = 0;
  }

  async rpc(method, params = {}, { notification = false, deadline, signal, timeoutMs = this.timeoutMs } = {}) {
    const body = { jsonrpc: "2.0", method, params };
    if (!notification) body.id = ++this.sequence;
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": PROTOCOL, ...this.headers };
    if (this.session) headers["Mcp-Session-Id"] = this.session;
    try {
      return await boundedRead(async requestSignal => {
        const response = await this.fetch(this.url, { method: "POST", headers, body: JSON.stringify(body),
          signal: requestSignal, credentials: "omit", redirect: "manual" });
        assertDirectResponse(response, this.url);
        if (!response.ok) throw new FetchError(`The MCP server answered ${response.status}.`, "MCP_STATUS");
        if (notification) return null;
        const data = await response.text();
        requestSignal.throwIfAborted();
        const json = parseBody(data, body.id);
        if (json.error) throw new FetchError(`The MCP server reported an error: ${json.error.message || json.error.code}.`, "MCP_ERROR");
        const session = response.headers?.get?.("Mcp-Session-Id");
        if (session) this.session = session;
        return json.result;
      }, { timeoutMs, deadline, signal, label: "The MCP request" });
    } catch (error) {
      if (error instanceof FetchError) throw error;
      throw new FetchError(`The MCP server could not be reached (${error?.message || "network error"}).`, "UNREACHABLE");
    }
  }

  init(options) {
    this.ready ||= (async () => {
      await this.rpc("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "open-agentic-web-runtime", version: "0.1.0" } }, options);
      await this.rpc("notifications/initialized", {}, { ...options, notification: true });
    })().catch(error => { this.ready = null; this.session = null; throw error; });
    return this.ready;
  }

  async listTools(options) {
    await this.init(options);
    return (await this.rpc("tools/list", {}, options))?.tools || [];
  }

  async callTool(name, args, options) {
    await this.init(options);
    const result = await this.rpc("tools/call", { name, arguments: args || {} }, options);
    const text = (result?.content || []).map(part => (part.type === "text" ? part.text : JSON.stringify(part))).join("\n");
    return { text, isError: result?.isError === true };
  }
}
