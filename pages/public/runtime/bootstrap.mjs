import { confirmVoltEdgeAction } from "./action-consent.mjs";
import {
  DeclarativeLoadError,
  loadAndValidateLocalNetwork
} from "./declarative-loader.mjs";
import {
  DeclarativeExecutionError,
  createDeclarativeExecutor,
  createVoltEdgeToolRegistry
} from "./declarative-executor.mjs";
import { createSafePreviewController } from "./safe-preview.mjs";
import { createLlmAdapter } from "./llm-adapter.mjs";
import { prepareMockLoop } from "./mock-loop-diagnostic.mjs";
import { CHECKOUT } from "./voltedge-actions.mjs";
import { discoverPeer } from "./peer-discovery.mjs";
import { runAgentLoop } from "./agent-loop.mjs";

const safePreview = typeof document === "undefined" || typeof document.createElement !== "function"
  ? null
  : createSafePreviewController({ ownerDocument: document });
globalThis.AgenticForgeSafePreview = safePreview;
const inference = typeof globalThis.fetch === "function"
  ? createLlmAdapter({ fetchImpl: globalThis.fetch.bind(globalThis) })
  : null;

const state = {
  status: "idle",
  result: null,
  error: null,
  executorStatus: "idle",
  executorError: null
};

function waitForDocumentReady() {
  if (typeof document === "undefined" || document.readyState !== "loading") return Promise.resolve();
  return new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
}

async function initializeVoltEdgeExecutor(result) {
  if (typeof document === "undefined") return null;
  await waitForDocumentReady();
  const root = document.querySelector("#authorizedVoltEdgeHost > #techStoreRoot");
  const toolRegistry = createVoltEdgeToolRegistry({ root });
  return createDeclarativeExecutor({ validatedNetwork: result, toolRegistry });
}

async function load(options = {}) {
  state.status = "loading";
  state.result = null;
  state.error = null;
  state.executorStatus = "loading";
  state.executorError = null;
  runtime.executor = null;

  try {
    const result = await loadAndValidateLocalNetwork({
      manifestUrl: "./agent-manifest.json",
      networkName: "voltedge_hardware_store",
      baseUrl: globalThis.location?.href || import.meta.url,
      ...options
    });
    try {
      runtime.executor = await initializeVoltEdgeExecutor(result);
      state.executorStatus = runtime.executor ? "ready" : "unavailable";
      if (runtime.executor) {
        globalThis.dispatchEvent?.(new CustomEvent("agenticforge:executor-ready", {
          detail: runtime.executor.getState()
        }));
      }
    } catch (executorError) {
      const structuredExecutorError = executorError instanceof DeclarativeExecutionError
        ? executorError
        : new DeclarativeExecutionError("EXECUTOR_INITIALIZATION_FAILED", "Executor initialization failed.", {
            phase: "bootstrap",
            cause: executorError
          });
      state.executorStatus = "rejected";
      state.executorError = structuredExecutorError;
      console.error("AgenticForge declarative executor rejected", structuredExecutorError.toJSON());
    }
    state.status = "validated";
    state.result = result;
    const picker = typeof document !== "undefined" && document.getElementById("mcpEndpoint");
    if (picker) {
      const front = result.network.tools.find(agent => agent.name === result.validation.frontMan);
      const policies = result.manifestEntry.mcp_endpoints;
      const endpoints = front.tools.filter(ref => typeof ref === "object" && Array.isArray(policies) && policies.some(e => e?.url === ref.url));
      const urls = [...new Set(endpoints.map(ref => ref.url))];
      picker.replaceChildren(...urls.map(url => new Option(url, url)));
      document.getElementById("mcpEndpointLabel").hidden = urls.length < 2;
      document.getElementById("runMcpLoop").disabled = !urls.length;
    }
    globalThis.dispatchEvent?.(new CustomEvent("agenticforge:declarative-ready", { detail: result }));
    return result;
  } catch (error) {
    const structuredError = error instanceof DeclarativeLoadError
      ? error
      : new DeclarativeLoadError("UNEXPECTED_LOADER_ERROR", "Unexpected declarative loader failure.", {
          phase: "bootstrap",
          cause: error
        });
    state.status = "rejected";
    state.error = structuredError;
    console.error("AgenticForge declarative network rejected", structuredError.toJSON());
    globalThis.dispatchEvent?.(
      new CustomEvent("agenticforge:declarative-error", { detail: structuredError.toJSON() })
    );
    throw structuredError;
  }
}

