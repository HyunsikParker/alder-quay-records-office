// manifest.js — locating and reading an agent site's public files (spec 3.2, 3.3, 3.4).
//
// A peer network is named by a URL whose last path component is the network name. The path
// before it is the site base, where agent-manifest.json lives. Public files are fetched with a
// plain GET: no cookies, no credentials, no key. A fetch that stays open past its time limit
// is a failure, never a wait without end.

import { developmentDomain } from "./development.js";

export class PolicyError extends Error {
  constructor(message, code = "POLICY") { super(message); this.name = "PolicyError"; this.code = code; }
}

export class FetchError extends Error {
  constructor(message, code = "FETCH", status) { super(message); this.name = "FetchError"; this.code = code; this.status = status; }
}

export function isLoopback(hostname) {
  const host = String(hostname).toLowerCase().replace(/\.$/, "");
  // URL normalizes numeric hostnames before any transport checks.
  return /^127(?:\.\d+){3}$/.test(host) || /^\[?:{2}1\]?$/.test(host)
    || Boolean(developmentDomain && (host === developmentDomain || host.endsWith(`.${developmentDomain}`)));
}

export function isLoopbackEndpoint(url) {
  try {
    const { protocol, hostname } = new URL(url);
    return (protocol === "http:" || protocol === "https:") && isLoopback(hostname);
  } catch { return false; }
}

export function originOf(url) {
  return new URL(url).origin;
}

// HTTPS is required except during local development (spec 3.2 and 3.3).
export function assertTransport(url) {
  const parsed = new URL(url);
  if (parsed.username || parsed.password) throw new PolicyError(`${parsed.origin}: a URL with credentials is not accepted.`, "CREDENTIAL_URL");
  if (parsed.protocol === "https:") return parsed;
  if (parsed.protocol === "http:" && isLoopback(parsed.hostname)) return parsed;
  throw new PolicyError(`${parsed.origin} is not HTTPS. Plain HTTP is accepted only on this computer.`, "INSECURE_TRANSPORT");
}

// "https://peer.example/agents/transit" -> { base: "https://peer.example/agents", name: "transit" }.
// "/transit" resolves against the caller's own site base.
export function parseNetworkUrl(ref, callerBase) {
  let url;
  try { url = ref.startsWith("/") && callerBase ? new URL(`${callerBase.replace(/\/$/, "")}${ref}`) : new URL(ref); }
  catch { throw new PolicyError(`'${ref}' is not a network URL.`, "BAD_REFERENCE"); }
  assertTransport(url.href);
  const segments = url.pathname.split("/").filter(Boolean);
  const name = segments.pop();
  if (!name) throw new PolicyError(`'${ref}' does not end in a network name.`, "BAD_REFERENCE");
  const base = `${url.origin}${segments.length ? "/" + segments.join("/") : ""}`;
  return { base, name: decodeURIComponent(name), origin: url.origin, key: `${base}::${decodeURIComponent(name)}` };
}

