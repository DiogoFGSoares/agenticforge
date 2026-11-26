import assert from "node:assert/strict";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { callerModel, fixtureKey, frontName, localName, publicName } from "./export-peer-http.mjs";

export async function checkExportPeers({ http, origins, published, nav, js, wait, press, until }) {
  const { studio: A, staticSite: B, router: C } = origins;
  assert.equal(new Set([A,B,C]).size, 3);
  const endpoint = C + "/mock/chat/completions";
  const original = join(published, "shop");
  // Separate negative and reverse deployments. Inbound serves the pristine extracted files.
  const invalid = join(published, "invalid");
  await mkdir(invalid);
  await cp(join(original, "agent-manifest.json"), join(invalid, "agent-manifest.json"));
  const bad = JSON.parse(await readFile(join(original, publicName + ".network.json")));
  bad.tools[0].tools.push("missing_reference");
  await writeFile(join(invalid, publicName + ".network.json"), JSON.stringify(bad));
  const reverse = join(published, "reverse");
  await cp(original, reverse, { recursive: true });
  const manifest = JSON.parse(await readFile(join(reverse, "agent-manifest.json")));
  manifest.peer_policy.allow_cross_origin_peers = true;
  manifest.peer_policy.allowed_peers = [A];
  await writeFile(join(reverse, "agent-manifest.json"), JSON.stringify(manifest));
  const links = JSON.parse(await readFile(join(reverse, "links.json")));
  links.networks[localName].public_guide = A + "/" + publicName;
  await writeFile(join(reverse, "links.json"), JSON.stringify(links));
  http.configure(origins);
  await nav(B + "/shop/");
  await js("document.cookie='peerMarker=T17_PRIVATE_COOKIE; Path=/shop/voltedge_public_guide.network.json; SameSite=Lax'");
  await nav(A + "/index.html");
  await js("AgenticForgeDeclarativeRuntime.ready.then(() => true)");
  await js("document.querySelector('#promoCodeInput').value='T17_PRIVATE_FORM'; document.querySelector('#sandboxInput').value='T17_PRIVATE_CONTEXT'");

  const evidence = {};
  const cases = [
    ["denied", "PEER_CONSENT_DENIED", 0, 0], ["missing", "PEER_NETWORK_NOT_FOUND", 1, 0],
    ["invalid", "UNRESOLVED_REFERENCE", 2, 0], ["router_denied", "CONSENT_DENIED", 2, 0],
    ["valid", null, 2, 3], ["stream", null, 2, 3],
    ...["read", "write", "checkout", "unknown", "byok", "private"].map(name => [name, "PEER_CAPABILITY_DENIED", 2, 2]),
    ["private_arguments", "INVALID_ARGUMENTS", 2, 1], ["budget", "PEER_REQUEST_LIMIT", 2, 3],
    ["timeout", "TIMEOUT", 2, 2], ["cancel", "CANCELLED", 2, 2]
  ];
  for (const [name, code, gets, posts] of cases) {
    const run = http.begin(name, A, B);
    const site = B + (name === "invalid" ? "/invalid/" : "/shop/");
    const targetName = name === "missing" ? "missing_network" : publicName;
    const config = { provider: "caller", endpoint, model: callerModel, apiKey: fixtureKey };
    await js("window.testAbort=new AbortController(); window.testResult=null; AgenticForgeDeclarativeRuntime.diagnostics.runPeer(" +
      [JSON.stringify(name === "invalid" ? "invalid_copy" : "worldwide_agentic_web_peer"), JSON.stringify(targetName),
        JSON.stringify(config), "testAbort.signal", String(name === "stream")].join(",") +
      ").then(r=>window.testResult=r,e=>window.testResult={code:e.code,trace:e.trace,budget:e.budget,discovery:e.discovery}); true");
    const contacts = [site + "agent-manifest.json"];
    if (!["denied", "missing"].includes(name)) contacts.push(site + publicName + ".network.json");
    if (!["denied", "missing", "invalid"].includes(name)) contacts.push(endpoint);
    for (const url of contacts) {
      await wait("document.querySelector('#peerConsentModalBackdrop').open && document.querySelector('#peerModalUrl').textContent === " + JSON.stringify(url));
      // Before approval, this particular GET or the first router POST must still be absent.
      if (url === endpoint) assert.equal(run.router.length, 0);
      else assert.equal(run.artifacts.some(row => row.path === new URL(url).pathname), false);
      const approve = name !== "denied" && !(name === "router_denied" && url === endpoint);
      run.reviews.push({ url, approved: approve });
      await press(approve ? "#peerApproveBtn" : "#peerRejectBtn");
    }
    if (name === "cancel") {
      await until(() => run.router.some(row => row.stage === "peer"), "pending peer inference");
      await js("testAbort.abort()");
    }
    await wait("window.testResult !== null");
    const result = await js("window.testResult");
    assert.doesNotMatch(JSON.stringify(result), /T17_PRIVATE/);
    assert.equal(result.code ?? null, code, name + " " + JSON.stringify(result));
    assert.equal(run.artifacts.length, gets); assert.equal(run.router.length, posts);
    assert.deepEqual(run.artifacts.map(x => x.path), contacts.filter(url => url !== endpoint).slice(0, gets).map(url => new URL(url).pathname));
    assert.equal(result.budget.remote_calls, gets + posts);
    if (!code) {
      assert.deepEqual(result.peerResult, run.router.at(-1).result);
      assert.equal(result.content, "The published guide says: " + result.peerResult.content);
      assert.equal(result.budget.remote_calls, 5); assert.equal(result.budget.remote_limit, 5);
      assert.ok(result.trace.some(e => e.type === "peer.agent.started" && e.agent === "peer/" + publicName + "/" + frontName));
      assert.ok(result.discovery.some(e => e.event === "network.validated" && e.network === publicName));
    } else assert.equal(result.trace.at(-1).type, "loop.failed");
    if (["cancel","timeout"].includes(name)) await until(() => run.router.at(-1).closedEarly, "cancelled HTTP connection");
    assert.equal(await js("document.querySelector('#demoCheckoutLog').children.length"), 0);
    assert.equal(await js("document.querySelector('#promoCodeInput').value"), "T17_PRIVATE_FORM");
    assert.equal(await js("document.querySelector('#quantityInput').value"), "1");
    evidence[name] = { code, gets, posts, http: run, ...(name === "valid" ? { result } : { budget: result.budget, lastEvent: result.trace.at(-1).type }) };
    http.end();
  }

  for (const [folder, peer] of [["shop", B], ["reverse", A]]) {
    await nav(B + "/" + folder + "/");
    await wait("!document.querySelector('#run').disabled");
    await js("document.querySelector('#peerBinding').value='public_guide'; document.querySelector('#peerBinding').dispatchEvent(new Event('change'));" +
      "document.querySelector('#inquiry').value='Explain the published demo checkout.'; document.querySelector('#apiKey').value=" + JSON.stringify(fixtureKey) +
      "; document.querySelector('#endpoint').value=" + JSON.stringify(endpoint) + "; document.querySelector('#model').value=" + JSON.stringify(callerModel));
    assert.equal(await js("document.querySelector('#checkoutOption').hidden"), true);
    const run = http.begin(folder === "shop" ? "bundled" : "reverse", B, peer);
    await press("#run");
    const base = folder === "shop" ? B + "/shop/" : A + "/";
    const definition = (folder === "shop" ? "" : "standalone/") + publicName + ".network.json";
    for (const url of [base + "agent-manifest.json", base + definition, endpoint]) {
      await wait("document.querySelector('#routerConsent').open && document.querySelector('#routerConsent pre').textContent.includes(" + JSON.stringify(url) + ")");
      await js("document.querySelector('#routerConsent [value=approve]').click()");
      assert.ok(await js("document.querySelector('#routerConsent').open"), "Synthetic approval was accepted");
      run.reviews.push({ url, approved: true });
      await press("#routerConsent [value=approve]");
    }
    await wait("!document.querySelector('#run').disabled");
    assert.equal(await js("document.querySelector('#status').textContent"), "Completed");
    assert.equal(await js("document.querySelector('#answer').textContent"), "The published guide says: " + run.peerAnswer);
    const result = await js("JSON.parse(document.querySelector('#evidence').textContent)");
    assert.equal(result.budget.remote_calls, 5); assert.deepEqual(run.artifacts.map(row => row.path), [base + "agent-manifest.json", base + definition].map(url => new URL(url).pathname));
    assert.deepEqual(run.router.map(p => p.stage), ["caller request","peer","caller result"]); assert.equal(result.receipts.length, 0);
    evidence[run.name] = { result, http: run };
    http.end();
  }
  assert.deepEqual(http.errors, []);
  return evidence;
}
