import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadAndValidateLocalNetwork } from "../runtime/declarative-loader.mjs";
import { createVoltEdgeToolRegistry } from "../runtime/declarative-executor.mjs";
import { createLlmAdapter } from "../runtime/llm-adapter.mjs";
import { runAgentLoop } from "../runtime/agent-loop.mjs";
import { prepareMockLoop } from "../runtime/mock-loop-diagnostic.mjs";
import { frame, end, splitCall, streamResponse } from "./stream-fixture.mjs";

const front = "FrontDesk_Coordinator";
const worker = "State_Form_Specialist";
const config = { endpoint: "https://mock.invalid/v1/chat/completions", model: "fixture", provider: "mock" };
const empty = { type: "object", properties: {} };

async function loadNetwork(edit = () => {}, runtimeCapabilities) {
  return loadAndValidateLocalNetwork({
    baseUrl: "https://local.invalid/index.html", networkName: "voltedge_hardware_store", runtimeCapabilities,
    async fetchImpl(url) {
      const { pathname } = new URL(url);
      const json = JSON.parse(await readFile(new URL(".." + pathname, import.meta.url), "utf8"));
      if (pathname.endsWith(".network.json")) edit(json);
      return { url, ok: true, status: 200, text: async () => JSON.stringify(json) };
    }
  });
}

function voltEdgeRegistry() {
  const nodes = {
    "#hardwareOrderForm": {}, "#productSelect": { value: "private product label" },
    "#quantityInput": { value: "3" }, "#promoCodeInput": { value: "PRIVATE_PROMO" },
    "#livePreviewStatus": { textContent: "PRIVATE_STATUS" }
  };
  return createVoltEdgeToolRegistry({ root: {
    id: "techStoreRoot", parentElement: { id: "authorizedVoltEdgeHost" },
    querySelector(selector) { assert.ok(Object.hasOwn(nodes, selector)); return nodes[selector]; }
  } });
}

function call(name = "getPageState", args = {}, id = "call_1") {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}
function calls(...tool_calls) {
  return { message: { role: "assistant", content: null, tool_calls }, finish_reason: "tool_calls" };
}
function answer(content = "Done") {
  return { message: { role: "assistant", content }, finish_reason: "stop" };
}

async function fixture(steps = [], { edit, capabilities, registry = voltEdgeRegistry(), grant, profile } = {}) {
  const validatedNetwork = await loadNetwork(edit, capabilities);
  const requests = [];
  const adapter = createLlmAdapter({ fetchImpl: async (url, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    const step = steps[requests.length - 1];
    assert.equal(url, config.endpoint);
    const result = typeof step === "function" ? await step(request, options) : step;
    if (result instanceof Response) return result;
    return new Response(JSON.stringify({ choices: [result] }));
  } });
  const authorization = adapter.authorizeDestination({ endpoint: config.endpoint, userApproved: true, maxRequests: 8, ...grant });
  const options = { validatedNetwork, toolRegistry: registry, adapter, config: { ...config, ...profile }, authorization };
  return { validatedNetwork, requests, adapter, options, run: overrides => runAgentLoop({ ...options, ...overrides }) };
}

async function fails(promise, code) {
  let trace;
  await assert.rejects(promise, error => {
    assert.equal(error.code, code);
    if (error.trace) {
      trace = error.trace;
      assert.equal(trace.at(-1).type, "loop.failed");
      assert.equal(trace.some(e => e.type === "loop.completed"), false);
    }
    return true;
  });
  return trace;
}

test("sends front instructions and only authorized functions, and returns inert text", async () => {
  const text = "<button>Private model text</button>";
  const f = await fixture([answer(text)]);
  const result = await f.run();
  assert.equal(result.content, text);
  assert.equal(result.invocations, 2);
  const [{ messages, tools }] = f.requests;
  assert.ok(messages[0].content.includes(front));
  assert.ok(messages[0].content.includes(f.validatedNetwork.network.tools[0].instructions));
  assert.deepEqual(tools.map(t => t.function.name), [worker, "Critical_Action_Specialist", "getPageState"]);
  assert.deepEqual(tools.at(-1).function.parameters, empty);
});

