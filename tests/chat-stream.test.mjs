import test from "node:test";
import assert from "node:assert/strict";
import { createLlmAdapter } from "../runtime/llm-adapter.mjs";
import { frame, end } from "./stream-fixture.mjs";

const config = { provider: "mock", model: "test", endpoint: "http://127.0.0.1:8000/mock", apiKey: "T13_PRIVATE_BYOK" };
const encoder = new TextEncoder();
function sse(parts) {
  return new Response(new ReadableStream({ start(controller) {
    for (const part of parts) controller.enqueue(typeof part === "string" ? encoder.encode(part) : part);
    controller.close();
  } }), { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
}
function setup(transport) {
  const requests = [], partial = [];
  const adapter = createLlmAdapter({ fetchImpl: (url, init) => {
    assert.equal(url, config.endpoint);
    requests.push(init); return transport(init);
  } });
  const grant = () => adapter.authorizeDestination({ endpoint: config.endpoint, userApproved: true, allowCredentials: true, allowSensitiveContent: true });
  const run = (options = {}) => adapter.infer({ config, authorization: grant(), sensitive: true, stream: true,
    messages: [{ role: "user", content: "T13_PRIVATE_PROMPT" }], onTextDelta: text => partial.push(text), ...options });
  return { adapter, run, requests, partial };
}
const tool = (index, id, name, args) => ({ index, id, type: "function", function: { name, arguments: args } });
const calls = (...parts) => frame({ tool_calls: parts });
const terminal = frame({}, "tool_calls") + end;

function usageTrailer(reason, delta = { role: "assistant", content: "" }) {
  return "data: " + JSON.stringify({ id: "mock-completion", object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason: reason, native_finish_reason: reason }],
    usage: { total_tokens: 23 } }) + "\r\n\r\n";
}

for (const reason of ["stop", "tool_calls"]) test("OpenRouter accounting trailer after " + reason, async () => {
  const payload = reason === "stop" ? frame({ content: "Preço €" }) :
    calls(tool(0, "read_1", "getPage", "{")) + calls({ index: 0, function: { name: "State", arguments: "}" } });
  const wire = ": OPENROUTER PROCESSING\r\n\r\n" + payload + frame({}, reason) + usageTrailer(reason) + end;
  const f = setup(() => sse(Array.from(encoder.encode(wire), byte => Uint8Array.of(byte))));
  const r = await f.run();
  assert.equal(r.finish_reason, reason);
  assert.equal(r.usage.total_tokens, 23);
  if (reason === "stop") assert.equal(r.content, "Preço €");
  else assert.deepEqual(r.tool_calls.map(c => [c.id, c.function.name, c.function.arguments]), [["read_1","getPageState",{}]]);
});

for (const [name, trailer, code] of [
  ["changed finish", usageTrailer("stop") + end, "INVALID_STREAM"],
  ["late text", usageTrailer("tool_calls", { content:"extra" }) + end, "INVALID_STREAM"],
  ["late arguments", usageTrailer("tool_calls", { tool_calls:[tool(0,"x","read","{}")] }) + end, "INVALID_STREAM"],
  ["missing DONE", usageTrailer("tool_calls"), "STREAM_TRUNCATED"],
  ["mid-stream error", 'data: {"error":{"code":502,"message":"T13_PRIVATE_FAILURE"},"choices":[{"index":0,"delta":{},"finish_reason":"error"}]}\n\n' + end, "STREAM_PROVIDER_ERROR"]
]) test("OpenRouter rejects " + name + " after fragmented tools", async () => {
  const f = setup(() => sse([calls(tool(0,"a","read","{")),calls({index:0,function:{arguments:"}"}}),frame({},"tool_calls"),trailer]));
  await assert.rejects(f.run(), {code});
  assert.ok(!f.adapter.getTrace().some(e=>e.type==="llm.stream.tool_call.completed"));
  assert.doesNotMatch(JSON.stringify(f.adapter.getTrace()),/T13_PRIVATE/);
});

for (const [label, body, code] of [
  ["provider envelope", '{"error":{"code":502,"message":"T13_PRIVATE_FAILURE"}}', "ROUTER_JSON_ERROR"],
  ["malformed JSON", "{", "INVALID_JSON_RESPONSE"],
  ["normal completion", '{"choices":[]}', "STREAM_UNSUPPORTED"],
  ["oversized JSON", " ".repeat(1_000_001), "STREAM_LIMIT_EXCEEDED"]
]) test("stream distinguishes non-SSE JSON " + label, async () => {
  const f = setup(() => new Response(body, { headers:{"Content-Type":"application/json; charset=utf-8"} }));
  await assert.rejects(f.run(), {code});
  assert.equal(f.requests.length,1);
  assert.deepEqual(f.partial,[]);
  assert.doesNotMatch(JSON.stringify(f.adapter.getTrace()),/T13_PRIVATE/);
});