function confirmPeerContact(review, signal) {
  const dialog = document.getElementById("peerConsentModalBackdrop");
  if (dialog.open || signal.aborted) return false;
  dialog.querySelector("#peerModalTitle").textContent = review.title ?? "Approve a public peer resource request";
  dialog.querySelector("#peerModalSymName").textContent = review.network;
  dialog.querySelector("#peerModalUrl").textContent = review.url;
  dialog.querySelector("#peerModalPayloadPre").textContent =
    review.siteBase ? `${review.purpose}\nOrigin: ${review.origin}\nSite base: ${review.siteBase}` : review.purpose;
  return new Promise(resolve => {
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    function finish(approved) {
      listeners.abort();
      dialog.close();
      dialog.querySelector("#peerModalUrl").textContent = "";
      dialog.querySelector("#peerModalPayloadPre").textContent = "";
      resolve(approved);
    }
    signal.addEventListener("abort", () => finish(false), options);
    dialog.addEventListener("cancel", event => { event.preventDefault(); finish(false); }, options);
    dialog.querySelector("#peerRejectBtn").addEventListener("click", () => finish(false), options);
    dialog.querySelector("#peerApproveBtn").addEventListener("click", event => {
      if (event.isTrusted) finish(true);
    }, options);
    dialog.showModal();
  });
}

async function reviewInferenceRouter(review, scopeSignal) {
  const approved = await confirmPeerContact({ network: review.network, url: review.endpoint,
    title: "Approve caller router inference",
    purpose: `Model: ${review.model}\nUp to ${review.maxRequests} model requests. Attach caller BYOK: ${review.attachKey ? "yes" : "no"}.\nPublic request: ${review.publicInquiry}\nShares publisher instructions and public tool results with this router.`
  }, scopeSignal);
  if (!approved) throw new DeclarativeExecutionError("CONSENT_DENIED", "Router contact was declined.");
  return inference.authorizeDestination({ endpoint: review.endpoint, maxRequests: review.maxRequests,
    allowCredentials: review.attachKey, allowSensitiveContent: true, userApproved: true });
}

