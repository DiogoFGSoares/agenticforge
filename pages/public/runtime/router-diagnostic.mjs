import { createLlmAdapter, LlmAdapterError, validateLlmEndpoint } from "./llm-adapter.mjs";

const textPrompt = "Reply with the single word ready.";
const probeTool = { type: "function", function: { name: "checkConnection",
  description: "Return the fixed connection check argument.",
  parameters: { type: "object", properties: { sample: { type: "string", enum: ["ready"] } }, required: ["sample"] } } };
const probes = [
  { key: "model", prompt: textPrompt },
  { key: "tools", prompt: "Call checkConnection once with sample set to ready.", tools: [probeTool] },
  { key: "stream", prompt: textPrompt, stream: true }
];

export function diagnosticConsent(review) {
  return "Model: " + review.model + "\nUp to " + review.maxRequests + " potentially billable POSTs, up to 64 output tokens each." +
    (review.mode === "fail-fast" ? "\nFail-fast: stop at the first failed or unconfirmed probe." :
      "\nFull diagnostic: SSE may still be tested after a tool-calling incompatibility.") +
    "\nFixed public probes: JSON text, one inert function call, and SSE text. No page content is sent." +
    "\nAttach BYOK credential: " + (review.attachKey ? "yes" : "no");
}

export function diagnosticSummary(report) {
  const line = (label, key) => label + " · " + report[key] + (report.http[key] ? " · HTTP " + report.http[key] : "");
  return ["Browser access · " + report.endpoint, line("Model / Chat Completions JSON", "model"),
    line("Tool calling / JSON", "tools"), line("Streaming / SSE", "stream"), report.reason,
    report.reason === "NETWORK_OR_CORS_ERROR" ? "The browser could not distinguish a network failure from a CORS restriction." : ""
  ].filter(Boolean).join("\n");
}

function matchesProbe(key, result) {
  if (key !== "tools") return result.finish_reason === "stop" && !result.tool_calls.length && Boolean(result.content?.trim());
  const [call] = result.tool_calls;
  const args = call?.function.arguments;
  return result.finish_reason === "tool_calls" && result.tool_calls.length === 1 &&
    call.function.name === probeTool.function.name && Object.keys(args).length === 1 && args.sample === "ready";
}

// Only status codes and feature observations leave this function. Each invocation owns
// its adapter and its grant, so unrelated runs cannot contribute HTTP evidence.
export async function diagnoseRouter({ config, approve, signal, fetchImpl, mode = "full" }) {
  const report = { endpoint: "NOT TESTED", model: "NOT TESTED", tools: "NOT TESTED", stream: "NOT TESTED", http: {}, reason: "" };
  const profile = { ...config };
  if (mode !== "fail-fast" && mode !== "full") {
    report.reason = "INVALID_DIAGNOSTIC_MODE";
    return report;
  }
  if (!profile.endpoint || !profile.model?.trim() || !profile.provider?.trim()) {
    report.reason = "INCOMPLETE_CONFIGURATION";
    return report;
  }
  if (profile.requiresApiKey && !profile.apiKey) {
    report.reason = "MISSING_CREDENTIAL";
    return report;
  }
  let run;
  try {
    const endpoint = validateLlmEndpoint(profile.endpoint).href;
    if (signal.aborted || !await approve({endpoint, model:profile.model, attachKey:!!profile.apiKey, maxRequests:probes.length, mode}, signal) || signal.aborted) {
      report.reason = signal.aborted ? "CANCELLED" : "CONSENT_DENIED";
      return report;
    }
    const adapter = createLlmAdapter({ fetchImpl });
    const authorization = adapter.authorizeDestination({endpoint, userApproved:true, allowCredentials:!!profile.apiKey, maxRequests:probes.length});
    run = adapter.beginRun({ config:profile, authorization });
    for (const probe of probes) {
      if (signal.aborted) { report.reason = "CANCELLED"; break; }
      const start = adapter.getTrace().length;
      let errorStatus;
      try {
        const result = await run.infer({messages:[{role:"user",content:probe.prompt}], tools:probe.tools,
          stream:probe.stream ?? false, maxTokens:64, timeoutMs:20000, signal});
        report[probe.key] = matchesProbe(probe.key, result) ? "CONFIRMED" : "NOT DEMONSTRATED";
        if (mode === "fail-fast" && report[probe.key] !== "CONFIRMED") {
          report.reason = probe.key.toUpperCase() + "_NOT_DEMONSTRATED";
          break;
        }
      } catch (error) {
        const code = error instanceof LlmAdapterError ? error.code : "DIAGNOSTIC_ERROR";
        report[probe.key] = "INCONCLUSIVE (" + code + ")";
        errorStatus = error.details?.status;
        // A rejected tool parameter must not decide whether a separate text SSE request works.
        if (mode === "full" && probe.key === "tools" && ([400,422].includes(errorStatus) || error.phase === "response")) continue;
        report.reason = code;
        break;
      } finally {
        const response = adapter.getTrace().slice(start).find(event => event.type === "inference.http_response");
        const status = response?.details.status ?? errorStatus;
        if (Number.isInteger(status) && status >= 100 && status <= 599) {
          report.http[probe.key] = status;
          report.endpoint = "HTTP OBSERVED";
        } else if (report.endpoint === "NOT TESTED") report.endpoint = "NO READABLE HTTP RESPONSE";
      }
      if (probe.key === "model" && report.model !== "CONFIRMED") break;
    }
  } catch (error) {
    report.reason = error instanceof LlmAdapterError ? error.code : "DIAGNOSTIC_ERROR";
  } finally { run?.close(); }
  return report;
}
