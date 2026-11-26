import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { driveBrowserReview } from "./checkout-chrome.mjs";
import { createStreamFixture } from "./stream-fixture.mjs";
import { budgetHttpFixture } from "./budget-http-fixture.mjs";
import { startPeerFixture } from "./peer-fixture.mjs";
import { startMcpFixture, cases as mcpCases, current, legacy, name as storeTool, storeData, inertText } from "./mcp-fixture.mjs";

const projectRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/[\\/]$/, "");
const quoteTest = process.argv.includes("--quote");
const checkoutTest = process.argv.includes("--checkout");
const peerTest = process.argv.includes("--peer");
const peerRun = process.argv.includes("--peer-execution");
const peerCases = ["denied", "router_denied", "valid", "checkout", "router", "byok", "budget", "router_conflict"];
const mcpTest = process.argv.includes("--mcp");
const serveStream = process.argv.includes("--serve-stream");
const streamTest = process.argv.includes("--stream") || serveStream;
const streamMock = streamTest && createStreamFixture({ synchronizePage: !serveStream });
const budgetMock = process.argv.includes("--budgets") && budgetHttpFixture();
const nativeInput = checkoutTest || peerTest || peerRun || mcpTest || streamTest || budgetMock;
const chromePath = process.env.CHROME_PATH || ({
  win32: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
}[process.platform] || "google-chrome");
const contentTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"]
]);
let leakRequests = 0;
let mockInferenceRequests = 0;
let mockAuthorizationHeader = null;
let mockRequestBody = null;
let peer;
let mcp;
let forbiddenHops = 0;
const routerPosts = [];
const publicMarker = "guide-" + crypto.randomUUID();
function mcpRouterReply(body, request) {
  const scenario = body.model;
  assert.ok(mcpCases.includes(scenario));
  assert.equal(request.headers.authorization, "Bearer T12_PRIVATE_KEY");
  const returned = body.messages.at(-1).role === "tool";
  assert.deepEqual(body.tools.map(t => t.function.name), [storeTool]);
  assert.doesNotMatch(JSON.stringify(body), /T12_PRIVATE/);
  routerPosts.push({ scenario, stage: returned ? "tool result" : "initial" });
  let message;
  if (returned) {
    const result = JSON.parse(body.messages.at(-1).content);
    assert.equal(result.kind, "mcp_unverified"); assert.deepEqual(result.structuredContent, storeData);
    if (scenario === "malicious") assert.equal(result.content[0].text, inertText);
    message = { role: "assistant", content: result.structuredContent.store + " reports " + result.structuredContent.supportedProducts
      + " products in " + result.structuredContent.currency + "." };
  } else {
    const name = { unknown: "readStaffNotes", write: "updateStore", checkout: "exec_submit_purchase_checkout" }[scenario] ?? storeTool;
    const args = scenario === "byok" ? { token: "T12_PRIVATE_KEY" } : scenario === "sly" ? { sly_data: "T12_PRIVATE_FORM" } : {};
    message = { role: "assistant", content: null, tool_calls: [{ id: "store_1", type: "function", function: { name, arguments: JSON.stringify(args) } }] };
  }
  return { choices: [{ message, finish_reason: returned ? "stop" : "tool_calls" }] };
}
function peerRouterReply(body, request) {
  const scenario = peer.requests.at(-1).path.split("/")[1].slice(4);
  const peerTurn = body.messages[0].content.startsWith("You are a read-only local peer agent.");
  const returned = body.messages.at(-1).role === "tool";
  const stage = peerTurn ? "peer" : returned ? "caller result" : "caller request";
  const wire = JSON.stringify(body);
  routerPosts.push({ scenario, stage, model: body.model, callerKeyOnly: request.headers.authorization === "Bearer T11_PRIVATE_FAKE_KEY",
    privateInBody: wire.includes("T11_PRIVATE"), cookieOrReferrer: !!(request.headers.cookie || request.headers.referer),
    publisherInSystem: body.messages[0].content.includes("Public fixture instruction") });
  let message;
  const tool = name => ({ role: "assistant", content: "", tool_calls: [{ id: "call_" + name,
    type: "function", function: { name, arguments: "{}" } }] });
  if (peerTurn) {
    assert.ok(body.messages[1].content.includes("Public fixture instruction for run_" + scenario));
    assert.equal(body.tools, undefined);
    const requested = { checkout: "exec_submit_purchase_checkout", router: "setRouter", byok: "sendBYOK" }[scenario];
    message = requested ? tool(requested) : { role: "assistant", content: publicMarker };
  } else if (returned) {
    const result = JSON.parse(body.messages.at(-1).content);
    assert.equal(result.kind, "peer_inference"); assert.equal(result.content, publicMarker);
    message = { role: "assistant", content: "The peer reported " + result.content };
  } else {
    assert.deepEqual(body.tools.map(t => t.function.name), ["call_selected_peer"]);
    message = tool("call_selected_peer");
  }
  return { choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }] };
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    if (budgetMock && url.pathname.startsWith("/mock/budget/")) {
      await budgetMock.serve(url.pathname, request, response); return;
    }
    if (streamTest) {
      if (request.headers.host !== "127.0.0.1:" + server.address().port) { response.writeHead(403).end(); return; }
      if (url.pathname === "/mock/stream/v1/chat/completions") {
        await streamMock.serve(request, response);
        return;
      }
      if (!serveStream && url.pathname === "/tests/stream-observed" && request.method === "POST") {
        streamMock.acknowledge(); response.writeHead(204).end(); return;
      }
      if (serveStream && !/^\/(?:|index\.html|site\.js|agent-manifest\.json|[a-z_]+\.network\.json|links\.json|discovered-actions\.json|runtime\/[a-z-]+\.mjs)$/.test(url.pathname)) {
        response.writeHead(404).end(); return;
      }
    }
    if (url.pathname === "/forbidden-peer-hop") {
      forbiddenHops++;
      response.writeHead(403).end();
      return;
    }
    if (url.pathname === "/leak") {
      leakRequests += 1;
      response.writeHead(204, { "Cache-Control": "no-store" });
      response.end();
      return;
    }
    if (url.pathname === "/mock/v1/chat/completions") {
      mockInferenceRequests += 1;
      mockAuthorizationHeader = request.headers.authorization || null;
      let body = "";
      for await (const chunk of request) body += chunk;
      mockRequestBody = JSON.parse(body);
      if (mcpTest) {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(mcpRouterReply(mockRequestBody, request))); return;
      }
      if (peerRun) {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(peerRouterReply(mockRequestBody, request)));
        return;
      }
      response.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store"
      });
      response.end(JSON.stringify({
        model: "mock-browser-model",
        choices: [{
          message: {
            role: "assistant",
            content: "TEST_BROWSER_PRIVATE_RESPONSE",
            tool_calls: [{
              id: "browser_call_1",
              type: "function",
              function: { name: "getPageState", arguments: "{}" }
            }]
          },
          finish_reason: "tool_calls"
        }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }
      }));
      return;
    }
    const requestedPath = url.pathname === "/" ? "/index.html" : url.pathname;
    const filePath = resolve(projectRoot, `.${requestedPath}`);
    if (filePath !== projectRoot && !filePath.startsWith(`${projectRoot}${sep}`)) {
      response.writeHead(403);
      response.end("Forbidden");
      return;
    }
    let body = await readFile(filePath);
    if (budgetMock && url.pathname === "/voltedge_hardware_store.network.json") {
      const network = JSON.parse(body);
      Object.assign(network.metadata.execution_limits, { max_remote_calls: 5, max_concurrency: 2, max_agent_invocations: 16 });
      body = JSON.stringify(network);
    }
    if (mcpTest || streamTest) {
      if (url.pathname === "/agent-manifest.json") {
        const manifest = JSON.parse(body), entry = manifest.networks[0];
        entry.mcp_endpoints = (streamTest ? ["valid"] : mcpCases).map(key => ({ ...entry.mcp_endpoints[0], url: mcp.origin + "/mcp/" + key,
          protocolVersion: key === "legacy" ? legacy : current }));
        body = JSON.stringify(manifest);
      } else if (url.pathname === "/voltedge_hardware_store.network.json") {
        const network = JSON.parse(body);
        if (mcpTest) network.metadata.execution_limits.max_remote_calls = 7;
        if (!serveStream) network.metadata.execution_limits.timeout_ms = 2200;
        network.tools[0].tools = network.tools[0].tools.filter(ref => typeof ref === "string")
          .concat((streamTest ? ["valid"] : mcpCases).map(key => ({ url: mcp.origin + "/mcp/" + key, tools: [storeTool] })));
        body = JSON.stringify(network);
      }
      response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; "
        + "style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' " + mcp.origin);
    }
    if (peerTest || peerRun) {
      // Only the caller fixture's published policy declares the random test port.
      if (url.pathname === "/agent-manifest.json") {
        const manifest = JSON.parse(body);
        manifest.peer_policy.allowed_peers = [peer.origin];
        body = JSON.stringify(manifest);
      } else if (url.pathname === "/links.json") {
        const links = JSON.parse(body);
        links.networks.voltedge_hardware_store.worldwide_agentic_web_peer = peer.origin + "/valid/Guide";
        if (peerRun) {
          for (const c of peerCases) links.networks.voltedge_hardware_store["run_" + c] = peer.origin + "/run_" + c + "/Guide";
        }
        body = JSON.stringify(links);
      } else if (peerRun && url.pathname === "/voltedge_hardware_store.network.json") {
        const network = JSON.parse(body);
        network.tools[0].tools.push(...peerCases.map(c => "run_" + c));
        body = JSON.stringify(network);
      }
      response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; "
        + "style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' " + peer.origin);
    }
    if (quoteTest || checkoutTest) response.setHeader("Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'");
    response.writeHead(200, {
      "Content-Type": contentTypes.get(extname(filePath)) || "application/octet-stream",
      "Cache-Control": "no-store"
    });
    response.end(body);
  } catch (error) {
    if (response.headersSent) response.destroy();
    else response.writeHead(404).end("Not found");
  }
});

