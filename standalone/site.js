import { loadAndValidateLocalNetwork } from "./runtime/declarative-loader.mjs";
import { createLlmAdapter, MAX_RUN_REQUESTS, validateLlmEndpoint } from "./runtime/llm-adapter.mjs";
import { runAgentLoop } from "./runtime/agent-loop.mjs";
import { fillIntegrationSelector, remoteSelection } from "./runtime/publication-integrations.mjs";
import { verifyBindings } from "./runtime/standalone-validation.mjs";
import { CHECKOUT } from "./runtime/voltedge-actions.mjs";
import { DeclarativeExecutionError } from "./runtime/declarative-executor.mjs";
import { configurationIssue, inferenceStatus, profileKey, publicProfile, restoreProfile } from "./runtime/studio-llm-profile.mjs";
import { diagnoseRouter, diagnosticConsent, diagnosticSummary } from "./runtime/router-diagnostic.mjs";
import * as target from "./runtime/__TARGET_MODULE__.mjs";

const el = id => document.getElementById(id);
const adapter = createLlmAdapter();
let network, registry, active;
const storageKey = profileKey + ":" + new URL(".", import.meta.url).pathname;
let saved;
try { saved = localStorage.getItem(storageKey); } catch { /* Storage can be disabled. */ }
let profile = { ...restoreProfile(saved), apiKey: "" };
let routerReport;
el("endpoint").value = profile.endpoint;
el("model").value = profile.model;
el("apiKey").value = "";
el("requiresKey").checked = profile.requiresApiKey;
el("stream").checked = profile.stream;

function settings() {
  return { provider: "custom", endpoint: el("endpoint").value.trim(), model: el("model").value.trim(),
    requiresApiKey: el("requiresKey").checked, apiKey: el("apiKey").value.trim(), stream: el("stream").checked };
}

function showSettings(config, note = "") {
  el("inferenceState").textContent = inferenceStatus(config, routerReport);
  el("settingsFeedback").textContent = [configurationIssue(config), note].filter(Boolean).join(" ");
  const output = el("routerDiagnosticResult");
  output.hidden = !routerReport;
  output.textContent = routerReport ? diagnosticSummary(routerReport) : "";
}

let keyEndpoint = profile.endpoint;
el("routerFields").addEventListener("input", event => {
  if (event.target === el("apiKey")) keyEndpoint = el("endpoint").value.trim();
  if (event.target === el("endpoint") && el("endpoint").value.trim() !== keyEndpoint) el("apiKey").value = "";
  routerReport = undefined;
  showSettings(settings());
});
showSettings(profile);

function saveSettings() {
  const config = settings();
  const exposedKey = profile.apiKey && (config.endpoint.includes(profile.apiKey) || config.model.includes(profile.apiKey));
  if (exposedKey) throw Error("Keep the key in the credential field only.");
  const stored = publicProfile(config);
  if (config.endpoint !== profile.endpoint || config.model !== profile.model || config.apiKey !== profile.apiKey ||
      stored.requiresApiKey !== profile.requiresApiKey) routerReport = undefined;
  profile = { ...config, requiresApiKey: stored.requiresApiKey };
  keyEndpoint = config.endpoint;
  el("requiresKey").checked = profile.requiresApiKey;
  let note = stored.endpoint === config.endpoint ? "Settings saved. Keys stay in this session." : "Endpoint with query is session-only.";
  try { localStorage.setItem(storageKey, JSON.stringify(stored)); }
  catch { note = "Settings are available for this session only."; }
  showSettings(profile, note);
  return profile;
}

function prepareRouter() {
  try {
    const config = saveSettings();
    const issue = configurationIssue(config);
    if (issue) throw Error(issue);
    return config;
  } catch (error) {
    el("routerSettings").open = true;
    el("inferenceState").textContent = "CONFIGURATION REQUIRED";
    el("settingsFeedback").textContent = error.message;
    el("status").textContent = "CONFIGURATION REQUIRED · " + error.message;
    return null;
  }
}

