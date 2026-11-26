import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadAndValidateLocalNetwork } from "../runtime/declarative-loader.mjs";
import { createLlmAdapter } from "../runtime/llm-adapter.mjs";
import { runAgentLoop } from "../runtime/agent-loop.mjs";
import { current, legacy, name, storeData, tools, inertText } from "./mcp-fixture.mjs";
import { frame, end, splitCall, streamResponse } from "./stream-fixture.mjs";

const front = "FrontDesk_Coordinator";
const config = { provider: "mock", endpoint: "https://router.invalid/v1/chat/completions", model: "test", apiKey: "T12_PRIVATE_KEY" };
const endpoint = "http://127.0.0.1:8788/mcp";
const never = () => new Promise(() => {});
async function fixture(options = {}) {
  const http = [], router = [], reviews = [];
  const validatedNetwork = await loadAndValidateLocalNetwork({
    baseUrl: "https://caller.invalid/index.html",
    async fetchImpl(url) {
      const path = new URL(url).pathname;
      const doc = JSON.parse(await readFile(new URL(".." + path, import.meta.url)));
      if (path === "/agent-manifest.json") {
        doc.networks[0].mcp_endpoints[0].protocolVersion = options.version ?? current;
        options.policy?.(doc.networks[0].mcp_endpoints[0]);
      }
      if (path.endsWith(".network.json")) {
        Object.assign(doc.metadata.execution_limits, { max_remote_calls: 8, ...options.limits });
        options.network?.(doc);
      }
      return { url, ok: true, text: async () => JSON.stringify(doc) };
    }
  });
  const adapter = createLlmAdapter({ async fetchImpl(url, init) {
    assert.equal(url, config.endpoint);
    assert.equal(init.headers.Authorization ?? init.headers.authorization, "Bearer " + config.apiKey);
    const body = JSON.parse(init.body);
    router.push(body);
    const last = body.messages.at(-1);
    if (body.stream) return streamResponse((last.role === "tool"
      ? frame({ content: JSON.parse(last.content).structuredContent.store }, "stop") : splitCall(name).join("")) + end);
    const message = last.role === "tool" && !options.afterTool ? { role: "assistant", content: JSON.parse(last.content).structuredContent.store } :
      { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: {
        name: (last.role === "tool" ? options.afterTool : options.tool) ?? name, arguments: JSON.stringify(options.args ?? {})
      } }] };
    return Response.json({ choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }] });
  } });
  const authorization = adapter.authorizeDestination({ endpoint: config.endpoint, userApproved: true, maxRequests: 8,
    allowCredentials: true, allowSensitiveContent: true });
  async function fetchMcp(url, init) {
    assert.equal(url, endpoint);
    assert.equal(init.credentials, "omit"); assert.equal(init.redirect, "manual");
    assert.equal(init.mode, "cors"); assert.equal(init.referrerPolicy, "no-referrer");
    assert.doesNotMatch(JSON.stringify(init), /T12_PRIVATE|sly_data|authorization|cookie/i);
    const msg = init.body ? JSON.parse(init.body) : { method: "DELETE" };
    http.push(msg);
    const replace = options.respond?.(msg, init);
    if (replace !== undefined) return replace;
    const headers = {};
    let result;
    switch (msg.method) {
      case "initialize":
        headers["Mcp-Session-Id"] = "fixture-id";
        result = { protocolVersion: legacy, capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" } }; break;
      case "notifications/initialized":
        assert.equal(msg.id, undefined); assert.equal(init.headers["Mcp-Session-Id"], "fixture-id"); return new Response(null, { status: 202 });
      case "DELETE": assert.equal(init.headers["Mcp-Session-Id"], "fixture-id"); return new Response(null, { status: 204 });
      case "server/discover": result = { supportedVersions: [current], capabilities: { tools: {} } }; break;
      case "tools/list": result = options.list?.(msg.params) ?? { tools }; break;
      case "tools/call": result = { content: [{ type: "text", text: inertText }], structuredContent: storeData }; break;
      default: assert.fail("Unexpected RPC");
    }
    return Response.json({ jsonrpc: "2.0", id: msg.id, result: { ...(options.version !== legacy ? { resultType: "complete" } : {}), ...result } }, { headers });
  }
  return { http, router, reviews, run: (extra = {}) => runAgentLoop({ validatedNetwork, config, adapter, authorization,
    mcpRequest: { endpoint: options.endpoint ?? endpoint, agentName: options.agentName, fetchImpl: fetchMcp, confirmContact(review) {
      reviews.push(review); return options.approve ? options.approve(review) : true;
    } }, ...extra }) };
}
async function failure(promise, code) {
  await assert.rejects(promise, e => {
    assert.equal(e.code, code); assert.equal(e.trace.at(-1).code, code);
    assert.doesNotMatch(JSON.stringify(e.trace), /T12_PRIVATE|sly_data|fixture-id/);
    return true;
  });
}

