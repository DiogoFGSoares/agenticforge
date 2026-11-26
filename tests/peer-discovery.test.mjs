import test from "node:test";
import assert from "node:assert/strict";
import { loadAndValidateLocalNetwork, isValidatedLoadResult } from "../runtime/declarative-loader.mjs";
import { createDeclarativeExecutor } from "../runtime/declarative-executor.mjs";
import { discoverPeer, PeerDiscoveryError, isValidatedPeer } from "../runtime/peer-discovery.mjs";
import { peerManifest, peerNetwork } from "./peer-fixture.mjs";

const A = "https://caller.example", B = "https://peer.example", C = "https://files.example";
const manifestUrl = B + "/agents/agent-manifest.json", definitionUrl = B + "/agents/defs/chosen";
const json = value => Response.json(value);
async function setup({ target = B + "/agents/Guide", allow = [B], policy = {}, manifest = peerManifest(), network = peerNetwork() } = {}) {
  const local = { manifest_version: "0.2", site_name: "Caller",
    peer_policy: { allowed_peers: allow, ...policy }, llm_router: { default_model: "caller-model" },
    networks: [{ name: "Caller", front_man: "Front", hocon: "caller.json", links: "links.json" }] };
  const docs = { "agent-manifest.json": local, "caller.json": peerNetwork("Caller", "Front"),
    "links.json": { version: 1, networks: { Caller: { directory: target } } } };
  const caller = await loadAndValidateLocalNetwork({ baseUrl: A + "/index.html", fetchImpl:
    async url => json(docs[new URL(url).pathname.slice(1)]) });
  const calls = [], reviews = [];
  const routes = new Map([[manifestUrl, () => json(manifest)], [definitionUrl, () => json(network)]]);
  const opts = { caller, reference: "directory",
    confirmContact: async review => { reviews.push(review); return true; },
    fetchImpl: async (url, init) => { calls.push({ url, init }); return routes.get(url)?.() ?? new Response(null, { status: 404 }); } };
  return { caller, manifest, network, calls, reviews, routes, run: overrides => discoverPeer({ ...opts, ...overrides }) };
}
function fails(code) {
  return error => error instanceof PeerDiscoveryError && error.code === code && error.trace.at(-1).code === code;
}

test("approved symbolic link resolves the precise site base, named second entry and public data only", async () => {
  const s = await setup();
  const result = await s.run({ apiKey: "T10_PRIVATE", sly_data: { note: "T10_PRIVATE" }, messages: ["T10_PRIVATE"],
    headers: { Authorization: "T10_PRIVATE" } });
  assert.equal(result.status, "validated");
  assert.equal(result.siteBase, B + "/agents/");
  assert.equal(result.validation.frontMan, "GuideAgent");
  assert.deepEqual(s.calls.map(x => x.url), [manifestUrl, definitionUrl]);
  assert.deepEqual(s.reviews.map(x => [x.origin, x.network, x.url]), [[B, "Guide", manifestUrl], [B, "Guide", definitionUrl]]);
  assert.ok(s.reviews.every(x => x.purpose && x.siteBase === result.siteBase));
  for (const { init } of s.calls) {
    assert.equal(init.method, "GET"); assert.equal(init.mode, "cors"); assert.equal(init.redirect, "manual");
    assert.equal(init.credentials, "omit"); assert.equal(init.referrerPolicy, "no-referrer");
    assert.deepEqual(init.headers, { Accept: "application/json" }); assert.equal(init.body, undefined);
  }
  assert.equal(JSON.stringify([s.calls, result.trace]).includes("T10_PRIVATE"), false);
  assert.equal(isValidatedPeer(result), true); assert.equal(isValidatedPeer({ ...result }), false);
  assert.ok(Object.isFrozen(result.definition.tools[0]));
  assert.equal(isValidatedLoadResult(result), false);
  assert.throws(() => createDeclarativeExecutor({ validatedNetwork: result }));
  assert.equal(s.caller.manifest.llm_router.default_model, "caller-model");
  assert.equal(result.llm_router, undefined);
});

test("explicit allowlisted peer and explicit name for a legacy site base both resolve", async () => {
  const s = await setup({ target: B + "/agents/" });
  await assert.rejects(s.run(), fails("UNRESOLVED_REFERENCE"));
  await s.run({ networkName: "Guide" });
  await s.run({ reference: B + "/agents/Guide" });
  await assert.rejects(s.run({ reference: B + "/agents/Guide", networkName: "Other" }), fails("NETWORK_NAME_MISMATCH"));
  assert.equal(s.calls.length, 4);
});

