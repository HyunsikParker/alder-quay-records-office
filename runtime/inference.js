// inference.js — pluggable inference (spec section 4).
//
// The agent graph does not know who answers its model calls. The engine hands every call to an
// "inference" object with one method:
//
//   chat({ router, model, messages, tools, signal, onDelta }) -> { content, toolCalls }
//
// `router` is { baseUrl, key } chosen by the top site and the visitor; a peer network cannot
// supply one. This file holds the default implementation, an OpenAI-compatible client that
// streams. A local engine or a browser's built-in model can stand in by offering the same method.

import { providerAddressError } from "./settings.js";
import { assertDirectResponse, isLoopbackEndpoint } from "./manifest.js";

export class SetupError extends Error {
  constructor(message) { super(message); this.name = "SetupError"; this.code = "SETUP"; }
}

export class InferenceError extends Error {
  constructor(message, status = 0) { super(message); this.name = "InferenceError"; this.code = "INFERENCE"; this.status = status; }
}

function hostOf(url) { try { return new URL(url).host; } catch { return "the model provider"; } }

async function readStream(response, onDelta) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = ""; let content = ""; const toolCalls = []; let usage = null;
  const take = payload => {
    if (!payload || payload === "[DONE]") return;
    let json; try { json = JSON.parse(payload); } catch { return; }
    if (json.usage) usage = json.usage;
    const delta = json.choices?.[0]?.delta || json.choices?.[0]?.message;
    if (!delta) return;
    if (typeof delta.content === "string" && delta.content) { content += delta.content; onDelta?.(delta.content); }
    for (const call of delta.tool_calls || []) {
      const index = call.index ?? toolCalls.length;
      toolCalls[index] ||= { id: call.id || `call_${index}`, type: "function", function: { name: "", arguments: "" } };
      if (call.id) toolCalls[index].id = call.id;
      if (call.function?.name) toolCalls[index].function.name += call.function.name;
      if (call.function?.arguments) toolCalls[index].function.arguments += typeof call.function.arguments === "string" ? call.function.arguments : JSON.stringify(call.function.arguments);
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line.startsWith("data:")) take(line.slice(5).trim());
    }
  }
  if (buffer.trim().startsWith("data:")) take(buffer.trim().slice(5).trim());
  return { content, toolCalls: toolCalls.filter(Boolean), usage };
}

export function createOpenAIInference({ fetch: fetchImpl = globalThis.fetch, timeoutMs = 60000, localTimeoutMs } = {}) {
  return {
    kind: "openai-compatible",
    async chat({ router, model, messages, tools, temperature, signal, onDelta }) {
      if (!router?.baseUrl) throw new SetupError("This site names no model provider. Open Model settings and enter one.");
      const addressError = providerAddressError(router.baseUrl);
      if (addressError) throw new SetupError(addressError);
      if (router.requiresKey && !router.key) {
        // A missing key stops the call with a setup message (spec 4, "Static BYOK option").
        throw new SetupError(`${hostOf(router.baseUrl)} needs a key. Open Model settings and paste yours. It stays in this browser and is sent only to ${hostOf(router.baseUrl)}.`);
      }
      const url = `${router.baseUrl.replace(/\/$/, "")}/chat/completions`;
      const headers = { "Content-Type": "application/json" };
      // The one place the visitor's key is used: the Authorization header of a model request to the chosen router.
      if (router.key) headers.Authorization = `Bearer ${router.key}`;
      if (hostOf(router.baseUrl) === "api.anthropic.com") headers["anthropic-dangerous-direct-browser-access"] = "true";
      const body = { model, messages, stream: true };
      if (tools?.length) { body.tools = tools; body.tool_choice = "auto"; }
      if (Number.isFinite(temperature) && isLoopbackEndpoint(router.baseUrl)) body.temperature = temperature;
      const waitMs = Number.isFinite(localTimeoutMs) && isLoopbackEndpoint(router.baseUrl)
        ? Math.max(timeoutMs, Math.min(localTimeoutMs, 180_000))
        : timeoutMs;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), waitMs);
      const onAbort = () => controller.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const response = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal, credentials: "omit", redirect: "manual" });
        assertDirectResponse(response, url);
        if (!response.ok) {
          const detail = (await response.text().catch(() => "")).slice(0, 200);
          if (response.status === 401 || response.status === 403) throw new SetupError(`${hostOf(router.baseUrl)} did not accept the key (${response.status}). Check it in Model settings.`);
          throw new InferenceError(`${hostOf(router.baseUrl)} answered ${response.status}. ${detail}`.trim(), response.status);
        }
        const type = response.headers?.get?.("content-type") || "";
        if (/text\/event-stream/i.test(type) && response.body?.getReader) return await readStream(response, onDelta);
        const json = await response.json();
        const message = json.choices?.[0]?.message || {};
        const content = typeof message.content === "string" ? message.content : "";
        if (content) onDelta?.(content);
        const toolCalls = (message.tool_calls || []).map((call, index) => ({
          id: call.id || `call_${index}`, type: "function",
          function: { name: call.function?.name || "", arguments: typeof call.function?.arguments === "string" ? call.function.arguments : JSON.stringify(call.function?.arguments || {}) },
        }));
        return { content, toolCalls, usage: json.usage || null };
      } catch (error) {
        if (error instanceof SetupError || error instanceof InferenceError) throw error;
        if (error.code === "REDIRECT") throw new InferenceError(`${hostOf(router.baseUrl)} redirected. Enter the provider's direct address in Model settings.`);
        if (controller.signal.aborted) throw new InferenceError(`${hostOf(router.baseUrl)} did not answer within ${Math.round(waitMs / 1000)} seconds.`);
        throw new InferenceError(`${hostOf(router.baseUrl)} could not be reached from this page (${error?.message || "network error"}). The provider may not accept calls from a browser.`);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}
