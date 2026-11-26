import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { frame, splitCall, end } from "./stream-fixture.mjs";

export const publicName = "voltedge_public_guide";
export const frontName = "VoltEdge_Public_Guide";
export const localName = "voltedge_hardware_store";
export const callerModel = "caller-selected-model";
export const fixtureKey = "T17_PRIVATE_ROUTER_ONLY";

export function createExportPeerHttp() {
  let origins, run;
  const cases = {};
  const errors = [];
  function begin(name, caller, peer) {
    run = { name, caller, peer, marker: randomUUID(), artifacts: [], router: [], preflights: 0, reviews: [] };
    cases[name] = run;
    return run;
  }
  function callerAsset(path, source) {
    if (!origins) return source;
    if (path === "/agent-manifest.json") {
      const manifest = JSON.parse(source);
      manifest.peer_policy.allowed_peers = [origins.staticSite];
      manifest.networks.push({ name: publicName, front_man: frontName, hocon: "./standalone/" + publicName + ".network.json" });
      return JSON.stringify(manifest);
    }
    if (path === "/links.json") {
      const links = JSON.parse(source);
      links.networks[localName].worldwide_agentic_web_peer = origins.staticSite + "/shop/";
      links.networks[localName].invalid_copy = origins.staticSite + "/invalid/" + publicName;
      return JSON.stringify(links);
    }
    if (path === "/" + localName + ".network.json") {
      const graph = JSON.parse(source);
      graph.tools[0].tools.push("invalid_copy");
      graph.metadata.execution_limits.timeout_ms = 3000;
      return JSON.stringify(graph);
    }
    return source;
  }
  function artifact(req, res, origin, path) {
    if (!run || origin !== run.peer) return;
    const read = { method: req.method, path, origin: req.headers.origin, credential: !!req.headers.authorization,
      cookie: !!req.headers.cookie, referrer: !!req.headers.referer };
    run.artifacts.push(read);
    assert.equal(req.method, "GET");
    if (run.peer !== run.caller || req.headers.origin !== undefined) assert.equal(req.headers.origin, run.caller);
    assert.ok(!read.credential && !read.cookie && !read.referrer);
    assert.doesNotMatch(JSON.stringify([req.headers, req.url]), /T17_PRIVATE/);
    assert.ok(path.endsWith(".json"));
    res.setHeader("Access-Control-Allow-Origin", run.caller);
    res.setHeader("Vary", "Origin");
  }
  async function router(req, res, path) {
    if (!run) return false;
    assert.equal(path, "/mock/chat/completions");
    assert.equal(req.headers.origin, run.caller);
    res.setHeader("Access-Control-Allow-Origin", run.caller);
    res.setHeader("Vary", "Origin");
    if (req.method === "OPTIONS") {
      run.preflights++;
      res.writeHead(204, { "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "POST" }).end();
      return true;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    assert.equal(req.method, "POST"); assert.equal(req.headers.authorization, "Bearer " + fixtureKey);
    assert.ok(!req.headers.cookie && !req.headers.referer);
    assert.doesNotMatch(raw, /T17_PRIVATE/);
    const body = JSON.parse(raw), last = body.messages.at(-1);
    assert.equal(body.model, callerModel);
    const peerTurn = body.messages[0].content.startsWith("You are a read-only local peer agent.");
    const stage = peerTurn ? "peer" : last.role === "tool" ? "caller result" : "caller request";
    const record = { method: "POST", origin: req.headers.origin, model: body.model, stage,
      stream: !!body.stream, authorizedHeader: true, tools: (body.tools ?? []).map(t => t.function.name) };
    run.router.push(record);
    const scenario = run.name;
    let name, args = {}, answer;
    if (peerTurn) {
      assert.deepEqual(record.tools, []);
      const context = JSON.parse(body.messages[1].content);
      assert.equal(context.agent, frontName);
      assert.match(context.publisher_instructions, /explicit acknowledgement/);
      assert.equal(context.public_input.arguments.inquiry, context.public_input.request);
      if (scenario === "cancel" || scenario === "timeout") {
        res.writeHead(200, { "Content-Type": "application/json" }); res.flushHeaders();
        await new Promise(resolve => res.once("close", resolve)); record.closedEarly = !res.writableEnded;
        return true;
      }
      name = { read: "getPageState", write: "set_quantity_input", checkout: "exec_submit_purchase_checkout",
        unknown: "missingCapability", byok: "getBYOK", private: "getPrivateContext" }[scenario];
      if (!name) {
        // Bind the returned answer to this inference and the actual publisher's text.
        answer = context.publisher_instructions.split(". ").find(line => line.includes("explicit acknowledgement")) + ". [" + run.marker + "]";
        run.peerAnswer = answer;
      }
    } else {
      assert.deepEqual(record.tools, ["call_selected_peer"]);
      if (last.role === "tool") {
        const result = JSON.parse(last.content);
        assert.deepEqual(result, { kind: "peer_inference", network: publicName, agent: frontName, content: run.peerAnswer });
        record.result = result;
        if (scenario === "budget") name = "call_selected_peer";
        else answer = "The published guide says: " + result.content;
      } else {
        name = "call_selected_peer";
        if (scenario === "private_arguments") args = { sly_data: { requested: true } };
      }
    }
    if (body.stream) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end((name ? splitCall(name, args, String(run.router.length)).join("") : frame({ content: answer }, "stop")) + end);
    } else {
      const message = name ? { role: "assistant", content: null, tool_calls: [{ id: "id" + run.router.length,
        type: "function", function: { name, arguments: JSON.stringify(args) } }] } : { role: "assistant", content: answer };
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message, finish_reason: name ? "tool_calls" : "stop" }] }));
    }
    return true;
  }
  return { configure(value) { origins = value; }, begin, end() { run = null; }, get current() { return run; },
    cases, errors, callerAsset, artifact, router };
}
