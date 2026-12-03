// index.js — public entry point of the runtime.
//
//   import { createRuntime } from "./runtime/index.js";
//   const runtime = await createRuntime();                 // the folder of this page is the site base
//   runtime.actions.register({ name, description, inputSchema, effect, handler });
//   runtime.consent.ask = async info => "allow" | "always" | "decline";
//   runtime.actions.confirm = async proposal => true | false;
//   const result = await runtime.run("a request", { privateContext });
//
// The runtime has no dependencies and no build step. See README.md in this folder.

export { Runtime, LIMITS, BudgetError, CompositionError } from "./engine.js";
export { AgentNetwork, NetworkError, validateNetwork, findFrontAgent, classifyRef } from "./network.js";
export { parseNetworkUrl, validateManifest, peerAllowed, PolicyError, FetchError } from "./manifest.js";
export { ActionRegistry, ActionError } from "./actions.js";
export { ConsentBroker } from "./consent.js";
export { Trace } from "./trace.js";
export { ModelSettings, selectRouter } from "./settings.js";
export { createOpenAIInference, SetupError, InferenceError } from "./inference.js";
export { allowedFields, filterPrivate, redactPrivate, findPrivateValues } from "./private.js";
export { validate, extractJsonObject } from "./schema.js";
export { McpClient } from "./mcp.js";

import { Runtime } from "./engine.js";

export const VERSION = "0.1.0";
export const PROFILE = "Worldwide Agentic Web MVP Profile 0.2";

// Create a runtime for the page's own site and load its manifest. `siteUrl` defaults to the
// folder that holds the current page, so a site under a subpath works without configuration.
export async function createRuntime(options = {}) {
  const siteUrl = options.siteUrl || new URL(".", globalThis.location.href).href;
  const runtime = new Runtime({ ...options, siteUrl });
  await runtime.load();
  return runtime;
}
