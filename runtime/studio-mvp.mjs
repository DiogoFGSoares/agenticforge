import { validateStandalone } from "./standalone-export.mjs";
import { createDeclarativeExecutor } from "./declarative-executor.mjs";
import { discoverPeer, resolvePeerTarget } from "./peer-discovery.mjs";
import { createLlmAdapter, MAX_RUN_REQUESTS } from "./llm-adapter.mjs";
import { openExecutionBudget } from "./execution-budget.mjs";

const labels = [
  "Two or more agents and manifest · structure",
  "Default inference and optional BYOK · configuration",
  "Grounded site actions · local read",
  "Peer discovery · bundled artifacts",
  "Router-only credential disclosure · mock transport",
  "Private context policy · structure",
  "Fail-closed and bounded execution · local probes"
];
const result = (status, reason, evidence) => ({ status, reason, evidence });
const pending = reason => result("NOT TESTED", reason, "No probe executed.");
const pass = (reason, evidence) => result("PASS", reason, evidence);
const fail = (reason, evidence) => result("FAIL", reason, evidence);
const explain = error => error.code || error.message;

export function pendingChecks(reason) {
  return labels.map(label => ({ label, ...pending(reason) }));
}

export function blockedChecks(reason) {
  const checks = pendingChecks("A validated generated target is required.");
  Object.assign(checks[0], fail("Target validation failed.", reason));
  return checks;
}

export function dispatchReviewedTool(session, path, name, args) {
  function visit(index) {
    if (index === path.length) return session.dispatch(name, args);
    return session.delegate(path[index], () => visit(index + 1));
  }
  return visit(0);
}

async function expectRejection(operation, codes) {
  try { await operation(); }
  catch (error) {
    if (codes.includes(error.code)) return error.code;
    throw error;
  }
  throw new Error("Expected " + codes.join(" or ") + ", operation was accepted.");
}

// Every transport in the diagnostic is either an injected mock or the package reader.
async function credentialProbe() {
  const endpoint = "https://router.invalid/chat/completions";
  const key = crypto.randomUUID();
  const config = { provider: "local-probe", endpoint, model: "mock", apiKey: key };
  let calls = 0;
  const adapter = createLlmAdapter({ fetchImpl: async (url, options) => {
    calls++;
    if (url !== endpoint || new Headers(options.headers).get("Authorization") !== "Bearer " + key ||
        options.body.includes(key) || options.credentials !== "omit" || options.redirect !== "manual") {
      throw new Error("Unexpected mock disclosure.");
    }
    return Response.json({ choices: [{ message: { role: "assistant", content: "mock" }, finish_reason: "stop" }] });
  } });
  const grant = () => adapter.authorizeDestination({ endpoint, userApproved: true, allowCredentials: true });
  const messages = [{ role: "user", content: "Local diagnostic" }];
  const code = await expectRejection(() => adapter.infer({ config: { ...config, endpoint: "https://peer.invalid/probe" },
    messages, authorization: grant() }), ["DESTINATION_NOT_AUTHORIZED"]);
  if (calls !== 0) throw new Error("Wrong destination reached the mock transport.");
  await adapter.infer({ config, messages, authorization: grant() });
  if (calls !== 1) throw new Error("Expected one authorized mock call.");
  return pass("Synthetic key sent only to the approved mock router.", code + " before transport; 1 mock call, 0 HTTP requests.");
}

function validateVariant(bundle, change) {
  const files = new Map(bundle.files);
  const { manifestEntry, manifestUrl, selectedNetwork } = bundle.validated;
  const path = new URL(manifestEntry.hocon, manifestUrl).pathname.split("/").pop();
  const variant = JSON.parse(files.get(path));
  change(variant);
  files.set(path, JSON.stringify(variant));
  return validateStandalone(files, selectedNetwork === "voltedge_hardware_store");
}

export async function runStudioDrill(bundle, registry, kind) {
  const { validated } = bundle;
  if (kind === "malformed") {
    return expectRejection(() => validateVariant(bundle, v => { v.metadata.front_man = "Absent_Front"; }), ["FRONT_AGENT_MISMATCH"]);
  }
  if (kind === "cycle") {
    return expectRejection(async () => {
      const cyclic = await validateVariant(bundle, v => { v.tools.find(a => a.name === v.metadata.front_man).tools.push(v.metadata.front_man); });
      const session = createDeclarativeExecutor({ validatedNetwork: cyclic.validated, toolRegistry: registry }).openAgentSession();
      try { await session.delegate(validated.validation.frontMan, () => {}); } finally { session.close(); }
    }, ["DELEGATION_CYCLE"]);
  }
  if (kind === "budget") {
    // Isolate the diagnostic lease from any active session using this target.
    const lease = openExecutionBudget({ ...validated, manifestUrl: "https://budget.invalid/" + crypto.randomUUID() + "/" });
    try {
      return await expectRejection(() => {
        for (let i = 0; i <= MAX_RUN_REQUESTS; i++) lease.charge("router", "local-probe");
      }, ["LLM_CALL_LIMIT_EXCEEDED", "REMOTE_CALL_LIMIT_EXCEEDED"]);
    } finally { lease.close(); }
  }
  if (kind === "origin") {
    let contacts = 0;
    const code = await expectRejection(() => discoverPeer({ caller: validated, reference: "https://unlisted.invalid/Example",
      fetchImpl: () => { contacts++; throw new Error("Unexpected transport"); } }), ["PEER_NOT_AUTHORIZED"]);
    if (contacts) throw new Error("Disallowed origin reached the transport.");
    return code;
  }
  throw new Error("Unknown Studio diagnostic.");
}