test("round-trips real getPageState through the adapter wire protocol, then receives a final answer", async () => {
  const f = await fixture([calls(call()), answer("Quantity confirmed")]);
  const result = await f.run();
  assert.equal(result.content, "Quantity confirmed");
  assert.equal(result.invocations, 4);
  assert.deepEqual(f.requests[1].messages.slice(-2), [
    { role: "assistant", content: "", tool_calls: [call()] },
    { role: "tool", tool_call_id: "call_1", content: JSON.stringify({ productSelected: true, quantity: 3 }) }
  ]);
  assert.deepEqual(result.trace.map(e => e.type), [
    "loop.started", "llm.requested", "llm.completed", "tool.requested", "tool.completed",
    "llm.requested", "llm.completed", "loop.completed"
  ]);
});

test("model delegates with a fresh specialist history and receives the specialist answer", async () => {
  const f = await fixture([
    calls(call(worker, { inquiry: "Check the form" })), calls(call("getPageState", {}, "call_2")),
    answer("Three items"), answer("Specialist confirmed")
  ]);
  const result = await f.run();
  assert.equal(result.invocations, 8);
  assert.equal(result.iterations, 4);
  assert.equal(f.requests[1].messages.length, 2);
  assert.ok(f.requests[1].messages[0].content.includes(f.validatedNetwork.network.tools[1].instructions));
  assert.deepEqual(f.requests[1].tools.map(t => t.function.name), ["getPageState"]);
  assert.equal(JSON.parse(f.requests[3].messages.at(-1).content), "Three items");
  assert.equal(result.trace.find(e => e.type === "agent.delegated").target, worker);
  assert.equal(result.trace.find(e => e.type === "tool.completed").agent, worker);
  assert.equal(result.trace.at(-1).agent, front);
});

// No network transport: the real executor and JSON adapter consume scripted model replies.
test("VoltEdge JSON returns a delegated observation on the eighth shared step", async () => {
  const f = await fixture([
    calls(call(worker, { inquiry: "Read the quantity" }, "handoff")),
    calls(call("getPageState", {}, "read")),
    request => {
      const result = request.messages.at(-1);
      assert.equal(result.tool_call_id, "read");
      return answer("Quantity: " + JSON.parse(result.content).quantity);
    },
    request => {
      const result = request.messages.at(-1);
      assert.equal(result.tool_call_id, "handoff");
      return answer(JSON.parse(result.content));
    }
  ], { profile: { model: "openrouter/free" } });
  const result = await f.run({ stream: false });
  assert.equal(result.content, "Quantity: 3");
  assert.deepEqual(result.trace.filter(e => e.type === "llm.requested").map(e => e.agent), [front, worker, worker, front]);
  const b = result.budget;
  assert.deepEqual([b.agent_entries, b.delegations, b.tool_calls, b.llm_calls, b.remote_calls], [2, 1, 1, 4, 4]);
  assert.deepEqual([b.invocations, b.step_limit, b.agent_invocations, b.agent_limit], [8, 8, 6, 8]);
  assert.equal(f.requests.length, 4);
  assert.ok(f.requests.every(r => r.model === "openrouter/free" && !r.stream));
});