test("untrusted caller, unsupported URL, unbound symbol and unauthorized origin never reach consent or fetch", async () => {
  const s = await setup();
  for (const reference of ["undeclared", "constructor", "javascript:void(0)", "http://peer.example/Guide",
    "https://user:password@peer.example/agents/Guide", B + "/agents/Guide?token=T10_PRIVATE"]) {
    await assert.rejects(s.run({ reference }), fails("UNRESOLVED_REFERENCE"));
  }
  await assert.rejects(s.run({ caller: { ...s.caller } }), fails("INVALID_CALLER"));
  await assert.rejects(s.run({ reference: C + "/Guide" }), fails("PEER_NOT_AUTHORIZED"));
  const disabled = await setup({ policy: { allow_cross_origin_peers: false } });
  await assert.rejects(disabled.run(), fails("PEER_NOT_AUTHORIZED"));
  assert.equal(disabled.calls.length, 0); assert.equal(s.calls.length + s.reviews.length, 0);
});

test("refusal and missing explicit reviewer prevent the first contact", async () => {
  const s = await setup();
  for (const answer of [undefined, () => false, () => ({ approved: true })]) {
    await assert.rejects(s.run({ confirmContact: answer }), fails("PEER_CONSENT_DENIED"));
  }
  assert.equal(s.calls.length, 0);
});

test("missing exact case-sensitive network name does not fall back", async () => {
  const s = await setup(); await assert.rejects(s.run({ reference: B + "/agents/guide" }), fails("PEER_NETWORK_NOT_FOUND"));
  assert.deepEqual(s.calls.map(x => x.url), [manifestUrl]);
});

for (const [label, phase, code, mutate] of [
  ["malformed manifest JSON", "manifest", "INVALID_PEER_MANIFEST", () => new Response("{")],
  ["duplicate networks", "manifest", "INVALID_PEER_MANIFEST", () => { const m = peerManifest(); m.networks.push(m.networks[1]); return json(m); }],
  ["script as definition URL", "manifest", "INVALID_PEER_MANIFEST", () => { const m = peerManifest(); m.networks[1].hocon = "javascript:void(0)"; return json(m); }],
  ["invalid definition JSON", "definition", "INVALID_PEER_NETWORK", () => new Response("not json")],
  ["front agent missing", "definition", "FRONT_AGENT_NOT_FOUND", () => { const n = peerNetwork(); n.tools[0].name = "X"; return json(n); }],
  ["unresolved tool", "definition", "UNRESOLVED_REFERENCE", () => { const n = peerNetwork(); n.tools[0].tools = ["getPageState"]; return json(n); }],
  ["mismatched network identity", "definition", "NETWORK_NAME_MISMATCH", () => json(peerNetwork("Other"))],
  ["blocked CORS or transport", "manifest", "PEER_CORS_OR_NETWORK", () => { throw new TypeError("T10_PRIVATE"); }],
  ["oversized content length", "manifest", "PEER_TOO_LARGE", () => new Response("{}", { headers: { "Content-Length": 1_000_000 } })],
  ["oversized streamed body", "definition", "PEER_TOO_LARGE", () => new Response(new Uint8Array(270_000))],
  ["opaque redirect", "definition", "REDIRECT_NOT_AUTHORIZED", () => ({ type: "opaqueredirect" })]
]) {
  test(label + " produces a structured redacted error", async () => {
    const s = await setup(); s.routes.set(phase === "manifest" ? manifestUrl : definitionUrl, mutate);
    await assert.rejects(s.run(), error => fails(code)(error) && !JSON.stringify(error.toJSON()).includes("T10_PRIVATE"));
    assert.equal(s.calls.length, phase === "manifest" ? 1 : 2);
  });
}

test("an absolute hocon on another origin requires caller permission and fresh consent", async () => {
  const url = C + "/published/record";
  const m = peerManifest(); m.networks[1].hocon = url;
  const blocked = await setup({ manifest: m });
  await assert.rejects(blocked.run(), fails("PEER_NOT_AUTHORIZED")); assert.equal(blocked.calls.length, 1);
  const s = await setup({ manifest: m, allow: [B, C] }); s.routes.set(url, () => json(peerNetwork()));
  await assert.rejects(s.run({ confirmContact: r => r.origin === B }), fails("PEER_CONSENT_DENIED"));
  assert.equal(s.calls.length, 1);
  await s.run(); assert.equal(s.reviews.at(-1).origin, C); assert.equal(s.calls.at(-1).url, url);
});