export async function checkPackagedPeers({ validated, fetchPackage }, names) {
  if (!names.length) return pending("This target declares no peer.");
  const evidence = [];
  for (const name of names) {
    const peer = resolvePeerTarget(validated, name);
    if (peer.siteBase.href !== new URL(".", validated.manifestUrl).href)
      return result("NOT TESTED", "The peer is outside this package.", "Declared reference: " + name);
    const loaded = await discoverPeer({ caller: validated, reference: name, fetchImpl: fetchPackage,
      confirmContact: review => new URL(".", review.url).href === peer.siteBase.href });
    evidence.push(name + " → " + loaded.selectedNetwork + " (" + loaded.trace.filter(e => e.event === "contact.started").length + " package reads)");
  }
  return pass("Peer manifest and definition validated in memory.", evidence.join(", "));
}

export async function runMvpChecks(bundle, registry, signal) {
  const store = bundle.validated.selectedNetwork === "voltedge_hardware_store";
  let target;
  try { target = await validateStandalone(bundle.files, store); }
  catch (error) { return blockedChecks(explain(error)); }
  const { validated } = target;
  const { manifest, manifestEntry, network, validation } = validated;
  const agentCount = network.tools.length;
  const checks = [];
  async function check(name, probe) {
    let observation;
    try { observation = await probe(); }
    catch (error) { observation = fail(name + " failed.", explain(error)); }
    checks.push({ label: labels[checks.length], ...observation });
  }
  await check("Manifest and network loader", () => result(agentCount >= 2 ? "PASS" : "FAIL",
    agentCount >= 2 ? "Manifest resolves a multi-agent network." : "The valid network has fewer than two agents.",
    "validateStandalone: " + manifestEntry.hocon + " · " + agentCount + " agent(s) · front " + validation.frontMan));
  await check("Router declaration", () => {
    const router = manifest.llm_router;
    const evidence = "agent-manifest.json · router_profile=" + (router?.router_profile ?? "absent") +
      " · byok_supported=" + (router?.byok_supported === true);
    return router?.router_profile === "configuration_required" || router?.byok_supported !== true
      ? fail("A ready-to-use default and optional BYOK are not both provided.", evidence)
      : result("NOT TESTED", "A working default requires an authorized inference request.", evidence);
  });
  await check("Bound DOM read", async () => {
    const action = validated.actionCatalog.actions.find(action => action.name === "getPageState");
    if (action?.effect !== "read_only" || registry.get(action.name)?.effect !== "read_only") throw new Error("Read-only binding required.");
    const session = createDeclarativeExecutor({ validatedNetwork: bundle.validated, toolRegistry: registry }).openAgentSession(signal);
    try {
      const output = await dispatchReviewedTool(session, bundle.routes.get(action.name), action.name, {});
      const keys = store ? ["productSelected", "quantity"] : ["forms", "fields", "outputs"];
      if (!keys.every(key => Object.hasOwn(output, key))) throw new Error("Missing public DOM result.");
      return pass("The executor read the current Studio target DOM.", action.name + "(" + action.selector + ") returned " +
        keys.join(", ") + ". Write receipts: NOT TESTED (requires human approval).");
    } finally { session.close(); }
  });
  await check("Packaged peer discovery", () => checkPackagedPeers(target, validation.linkNames));
  await check("Router destination guard", credentialProbe);
  await check("Deny-by-default policy", async () => {
    if (network.metadata.sly_data_policy?.default !== "deny" || manifest.peer_policy?.sly_data_default !== "deny")
      throw new Error("Missing explicit deny policy in manifest or network.");
    const code = await expectRejection(() => validateVariant(bundle, v => { v.metadata.sly_data_policy.default = "allow"; }), ["INVALID_NETWORK"]);
    return pass("Manifest and network deny by default. The loader rejected a permissive copy.", "sly_data_policy.default=allow → " + code);
  });
  await check("Negative runtime probes", async () => {
    const evidence = [];
    for (const kind of ["malformed", "cycle", "budget", "origin"]) evidence.push(await runStudioDrill(bundle, registry, kind));
    return pass("Four negative probes stopped as expected.", evidence.join(" · "));
  });
  return checks;
}
