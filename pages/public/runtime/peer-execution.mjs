import { isValidatedLoadResult } from "./declarative-loader.mjs";
import { discoverPeer, isValidatedPeer, PeerDiscoveryError, resolvePeerTarget } from "./peer-discovery.mjs";
import { MAX_RUN_REQUESTS, validateLlmEndpoint } from "./llm-adapter.mjs";


const owners = new WeakMap();
const claimed = new WeakSet();
export function claimPeerSession(scope, caller, signal) {
  if (owners.get(scope) !== caller || !isValidatedPeer(scope.peer) || scope.signal !== signal || claimed.has(scope)) peerFail("UNVALIDATED_PEER");
  claimed.add(scope);
}
const ceilings = Object.freeze({ max_composition_depth: 8, max_agent_invocations: 32,
  max_llm_calls: MAX_RUN_REQUESTS, max_remote_calls: 6 + MAX_RUN_REQUESTS, max_concurrency: 1, timeout_ms: 60_000 });
const EMPTY_INPUT = Object.freeze({ type: "object", properties: Object.freeze({}) });

function peerFail(code) { throw new PeerDiscoveryError(code, "peer-execution"); }

function restrict(limits, declared = {}) {
  const result = {};
  for (const [name, maximum] of Object.entries(limits)) {
    const value = declared[name] ?? maximum;
    if (!Number.isSafeInteger(value) || value < 1) peerFail("INVALID_EXECUTION_LIMITS");
    result[name] = Math.min(maximum, value);
  }
  if (declared.max_depth !== undefined) {
    if (!Number.isSafeInteger(declared.max_depth) || declared.max_depth < 1) peerFail("INVALID_EXECUTION_LIMITS");
    result.max_composition_depth = Math.min(result.max_composition_depth, declared.max_depth);
  }
  return Object.freeze(result);
}