// Keep the abort signal and deadline in force until the response body has been read. Race as
// well as abort: an injected transport may not honour the signal.
export async function boundedRead(operation, { timeoutMs, deadline = Infinity, signal, label }) {
  const started = Date.now();
  const ms = Math.min(timeoutMs, deadline - started);
  const stopped = () => new FetchError(`${label}: request stopped.`, "ABORTED");
  const timedOut = () => new FetchError(`${label} did not finish within ${ms > 0 ? Math.ceil(ms) : 0} ms.`, "TIMEOUT");
  if (signal?.aborted) throw stopped();
  if (ms <= 0) throw timedOut();
  const controller = new AbortController();
  let timer;
  const onAbort = () => controller.abort(stopped());
  const aborted = new Promise((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    timer = setTimeout(() => controller.abort(timedOut()), ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const value = await Promise.race([operation(controller.signal), aborted]);
    if (signal?.aborted) throw stopped();
    if (Date.now() >= started + ms) throw timedOut();
    return value;
  }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function withoutFragment(url) {
  const parsed = new URL(url);
  parsed.hash = "";
  return parsed.href;
}

// Browsers give an opaque redirect in manual mode. Also reject a 3xx or an already-followed
// response from an injected transport, including a same-origin redirect.
export function assertDirectResponse(response, url) {
  if (response.type === "opaqueredirect" || response.redirected || (response.status >= 300 && response.status < 400)
      || (response.url && withoutFragment(response.url) !== withoutFragment(url))) {
    throw new FetchError(`${url} redirected. Use the direct URL; the redirect was not accepted.`, "REDIRECT");
  }
}

// Public GET, credentials omitted, no redirects. The caller authorizes the direct URL first.
export async function fetchPublic(fetchImpl, url, { timeoutMs = 10000, deadline, signal, accept = "application/json" } = {}) {
  const direct = assertTransport(url).href;
  try {
    return await boundedRead(async requestSignal => {
      const response = await fetchImpl(direct, {
        method: "GET", credentials: "omit", redirect: "manual", cache: "no-store",
        headers: { Accept: accept }, signal: requestSignal,
      });
      assertDirectResponse(response, direct);
      if (!response.ok) throw new FetchError(`${direct} answered ${response.status}.`, "HTTP_STATUS", response.status);
      try { return await response.json(); }
      catch {
        requestSignal.throwIfAborted();
        throw new FetchError(`${direct} is not JSON. This runtime loads resolved JSON files.`, "NOT_JSON");
      }
    }, { timeoutMs, deadline, signal, label: direct });
  } catch (error) {
    if (error instanceof FetchError || error instanceof PolicyError) throw error;
    throw new FetchError(`${direct} could not be read (${error?.message || "network error"}). The server may be down, or it may not allow other sites to read this file.`, "UNREACHABLE");
  }
}

export function validateManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return ["agent-manifest.json is not a JSON object."];
  if (!Array.isArray(manifest.networks) || !manifest.networks.length) return ["agent-manifest.json lists no networks."];
  const seen = new Set();
  manifest.networks.forEach((entry, index) => {
    if (!entry || typeof entry !== "object") { errors.push(`Network entry ${index} is not an object.`); return; }
    if (typeof entry.name !== "string" || !entry.name) errors.push(`Network entry ${index} has no name.`);
    else if (seen.has(entry.name)) errors.push(`Network name '${entry.name}' is listed twice.`);
    seen.add(entry.name);
    if (typeof entry.hocon !== "string" || !entry.hocon) errors.push(`Network '${entry.name || index}' has no 'hocon' location.`);
  });
  return errors;
}

export async function loadManifest(fetchImpl, base, options) {
  const url = `${base.replace(/\/$/, "")}/agent-manifest.json`;
  const manifest = await fetchPublic(fetchImpl, url, options);
  const errors = validateManifest(manifest);
  if (errors.length) throw new FetchError(`${url}: ${errors.join(" ")}`, "BAD_MANIFEST");
  return manifest;
}

// Exact name or nothing: a runtime must fail rather than pick another published network (spec 3.2).
export function selectNetwork(manifest, name, base) {
  const entry = manifest.networks.find(item => item.name === name);
  if (!entry) {
    const listed = manifest.networks.map(item => item.name).join(", ");
    throw new PolicyError(`${base} publishes no network named '${name}' (it publishes: ${listed}). Nothing was run.`, "NO_SUCH_NETWORK");
  }
  return entry;
}

// The definition location may be relative to the site base or an absolute http(s) URL (spec 3.2).
export function definitionUrl(base, hocon) {
  return new URL(hocon, `${base.replace(/\/$/, "")}/`).href;
}

// A network without symbolic links can run if the publisher has no link map. A failed
// redirect, timeout or invalid file is not the same as a missing optional map.
export async function loadLinks(fetchImpl, base, networkName, options) {
  try {
    const doc = await fetchPublic(fetchImpl, `${base.replace(/\/$/, "")}/links.json`, options);
    const links = doc?.networks?.[networkName];
    return links && typeof links === "object" ? { ...links } : {};
  } catch (error) {
    if (error.code === "HTTP_STATUS" && error.status === 404) return {};
    throw error;
  }
}

const normalizeOrigin = value => { try { return new URL(value).origin; } catch { return String(value || ""); } };

// An origin the site refuses outright, whatever else its policy says.
export function peerDenied(manifest, targetOrigin) {
  return (manifest?.peer_policy?.deny_origins || []).map(normalizeOrigin).includes(targetOrigin);
}

// Policy of the calling network's site: explicit origins only, including when a publisher
// otherwise advertises an open policy. Visitor consent is a separate gate.
export function peerAllowed(manifest, targetOrigin) {
  if (peerDenied(manifest, targetOrigin)) return false;
  return Array.isArray(manifest?.allowed_peers) && manifest.allowed_peers.map(normalizeOrigin).includes(targetOrigin);
}