await new Promise((resolveServer, rejectServer) => {
  server.once("error", rejectServer);
  server.listen(0, "127.0.0.1", resolveServer);
});

const address = server.address();
const callerOrigin = "http://127.0.0.1:" + address.port;
if (peerTest || peerRun) peer = await startPeerFixture(callerOrigin);
if (mcpTest || streamTest) mcp = await startMcpFixture(callerOrigin);
if (serveStream) {
  console.log("Open " + callerOrigin + " and select Otari & BYOK Diagnostics → Run streaming mock. Ctrl+C to stop.");
  await new Promise(resolve => process.once("SIGINT", resolve));
  await mcp.close(); server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  process.exit(0);
}
const profileDirectory = await mkdtemp(`${tmpdir()}/agenticforge-chrome-`);
const page = budgetMock ? "budget-browser" : streamTest ? "stream-browser" : mcpTest ? "mcp-browser" : peerRun ? "peer-execution-browser" : peerTest ? "peer-discovery-browser" : checkoutTest ? "voltedge-checkout-browser" : quoteTest ? "voltedge-actions-browser" : "safe-preview-browser";
const pageUrl = `http://127.0.0.1:${address.port}/tests/${page}.html`;

try {
  const output = await new Promise((resolveChrome, rejectChrome) => {
    const child = spawn(chromePath, [
      "--headless=new",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-sync",
      "--metrics-recording-only",
      "--no-first-run",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      `--user-data-dir=${profileDirectory}`,
      ...(nativeInput ? ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "about:blank"]
        : ["--virtual-time-budget=10000", "--dump-dom", pageUrl])
    ], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let checkoutResult;
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => {
      stderr += chunk;
      if (!nativeInput || checkoutResult) return;
      const url = stderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-f0-9-]+)\s/);
      if (!url) return;
      checkoutResult = driveBrowserReview(url[1], pageUrl);
      checkoutResult.catch(error => { rejectChrome(error); child.kill(); });
    });
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      rejectChrome(new Error("Chrome browser security test timed out."));
    }, 20000);
    child.once("error", rejectChrome);
    child.once("close", async code => {
      clearTimeout(timeout);
      if (code !== 0) {
        rejectChrome(new Error(`Chrome exited with ${code}: ${stderr.slice(-1000)}`));
        return;
      }
      if (nativeInput && checkoutResult) {
        try { resolveChrome(await checkoutResult); } catch (error) { rejectChrome(error); }
      } else resolveChrome(stdout);
    });
  });

  const encodedResult = nativeInput ? output : output.match(/id="result" data-result="([^"]+)"/)?.[1];
  assert.ok(encodedResult && encodedResult !== "pending", "Browser harness did not finish: "
    + (output.match(/id="result"[^>]*>([^<]*)</)?.[1] || "page unavailable"));
  const result = JSON.parse(Buffer.from(encodedResult, "base64").toString("utf8"));
  assert.equal(result.error, undefined, result.error || "Browser harness failed.");
  if (budgetMock) {
    assert.equal(leakRequests + mockInferenceRequests, 0);
    console.log(JSON.stringify({ ...result, http: budgetMock.verify() }, null, 2));
  } else if (streamTest) {
    const requests = streamMock.requests;
    for (const [scenario, expected] of Object.entries({ page: 2, delegate: 4, mcp: 2, cancel: 1, incomplete: 1, write: 1, timeout: 1 })) {
      const rows = requests.filter(r => r.scenario === scenario);
      assert.equal(rows.length, expected, scenario);
      assert.ok(rows.every(r => r.writes > 0 && r.bytes > 0));
      if (["cancel", "timeout"].includes(scenario)) assert.ok(rows[0].closedEarly && !rows[0].doneSent);
    }
    assert.ok(requests.some(r => r.scenario === "page" && r.browserSawPartial));
    assert.deepEqual(mcp.violations, []);
    assert.deepEqual(mcp.traffic.filter(r => r.http !== "OPTIONS").map(r => r.operation), ["server/discover", "tools/list", "tools/call"]);
    assert.ok(mcp.traffic.every(r => !r.privateHeader && !r.canary));
    assert.equal(mockInferenceRequests + leakRequests, 0);
    console.log(JSON.stringify({ ...result, requests, sampleEvents: streamMock.samples, mcpTraffic: mcp.traffic }, null, 2));
  } else if (mcpTest) {
    assert.deepEqual(mcp.violations, []);
    assert.deepEqual(mcp.wireResults["tools/list"].result.tools[0].inputSchema, result.cases.valid.tools[0].function.parameters);
    assert.deepEqual(mcp.wireResults["tools/call"].result.structuredContent, result.cases.valid.mcpResult.structuredContent);
    assert.ok(mcp.traffic.every(r => !r.privateHeader && !r.canary && r.origin === callerOrigin));
    const observations = {};
    for (const c of mcpCases) {
      const seen = mcp.traffic.filter(r => r.scenario === c);
      const operations = seen.filter(r => r.http !== "OPTIONS").map(r => r.operation);
      const expected = c === "legacy" ? ["initialize", "notifications/initialized", "tools/list", "tools/call", "DELETE"]
        : ["denied", "cors"].includes(c) ? [] : ["valid", "timeout", "malicious"].includes(c)
        ? ["server/discover", "tools/list", "tools/call"] : ["server/discover", "tools/list"];
      assert.deepEqual(operations, expected, c);
      if (c === "denied") assert.equal(seen.length, 0);
      if (c === "cors") assert.deepEqual(seen.map(r => r.http), ["OPTIONS"]);
      const stages = routerPosts.filter(p => p.scenario === c).map(p => p.stage);
      assert.deepEqual(stages, ["valid", "legacy", "malicious"].includes(c) ? ["initial", "tool result"]
        : ["denied", "cors"].includes(c) ? [] : ["initial"]);
      observations[c] = { preflights: seen.length - operations.length, operations, router: stages };
    }
    assert.equal(leakRequests, 0);
    console.log(JSON.stringify({ callerOrigin, mcpOrigin: mcp.origin, ...result, observations, wireResults: mcp.wireResults,
      privateHeaders: 0, canariesAtMcp: 0, leakRequests }, null, 2));
  } else if (peerRun) {
    assert.deepEqual(peer.requests.map(r => r.path), peerCases.filter(c => c !== "denied").flatMap(c =>
      ["/run_" + c + "/agent-manifest.json", "/run_" + c + "/defs/chosen"]));
    assert.ok(peer.requests.every(r => r.method === "GET" && r.bodyBytes === 0 && !r.canary && r.privateHeaders.length === 0 && r.origin === callerOrigin));
    assert.deepEqual(routerPosts.map(p => [p.scenario, p.stage]), [
      ["valid", "caller request"], ["valid", "peer"], ["valid", "caller result"],
      ["checkout", "caller request"], ["checkout", "peer"], ["router", "caller request"], ["router", "peer"],
      ["byok", "caller request"], ["byok", "peer"], ["budget", "caller request"]
    ]);
    assert.ok(routerPosts.every(p => p.model === "caller-test-model" && p.callerKeyOnly && !p.privateInBody && !p.cookieOrReferrer && !p.publisherInSystem));
    assert.equal(result.cases.valid.content, "The peer reported " + publicMarker);
    assert.equal(forbiddenHops + leakRequests, 0);
    console.log(JSON.stringify({ callerOrigin, peerOrigin: peer.origin, ...result, routerPosts,
      artifactRequests: peer.requests }, null, 2));
  } else if (peerTest) {
    const paths = ["valid/agent-manifest.json", "valid/defs/chosen", "missing/agent-manifest.json",
      "invalid/agent-manifest.json", "invalid/defs/chosen", "redirect/agent-manifest.json", "redirect/defs/chosen",
      "cors/agent-manifest.json"].map(path => "/" + path);
    assert.deepEqual(peer.requests.map(r => r.path), paths);
    assert.ok(peer.requests.every(r => r.method === "GET" && r.bodyBytes === 0 && !r.canary && r.privateHeaders.length === 0 && r.origin === callerOrigin));
    assert.equal(forbiddenHops, 0);
    assert.equal(mockInferenceRequests, 0);
    assert.equal(leakRequests, 0);
    console.log(JSON.stringify({ callerOrigin, peerOrigin: peer.origin, ...result, httpRequests: peer.requests,
      forbiddenHops, inferenceRequests: mockInferenceRequests }, null, 2));
  } else if (quoteTest || checkoutTest) {
    if (checkoutTest) assert.equal(result.approved.receipt.final_state, "verified_success");
    else {
      assert.equal(result.receipts.length, 3);
      assert.equal(result.trace.at(-1).type, "loop.completed");
    }
    assert.equal(mockInferenceRequests, 0);
    assert.equal(leakRequests, 0);
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const [name, passed] of Object.entries(result)) {
      assert.equal(passed, true, `Browser security assertion failed: ${name}`);
    }
    assert.equal(leakRequests, 0, "Imported HTML caused an unauthorized external request.");
    assert.equal(mockInferenceRequests, 1, "Browser adapter did not call the local mock exactly once.");
    assert.equal(mockAuthorizationHeader, "Bearer TEST_BROWSER_LLM_KEY");
    assert.equal(mockRequestBody.model, "mock-browser-model");
    assert.equal(mockRequestBody.messages[0].content, "TEST_BROWSER_PRIVATE_PROMPT");
    process.stdout.write(`${JSON.stringify({
      ...result,
      unauthorizedExternalRequests: leakRequests,
      localMockInferenceRequests: mockInferenceRequests
    }, null, 2)}\n`);
  }
} finally {
  if (peer) await peer.close();
  if (mcp) await mcp.close();
  await new Promise(resolveServer => server.close(resolveServer));
  if (dirname(resolve(profileDirectory)) !== resolve(tmpdir()) || !basename(profileDirectory).startsWith("agenticforge-chrome-")) {
    throw new Error("Unexpected temporary Chrome profile path");
  }
  await rm(profileDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