test("stream decodes byte-wise UTF-8, split CRLF, multiple frames, comments, usage and multiline data", async () => {
  const text = frame({ role: "assistant", content: "Preço € " }).replace(',"choices"', ',\r\ndata: "choices"');
  const usage = 'data: {"choices":[],"usage":{"total_tokens":7}}\r\n\r\n';
  const f = setup(() => sse([": keepalive\r\rdata:\n\n", ...Array.from(encoder.encode(text), b => Uint8Array.of(b)),
    "event: ignored\ndata: bad\n\n" + frame({ content: "T13_PRIVATE_RESPONSE" }) + frame({}, "stop") + usage + end]));
  const r = await f.run();
  assert.deepEqual(f.partial, ["Preço € ", "T13_PRIVATE_RESPONSE"]);
  assert.equal(r.content, f.partial.join("")); assert.equal(r.usage.total_tokens, 7);
  const init = f.requests[0];
  assert.equal(JSON.parse(init.body).stream, true); assert.equal(init.headers.Accept, "text/event-stream");
  assert.equal(init.headers.Authorization, "Bearer " + config.apiKey);
  assert.equal(init.redirect, "manual"); assert.equal(init.credentials, "omit");
  assert.doesNotMatch(JSON.stringify(f.adapter.getTrace()), /T13_PRIVATE|Preço/);
});

test("stream reconstructs two interleaved calls by index including IDs, names and JSON", async () => {
  const a = tool(0, "a_", "get", '{"q":'), b = tool(1, "b_", "se", "{");
  const f = setup(() => sse([calls(b, a) + calls({ index: 0, id: "1", function: { name: "Store", arguments: '"€"}' } },
    { index: 1, id: "2", function: { name: "arch", arguments: "}" } }) + terminal]));
  const r = await f.run();
  assert.deepEqual(r.tool_calls.map(c => [c.id, c.function]), [
    ["a_1", { name: "getStore", arguments: { q: "€" } }], ["b_2", { name: "search", arguments: {} }]]);
  assert.equal(f.adapter.getTrace().filter(e => e.type === "llm.stream.tool_call.completed").length, 2);
});

const invalid = [
  ["incomplete arguments", calls(tool(0, "a", "read", "{")) + terminal, "INVALID_LLM_RESPONSE"],
  ["malformed arguments", calls(tool(0, "a", "read", "{x}")) + terminal, "INVALID_LLM_RESPONSE"],
  ["non-object arguments", calls(tool(0, "a", "read", "[]")) + terminal, "INVALID_LLM_RESPONSE"],
  ["duplicate ID", calls(tool(0, "a", "read", "{}"), tool(1, "a", "other", "{}")) + terminal, "DUPLICATE_TOOL_CALL"],
  ["duplicate delta index", calls(tool(0, "a", "read", "{}"), tool(0, "b", "other", "{}")) + terminal, "INVALID_STREAM"],
  ["missing index", calls(tool(1, "a", "read", "{}")) + terminal, "INVALID_STREAM"],
  ["truncation after finish", calls(tool(0, "a", "read", "{}")) + frame({}, "tool_calls"), "STREAM_TRUNCATED"],
  ["missing finish", frame({ content: "preview" }) + end, "STREAM_TRUNCATED"],
  ["delta after finish", frame({ content: "ok" }, "stop") + frame({ content: "extra" }) + end, "INVALID_STREAM"],
  ["bad frame", "data: {bad}\n\n", "INVALID_STREAM"],
  ["mixed response IDs", frame({ content: "ok" }) + frame({}, "stop").replace("mock-completion", "other") + end, "INVALID_STREAM"],
  ["upstream error", 'data: {"error":{"message":"T13_PRIVATE_FAILURE"}}\n\n', "STREAM_PROVIDER_ERROR"],
  ["invalid UTF-8", Uint8Array.of(0xc3, 0x28), "INVALID_STREAM"],
  ["event size", "data: " + "x".repeat(32768), "STREAM_LIMIT_EXCEEDED"],
  ["argument size", calls(tool(0, "a", "read", "x".repeat(4097))), "STREAM_LIMIT_EXCEEDED"],
  ["content size", frame({ content: "x".repeat(9000) }).repeat(2), "STREAM_LIMIT_EXCEEDED"],
  ["wire bytes", new Uint8Array(1_000_001), "STREAM_LIMIT_EXCEEDED"],
  ["frame count", frame({}).repeat(4097), "STREAM_LIMIT_EXCEEDED"]
];
for (const [label, data, code] of invalid) test("stream rejects " + label, async () => {
  const f = setup(() => sse([data]));
  await assert.rejects(f.run(), { code });
  const events = f.adapter.getTrace();
  assert.equal(events.at(-1).type, "llm.stream.failed");
  assert.ok(!events.some(e => ["llm.stream.tool_call.completed", "llm.stream.completed", "inference.completed"].includes(e.type)));
  assert.doesNotMatch(JSON.stringify(events), /T13_PRIVATE/);
});

