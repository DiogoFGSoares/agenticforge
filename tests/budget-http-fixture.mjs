import assert from "node:assert/strict";
import { frame, splitCall, end } from "./stream-fixture.mjs";

export function budgetHttpFixture() {
  const posts = new Map();
  const holds = new Map();
  const ready = Promise.withResolvers();
  const release = Promise.withResolvers();
  let cancelledSocket = false;
  async function serve(path, req, res) {
    if (path === "/mock/budget/ready") { await ready.promise; res.writeHead(204).end(); return; }
    if (path === "/mock/budget/release") { release.resolve(); res.writeHead(204).end(); return; }
    assert.equal(path, "/mock/budget/router");
    assert.equal(req.method, "POST");
    assert.equal(req.headers.authorization, undefined);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { model, stream = false, tools = [] } = JSON.parse(raw);
    assert.equal(req.headers.accept, stream ? "text/event-stream" : "application/json");
    if (!posts.has(model)) posts.set(model, []);
    const records = posts.get(model);
    records.push(tools.map(t => t.function.name));
    if (model.startsWith("hold-")) {
      holds.set(model, res);
      const closed = new Promise(resolve => res.once("close", () => { if (model === "hold-sse" && !res.writableEnded) cancelledSocket = true; resolve(); }));
      if (holds.size === 2) ready.resolve();
      await Promise.race([release.promise, closed]);
      if (res.destroyed) return;
    }
    const i = records.length;
    const permission = model.endsWith("-permission");
    const handoff = /-(five|six)$/.test(model) && i % 2 === 1 && (i < 5 || model.endsWith("-six"));
    const name = permission ? "exec_submit_purchase_checkout" : "State_Form_Specialist";
    const args = handoff ? { inquiry: "Step " + i } : {};
    const calls = permission || handoff;
    if (stream) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const data of calls ? splitCall(name, args, String(i)) : [frame({ content: "complete" }, "stop")]) res.write(data);
      res.end(end);
    } else {
      const message = calls ? { role: "assistant", content: null, tool_calls: [{ id: "call_" + i, type: "function",
        function: { name, arguments: JSON.stringify(args) } }] } : { role: "assistant", content: "complete" };
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message, finish_reason: calls ? "tool_calls" : "stop" }] }));
    }
  }
  function verify() {
    for (const [suffix, expected] of [["five", 5], ["six", 5], ["permission", 1]]) {
      assert.equal(posts.get("json-" + suffix)?.length, expected);
      assert.deepEqual(posts.get("json-" + suffix), posts.get("sse-" + suffix));
    }
    assert.deepEqual([...posts.keys()].filter(key => !/^(json|sse)-/.test(key)).sort(), ["hold-json", "hold-sse", "replacement"]);
    for (const key of ["hold-json", "hold-sse", "replacement"]) assert.equal(posts.get(key).length, 1);
    assert.equal(cancelledSocket, true);
    return { posts: Object.fromEntries([...posts].map(([key, rows]) => [key, rows.length])), excess: 0, cancelledSocket };
  }
  return { serve, verify };
}
