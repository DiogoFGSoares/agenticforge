import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { validateManifest, loadAndValidateLocalNetwork } from "../runtime/declarative-loader.mjs";
import { discoverPeer } from "../runtime/peer-discovery.mjs";
import { openPeerExecution } from "../runtime/peer-execution.mjs";
import { openExecutionBudget } from "../runtime/execution-budget.mjs";
import { createLlmAdapter } from "../runtime/llm-adapter.mjs";
import { runAgentLoop } from "../runtime/agent-loop.mjs";

// Read only the JSON artifacts in our STORE-format exemplar. Chrome independently
// downloads and extracts a fresh export with the platform archive utility.
const bytes = await readFile(new URL("../exports/voltedge_hardware_store.zip", import.meta.url));
const artifacts = new Map();
for (let at = 0; bytes.readUInt32LE(at) === 0x04034b50;) {
  assert.equal(bytes.readUInt16LE(at + 8), 0);
  const nameEnd = at + 30 + bytes.readUInt16LE(at + 26);
  const name = bytes.toString("utf8", at + 30, nameEnd);
  const start = nameEnd + bytes.readUInt16LE(at + 28);
  at = start + bytes.readUInt32LE(at + 18);
  if (name.endsWith(".json")) artifacts.set(name, JSON.parse(bytes.toString("utf8", start, at)));
}
const local = "voltedge_hardware_store", guide = "voltedge_public_guide", front = "VoltEdge_Public_Guide";
const site = "https://store.example/shop/", callerBase = "https://caller.example/", endpoint = "https://router.example/chat";
const marker = "TEST_PRIVATE_CANARY";
async function setup() {
  const caller = await loadAndValidateLocalNetwork({ baseUrl: callerBase, networkName: local, fetchImpl: async url => {
    const name = new URL(url).pathname.slice(1);
    const data = structuredClone(artifacts.get(name));
    if (name === "agent-manifest.json") Object.assign(data.peer_policy, { allow_cross_origin_peers: true, allowed_peers: [new URL(site).origin] });
    if (name === "links.json") data.networks[local].public_guide = site;
    return Response.json(data);
  } });
  const gets = [];
  const request = { reference: "public_guide", networkName: guide, confirmContact: () => true, fetchImpl: async (url, init) => {
    gets.push(url);
    assert.ok(url.startsWith(site)); assert.equal(init.credentials, "omit"); assert.equal(init.referrerPolicy, "no-referrer");
    assert.deepEqual(init.headers, { Accept: "application/json" }); assert.equal(init.method, "GET");
    assert.equal(init.body, undefined); assert.doesNotMatch(JSON.stringify([url,init]), /TEST_PRIVATE/);
    const artifact = artifacts.get(url.slice(site.length));
    return artifact ? Response.json(artifact) : new Response(null, { status: 404 });
  } };
  return { caller, request, gets };
}
test("the exported manifest identifies the default store and the public guide by exact relative paths", async () => {
  const m = artifacts.get("agent-manifest.json");
  validateManifest(m);
  assert.deepEqual(m.networks.map(n => [n.name, n.front_man, n.hocon]), [
    [local, "FrontDesk_Coordinator", "./" + local + ".network.json"], [guide, front, "./" + guide + ".network.json"]]);
  assert.equal(m.networks[1].links, undefined); assert.equal(m.networks[1].discovered_actions, undefined);
  assert.equal(artifacts.get("links.json").networks[local].public_guide, "./" + guide);
  assert.deepEqual(m.peer_policy.allowed_peers, []);
  assert.deepEqual(artifacts.get(guide + ".network.json"), JSON.parse(await readFile(new URL("../standalone/" + guide + ".network.json", import.meta.url))));
});
for (const name of [local, guide]) test("external empty registry resolves the actual ZIP definition " + name, async () => {
  const { caller, request, gets } = await setup();
  const peer = await discoverPeer({ caller, ...request, networkName: name });
  assert.equal(peer.selectedNetwork, name); assert.deepEqual(peer.validation.runtimeToolNames, []);
  if (name === guide) {
    assert.deepEqual(gets, [site + "agent-manifest.json", site + guide + ".network.json"]);
    assert.equal(peer.validation.frontMan, front); assert.deepEqual(peer.definition.tools[0].tools, []);
    assert.deepEqual(peer.validation.actionNames, []);
  } else {
    assert.equal(gets.length, 4); assert.ok(peer.validation.actionNames.includes("getPageState"));
    assert.ok(peer.validation.actionNames.includes("exec_submit_purchase_checkout"));
  }
});
test("the original store catalog resolves as peer metadata without exposing any registered handler", async () => {
  const { caller, request } = await setup();
  const budget = openExecutionBudget(caller, "peer");
  const scope = openPeerExecution(caller, { ...request, networkName: local }, { endpoint }, undefined, budget);
  try {
    await scope.load();
    assert.deepEqual(scope.definitions(scope.front).map(tool => tool.function.name), ["State_Form_Specialist", "Critical_Action_Specialist"]);
    for (const name of ["State_Form_Specialist", "Critical_Action_Specialist"]) assert.deepEqual(scope.definitions(scope.agent(name)), []);
    assert.equal(budget.snapshot().artifact_gets, 4);
  } finally { scope.close(); budget.close(); }
});
test("exact-name miss cannot fall back to the privileged first network", async () => {
  const { caller, request, gets } = await setup();
  await assert.rejects(discoverPeer({ caller, ...request, networkName: "VoltEdge_Public_Guide" }), { code: "PEER_NETWORK_NOT_FOUND" });
  assert.deepEqual(gets, [site + "agent-manifest.json"]);
});
const tool = (name, args = {}) => ({ role: "assistant", content: null, tool_calls: [{ id: "call", type: "function",
  function: { name, arguments: JSON.stringify(args) } }] });