for (const frontReadsFirst of [true, false]) {
  const blockedOperation = frontReadsFirst ? "router.post" : "tool.dispatch";
  test("VoltEdge JSON stops at eight steps before " + blockedOperation, async () => {
    const steps = [
      calls(call(worker, { inquiry: "Read quantity" }, "handoff")),
      calls(call("getPageState", {}, "specialist_read"))
    ];
    if (frontReadsFirst) steps.unshift(calls(call("getPageState", {}, "front_read")));
    else steps.push(answer("Quantity: 3"), calls(call("getPageState", {}, "front_read")));
    const f = await fixture(steps, { profile: { model: "openrouter/free" } });
    await assert.rejects(f.run({ stream: false }), error => {
      assert.equal(error.code, "BUDGET_EXCEEDED");
      const last = error.trace.at(-1);
      assert.equal(last.type, "loop.failed");
      assert.deepEqual(last.blocked, { operation: blockedOperation, metric: "execution_steps", consumed: 8, limit: 8, reason: error.code });
      assert.equal(last.agent, frontReadsFirst ? worker : front);
      assert.equal(last.budget.tool_calls, frontReadsFirst ? 2 : 1);
      assert.equal(last.budget.llm_calls, steps.length);
      assert.equal(f.requests.length, steps.length);
      assert.equal(error.trace.filter(e => e.type === "llm.requested").length, f.requests.length);
      return true;
    });
  });
}

for (const complete of [false, true]) test("SSE tool dispatch waits for DONE: " + (complete ? "complete" : "truncated"), async () => {
  let controller, pulls = 0, runs = 0;
  const {promise: awaitingMarker, resolve: signalWaiting} = Promise.withResolvers();
  const encoder = new TextEncoder();
  const trailer = 'data: {"choices":[{"index":0,"delta":{"content":"","role":"assistant"},"finish_reason":"tool_calls"}],"usage":{"total_tokens":23}}\r\n\r\n';
  const body = new ReadableStream({pull(source) {
    controller = source;
    if (++pulls === 1) source.enqueue(encoder.encode(splitCall("getPageState").join("") + trailer));
    else signalWaiting();
  }}, {highWaterMark: 0});
  const f = await fixture([new Response(body, {headers:{"Content-Type":"text/event-stream"}}),
    streamResponse(frame({content:"Read confirmed"}, "stop") + end)], {
    registry: new Map([["getPageState", {effect:"read_only", handler() { runs++; return {}; }}]])
  });
  const run = f.run({stream:true});
  await awaitingMarker;
  assert.equal(runs, 0);
  if (complete) controller.enqueue(encoder.encode(end));
  controller.close();
  if (complete) assert.equal((await run).content, "Read confirmed");
  else await fails(run, "STREAM_TRUNCATED");
  assert.equal(runs, complete ? 1 : 0);
  assert.equal(f.requests.length, complete ? 2 : 1);
});

test("stream validates a batch then returns both local and delegated results to the same caller", async () => {
  const replies = [streamResponse(frame({ tool_calls: [
    { index: 0, ...call("getPageState", {}, "read") }, { index: 1, ...call(worker, { inquiry: "Read" }, "delegate") }
  ] }, "tool_calls") + end), streamResponse(frame({ content: "Specialist answer" }, "stop") + end),
    streamResponse(frame({ content: "Caller answer" }, "stop") + end)];
  const f = await fixture(replies);
  const result = await f.run({ stream: true });
  assert.equal(result.content, "Caller answer");
  assert.deepEqual(f.requests[2].messages.slice(-2).map(m => [m.tool_call_id, JSON.parse(m.content)]),
    [["read", { productSelected: true, quantity: 3 }], ["delegate", "Specialist answer"]]);
  assert.equal(result.invocations, 7); assert.ok(f.requests.every(r => r.stream === true));
});

