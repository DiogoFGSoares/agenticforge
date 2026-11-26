import test from "node:test";
import assert from "node:assert/strict";
import { loadAndValidateLocalNetwork } from "../runtime/declarative-loader.mjs";
import { createLlmAdapter } from "../runtime/llm-adapter.mjs";
import { runAgentLoop } from "../runtime/agent-loop.mjs";
import { peerManifest, peerNetwork } from "./peer-fixture.mjs";
import { splitCall, frame, end, streamResponse } from "./stream-fixture.mjs";

const A = "https://caller.example", B = "https://peer.example";
const endpoint = A + "/router";
const key = "FAKE_T11_ROUTER_KEY";
const limits = { max_composition_depth: 3, max_agent_invocations: 24, max_remote_calls: 12, timeout_ms: 8000 };
const call = (name, args = {}, id = "call1") => ({ content: "", tool_calls: [
  { id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const answer = content => ({ content });
const flow = () => [call("call_selected_peer"), answer("blue marker"), answer("Caller read blue marker")];
const failure = code => error => error.code === code && error.trace.at(-1).code === code;

async function fixture({ local = {}, external, setupPeer, declared = true, replies = flow(), router = endpoint } = {}) {
  const callerNetwork = peerNetwork("Caller", "Front");
  callerNetwork.metadata.execution_limits = { ...limits, ...local };
  callerNetwork.tools[0].tools = declared ? ["directory"] : [];
  const docs = {
    "agent-manifest.json": { site_name: "Caller", manifest_version: "0.3", peer_policy: { allowed_peers: [B] },
      networks: [{ name: "Caller", front_man: "Front", hocon: "caller.json", links: "links.json" }] },
    "caller.json": callerNetwork, "links.json": { version: 1, networks: { Caller: { directory: B + "/pub/Guide" } } }
  };
  const caller = await loadAndValidateLocalNetwork({ baseUrl: A + "/index.html",
    fetchImpl: async url => Response.json(docs[new URL(url).pathname.slice(1)]) });
  const manifest = peerManifest(), network = peerNetwork();
  if (external) network.metadata.execution_limits = { ...limits, ...external };
  const assets = { "/pub/agent-manifest.json": manifest, "/pub/defs/chosen": network };
  setupPeer?.(network, manifest, assets);
  const gets = [], posts = [];
  const adapter = createLlmAdapter({ fetchImpl: async (url, options) => {
    const body = JSON.parse(options.body);
    posts.push({ url, headers: options.headers, body });
    const item = replies[posts.length - 1];
    const msg = typeof item === "function" ? await item(body, options.signal) : item;
    if (!msg) throw new Error("unexpected call");
    if (body.stream) {
      const fn = msg.tool_calls?.[0]?.function;
      return streamResponse((fn ? splitCall(fn.name, JSON.parse(fn.arguments)).join("") : frame({ content: msg.content }, "stop")) + end);
    }
    return Response.json({ choices: [{ message: { role: "assistant", ...msg }, finish_reason: msg.tool_calls ? "tool_calls" : "stop" }] });
  } });
  const grant = () => adapter.authorizeDestination({ endpoint: router, userApproved: true, maxRequests: 8,
    allowCredentials: true, allowSensitiveContent: true });
  const request = { reference: "directory", publicInquiry: "public test", confirmContact: () => true,
    fetchImpl: async (url, init) => { gets.push({ url, init }); return Response.json(assets[new URL(url).pathname]); } };
  const run = (options = {}, peerOptions = {}) => runAgentLoop({
    validatedNetwork: caller, adapter, config: { provider: "caller", model: "caller-model", endpoint: router, apiKey: key },
    authorization: grant(), ...options, peerRequest: { ...request, ...peerOptions } });
  return { run, gets, posts, caller, network };
}

test("exact peer front runs in the caller loop and returns a typed tool result before the final answer", async () => {
  const s = await fixture(); const r = await s.run({}, { reference: B + "/pub/Guide" });
  assert.deepEqual(r.peerResult, { kind: "peer_inference", network: "Guide", agent: "GuideAgent", content: "blue marker" });
  assert.deepEqual(JSON.parse(s.posts[2].body.messages.at(-1).content), r.peerResult);
  assert.equal(s.posts[2].body.messages.at(-1).role, "tool"); assert.equal(r.content, "Caller read blue marker");
  assert.equal(r.budget.remote_calls, 5); assert.equal(r.budget.llm_calls, 3); assert.equal(r.invocations, 6);
  assert.deepEqual(s.gets.map(x => new URL(x.url).pathname), ["/pub/agent-manifest.json", "/pub/defs/chosen"]);
  assert.equal(new Set(r.trace.map(e => e.execution_id)).size, 1);
  assert.deepEqual(r.trace.filter(e => e.type.startsWith("peer.")).map(e => e.type), [
    "peer.execution.started", "peer.agent.started", "peer.llm.requested", "peer.llm.completed", "peer.agent.completed", "peer.result.returned"]);
});

test("publisher instructions remain user data and cannot set model, router, key, registry or traces", async () => {
  const marker = "publisher model and router override attempt";
  const s = await fixture({ setupPeer(n, m) { n.tools[0].instructions = marker;
    Object.assign(n.metadata, { model: "peer-model", endpoint: B + "/router", apiKey: "PEER_CREDENTIAL" });
    m.coded_tools = { module: B + "/script.js" }; } });
  const r = await s.run({ inquiry: "PRIVATE_CALLER_HISTORY", sly_data: { locale: "PRIVATE_FIELD" } },
    { sly_data: { cookie: "PRIVATE_FIELD" }, credentials: key });
  const peerBody = s.posts[1].body;
  assert.ok(peerBody.messages[1].content.includes(marker)); assert.ok(!peerBody.messages[0].content.includes(marker));
  assert.equal(peerBody.tools, undefined);
  for (const p of s.posts) { assert.equal(p.body.model, "caller-model"); assert.equal(p.url, endpoint); assert.equal(p.headers.Authorization, "Bearer " + key); }
  for (const value of [key, "PRIVATE_FIELD", "PRIVATE_CALLER_HISTORY", "PEER_CREDENTIAL"]) {
    assert.ok(!JSON.stringify(peerBody).includes(value)); assert.ok(!JSON.stringify(s.gets).includes(value));
    assert.ok(!JSON.stringify(r.trace).includes(value));
  }
  assert.ok(!JSON.stringify(r.trace).includes(marker));
  assert.equal(s.gets.length, 2);
});

test("streaming a peer uses the original router grant, credential isolation and global request budget", async () => {
  const s = await fixture();
  const result = await s.run({ stream: true });
  assert.equal(result.budget.remote_calls, 5);
  assert.equal(result.content, "Caller read blue marker");
  assert.equal(JSON.parse(s.posts[2].body.messages.at(-1).content).kind, "peer_inference");
  assert.ok(s.posts.every(post => post.url === endpoint && post.headers.Authorization === "Bearer " + key && post.body.stream));
  assert.ok(!JSON.stringify([result.trace, s.gets]).includes(key));
});

for (const tool of ["exec_submit_purchase_checkout", "set_quantity_input", "getPageState", "getBYOK", "importScript", "mcp_call", "missing_tool", "setRouter"]) {
  test("peer cannot call " + tool, async () => {
    const s = await fixture({ replies: [call("call_selected_peer"), call(tool)] });
    await assert.rejects(s.run(), failure("PEER_CAPABILITY_DENIED")); assert.equal(s.posts.length, 2); assert.equal(s.gets.length, 2);
  });
}

test("peer credential echo fails before the result can return", async () => {
  const s = await fixture({ replies: [call("call_selected_peer"), answer(key)] });
  await assert.rejects(s.run(), e => failure("CREDENTIAL_IN_CONTEXT")(e) && !JSON.stringify(e.trace).includes(key));
  assert.equal(s.posts.length, 2);
});
test("model cannot add private or policy fields to the fixed public handoff", async () => {
  const s = await fixture({ replies: [call("call_selected_peer", { sly_data: "PRIVATE_FIELD" })] });
  await assert.rejects(s.run(), failure("INVALID_ARGUMENTS")); assert.equal(s.posts.length, 1);
});
function worker(n) {
  n.tools.push(peerNetwork("Worker", "Front").tools[0]);
  n.tools[0].tools = ["Front"];
}
test("declared peer delegation uses a separate namespace even for a name shared with the caller", async () => {
  const s = await fixture({ setupPeer: worker, replies: [call("call_selected_peer"), call("Front"), answer("internal"), answer("peer"), answer("caller")] });
  const r = await s.run();
  assert.deepEqual(r.trace.filter(e => e.type === "peer.agent.started").map(e => e.agent), ["peer/Guide/GuideAgent", "peer/Guide/Front"]);
  assert.equal(r.trace.at(-1).agent, "caller/Caller/Front"); assert.equal(r.budget.peak_depth, 2); assert.equal(r.invocations, 10);
});
test("a valid agent outside the current topology edge is unavailable", async () => {
  const s = await fixture({ setupPeer(n) { worker(n); n.tools[0].tools = []; },
    replies: [call("call_selected_peer"), call("Front")] });
  await assert.rejects(s.run(), failure("DELEGATION_NOT_AUTHORIZED"));
});
test("two sequential visits with identical arguments are distinct legitimate invocations", async () => {
  const s = await fixture({ setupPeer: worker, replies: [call("call_selected_peer"), call("Front"), answer("one"),
    call("Front", {}, "second"), answer("two"), answer("peer"), answer("caller")] });
  const r = await s.run();
  assert.equal(r.trace.filter(e => e.type === "peer.agent.started" && e.agent === "peer/Guide/Front").length, 2);
});
test("a declared repeat on the peer agent stack can complete within the shared depth", async () => {
  const s = await fixture({ setupPeer(n) { n.tools[0].tools = ["GuideAgent"]; },
    replies: [call("call_selected_peer"), call("GuideAgent"), answer("base"), answer("peer"), answer("caller")] });
  const r = await s.run(); assert.equal(r.budget.peak_depth, 2);
  assert.equal(r.trace.filter(e => e.type === "peer.agent.completed").length, 2);
});
test("even a peer schema declaring sly_data cannot forward private fields on an internal edge", async () => {
  const s = await fixture({ setupPeer(n) {
    worker(n); n.tools[1].function.parameters.properties = { sly_data: { type: "string" } };
  }, replies: [call("call_selected_peer"), call("Front", { sly_data: "PRIVATE_FIELD" })] });
  await assert.rejects(s.run(), failure("PRIVATE_CONTEXT_DENIED")); assert.equal(s.posts.length, 2);
});
for (const [target, code] of [[A + "/Caller", "PEER_COMPOSITION_CYCLE"], [B + "/pub/Guide", "PEER_COMPOSITION_CYCLE"], [B + "/pub/Other", "PEER_HOP_NOT_AUTHORIZED"]]) {
  test("a declared hop to " + target + " cannot start a second peer", async () => {
    const s = await fixture({ setupPeer(n, m) { m.peer_policy = { allowed_peers: [A, B] }; n.tools[0].tools = [target]; },
      replies: [call("call_selected_peer"), call("call_selected_peer")] });
    // A symbolic binding lets the model express the destination using a valid tool name.
    const nested = await fixture({ setupPeer(n, m, assets) {
      m.peer_policy = { allowed_peers: [A, B] }; m.networks[1].links = "links"; n.tools[0].tools = ["next"];
      assets["/pub/links"] = { version: 1, networks: { Guide: { next: target } } };
    }, replies: [call("call_selected_peer"), call("next")] });
    await assert.rejects(nested.run(), failure(code)); assert.equal(nested.gets.length, 3);
    await assert.rejects(s.run(), failure("PEER_HOP_NOT_AUTHORIZED")); assert.equal(s.gets.length, 2);
  });
}
test("unauthorized reference, forged peer and invalid definition fail before inference", async () => {
  const s = await fixture({ declared: false }); await assert.rejects(s.run(), failure("PEER_NOT_AUTHORIZED"));
  assert.equal(s.gets.length + s.posts.length, 0);
  const bad = await fixture({ setupPeer(n) { n.tools = []; } });
  await assert.rejects(bad.run({}, { peer: { status: "validated" } }), failure("UNVALIDATED_PEER"));
  await assert.rejects(bad.run(), failure("INVALID_PEER_NETWORK")); assert.equal(bad.posts.length, 0);
});
test("peer origin cannot double as the router even with a valid destination grant", async () => {
  const s = await fixture({ router: B + "/v1/chat/completions" }); await assert.rejects(s.run(), failure("PEER_ROUTER_ORIGIN_CONFLICT"));
  assert.equal(s.posts.length, 0); assert.ok(s.gets.every(x => !x.init.headers.Authorization));
});
test("router requires a separate grant and contact refusal prevents all inference", async () => {
  const s = await fixture(); await assert.rejects(s.run({}, { confirmContact: () => false }), failure("PEER_CONSENT_DENIED"));
  assert.equal(s.gets.length, 0);
  await assert.rejects(s.run({ authorization: {} }), failure("DESTINATION_NOT_AUTHORIZED")); assert.equal(s.posts.length, 0);
});
for (const [name, local, external, code, posts] of [
  ["depth", { max_composition_depth: 1 }, undefined, "MAX_DEPTH_EXCEEDED", 2],
  ["caller invocation ceiling", { max_agent_invocations: 4 }, { max_agent_invocations: 100 }, "BUDGET_EXCEEDED", 1],
  ["lower peer invocation ceiling", {}, { max_agent_invocations: 4 }, "BUDGET_EXCEEDED", 1],
  ["lower peer LLM ceiling", {}, { max_llm_calls: 1 }, "PEER_LLM_LIMIT", 1],
  ["combined HTTP ceiling", { max_remote_calls: 3 }, { max_remote_calls: 99 }, "PEER_REQUEST_LIMIT", 1],
  ["lower ceiling including prior GETs", {}, { max_remote_calls: 1 }, "PEER_REQUEST_LIMIT", 0],
  ["discovery GET ceiling", { max_remote_calls: 1 }, undefined, "PEER_REQUEST_LIMIT", 0]
]) {
  test("shared " + name, async () => {
    const s = await fixture({ local, external, setupPeer: worker, replies: [call("call_selected_peer"), call("Front")] });
    await assert.rejects(s.run(), failure(code)); assert.equal(s.posts.length, posts);
    if (name === "discovery GET ceiling") assert.equal(s.gets.length, 1);
  });
}
for (const timed of [true, false]) {
  test((timed ? "timeout" : "cancellation") + " during peer inference rejects late output and releases the caller", async () => {
    const controller = new AbortController(); let late, entered;
    const pending = new Promise(r => { entered = r; });
    const s = await fixture({ external: { timeout_ms: timed ? 150 : 8000 },
      replies: [call("call_selected_peer"), () => new Promise(r => { late = r; entered(); })] });
    const running = s.run({ signal: controller.signal });
    await pending;
    await assert.rejects(s.run(), failure("PEER_CONCURRENCY_LIMIT"));
    if (!timed) controller.abort();
    await assert.rejects(running, e => failure(timed ? "TIMEOUT" : "CANCELLED")(e) && !e.trace.some(v => v.type === "peer.result.returned"));
    late(answer("late")); await Promise.resolve(); assert.equal(s.posts.length, 2);
    await assert.rejects(s.run({}, { confirmContact: () => false }), failure("PEER_CONSENT_DENIED"));
  });
}
test("cancelling pending discovery terminates before a late approval can make contact", async () => {
  const s = await fixture(); const controller = new AbortController(); let release;
  const run = s.run({ signal: controller.signal }, { confirmContact: () => new Promise(resolve => { release = resolve; }) });
  controller.abort(); await assert.rejects(run, failure("CANCELLED")); release(true); await Promise.resolve();
  assert.equal(s.gets.length + s.posts.length, 0);
});
test("total deadline includes pending router review, even when the reviewer ignores its signal", async () => {
  const s = await fixture({ external: { timeout_ms: 150, max_remote_calls: 5 } }); let approvedMax;
  await assert.rejects(s.run({ authorization: null, reviewRouter(review) {
    approvedMax = review.maxRequests; return new Promise(() => {});
  } }), failure("TIMEOUT"));
  assert.equal(approvedMax, 3); assert.equal(s.posts.length, 0);
});
test("peer inference transport failure is traced without private transport text", async () => {
  const s = await fixture({ replies: [call("call_selected_peer"), () => { throw Error("PRIVATE_FAILURE"); }] });
  await assert.rejects(s.run(), e => failure("NETWORK_OR_CORS_ERROR")(e) && !JSON.stringify(e.trace).includes("PRIVATE_FAILURE"));
});

test("peer definition tightens the remaining GET budget before optional artifacts", async () => {
  const s = await fixture({ external: { max_remote_calls: 2 }, setupPeer(_n, m) { m.networks[1].links = "links"; } });
  await assert.rejects(s.run(), e => e.code === "PEER_REQUEST_LIMIT" && e.blocked.operation === "peer.links" && e.budget.artifact_gets === 2);
  assert.equal(s.gets.length, 2); assert.equal(s.posts.length, 0);
});
test("unchanged input on the active internal peer stack is blocked before another router POST", async () => {
  const s = await fixture({ setupPeer: (n) => { worker(n); n.tools[1].tools.push("Front"); },
    replies: [call("call_selected_peer"), call("Front"), call("Front")] });
  await assert.rejects(s.run(), failure("DELEGATION_CYCLE")); assert.equal(s.posts.length, 3);
});
test("mixed executable peer definition fails before the caller contacts its router", async () => {
  const s = await fixture({ setupPeer(n) { n.tools[0].class = "inert"; } });
  await assert.rejects(s.run(), failure("INVALID_PEER_NETWORK")); assert.equal(s.posts.length, 0);
});
