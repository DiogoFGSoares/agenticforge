import { validateLlmEndpoint } from "./llm-adapter.mjs";

export const profileKey = "agenticforge_byok_profile";
export const defaultProfile = Object.freeze({
  provider: "custom", endpoint: "", model: "", requiresApiKey: false, stream: true
});
const providers = new Set(["otari", "otari_local", "openrouter", "custom"]);

export function configurationIssue(config) {
  if (!config.endpoint.trim() || !config.model.trim())
    return "Enter a Chat Completions endpoint and model. Add a key if your provider requires one.";
  try { publicProfile(config); }
  catch (error) { return error.message; }
  if ((config.requiresApiKey || config.provider === "openrouter") && !config.apiKey)
    return "This router requires a BYOK key. Enter the key for this session.";
  return "";
}

export function inferenceStatus(config, report) {
  if (configurationIssue(config)) return "CONFIGURATION REQUIRED";
  return "CONFIGURED · Capability check: " + (report?.endpoint ?? "NOT TESTED");
}

// Only these public fields may cross the storage boundary. A complete URL with a
// query remains session-only because even innocuously named parameters can be secrets.
export function publicProfile({ provider, endpoint, model, requiresApiKey, stream, apiKey = "" }) {
  if (!providers.has(provider) || typeof endpoint !== "string" || typeof model !== "string" ||
      typeof stream !== "boolean" || typeof requiresApiKey !== "boolean") throw Error("Invalid router profile.");
  if (endpoint) validateLlmEndpoint(endpoint);
  if (apiKey && (endpoint.includes(apiKey) || model.includes(apiKey))) throw Error("Keep the key in the credential field only.");
  return { provider, endpoint: endpoint.includes("?") ? "" : endpoint, model,
    requiresApiKey: provider === "openrouter" || requiresApiKey || Boolean(apiKey), stream };
}

export function restoreProfile(raw) {
  if (raw) {
    try {
      const saved = JSON.parse(raw);
      return publicProfile({ provider: saved.provider, endpoint: saved.endpoint, model: saved.model,
        requiresApiKey: saved.requiresApiKey ?? saved.hasKey ?? false, stream: saved.stream ?? true });
    } catch { /* Missing or invalid metadata leaves the Studio usable with its defaults. */ }
  }
  return { ...defaultProfile };
}