for (const version of [current, legacy]) test("MCP wire, discovery, grant, tool message and final answer " + version, async () => {
  const f = await fixture({ version });
  const result = await f.run();
  const methods = version === current ? ["server/discover", "tools/list", "tools/call"] :
    ["initialize", "notifications/initialized", "tools/list", "tools/call", "DELETE"];
  assert.deepEqual(f.http.map(r => r.method), methods);
  assert.deepEqual(f.reviews.map(r => r.operation), methods);
  assert.ok(f.reviews.every(r => r.url === endpoint && r.purpose.includes(r.origin)));
  assert.deepEqual(f.router[0].tools.map(t => t.function.name), [name]);
  assert.deepEqual(f.router[0].tools[0].function.parameters, tools[0].inputSchema);
  const returned = f.router[1].messages.at(-1);
  assert.equal(returned.role, "tool"); assert.equal(returned.tool_call_id, "call_1");
  assert.deepEqual(JSON.parse(returned.content), result.mcpResult);
  assert.equal(result.mcpResult.kind, "mcp_unverified"); assert.equal(result.mcpResult.content[0].text, inertText);
  assert.equal(result.content, storeData.store); assert.equal(result.budget.remote_calls, methods.length + 2);
  assert.deepEqual(result.receipts, []);
  for (const type of ["mcp.consent.requested", "mcp.consent.approved", "mcp.session.initialized", "mcp.tools.discovered", "mcp.tool.requested", "mcp.tool.completed"])
    assert.ok(result.trace.some(e => e.type === type), type);
  assert.doesNotMatch(JSON.stringify(result.trace), /T12_PRIVATE|fixture-id|<img/);
});

test("streamed MCP returns an unverified tool message and keeps the BYOK at the router", async () => {
  const f = await fixture({ limits: { max_remote_calls: 5 } });
  const result = await f.run({ stream: true });
  assert.equal(result.content, storeData.store);
  assert.equal(result.budget.remote_calls, 5);
  assert.deepEqual(f.http.map(m => m.method), ["server/discover", "tools/list", "tools/call"]);
  assert.equal(JSON.parse(f.router[1].messages.at(-1).content).kind, "mcp_unverified");
  assert.doesNotMatch(JSON.stringify(result.trace), /T12_PRIVATE|<img|VoltEdge Demo/);
});

