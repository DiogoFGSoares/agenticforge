import {
  allowedPeerOrigins, deepFreezeJson, isValidatedLoadResult, resolvePeerResource,
  validateNetwork, validatePeerManifest
} from "./declarative-loader.mjs";

import { BudgetError } from "./execution-budget.mjs";

const VALIDATED_PEERS = new WeakSet();
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,127}$/;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REQUESTS = 6;
const MAX_REDIRECTS = 2;
const MAX_BYTES = 256 * 1024;
const DEADLINE_MS = 60_000;
const purposes = Object.freeze({
  manifest: "Read the public manifest to find the named network.",
  definition: "Read and validate the named network definition.",
  links: "Validate published symbolic references in the peer definition.",
  actions: "Validate the published action descriptions as data."
});

export class PeerDiscoveryError extends Error {
  constructor(code, phase, trace) {
    super(code);
    this.name = "PeerDiscoveryError";
    this.code = code;
    this.phase = phase;
    this.trace = trace;
  }
  toJSON() { return { code: this.code, phase: this.phase, trace: this.trace }; }
}

export function isValidatedPeer(value) { return VALIDATED_PEERS.has(value); }

function reject(code) { throw new PeerDiscoveryError(code); }

export function resolvePeerTarget(caller, reference, exactName) {
  if (!isValidatedLoadResult(caller)) reject("INVALID_CALLER");
  if (typeof reference !== "string" || !reference || reference !== reference.trim()) reject("UNRESOLVED_REFERENCE");
  const links = caller.links?.networks?.[caller.selectedNetwork] ?? {};
  const symbolic = Object.hasOwn(links, reference);
  if (!symbolic && !/^https?:\/\//i.test(reference)) reject("UNRESOLVED_REFERENCE");
  let url;
  try { url = resolvePeerResource(symbolic ? links[reference] : reference, caller.manifestUrl); }
  catch { reject("UNRESOLVED_REFERENCE"); }
  if (url.search || (exactName !== undefined && (typeof exactName !== "string" || !NAME.test(exactName)))) reject("UNRESOLVED_REFERENCE");
  // Older published bindings sometimes identify only a directory. Complete it
  // only when the caller supplies the exact network name before any contact.
  if (url.pathname.endsWith("/") && exactName) url = new URL(exactName, url);
  const name = url.pathname.split("/").at(-1);
  if (!NAME.test(name)) reject("UNRESOLVED_REFERENCE");
  if (exactName && name !== exactName) reject("NETWORK_NAME_MISMATCH");
  return { name, siteBase: new URL(".", url), origin: url.origin, symbolic };
}

async function readJson(response, invalidCode, signal) {
  if (Number(response.headers.get("Content-Length")) > MAX_BYTES) reject("PEER_TOO_LARGE");
  if (!response.body) reject(invalidCode);
  const reader = response.body.getReader();
  const cancel = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  let size = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) reject("PEER_TOO_LARGE");
      try { body += decoder.decode(value, { stream: true }); } catch { reject(invalidCode); }
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
  try {
    const parsed = JSON.parse(body + decoder.decode());
    // Bound recursion before applying the shared schema validator and freezer.
    function checkDepth(value, depth) {
      if (depth > 64) reject(invalidCode);
      if (value && typeof value === "object") {
        for (const child of Object.values(value)) checkDepth(child, depth + 1);
      }
    }
    checkDepth(parsed, 0);
    return parsed;
  } catch { reject(invalidCode); }
}

