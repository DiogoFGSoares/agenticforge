import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

export function frame(delta, finish_reason = null) {
  return "data: " + JSON.stringify({ id: "mock-completion", object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason }] }) + "\r\n\r\n";
}
export function splitCall(name, args = {}, suffix = "page") {
  const json = JSON.stringify(args);
  return [frame({ role: "assistant", tool_calls: [{ index: 0, id: "call_", type: "function",
    function: { name: name.slice(0, 7), arguments: json.slice(0, 1) } }] }),
    frame({ tool_calls: [{ index: 0, id: suffix, function: { name: name.slice(7), arguments: json.slice(1) } }] }),
    frame({}, "tool_calls")];
}
export const end = "data: [DONE]\r\n\r\n";
export function streamResponse(wire) {
  return new Response(wire, { headers: { "Content-Type": "text/event-stream" } });
}

export function createStreamFixture({ synchronizePage = false } = {}) {
  const requests = [], samples = [];
  let releasePartial;
  async function serve(req, res) {
    assert.equal(req.method, "POST");
    assert.equal(req.headers.origin, "http://" + req.headers.host);
    assert.ok(!req.headers.authorization && !req.headers.cookie && !req.headers.referer);
    let raw = "";
    for await (const chunk of req) { raw += chunk; assert.ok(raw.length < 128_000); }
    assert.doesNotMatch(raw, /T13_PRIVATE|sly_data/);
    const body = JSON.parse(raw), scenario = body.model, last = body.messages.at(-1);
    assert.equal(body.stream, true);
    assert.equal(req.headers.accept, "text/event-stream");
    const worker = body.messages[0].content.startsWith("Active agent: State_Form_Specialist");
    const observation = { scenario, agent: worker ? "specialist" : "front", lastRole: last.role,
      writes: 0, bytes: 0, doneSent: false, closedEarly: false };
    if (requests.length === 256) requests.shift();
    requests.push(observation);
    res.once("close", () => { observation.closedEarly = !res.writableEnded; });
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" });
    res.flushHeaders();
    async function write(value) {
      if (res.destroyed) return;
      observation.writes++;
      observation.bytes += Buffer.byteLength(value);
      res.write(value);
      await delay(12);
    }
    if (scenario === "cancel" || scenario === "timeout") {
      // A live, unfinished response. Record the browser closing its HTTP body.
      await write(frame({ content: "Waiting for the mock…" }));
      return;
    }
    if (last.role !== "tool") {
      const name = scenario === "mcp" ? "getStoreInformation" : scenario === "write" ? "exec_submit_purchase_checkout"
        : scenario === "delegate" && !worker ? "State_Form_Specialist" : "getPageState";
      if (scenario !== "write") assert.ok(body.tools.some(t => t.function.name === name));
      const parts = splitCall(name, name === "State_Form_Specialist" ? { inquiry: "Read demo quantity" } : {}, worker ? "read" : "page");
      if (scenario === "page" && !samples.length) samples.push(...parts);
      await write(": heartbeat\r\n\r\n" + parts[0].slice(0, 17));
      await write(parts[0].slice(17));
      if (scenario === "incomplete") { res.end(); return; }
      await write(parts[1] + parts[2]);
    } else {
      const result = JSON.parse(last.content);
      const call = body.messages.at(-2)?.tool_calls?.find(c => c.id === last.tool_call_id);
      assert.ok(call && call.type === "function");
      observation.toolCallId = last.tool_call_id;
      let text;
      if (scenario === "mcp") {
        assert.equal(result.kind, "mcp_unverified");
        text = "da loja " + result.structuredContent.store + " · " + result.structuredContent.currency;
      } else if (scenario === "delegate" && !worker) {
        assert.equal(typeof result, "string");
        const summary = /^Seleção (de \d+ unidades)\.$/.exec(result);
        assert.ok(summary); text = summary[1] + " confirmada pelo especialista";
      } else {
        assert.deepEqual(Object.keys(result).sort(), ["productSelected", "quantity"]);
        assert.equal(call.function.name, "getPageState");
        assert.deepEqual(JSON.parse(call.function.arguments), {});
        assert.equal(typeof result.productSelected, "boolean");
        assert.ok(result.quantity === null || Number.isInteger(result.quantity));
        if (scenario === "page") observation.returnedToolMessage = { role: last.role, tool_call_id: last.tool_call_id, content: result };
        text = "de " + result.quantity + " unidades";
      }
      observation.publicAnswer = text;
      const first = Buffer.from(frame({ content: "Seleção " }));
      const split = first.indexOf(Buffer.from("ç")) + 1;
      let observed;
      if (synchronizePage && scenario === "page") observed = new Promise(resolve => { releasePartial = resolve; });
      await write(first.subarray(0, split));
      await write(first.subarray(split));
      if (observed) {
        let timer;
        try { await Promise.race([observed, new Promise((_, reject) => { timer = setTimeout(() => reject(Error("No incremental DOM update")), 2200); })]); }
        finally { clearTimeout(timer); releasePartial = undefined; }
        observation.browserSawPartial = true;
      }
      const suffix = scenario === "page" ? ". Marcador literal <em>demo</em>." : ".";
      await write(frame({ content: text + suffix }) + frame({}, "stop"));
    }
    observation.doneSent = true;
    observation.writes++;
    observation.bytes += Buffer.byteLength(end);
    res.end(end);
  }
  return { serve, requests, samples, acknowledge() { releasePartial?.(); } };
}
