import { MAX_RUN_REQUESTS } from "./llm-adapter.mjs";

const active = new Map();

export class BudgetError extends Error {
  constructor(code, operation, metric, consumed, limit) {
    super(code);
    this.code = code;
    this.blocked = Object.freeze({ operation, metric, consumed, limit, reason: code });
  }
}

// All checks and reservations are synchronous. A stricter active caller policy
// continues to apply if another copy of the same publication is loaded.
export function openExecutionBudget(caller, mode) {
  const started = Date.now();
  const policy = caller.network.metadata.execution_limits;
  let duration = Math.min(60_000, policy.timeout_ms);
  const key = new URL(caller.selectedNetwork, caller.manifestUrl).href;
  const peer = mode === "peer", mcp = mode === "mcp";
  const remoteCode = peer ? "PEER_REQUEST_LIMIT" : mcp ? "MCP_REMOTE_BUDGET_EXCEEDED" : "REMOTE_CALL_LIMIT_EXCEEDED";
  const llmCode = peer ? "PEER_LLM_LIMIT" : mcp ? "MCP_LLM_BUDGET_EXCEEDED" : "LLM_CALL_LIMIT_EXCEEDED";
  let remoteLimit = Math.min(policy.max_remote_calls, peer ? 14 : mcp ? 24 : MAX_RUN_REQUESTS);
  let llmLimit = Math.min(policy.max_llm_calls ?? MAX_RUN_REQUESTS, MAX_RUN_REQUESTS);
  const concurrency = Math.min(policy.max_concurrency ?? 1, peer || mcp ? 1 : 2);
  const holders = active.get(key) ?? new Set();
  const cap = Math.min(concurrency, ...Array.from(holders, lease => lease.limit));
  if (holders.size >= cap) throw new BudgetError(peer ? "PEER_CONCURRENCY_LIMIT" : mcp ? "MCP_CONCURRENCY_LIMIT" :
    "CONCURRENCY_LIMIT_EXCEEDED", "run.start", "concurrency", holders.size, cap);
  const lease = { limit: concurrency };
  holders.add(lease);
  active.set(key, holders);
  const used = { router: 0, artifact: 0, mcp: 0 };
  const total = () => used.router + used.artifact + used.mcp;
  function check(kind, operation) {
    const elapsed = Date.now() - started;
    if (elapsed >= duration) throw new BudgetError("TIMEOUT", operation, "elapsed_ms", elapsed, duration);
    if (kind === "router" && used.router >= llmLimit)
      throw new BudgetError(llmCode, operation, "llm_calls", used.router, llmLimit);
    if (total() >= remoteLimit) throw new BudgetError(remoteCode, operation, "remote_calls", total(), remoteLimit);
  }
  return Object.freeze({
    check,
    charge(kind, operation, reserveInvocation) {
      check(kind, operation);
      reserveInvocation?.();
      used[kind]++;
    },
    restrictPeer(limits) {
      duration = Math.min(duration, limits?.timeout_ms ?? duration);
      remoteLimit = Math.min(remoteLimit, limits?.max_remote_calls ?? remoteLimit);
      llmLimit = Math.min(llmLimit, limits?.max_llm_calls ?? llmLimit);
      if (total() > remoteLimit) throw new BudgetError(remoteCode, "peer.definition", "remote_calls", total(), remoteLimit);
    },
    get deadline() { return started + duration; },
    get available() { return Math.min(remoteLimit - total(), llmLimit - used.router); },
    snapshot() { return { llm_calls: used.router, artifact_gets: used.artifact, mcp_requests: used.mcp,
      elapsed_ms: Date.now() - started, timeout_ms: duration,
      remote_calls: total(), remote_limit: remoteLimit, llm_limit: llmLimit, concurrency_limit: concurrency }; },
    close() { if (holders.delete(lease) && !holders.size) active.delete(key); }
  });
}