// Transport and human review are runtime dependencies. The production
// diagnostic exposes only a destination and an optional exact name.
export async function discoverPeer({ caller, reference, networkName, confirmContact, budget, onDefinition,
  fetchImpl = globalThis.fetch, timeoutMs = DEADLINE_MS, maxRequests = MAX_REQUESTS, signal: externalSignal } = {}) {
  const trace = [];
  let phase = "resolution";
  let requests = 0;
  let redirects = 0;
  const record = (event, fields = {}) => trace.push(Object.freeze({ event, ...fields }));
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort();
  externalSignal?.addEventListener("abort", cancel, { once: true });
  if (externalSignal?.aborted) cancel();
  const duration = Number.isFinite(timeoutMs) ? Math.min(DEADLINE_MS, Math.max(1, timeoutMs)) : DEADLINE_MS;
  const deadline = Date.now() + duration;
  let timer;
  const timeout = new Promise((_, fail) => {
    signal.addEventListener("abort", () => fail(new PeerDiscoveryError(externalSignal?.aborted ? "CANCELLED" : "PEER_TIMEOUT")), { once: true });
    timer = setTimeout(cancel, duration);
  });
  function active() {
    if (externalSignal?.aborted) reject("CANCELLED");
    if (signal.aborted || Date.now() >= deadline) reject("PEER_TIMEOUT");
  }
  async function load() {
    active();
    if (!Number.isSafeInteger(maxRequests) || maxRequests < 0) reject("PEER_REQUEST_LIMIT");
    const target = resolvePeerTarget(caller, reference, networkName);
    const callerOrigin = new URL(caller.manifestUrl).origin;
    const allowed = allowedPeerOrigins(caller.manifest);
    function authorized(origin) {
      if (origin === callerOrigin && target.symbolic && target.origin === callerOrigin) return true;
      return allowed.has(origin) && (origin === callerOrigin || caller.manifest.peer_policy?.allow_cross_origin_peers !== false);
    }
    if (!authorized(target.origin)) reject("PEER_NOT_AUTHORIZED");
    record("peer.resolved", { origin: target.origin, network: target.name });

    async function get(resource, url) {
      phase = resource;
      const invalid = resource === "manifest" ? "INVALID_PEER_MANIFEST" : "INVALID_PEER_NETWORK";
      let redirected = false;
      for (;;) {
        active();
        if (!authorized(url.origin)) reject(redirected ? "REDIRECT_NOT_AUTHORIZED" : "PEER_NOT_AUTHORIZED");
        budget?.check("artifact", "peer." + resource);
        if (requests >= Math.min(MAX_REQUESTS, maxRequests)) reject("PEER_REQUEST_LIMIT");
        const fields = { origin: url.origin, resource };
        record("consent.requested", fields);
        const review = Object.freeze({ ...fields, siteBase: target.siteBase.href, network: target.name,
          url: url.href, purpose: purposes[resource] });
        const approved = await confirmContact?.(review, signal);
        active();
        if (approved !== true) {
          record("consent.denied", fields);
          reject("PEER_CONSENT_DENIED");
        }
        record("consent.approved", fields);
        budget?.charge("artifact", "peer." + resource);
        requests++;
        record("contact.started", fields);
        const response = await fetchImpl(url.href, {
          method: "GET", mode: "cors", credentials: "omit", redirect: "manual",
          referrerPolicy: "no-referrer", cache: "no-store", headers: { Accept: "application/json" }, signal
        });
        active();
        if (response.type === "opaqueredirect" || response.redirected) {
          record("redirect.blocked", fields);
          reject("REDIRECT_NOT_AUTHORIZED");
        }
        if (REDIRECTS.has(response.status)) {
          if (++redirects > MAX_REDIRECTS) reject("PEER_REDIRECT_LIMIT");
          const location = response.headers.get("location");
          try { url = resolvePeerResource(location, url); } catch { reject("REDIRECT_NOT_AUTHORIZED"); }
          redirected = true;
          record("redirect.review", fields);
          continue;
        }
        if (!response.ok) {
          record("http.failed", { ...fields, status: response.status });
          reject("PEER_HTTP_ERROR");
        }
        const parsed = await readJson(response, invalid, signal);
        active();
        record(resource + ".received", fields);
        return parsed;
      }
    }

    const manifest = await get("manifest", new URL("agent-manifest.json", target.siteBase));
    try { validatePeerManifest(manifest, target.siteBase); } catch { reject("INVALID_PEER_MANIFEST"); }
    const entry = manifest.networks.find(item => item.name === target.name);
    if (!entry) reject("PEER_NETWORK_NOT_FOUND");
    record("network.selected", { network: target.name });
    const network = await get("definition", resolvePeerResource(entry.hocon, target.siteBase));
    onDefinition?.(network?.metadata?.execution_limits);
    const links = entry.links === undefined ? null : await get("links", resolvePeerResource(entry.links, target.siteBase));
    const actionCatalog = entry.discovered_actions === undefined ? null :
      await get("actions", resolvePeerResource(entry.discovered_actions, target.siteBase));
    phase = "validation";
    let validation;
    try {
      validation = validateNetwork(network, { manifest, manifestEntry: entry, links, actionCatalog, runtimeCapabilities: {} });
    } catch (error) {
      if (error.code === "NETWORK_IDENTITY_MISMATCH") reject("NETWORK_NAME_MISMATCH");
      if (["UNRESOLVED_REFERENCE", "EXTERNAL_REFERENCE_NOT_ALLOWED"].includes(error.code)) reject("UNRESOLVED_REFERENCE");
      if (error.code === "FRONT_AGENT_NOT_FOUND") reject("FRONT_AGENT_NOT_FOUND");
      reject("INVALID_PEER_NETWORK");
    }
    active();
    record("network.validated", { network: target.name });
    const result = deepFreezeJson({ status: "validated", origin: target.origin, siteBase: target.siteBase.href,
      selectedNetwork: target.name, definition: network, validation, links, actionCatalog, trace: [...trace] });
    VALIDATED_PEERS.add(result);
    return result;
  }
  try { return await Promise.race([load(), timeout]); }
  catch (error) {
    if (error instanceof BudgetError) { error.trace = Object.freeze([...trace]); throw error; }
    const code = externalSignal?.aborted ? "CANCELLED" : signal.aborted ? "PEER_TIMEOUT" : error instanceof PeerDiscoveryError ? error.code : "PEER_CORS_OR_NETWORK";
    record("peer.failed", { phase, code });
    throw new PeerDiscoveryError(code, phase, Object.freeze([...trace]));
  } finally { clearTimeout(timer); externalSignal?.removeEventListener("abort", cancel); controller.abort(); }
}