for (const [label, other, code] of [
  ["missing tool", call("missing"), "TOOL_NOT_FOUND"],
  ["ungranted peer", call("worldwide_agentic_web_peer"), "TOOL_NOT_AUTHORIZED"],
  ["unapproved write", call("set_quantity_input", { value: "2" }), "WRITE_TOOL_NOT_ALLOWED"],
  ["bad arguments", call("getPageState", { sly_data: "T13_PRIVATE" }), "INVALID_ARGUMENTS"],
  ["repeated operation", call("getPageState"), "DUPLICATE_TOOL_CALL"]
]) test("stream blocks entire batch for " + label, async () => {
  let runs = 0;
  const f = await fixture([streamResponse(frame({ tool_calls: [
    { index: 0, ...call("getPageState", {}, "first") }, { index: 1, ...other }
  ] }, "tool_calls") + end)], { registry: new Map([["getPageState", { effect: "read_only", handler() { runs++; } }]]) });
  const trace = await fails(f.run({ stream: true }), code);
  assert.equal(runs, 0); assert.equal(f.requests.length, 1); assert.doesNotMatch(JSON.stringify(trace), /T13_PRIVATE/);
});

test("streamed tool-looking text stays inert", async () => {
  const content = '{"tool_calls":[{"function":{"name":"exec_submit_purchase_checkout"}}]}';
  const f = await fixture([streamResponse(frame({ content }, "stop") + end)]);
  const result = await f.run({ stream: true });
  assert.equal(result.content, content); assert.equal(result.receipts.length, 0);
  assert.ok(!result.trace.some(e => e.type === "tool.requested"));
});

test("a streamed delegation cannot restart the caller remote budget", async () => {
  const f = await fixture([streamResponse(splitCall(worker, { inquiry: "Check range" }).join("") + end)],
    { edit(n) { n.metadata.execution_limits.max_remote_calls = 1; } });
  await fails(f.run({ stream: true }), "REMOTE_CALL_LIMIT_EXCEEDED");
  assert.equal(f.requests.length, 1);
});
test("stream respects shared caller concurrency and releases the slot after cancellation", async () => {
  const stop = new AbortController();
  const { promise, resolve } = Promise.withResolvers();
  const first = await fixture([() => { resolve(); return new Promise(() => {}); }]);
  const pending = first.run({ stream: true, signal: stop.signal });
  await promise;
  const second = await fixture([streamResponse(frame({ content: "next" }, "stop") + end)]);
  await fails(second.run({ stream: true }), "CONCURRENCY_LIMIT_EXCEEDED");
  stop.abort(); await fails(pending, "CANCELLED");
  assert.equal((await second.run({ stream: true })).content, "next");
});

for (const [scenario, expected, invocations] of [
  ["direct", "Observed quantity: 3.", 4], ["delegation", "Specialist reported: Observed quantity: 3.", 8]
]) {
  test("isolated mock diagnostic runs the published network: " + scenario, async () => {
    const d = prepareMockLoop({ validatedNetwork: await loadNetwork(), toolRegistry: voltEdgeRegistry(), scenario });
    await fails(d.run(), "DESTINATION_NOT_AUTHORIZED");
    const grant = d.authorizeDestination({ endpoint: d.endpoint, userApproved: true, maxRequests: d.maxRequests });
    const result = await d.run(grant);
    assert.equal(result.content, expected);
    assert.equal(result.invocations, invocations);
    await fails(d.run(grant), "DESTINATION_NOT_AUTHORIZED");
  });
}

for (const [label, requested, code] of [
  ["unknown function", [call("Unknown")], "TOOL_NOT_FOUND"],
  ["peer", [call("worldwide_agentic_web_peer")], "TOOL_NOT_AUTHORIZED"],
  ["unregistered write", [call("exec_submit_purchase_checkout")], "WRITE_TOOL_NOT_ALLOWED"],
  ["invalid arguments after a valid call", [call(), call("getPageState", { bad: 1 }, "next")], "INVALID_ARGUMENTS"],
  ["invalid delegated arguments", [call(worker, {})], "INVALID_ARGUMENTS"],
  ["duplicate ID", [call(), call(worker, { inquiry: "read" })], "DUPLICATE_TOOL_CALL"],
  ["identical calls with different IDs", [call(), call("getPageState", {}, "other")], "DUPLICATE_TOOL_CALL"],
  ["malformed argument JSON", [{ ...call(), function: { name: "getPageState", arguments: "{" } }], "INVALID_LLM_RESPONSE"],
  ["invalid call ID", [call("getPageState", {}, "bad id")], "INVALID_CALL_ID"]
]) {
  test("rejects " + label + " before any handler", async () => {
    let runs = 0;
    const registry = new Map([["getPageState", { effect: "read_only", handler() { runs++; } }]]);
    const f = await fixture([calls(...requested)], { registry });
    await fails(f.run(), code);
    assert.equal(runs, 0);
    assert.equal(f.requests.length, 1);
  });
}