test("visible redirect destinations are checked and reviewed before any contact", async () => {
  const dest = C + "/published/record";
  const s = await setup(); s.routes.set(definitionUrl, () => Response.redirect(dest));
  await assert.rejects(s.run(), fails("REDIRECT_NOT_AUTHORIZED"));
  assert.equal(s.calls.length, 2);
  const ok = await setup({ allow: [B, C] });
  ok.routes.set(definitionUrl, () => Response.redirect(dest)); ok.routes.set(dest, () => json(peerNetwork()));
  await ok.run(); assert.deepEqual(ok.reviews.map(x => x.origin), [B, B, C]);
});

test("redirect limit stops a chain even when the same origin is allowed", async () => {
  const s = await setup(); s.routes.set(definitionUrl, () => Response.redirect(definitionUrl));
  await assert.rejects(s.run(), fails("PEER_REDIRECT_LIMIT"));
  assert.equal(s.calls.length, 4);
});

test("optional link and action descriptions are validated as data without inheriting tools or following links", async () => {
  const m = peerManifest(), n = peerNetwork();
  Object.assign(m.networks[1], { links: "./links", discovered_actions: "./actions" });
  m.peer_policy = { allowed_peers: [C] }; n.tools[0].tools = ["nested"];
  const s = await setup({ manifest: m, network: n });
  s.routes.set(B + "/agents/links", () => json({ version: 1, networks: { Guide: { nested: C + "/Child" } } }));
  s.routes.set(B + "/agents/actions", () => json({ schema_version: "1.0", hitl_threshold: 0.65, actions: [] }));
  const r = await s.run(); assert.deepEqual(r.validation.linkNames, ["nested"]);
  assert.deepEqual(s.reviews.map(x => x.resource), ["manifest", "definition", "links", "actions"]);
  assert.deepEqual(r.validation.runtimeToolNames, []);
});

test("allowlisted absolute references inside definitions stay inert and cannot expand the caller policy", async () => {
  const m = peerManifest(), n = peerNetwork();
  m.peer_policy = { allowed_peers: [C] };
  n.tools[0].tools = [C + "/agents/Child"];
  n.metadata.execution_limits = { timeout_ms: 1_000_000, max_composition_depth: 99, max_agent_invocations: 999, max_remote_calls: 100 };
  const s = await setup({ manifest: m, network: n });
  const result = await s.run();
  assert.deepEqual(result.validation.linkNames, [C + "/agents/Child"]);
  assert.equal(s.calls.length, 2); assert.equal(s.caller.network.metadata.execution_limits, undefined);
  assert.deepEqual(s.caller.manifest.peer_policy.allowed_peers, [B]);
  await assert.rejects(s.run({ reference: C + "/agents/Child" }), fails("PEER_NOT_AUTHORIZED"));
  assert.equal(s.calls.length, 2);
});

test("all four permitted artifacts and two reviewed redirects fit the six-request ceiling", async () => {
  const m = peerManifest();
  Object.assign(m.networks[1], { hocon: "/objects/chosen", links: "links", discovered_actions: "actions" });
  const s = await setup({ manifest: m });
  s.routes.set(B + "/objects/chosen", () => Response.redirect(B + "/hop"));
  s.routes.set(B + "/hop", () => Response.redirect(definitionUrl));
  s.routes.set(B + "/agents/links", () => json({ version: 1, networks: {} }));
  s.routes.set(B + "/agents/actions", () => json({ schema_version: "1.0", actions: [] }));
  await s.run();
  assert.equal(s.calls.length, 6); assert.equal(s.reviews.length, 6);
});

test("global timeout covers pending consent, a stalled fetch and a stalled stream", async () => {
  const s = await setup(); let approve;
  await assert.rejects(s.run({ timeoutMs: 12, confirmContact: () => new Promise(r => { approve = r; }) }), fails("PEER_TIMEOUT"));
  approve(true); await Promise.resolve(); assert.equal(s.calls.length, 0);
  await assert.rejects(s.run({ timeoutMs: 10, fetchImpl: () => new Promise(() => {}) }), fails("PEER_TIMEOUT"));
  s.routes.set(manifestUrl, () => new Response(new ReadableStream({ start() {} })));
  await assert.rejects(s.run({ timeoutMs: 10 }), fails("PEER_TIMEOUT"));
});