for (const attempted of ["getPageState", "set_quantity_input", "exec_submit_purchase_checkout", "getBYOK", "unknownCapability", null]) {
  test("exported peer execution " + (attempted ? "rejects " + attempted : "returns through the caller tool result"), async () => {
    const { caller, request, gets } = await setup();
    const posts = [];
    const publicText = "Public answer " + crypto.randomUUID();
    let localCalls = 0;
    const adapter = createLlmAdapter({ fetchImpl: async (url, init) => {
      assert.equal(url, endpoint); assert.equal(init.headers.Authorization, "Bearer " + marker);
      assert.doesNotMatch(init.body, /TEST_PRIVATE/);
      const body = JSON.parse(init.body); posts.push(body); assert.equal(body.model, "selected");
      let message;
      if (posts.length === 1) message = tool("call_selected_peer");
      else if (posts.length === 2) {
        assert.equal(body.tools, undefined); assert.equal(JSON.parse(body.messages[1].content).agent, front);
        message = attempted ? tool(attempted) : { role: "assistant", content: publicText };
      } else {
        const last = body.messages.at(-1); assert.equal(last.role, "tool");
        const returned = JSON.parse(last.content);
        assert.deepEqual(returned, { kind: "peer_inference", network: guide, agent: front, content: publicText });
        message = { role: "assistant", content: "Received " + returned.content };
      }
      return Response.json({ choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }] });
    } });
    const pending = runAgentLoop({ validatedNetwork: caller, adapter, config: { endpoint, model: "selected", provider: "caller", apiKey: marker },
      authorization: adapter.authorizeDestination({ endpoint, userApproved: true, maxRequests: 5, allowCredentials: true, allowSensitiveContent: true }),
      peerRequest: request, sly_data: { session_locale: "TEST_PRIVATE_SLY" },
      toolRegistry: new Map([["getPageState", { effect: "read_only", handler() { localCalls++; } }]]) });
    if (attempted) {
      await assert.rejects(pending, e => e.code === "PEER_CAPABILITY_DENIED" && e.receipts.length === 0);
      assert.equal(posts.length, 2);
    } else {
      const r = await pending; assert.equal(r.content, "Received " + publicText); assert.equal(r.budget.remote_calls, 5);
      assert.equal(r.budget.llm_calls, 3); assert.doesNotMatch(JSON.stringify(r.trace), /TEST_PRIVATE/);
    }
    assert.equal(localCalls, 0); assert.equal(gets.length, 2);
  });
}