el("saveRouter").onclick = () => {
  try { saveSettings(); }
  catch (error) { el("settingsFeedback").textContent = error.message; }
};

function setBusy(busy) {
  el("run").disabled = busy || !network;
  el("routerFields").disabled = busy;
  el("cancel").disabled = !busy;
}

el("checkRouter").onclick = async () => {
  if (active) return;
  const config = prepareRouter();
  if (!config) return;
  active = new AbortController();
  setBusy(true);
  el("status").textContent = "Checking router capabilities…";
  try {
    routerReport = await diagnoseRouter({ config, signal: active.signal,
      mode: el("routerDiagnosticMode").value,
      approve: (review, signal) => authorize(review.endpoint + "\n" + diagnosticConsent(review), signal, "Authorize router diagnostic") });
    showSettings(config);
    el("status").textContent = routerReport.reason || "Router check completed";
  } finally { active = null; setBusy(false); }
};

function authorize(summary, signal, title = "Authorize router access") {
  if (signal.aborted) return Promise.resolve(false);
  el("routerTitle").textContent = title;
  const dialog = el("routerConsent");
  dialog.querySelector("pre").textContent = summary;
  return new Promise(resolve => {
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    function finish(decision) {
      listeners.abort(); dialog.close(); dialog.querySelector("pre").textContent = ""; resolve(decision);
    }
    dialog.addEventListener("cancel", () => finish(false), options);
    signal.addEventListener("abort", () => finish(false), options);
    for (const button of dialog.querySelectorAll("button")) button.addEventListener("click", event => {
      if (event.isTrusted) finish(button.value === "approve");
    }, options);
    dialog.showModal();
  });
}

async function execute(operation) {
  if (active || !network) return;
  active = new AbortController();
  setBusy(true);
  el("answer").textContent = ""; el("evidence").textContent = "";
  el("status").textContent = "Awaiting review";
  try {
    const result = await operation(active.signal);
    el("answer").textContent = result.content;
    el("status").textContent = "Completed";
    el("evidence").textContent = JSON.stringify({ trace: result.trace, receipts: result.receipts, discovery: result.discovery, mcpResult: result.mcpResult, protocolVersion: result.protocolVersion, budget: result.budget }, null, 2);
  } catch (error) {
    el("answer").textContent = "";
    const hints = { ACTION_UNAVAILABLE: "The publisher has not enabled a local handler for this action.",
      FIELD_REVIEW_CHANGED: "A reviewed field changed. Review a new proposal.",
      FIELD_REVIEW_IN_PROGRESS: "Another change is under review for this field.",
      PUBLIC_FIELD_UNAVAILABLE: "The live field or its current value is outside the reviewed projection.",
      HTTP_UNAUTHORIZED: "Check the API key for this endpoint.", HTTP_FORBIDDEN: "Check model access with the router.",
      NETWORK_OR_CORS_ERROR: "Check the router URL and whether it permits requests from this origin." };
    el("status").textContent = hints[error.code] ? error.code + " · " + hints[error.code] : error.code || error.message;
    if (el("peerBinding").value) el("status").textContent = "UNAVAILABLE · " + el("status").textContent;
    el("evidence").textContent = JSON.stringify({ trace: error.trace || [], receipts: error.receipts || [] }, null, 2);
  } finally {
    active = null; setBusy(false);
  }
}