const cases = [
  ["initial refusal", { approve: () => false }, "MCP_CONSENT_DENIED", 0],
  ["call refusal", { approve: r => r.operation !== "tools/call" }, "MCP_CONSENT_DENIED", 2],
  ["endpoint not granted", { endpoint: "https://elsewhere.invalid/mcp" }, "MCP_ENDPOINT_NOT_AUTHORIZED", 0],
  ["declaration missing", { network: n => n.tools[0].tools.pop() }, "MCP_ENDPOINT_NOT_AUTHORIZED", 0],
  ["policy belongs to other agent", { policy: p => { p.agents.Other = p.agents[front]; delete p.agents[front]; } }, "MCP_TOOL_NOT_AUTHORIZED", 2],
  ["only annotation", { policy: p => { delete p.agents; } }, "MCP_TOOL_NOT_AUTHORIZED", 2],
  ["discovered tool missing", { list: () => ({ tools: [] }) }, "MCP_TOOL_NOT_FOUND", 2],
  ["model requested absent tool", { tool: "absent" }, "MCP_TOOL_NOT_FOUND", 2],
  ["discovery grants no permission", { tool: "readStaffNotes" }, "MCP_TOOL_NOT_AUTHORIZED", 2],
  ["write hint", { tool: "updateStore" }, "MCP_WRITE_BLOCKED", 2],
  ["approved name changed to write", { list: () => ({ tools: [{ ...tools[0], annotations: { destructiveHint: true } }] }) }, "MCP_WRITE_BLOCKED", 2],
  ["VoltEdge checkout", { tool: "exec_submit_purchase_checkout" }, "MCP_WRITE_BLOCKED", 2],
  ["invalid arguments", { args: { count: 3 } }, "INVALID_ARGUMENTS", 2],
  ["credential argument", { args: { token: config.apiKey } }, "CREDENTIAL_IN_CONTEXT", 2],
  ["credential in pagination cursor", { list: () => ({ tools: [], nextCursor: config.apiKey }) }, "CREDENTIAL_IN_CONTEXT", 2],
  ["sly data", { args: { sly_data: "T12_PRIVATE_FORM" } }, "INVALID_ARGUMENTS", 2],
  ["invalid schema", { list: () => ({ tools: [{ ...tools[0], inputSchema: { type: "array" } }] }) }, "MCP_INVALID_SCHEMA", 2],
  ["unvalidated output schema", { list: () => ({ tools: [{ ...tools[0], outputSchema: { type: "object" } }] }) }, "MCP_INVALID_SCHEMA", 2],
  ["version mismatch", { respond: m => Response.json({ jsonrpc: "2.0", id: m.id, result: { resultType: "complete", supportedVersions: [legacy] } }) }, "MCP_VERSION_MISMATCH", 1],
  ["RPC error", { respond: m => Response.json({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Unsupported" } }) }, "MCP_PROTOCOL_ERROR", 1],
  ["wrong JSON-RPC id", { respond: () => Response.json({ jsonrpc: "2.0", id: 999, result: {} }) }, "MCP_INVALID_RESPONSE", 1],
  ["non-JSON", { respond: () => new Response("<html>") }, "MCP_INVALID_RESPONSE", 1],
  ["server-initiated action", { respond: () => Response.json({ jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "exec_submit_purchase_checkout", arguments: {} } }) }, "MCP_INVALID_RESPONSE", 1],
  ["modern input request", { respond: m => Response.json({ jsonrpc: "2.0", id: m.id, result: { resultType: "input_required" } }) }, "MCP_PROTOCOL_ERROR", 1],
  ["HTTP failure", { respond: () => new Response(null, { status: 502 }) }, "MCP_HTTP_ERROR", 1],
  ["authentication required", { respond: () => new Response(null, { status: 401 }) }, "MCP_AUTH_UNSUPPORTED", 1],
  ["CORS or network", { respond: () => Promise.reject(new TypeError("Failed to fetch")) }, "MCP_CORS_OR_NETWORK", 1],
  ["redirect", { respond: () => Response.redirect("https://other.invalid/") }, "MCP_REDIRECT_DENIED", 1],
  ["total deadline", { limits: { timeout_ms: 80 }, respond: never }, "TIMEOUT", 1],
  ["remote budget includes router", { limits: { max_remote_calls: 3 } }, "MCP_REMOTE_BUDGET_EXCEEDED", 2],
  ["invocation budget includes router", { limits: { max_agent_invocations: 2 } }, "BUDGET_EXCEEDED", 2],
  ["duplicate pagination cursor", { list: () => ({ tools: [], nextCursor: "page" }) }, "MCP_PROTOCOL_ERROR", 3]
];
for (const [label, options, code, count] of cases) test("MCP blocks " + label, async () => {
  const f = await fixture(options);
  await failure(f.run(), code);
  assert.equal(f.http.length, count); assert.equal(f.http.some(m => m.method === "tools/call"), false);
});

test("MCP pagination retains the same endpoint, deadline and budget", async () => {
  const f = await fixture({ list: p => p.cursor ? { tools } : { tools: [], nextCursor: "p2" } });
  assert.equal((await f.run()).budget.remote_calls, 6);
  assert.equal(f.http[2].params.cursor, "p2");
});

test("MCP delegated local agent uses its own declaration, policy and the same execution budget", async () => {
  const agentName = "State_Form_Specialist";
  const f = await fixture({ agentName, network(n) { n.tools[1].tools.push(n.tools[0].tools.pop()); },
    policy(p) { p.agents = { [agentName]: { [name]: "read_only" } }; } });
  const result = await f.run();
  assert.equal(result.content, storeData.store);
  assert.equal(result.budget.invocations, 6);
  assert.equal(result.trace.find(e => e.type === "mcp.tool.completed").agent, agentName);
});

test("MCP concurrent execution and external cancellation while reviewing", async () => {
  const ctrl = new AbortController();
  let reviewing;
  const entered = new Promise(r => { reviewing = r; });
  const f = await fixture({ approve() { reviewing(); return never(); } });
  const first = f.run({ signal: ctrl.signal });
  await entered;
  await failure(f.run(), "MCP_CONCURRENCY_LIMIT");
  ctrl.abort(); await failure(first, "CANCELLED");
  assert.equal(f.http.length, 0);
});

test("MCP parses a request-scoped SSE across CRLF, UTF-8 and multiline boundaries", async () => {
  const f = await fixture({ respond(m) {
    if (m.method !== "tools/call") return;
    const head = 'event: message\r\ndata: {"jsonrpc":"2.0","id":' + m.id + ',\r\n';
    const result = { resultType: "complete", content: [{ type: "text", text: "€" }], structuredContent: storeData };
    const wire = ': heartbeat\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n'
      + head + 'data: "result":' + JSON.stringify(result) + '}\r\n\r\n';
    return new Response(new ReadableStream({ start(controller) {
      for (const b of new TextEncoder().encode(wire)) controller.enqueue(Uint8Array.of(b));
      controller.close();
    } }), { headers: { "Content-Type": "text/event-stream" } });
  } });
  assert.equal((await f.run()).mcpResult.content[0].text, "€");
});

test("MCP aborts an in-flight call without retrying or sending a final router request", async () => {
  const ctrl = new AbortController();
  let received;
  const entered = new Promise(r => { received = r; });
  const f = await fixture({ respond(m) { if (m.method === "tools/call") { received(); return never(); } } });
  const run = f.run({ signal: ctrl.signal });
  await entered; ctrl.abort(); await failure(run, "CANCELLED");
  assert.equal(f.http.length, 3); assert.equal(f.router.length, 1);
});

test("MCP content inducing a subsequent checkout cannot obtain a local handler or receipt", async () => {
  const f = await fixture({ afterTool: "exec_submit_purchase_checkout" });
  await failure(f.run(), "MCP_WRITE_BLOCKED");
  assert.equal(f.http.filter(m => m.method === "tools/call").length, 1);
  assert.equal(JSON.parse(f.router[1].messages.at(-1).content).content[0].text, inertText);
});

test("MCP rejects a caller router on the MCP origin before any request", async () => {
  const f = await fixture();
  await failure(f.run({ config: { ...config, endpoint: new URL("/v1/chat/completions", endpoint).href } }), "MCP_ROUTER_ORIGIN_CONFLICT");
  assert.equal(f.http.length + f.router.length, 0);
});

for (const stream of [false, true]) test("legacy MCP cleanup shares the HTTP limit with the router in mode " + stream, async () => {
  const f = await fixture({ version: legacy, limits: { max_remote_calls: 6 } });
  await assert.rejects(f.run({ stream }), e => {
    assert.equal(e.code, "MCP_REMOTE_BUDGET_EXCEEDED"); assert.equal(e.blocked.operation, "DELETE");
    assert.equal(e.budget.mcp_requests, 4); assert.equal(e.budget.llm_calls, 2); return true;
  });
  assert.deepEqual(f.http.map(row => row.method), ["initialize", "notifications/initialized", "tools/list", "tools/call"]);
  assert.equal(f.router.length, 2);
});