const runtime = {
  state,
  load,
  ready: null,
  executor: null,
  inference,
  async requestDemoCheckout(args = {}, checkoutRequestId = crypto.randomUUID()) {
    await runtime.ready;
    const root = document.querySelector("#authorizedVoltEdgeHost > #techStoreRoot");
    const executor = createDeclarativeExecutor({ validatedNetwork: state.result,
      toolRegistry: createVoltEdgeToolRegistry({ root, includeActions: true, includeCheckout: true }),
      checkoutRequestId, confirmAction: confirmVoltEdgeAction });
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const cancelButton = document.getElementById("cancelQuoteConsent");
    const session = executor.openAgentSession(controller.signal);
    cancelButton.addEventListener("click", cancel);
    try {
      await session.delegate("Critical_Action_Specialist", () => session.dispatch(CHECKOUT, args));
      return session.receipts.at(-1);
    } finally {
      cancelButton.removeEventListener("click", cancel);
      session.close();
    }
  },
  diagnostics: Object.freeze({
    async runStreamDemo(scenario, signal, onTextDelta) {
      await runtime.ready;
      if (!["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
        || !["page", "delegate", "mcp", "cancel", "incomplete", "write", "timeout"].includes(scenario)) {
        throw new DeclarativeExecutionError("LOCAL_MOCK_REQUIRED", "Start the local HTTP streaming demo.");
      }
      const caller = state.result;
      const config = { provider: "local-mock", model: scenario, endpoint: new URL("/mock/stream/v1/chat/completions", location.origin).href };
      const base = { validatedNetwork: caller, adapter: inference, config, signal, stream: true, onTextDelta };
      if (scenario === "mcp") {
        const endpoint = caller.manifestEntry.mcp_endpoints?.[0]?.url;
        if (!endpoint || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(endpoint).hostname)) {
          throw new DeclarativeExecutionError("LOCAL_MOCK_REQUIRED", "This diagnostic needs a loopback MCP fixture.");
        }
        return runAgentLoop({ ...base, mcpRequest: { endpoint, confirmContact: confirmPeerContact }, reviewRouter: reviewInferenceRouter });
      }
      const authorization = await reviewInferenceRouter({ network: caller.selectedNetwork, endpoint: config.endpoint,
        model: scenario, maxRequests: Math.min(8, caller.network.metadata.execution_limits.max_remote_calls), attachKey: false,
        publicInquiry: "Inspect the demo form. Share only the selection flag and numeric quantity." }, signal);
      const root = document.querySelector("#authorizedVoltEdgeHost > #techStoreRoot");
      return runAgentLoop({ ...base, authorization, toolRegistry: createVoltEdgeToolRegistry({ root }) });
    },
    async runMcp(config, signal, endpoint, agentName, stream = false) {
      await runtime.ready;
      return runAgentLoop({ validatedNetwork: state.result, adapter: inference, config, signal, stream,
        mcpRequest: { endpoint, agentName, confirmContact: confirmPeerContact }, reviewRouter: reviewInferenceRouter });
    },
    async runPeer(reference, networkName, config, signal, stream = false) {
      await runtime.ready;
      const callerConfig = Object.freeze({ ...config });
      return runAgentLoop({ validatedNetwork: state.result, adapter: inference, config: callerConfig, signal, stream,
        peerRequest: { reference, networkName, confirmContact: confirmPeerContact },
        reviewRouter: reviewInferenceRouter });
    },
    async discoverPeer(reference, networkName) {
      await runtime.ready;
      return discoverPeer({ caller: state.result, reference, networkName, confirmContact: confirmPeerContact });
    },
    prepareMockAgentLoop(scenario) {
      if (!runtime.executor || !state.result) {
        throw new DeclarativeExecutionError("EXECUTOR_NOT_READY", "The VoltEdge executor is not ready.");
      }
      const root = document.querySelector("#authorizedVoltEdgeHost > #techStoreRoot");
      return prepareMockLoop({
        validatedNetwork: state.result, toolRegistry: createVoltEdgeToolRegistry({
          root, includeActions: scenario === "quote" || scenario === "checkout", includeCheckout: scenario === "checkout"
        }),
        scenario, confirmAction: confirmVoltEdgeAction
      });
    },
    getPageState() {
      if (!runtime.executor) {
        return Promise.reject(new DeclarativeExecutionError(
          "EXECUTOR_NOT_READY",
          "The VoltEdge declarative executor is not ready.",
          { phase: "diagnostic", path: "AgenticForgeDeclarativeRuntime.executor" }
        ));
      }
      return runtime.executor.executeFrontTool("getPageState", {});
    },
    getPageStateViaStateForm() {
      if (!runtime.executor) {
        return Promise.reject(new DeclarativeExecutionError(
          "EXECUTOR_NOT_READY",
          "The VoltEdge declarative executor is not ready.",
          { phase: "diagnostic", path: "AgenticForgeDeclarativeRuntime.executor" }
        ));
      }
      return runtime.executor.executeVoltEdgeDiagnostic();
    },
    getTrace() {
      return runtime.executor?.getTrace() || Object.freeze([]);
    },
    infer(request) {
      if (!runtime.inference) {
        return Promise.reject(new Error("The inference adapter is unavailable in this environment."));
      }
      return runtime.inference.infer(request);
    },
    getInferenceTrace() {
      return runtime.inference?.getTrace() || Object.freeze([]);
    }
  })
};

globalThis.AgenticForgeDeclarativeRuntime = runtime;
runtime.ready = load();

// Avoid an unhandled rejection while keeping the rejected promise available to callers.
runtime.ready.catch(() => {});

export { load, runtime, state, reviewInferenceRouter, confirmPeerContact };