test("rejects a registered write and a write mislabeled read-only by a registry", async () => {
  for (const effect of ["reversible_write", "read_only"]) {
    const name = "set_quantity_input";
    let runs = 0;
    const f = await fixture([calls(call(name))], {
      edit(n) { n.tools[0].tools.push(name); },
      capabilities: { getPageState: { input_schema: empty }, [name]: { input_schema: empty } },
      registry: new Map([[name, { effect, handler() { runs++; } }]])
    });
    await fails(f.run(), "WRITE_TOOL_NOT_ALLOWED");
    assert.ok(!f.requests[0].tools.some(t => t.function.name === name));
    assert.equal(runs, 0);
  }
});

test("rejects registered reads outside the active agent permissions", async () => {
  const f = await fixture([calls(call())], { edit(n) { n.tools[0].tools = [worker]; } });
  await fails(f.run(), "TOOL_NOT_AUTHORIZED");
});
test("rejects delegation outside the caller topology", async () => {
  const f = await fixture([calls(call(worker, { inquiry: "read" }))], { edit(n) { n.tools[0].tools = []; } });
  await fails(f.run(), "DELEGATION_NOT_AUTHORIZED");
});
test("rejects an ID replay across delegated histories", async () => {
  const f = await fixture([calls(call(worker, { inquiry: "read" })), calls(call())]);
  await fails(f.run(), "DUPLICATE_TOOL_CALL");
});
test("enforces the iteration limit across agent boundaries", async () => {
  const f = await fixture([calls(call(worker, { inquiry: "read" }))]);
  await fails(f.run({ maxIterations: 1 }), "ITERATION_LIMIT_EXCEEDED");
  assert.equal(f.requests.length, 1);
});
test("enforces one invocation budget across agent entry, handoff, inference and dispatch", async () => {
  const f = await fixture([calls(call(worker, { inquiry: "read" })), calls(call("getPageState", {}, "next"))], {
    edit(n) { n.metadata.execution_limits.max_agent_invocations = 5; }
  });
  const trace = await fails(f.run(), "BUDGET_EXCEEDED");
  assert.equal(trace.some(e => e.type === "tool.completed"), false);
  assert.equal(f.requests.length, 2);
});
for (const [target, code] of [[front, "DELEGATION_CYCLE"], ["Critical_Action_Specialist", "MAX_DEPTH_EXCEEDED"]]) {
  test("enforces " + code + " in model-selected delegation", async () => {
    const inquiry = target === front ? "Inspect the authorized VoltEdge form and summarize its state." : "two";
    const f = await fixture([calls(call(worker, { inquiry: "one" })), calls(call(target, { inquiry }, "next"))], {
      edit(n) { n.metadata.execution_limits.max_composition_depth = 1; n.tools[1].tools.push(target); }
    });
    await fails(f.run(), code);
    assert.equal(f.requests.length, 2);
  });
}
test("times out an unresponsive inference using the network deadline", async () => {
  const f = await fixture([() => new Promise(() => {})], { edit(n) { n.metadata.execution_limits.timeout_ms = 30; } });
  await fails(f.run(), "TIMEOUT");
  assert.equal(f.requests.length, 1);
});
test("charges elapsed time across multiple model turns, including a late final answer", async t => {
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const f = await fixture([
    () => { time += 15; return calls(call()); },
    () => { time += 15; return answer(); }
  ], { edit(n) { n.metadata.execution_limits.timeout_ms = 25; } });
  const trace = await fails(f.run(), "TIMEOUT");
  assert.equal(f.requests.length, 2);
  assert.equal(trace.filter(e => e.type === "llm.completed").length, 1);
});
test("cancels an in-flight inference even if the transport ignores abort", async () => {
  const controller = new AbortController();
  const f = await fixture([() => { controller.abort(); return new Promise(() => {}); }]);
  await fails(f.run({ signal: controller.signal }), "CANCELLED");
  assert.equal(f.requests.length, 1);
});
test("cancels a running handler and never continues after late success", async () => {
  const controller = new AbortController();
  let finish;
  const registry = new Map([["getPageState", { effect: "read_only", handler(_args, { signal }) {
    controller.abort();
    assert.equal(signal.aborted, true);
    return new Promise(resolve => { finish = resolve; });
  } }]]);
  const f = await fixture([calls(call())], { registry });
  const trace = await fails(f.run({ signal: controller.signal }), "CANCELLED");
  finish({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.requests.length, 1);
  assert.equal(trace.some(e => e.type === "tool.completed"), false);
});
test("propagates adapter HTTP failures and delegated handler failures without retry", async () => {
  const http = await fixture([new Response("private", { status: 503 })]);
  await fails(http.run(), "HTTP_ERROR");
  assert.equal(http.requests.length, 1);
  const registry = new Map([["getPageState", { effect: "read_only", handler() { throw new Error("PRIVATE_FAILURE"); } }]]);
  const f = await fixture([calls(call(worker, { inquiry: "read" })), calls(call("getPageState", {}, "next"))], { registry });
  const trace = await fails(f.run(), "HANDLER_FAILED");
  assert.equal(trace.at(-1).agent, worker);
  assert.ok(!JSON.stringify(trace).includes("PRIVATE_FAILURE"));
  assert.equal(f.requests.length, 2);
});
test("rejects incomplete and malformed responses before dispatch", async () => {
  for (const [choice, code] of [
    [{ ...calls(call()), finish_reason: "length" }, "INCOMPLETE_INFERENCE"],
    [{ ...answer(), finish_reason: "tool_calls" }, "INVALID_LLM_RESPONSE"],
    [{ message: {} }, "INVALID_LLM_RESPONSE"]
  ]) {
    const f = await fixture([choice]);
    const trace = await fails(f.run(), code);
    assert.ok(!trace.some(e => e.type === "tool.requested"));
  }
});
test("bounds history while preserving the opening instructions and complete call/result pairs", async () => {
  const get = "readIndex";
  const f = await fixture([
    ...Array.from({ length: 6 }, (_, i) => calls(call(get, { index: i }, "id" + i))), answer()
  ], {
    edit(n) { n.tools[0].tools.push(get); Object.assign(n.metadata.execution_limits, { max_agent_invocations: 20, max_remote_calls: 7 }); },
    capabilities: { getPageState: { input_schema: empty }, [get]: {
      input_schema: { type: "object", properties: { index: { type: "integer" } }, required: ["index"] }
    } },
    registry: new Map([[get, { effect: "read_only", handler() { return { private: "PRIVATE_RESULT" }; } }]])
  });
  await f.run();
  const last = f.requests.at(-1).messages;
  assert.equal(last.length, 10);
  assert.deepEqual(last.slice(0, 2), f.requests[0].messages);
  assert.equal(last[2].tool_calls[0].id, "id2");
  for (let i = 2; i < last.length; i += 2) assert.equal(last[i].tool_calls[0].id, last[i+1].tool_call_id);
  assert.ok(!JSON.stringify(f.requests).includes("PRIVATE_RESULT"));
});
test("keeps credentials, sly_data, raw DOM, private prompts and responses outside technical traces", async () => {
  const key = "TEST_ONLY_KEY";
  const f = await fixture([calls(call()), answer("PRIVATE_RESPONSE")], {
    grant: { allowCredentials: true, allowSensitiveContent: true }, profile: { apiKey: key }
  });
  const result = await runAgentLoop({
    ...f.options, inquiry: "PRIVATE_INQUIRY",
    get sly_data() { assert.fail("Accessed PRIVATE_SLY"); },
    get importedHtml() { assert.fail("Accessed PRIVATE_HTML"); }
  });
  const wire = JSON.stringify(f.requests);
  const trace = JSON.stringify([result.trace, f.adapter.getTrace()]);
  for (const marker of [key, "PRIVATE_SLY", "PRIVATE_HTML", "PRIVATE_PROMO", "PRIVATE_STATUS", "private product label"]) {
    assert.ok(!wire.includes(marker));
    assert.ok(!trace.includes(marker));
  }
  for (const marker of ["PRIVATE_RESPONSE", "PRIVATE_INQUIRY"]) assert.ok(!trace.includes(marker));
});
test("rejects free-form private input without consent, and blocks a router key even with consent", async () => {
  const f = await fixture();
  const trace = await fails(f.run({ inquiry: "private" }), "SENSITIVE_CONTENT_NOT_AUTHORIZED");
  assert.ok(!trace.some(e => e.type === "loop.started"));
  const key = "TEST_ONLY_SECRET";
  const g = await fixture([], { grant: { allowSensitiveContent: true, allowCredentials: true }, profile: { apiKey: key } });
  await fails(g.run({ inquiry: "my key " + key }), "CREDENTIAL_IN_CONTEXT");
  assert.equal(f.requests.length + g.requests.length, 0);
});
test("rejects forged networks and missing or mismatched destination grants before loop start", async () => {
  const f = await fixture();
  for (const [opts, code] of [
    [{ validatedNetwork: { ...f.validatedNetwork } }, "UNVALIDATED_NETWORK"],
    [{ authorization: {} }, "DESTINATION_NOT_AUTHORIZED"],
    [{ config: { ...config, endpoint: "https://other.invalid/" } }, "DESTINATION_NOT_AUTHORIZED"]
  ]) {
    const trace = await fails(f.run(opts), code);
    assert.deepEqual(trace.map(e => e.type), ["loop.failed"]);
  }
  assert.equal(f.requests.length, 0);
});
test("claims one approved run atomically and enforces the approved request count", async () => {
  const f = await fixture([calls(call())], { grant: { maxRequests: 1 }, edit(n) { n.metadata.execution_limits.max_concurrency = 2; } });
  const first = f.run();
  await fails(f.run(), "DESTINATION_NOT_AUTHORIZED");
  await fails(first, "GRANT_EXHAUSTED");
  assert.equal(f.requests.length, 1);
});

for (const stream of [false, true]) {
  for (const exceed of [false, true]) test((stream ? "SSE" : "JSON") + (exceed ? " refuses a sixth POST" : " permits five POSTs") + " across delegations", async () => {
    const steps = Array.from({ length: 5 }, (_, index) => {
      const delegate = index % 2 === 0 && (index < 4 || exceed);
      const args = { inquiry: "step " + index };
      if (stream) return streamResponse((delegate ? splitCall(worker, args, String(index)).join("") : frame({ content: "done" }, "stop")) + end);
      return delegate ? calls(call(worker, args, "id" + index)) : answer("done");
    });
    const f = await fixture(steps, { edit(n) { n.metadata.execution_limits.max_agent_invocations = 16; } });
    if (exceed) await assert.rejects(f.run({ stream }), e => {
      assert.deepEqual(e.blocked, { operation: "router.post", metric: "remote_calls", consumed: 5, limit: 5, reason: "REMOTE_CALL_LIMIT_EXCEEDED" });
      assert.equal(e.budget.llm_calls, 5); return true;
    });
    else {
      const r = await f.run({ stream });
      assert.equal(r.content, "done"); assert.equal(r.budget.agent_entries, 3);
      assert.equal(r.budget.remote_calls, 5); assert.equal(r.iterations, 5);
    }
    assert.equal(f.requests.length, 5);
  });

  test("local slot reusable after error, timeout and success in mode " + stream, async () => {
    const f = await fixture([() => { throw new Error("mock"); }]);
    await assert.rejects(f.run({ stream }), e => e.code === "NETWORK_OR_CORS_ERROR" && e.budget.remote_calls === 1);
    const late = Promise.withResolvers();
    const g = await fixture([() => late.promise], { edit(n) { n.metadata.execution_limits.timeout_ms = 30; } });
    const trace = await fails(g.run({ stream }), "TIMEOUT");
    late.resolve(answer("late")); await Promise.resolve();
    assert.equal(trace.some(event => event.type === "loop.completed"), false);
    for (let i = 0; i < 2; i++) {
      const h = await fixture([stream ? streamResponse(frame({ content: "ok" }, "stop") + end) : answer("ok")]);
      assert.equal((await h.run({ stream })).content, "ok");
    }
  });

  test("router credential rejected before contact stays at zero remote calls in mode " + stream, async () => {
    const key = "test-private-marker";
    const f = await fixture([], { grant: { allowSensitiveContent: true, allowCredentials: true }, profile: { apiKey: key } });
    await assert.rejects(f.run({ inquiry: key, stream }), error => {
      assert.equal(error.code, "CREDENTIAL_IN_CONTEXT"); assert.equal(error.budget.remote_calls, 0);
      assert.ok(!JSON.stringify(error.trace).includes(key)); return true;
    });
    assert.equal(f.requests.length, 0);
  });
}

test("local recursion with changed input can return from the same agent", async () => {
  const f = await fixture([calls(call(worker, { inquiry: "first" }, "one")), calls(call(worker, { inquiry: "second" }, "two")),
    answer(), answer(), answer()], { edit(n) { n.tools[1].tools.push(worker); n.metadata.execution_limits.max_agent_invocations = 12; } });
  const r = await f.run();
  assert.equal(r.budget.delegations, 2); assert.equal(r.budget.agent_entries, 3);
});

test("identical active arguments stop local recursion before another model turn", async () => {
  const f = await fixture([calls(call(worker, { inquiry: "same" }, "one")), calls(call(worker, { inquiry: "same" }, "two"))],
    { edit(n) { n.tools[1].tools.push(worker); } });
  await fails(f.run(), "DELEGATION_CYCLE"); assert.equal(f.requests.length, 2);
});

for (const [where, key] of [["network", "coded_tools"], ["agent", "class"], ["agent", "command"],
  ["function", "handler"], ["metadata", "toolbox"], ["agent", "llm_config"]]) {
  test("rejects mixed declarative and executable fields before inference: " + where + "." + key, async () => {
    let contacts = 0;
    await assert.rejects(async () => {
      const f = await fixture([() => { contacts++; return answer(); }], { edit(n) {
        const target = { network: n, agent: n.tools[0], function: n.tools[0].function, metadata: n.metadata }[where];
        target[key] = "inert fixture declaration";
      } });
      await f.run();
    }, { code: "UNSUPPORTED_EXECUTABLE_DEFINITION" });
    assert.equal(contacts, 0);
  });
}
test("schema properties named class and code remain ordinary data", async () => {
  const f = await fixture([answer()], { edit(n) { Object.assign(n.tools[0].function.parameters.properties,
    { class: { type: "string" }, code: { type: "string" } }); } });
  assert.equal((await f.run()).budget.remote_calls, 1);
});

test("refuses an adapter without metered transport before opening it", async () => {
  const f = await fixture();
  let opened = false;
  await fails(f.run({ adapter: { beginRun() { opened = true; } } }), "UNSUPPORTED_LLM_ADAPTER");
  assert.equal(opened, false); assert.equal(f.requests.length, 0);
});