for (const [status, code] of [[401, "HTTP_UNAUTHORIZED"], [429, "RATE_LIMITED"], [500, "HTTP_ERROR"]]) {
  test("stream HTTP " + status + " never retries", async () => {
    const f = setup(() => new Response(null, { status }));
    await assert.rejects(f.run(), { code }); assert.equal(f.requests.length, 1);
  });
}
test("stream reads a network failure after a displayed delta", async () => {
  let source;
  const f = setup(() => new Response(new ReadableStream({ start(c) {
    source = c; c.enqueue(encoder.encode(frame({ content: "partial" })));
  } }), { headers: { "Content-Type": "text/event-stream" } }));
  await assert.rejects(f.run({ onTextDelta() { source.error(Error("T13_PRIVATE_CLOSED")); } }), { code: "NETWORK_OR_CORS_ERROR" });
  assert.doesNotMatch(JSON.stringify(f.adapter.getTrace()), /T13_PRIVATE/);
});

for (const cancel of [true, false]) test("stream stops reader, fetch and observers on " + (cancel ? "abort" : "timeout"), async () => {
  const ctrl = new AbortController();
  let source, wasCancelled = false, deltas = 0;
  const f = setup(() => new Response(new ReadableStream({ start(c) {
    source = c; c.enqueue(encoder.encode(frame({ content: "waiting" })));
  }, cancel() { wasCancelled = true; } }), { headers: { "Content-Type": "text/event-stream" } }));
  await assert.rejects(f.run({ signal: ctrl.signal, timeoutMs: cancel ? 1000 : 60,
    onTextDelta() { deltas++; if (cancel) ctrl.abort(); } }), { code: cancel ? "CANCELLED" : "TIMEOUT" });
  assert.ok(wasCancelled && f.requests[0].signal.aborted);
  const before = f.adapter.getTrace();
  assert.equal(before.at(-1).type, cancel ? "llm.stream.cancelled" : "llm.stream.failed");
  assert.throws(() => source.enqueue(encoder.encode(frame({}, "stop") + end)));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.adapter.getTrace(), before); assert.equal(deltas, 1);
});

test("stream aggregates progress counters for many tokens", async () => {
  const f = setup(() => sse([frame({ content: "a" }).repeat(1000), frame({}, "stop") + end]));
  assert.equal((await f.run()).content.length, 1000);
  const events = f.adapter.getTrace();
  assert.equal(events.filter(e => e.type === "llm.stream.delta").length, 4);
  assert.equal(events.find(e => e.type === "llm.stream.completed").details.events, 1001);
});
test("JSON fallback requires a new explicit request and grant after stream rejection", async () => {
  const f = setup(() => Response.json({ choices: [{ message: { role: "assistant", content: "plain" }, finish_reason: "stop" }] }));
  await assert.rejects(f.run(), { code: "STREAM_UNSUPPORTED" });
  assert.equal(f.requests.length, 1); assert.deepEqual(f.partial, []);
  assert.equal((await f.run({ stream: false })).content, "plain"); assert.deepEqual(f.partial, []);
  assert.equal(JSON.parse(f.requests[1].body).stream, undefined);
});
test("stream cannot contact a different endpoint on an existing grant", async () => {
  const f = setup(() => assert.fail("unexpected contact"));
  const auth = f.adapter.authorizeDestination({ endpoint: config.endpoint + "/other", userApproved: true });
  await assert.rejects(f.run({ authorization: auth }), { code: "DESTINATION_NOT_AUTHORIZED" });
  assert.equal(f.requests.length, 0);
});

test("a credential echoed across SSE chunks never reaches progressive observers or trace", async () => {
  const f = setup(() => sse([frame({ content: "Public T13_PRIV" }), frame({ content: "ATE_BYOK" }), frame({}, "stop") + end]));
  await assert.rejects(f.run(), { code: "CREDENTIAL_IN_CONTEXT" });
  assert.deepEqual(f.partial, ["Public "]);
  assert.doesNotMatch(JSON.stringify(f.adapter.getTrace()), /T13_PRIV/);
});