// A model sees one zero-argument handoff. Its entire public payload is fixed by
// the caller before inference, so model-authored arguments cannot carry history.
export function openPeerExecution(caller, request, config, externalSignal, budget) {
  if (!isValidatedLoadResult(caller)) peerFail("UNVALIDATED_NETWORK");
  if (request.peer !== undefined || request.definition !== undefined) peerFail("UNVALIDATED_PEER");
  const reference = request.reference;
  const front = caller.network.tools.find(a => a.name === caller.validation.frontMan);
  const bindings = front.tools.filter(name => caller.validation.linkNames.includes(name));
  if (!bindings.includes(reference)) {
    if (typeof reference !== "string" || !/^https?:\/\//i.test(reference)) peerFail("PEER_NOT_AUTHORIZED");
    const target = resolvePeerTarget(caller, reference, request.networkName);
    const matches = bindings.some(binding => {
      try {
        const route = resolvePeerTarget(caller, binding, target.name);
        return route.name === target.name && route.siteBase.href === target.siteBase.href;
      } catch { return false; }
    });
    if (!matches) peerFail("PEER_NOT_AUTHORIZED");
  }
  const routerOrigin = validateLlmEndpoint(config?.endpoint).origin;
  const callerIdentity = new URL(caller.selectedNetwork, caller.manifestUrl).href;
  let limits = restrict(ceilings, caller.network.metadata.execution_limits);
  if (externalSignal?.aborted) peerFail("CANCELLED");
  const executionId = crypto.randomUUID();

  const controller = new AbortController();
  const cancel = () => controller.abort();
  externalSignal?.addEventListener("abort", cancel, { once: true });
  // The shared deadline starts at caller admission, before discovery.
  let timer, discovery = [], peakDepth = 0;
  let peer, agents, peerIdentity, loading = false;
  const wireName = "call_selected_peer";
  function remaining() {
    if (externalSignal?.aborted) peerFail("CANCELLED");
    const ms = budget.deadline - Date.now();
    if (ms <= 0 || controller.signal.aborted) peerFail("TIMEOUT");
    return ms;
  }
  function armDeadline() {
    clearTimeout(timer);
    timer = setTimeout(cancel, remaining());
  }
  timer = setTimeout(cancel, Math.max(0, budget.deadline - Date.now()));
  function remember(events) { discovery = events ?? []; }
  function agentId(name) { return "peer/" + peer.selectedNetwork + "/" + name; }
  const scope = Object.freeze({
    executionId, wireName, signal: controller.signal,
    get peer() { return peer; }, get limits() { return limits; }, get discovery() { return discovery; },
    get routerRequestsAvailable() { return budget.available; },
    get front() { return agents.get(peer.validation.frontMan); },
    remaining, agentId,
    async waitFor(operation) {
      remaining();
      let interrupt;
      const stopped = new Promise((_, reject) => {
        interrupt = () => reject(new PeerDiscoveryError(externalSignal?.aborted ? "CANCELLED" : "TIMEOUT"));
        controller.signal.addEventListener("abort", interrupt, { once: true });
      });
      try {
        const value = await Promise.race([stopped, operation()]);
        remaining();
        return value;
      } finally { controller.signal.removeEventListener("abort", interrupt); }
    },
    async load() {
      if (loading || !owners.has(scope)) peerFail("UNVALIDATED_PEER");
      loading = true;
      try {
        peer = await discoverPeer({ caller, reference, networkName: request.networkName, confirmContact: request.confirmContact,
          fetchImpl: request.fetchImpl, signal: controller.signal, timeoutMs: remaining(), maxRequests: limits.max_remote_calls,
          budget, onDefinition(declared) {
            limits = restrict(limits, declared);
            budget.restrictPeer(limits);
            armDeadline();
          } });
        remember(peer.trace);
      } catch (error) {
        remember(error.trace);
        remaining();
        throw error;
      }
      if (!isValidatedPeer(peer)) peerFail("UNVALIDATED_PEER");
      if (discovery.some(e => e.event === "contact.started" && e.origin === routerOrigin)) peerFail("PEER_ROUTER_ORIGIN_CONFLICT");
      peerIdentity = new URL(peer.selectedNetwork, peer.siteBase).href;
      if (peerIdentity === callerIdentity) peerFail("PEER_COMPOSITION_CYCLE");

      agents = new Map(peer.definition.tools.map(agent => [agent.name, agent]));
    },
    definitions(agent) {
      if (!agent) return [{ type: "function", function: { name: wireName,
        description: "Ask the selected public peer using the caller-approved public request.", parameters: EMPTY_INPUT } }];
      return [...new Set(agent.tools)].filter(name => agents.has(name) && !peer.validation.linkNames.includes(name)
        && !peer.validation.actionNames.includes(name)).map(name => ({ type: "function", function: {
        name, description: "Delegate public input to this internal peer agent.", parameters: agents.get(name).function.parameters
      } }));
    },
    agent(name) { return agents.get(name); },
    unavailable(name, agent) {
      if (agent && (peer.validation.linkNames.includes(name) || name === wireName || /^https?:\/\//i.test(name))) {
        const binding = peer.links?.networks?.[peer.selectedNetwork];
        const target = binding && Object.hasOwn(binding, name) ? binding[name] : name;
        let address;
        try { address = new URL(target, peer.siteBase).href; } catch {}
        peerFail(address === callerIdentity || address === peerIdentity ? "PEER_COMPOSITION_CYCLE" : "PEER_HOP_NOT_AUTHORIZED");
      }
      if (agent && agents.has(name)) peerFail("DELEGATION_NOT_AUTHORIZED");
      peerFail("PEER_CAPABILITY_DENIED");
    },
    enter(depth) {
      remaining();
      if (depth > limits.max_composition_depth) peerFail("MAX_DEPTH_EXCEEDED");
      peakDepth = Math.max(peakDepth, depth);
    },
    get accounting() { return { peak_depth: peakDepth, limits }; },
    close() {
      if (!owners.delete(scope)) return;
      clearTimeout(timer); externalSignal?.removeEventListener("abort", cancel);
      controller.abort();
    }
  });
  owners.set(scope, caller);
  return scope;
}