el("cancel").onclick = el("cancelQuoteConsent").onclick = () => active?.abort();
el("conversation").addEventListener("submit", event => {
  event.preventDefault();
  if (active || !network) return;
  const config = prepareRouter();
  if (!config) return;
  execute(async signal => {
    const inquiry = el("inquiry").value.trim(), { endpoint, model, apiKey, stream } = config;
    if (!inquiry && !el("peerBinding").value.startsWith("mcp:")) throw new Error("Enter a request.");
    const url = validateLlmEndpoint(endpoint);
    const maxRequests = Math.min(network.network.metadata.execution_limits.max_llm_calls ?? MAX_RUN_REQUESTS, network.network.metadata.execution_limits.max_remote_calls, MAX_RUN_REQUESTS);
    const checkout = !el("checkoutOption").hidden && el("reviewCheckout").checked;
    el("reviewCheckout").checked = false;
    const reference = el("peerBinding").value;
    const selected = remoteSelection(network, reference, { routerEndpoint: url.href,
      confirmContact: (review, scopeSignal) => authorize([review.network, review.url, review.purpose].join("\n"), scopeSignal,
        review.title || "Review peer contact") });
    if (reference) {
      if (selected.peerRequest) selected.peerRequest.publicInquiry = inquiry;
      return runAgentLoop({ validatedNetwork: network, adapter, signal, stream, config, ...selected,
        async reviewRouter(review, scopeSignal) {
          const approved = await authorize([review.endpoint, "Model: " + review.model, "Network: " + review.network,
            "Public request: " + review.publicInquiry, "Shares publisher instructions and the public result with this router.",
            "Maximum model requests: " + review.maxRequests, "Send API key: " + (review.attachKey ? "yes" : "no")].join("\n"), scopeSignal);
          if (approved) return adapter.authorizeDestination({ endpoint, maxRequests: review.maxRequests,
            allowCredentials: review.attachKey, allowSensitiveContent: true, userApproved: true });
          throw new DeclarativeExecutionError("CONSENT_DENIED", "Router review declined.");
        } });
    }
    const summary = [url.href, "Model: " + model, "Request: " + inquiry,
      "Shares this request and public tool results. Maximum model requests: " + maxRequests,
      "Send API key to this endpoint: " + (apiKey ? "yes" : "no"),
      "Allow local demo checkout review: " + (checkout ? "yes" : "no")].join("\n");
    if (!await authorize(summary, signal)) throw new Error(signal.aborted ? "CANCELLED" : "ROUTER_CONSENT_DENIED");
    const authorization = adapter.authorizeDestination({ endpoint, maxRequests, allowCredentials: !!apiKey,
      allowSensitiveContent: true, userApproved: true });
    el("status").textContent = "Running";
    return runAgentLoop({ validatedNetwork: network, toolRegistry: registry, adapter, signal, stream,
      authorization, inquiry, maxIterations: maxRequests, config,
      confirmAction: target.confirmAction, ...(checkout ? { checkoutRequestId: crypto.randomUUID() } : {}),
      onTextDelta: delta => { el("answer").textContent += delta; } });
  });
});

try {
  const validated = await loadAndValidateLocalNetwork({ networkName: "__LOCAL_NETWORK__" });
  registry = target.bindTarget(document, validated.actionCatalog);
  const front = await verifyBindings(validated, registry);
  target.activateTarget?.(document, execute, validated, registry);
  network = validated;
  const binding = el("peerBinding");
  el("integrationsStatus").textContent = fillIntegrationSelector(binding, network);
  el("peerOption").hidden = binding.options.length === 1;
  function updateCheckout() {
    el("inquiry").disabled = binding.value.startsWith("mcp:");
    el("checkoutOption").hidden = !!binding.value || !network.actionCatalog.actions.some(action => action.name === CHECKOUT);
    if (binding.value) el("reviewCheckout").checked = false;
  }
  binding.addEventListener("change", updateCheckout);
  updateCheckout();
  el("networkStatus").textContent = network.selectedNetwork + " · " + front;
  const unavailable = network.actionCatalog.actions.filter(action => !action.enabled);
  for (const reason of new Set(unavailable.map(action => action.unavailable_reason))) {
    el("networkStatus").textContent += " · " + reason + " " + unavailable.filter(action => action.unavailable_reason === reason).map(action => action.name).join(", ");
  }
  setBusy(Boolean(active));
} catch (error) {
  el("integrationsStatus").textContent = "UNAVAILABLE";
  el("networkStatus").textContent = "Network unavailable · " + (error.code || error.message);
}
