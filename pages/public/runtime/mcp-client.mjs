import { isValidatedLoadResult } from "./declarative-loader.mjs";
import { validateLlmEndpoint } from "./llm-adapter.mjs";
import { createMcpTransport, CURRENT, LEGACY, McpError, deny, record } from "./mcp-transport.mjs";

export const CAPABILITY = "getStoreInformation";
const PARAMETERS = Object.freeze({ type: "object", properties: Object.freeze({}), additionalProperties: false });
const owners = new WeakMap();

export function claimMcpSession(scope, caller, signal) {
  if (owners.get(scope) !== caller || scope.signal !== signal) deny("MCP_INVALID_SESSION");
  owners.delete(scope);
}

// The test capability accepts no application data. Reject schema features this
// client cannot validate, including references and HTTP header annotations.
function acceptedSchema(schema) {
  return record(schema) && schema.type === "object"
    && Object.keys(schema).every(k => ["type", "properties", "required", "additionalProperties", "$schema"].includes(k))
    && (schema.$schema === undefined || schema.$schema === "https://json-schema.org/draft/2020-12/schema")
    && (schema.properties === undefined || (record(schema.properties) && !Object.keys(schema.properties).length))
    && (schema.required === undefined || (Array.isArray(schema.required) && !schema.required.length))
    && (schema.additionalProperties === undefined || schema.additionalProperties === false);
}

function publicResult(result) {
  if (!Array.isArray(result.content) || result.content.length > 8
    || result.content.some(item => !record(item) || item.type !== "text" || typeof item.text !== "string")
    || (result.isError !== undefined && typeof result.isError !== "boolean")) deny("MCP_INVALID_RESPONSE");
  if (result.isError) deny("MCP_TOOL_ERROR");
  const data = result.structuredContent;
  if (data !== undefined && (!record(data) || typeof data.store !== "string" || typeof data.currency !== "string"
    || !Number.isSafeInteger(data.supportedProducts) || data.supportedProducts < 0)) deny("MCP_INVALID_RESPONSE");
  const output = { kind: "mcp_unverified", tool: CAPABILITY, content: result.content.map(({ text }) => ({ type: "text", text })),
    ...(data === undefined ? {} : { structuredContent: { store: data.store, currency: data.currency, supportedProducts: data.supportedProducts } }) };
  if (JSON.stringify(output).length > 3600) deny("MCP_RESPONSE_LIMIT");
  return output;
}

export function openMcpExecution(caller, request, config, externalSignal, emit, budget) {
  return openScope(caller, request, config, externalSignal, emit, budget, false);
}

// Discovery for publication has no router, local registry or callable tool surface.
export async function inspectMcpDeclaration(caller, request, signal, budget) {
  const scope = openScope(caller, request, {}, signal, () => {}, budget, true);
  try { await scope.load(); await scope.finish(); }
  finally { scope.close(); }
}

function openScope(caller, request, config, externalSignal, emit, budget, discoveryOnly) {
  if (!isValidatedLoadResult(caller)) deny("UNVALIDATED_NETWORK");
  if (!record(request)) deny("MCP_INVALID_REQUEST");
  const entries = caller.manifestEntry.mcp_endpoints;
  const endpoint = request.endpoint ?? entries?.[0]?.url;
  const matches = Array.isArray(entries) ? entries.filter(e => record(e) && e.url === endpoint) : [];
  const declarations = new Map(caller.network.tools.map(agent => [agent.name, agent.tools
    .filter(ref => record(ref) && ref.url === endpoint).flatMap(ref => ref.tools)]));
  const front = caller.validation.frontMan;
  const selectedAgent = request.agentName ?? front;
  const frontAgent = caller.network.tools.find(agent => agent.name === front);
  if (selectedAgent !== front && (!declarations.has(selectedAgent) || !frontAgent.tools.includes(selectedAgent))) deny("DELEGATION_NOT_AUTHORIZED");
  if (matches.length !== 1 || !declarations.get(selectedAgent)?.length) deny("MCP_ENDPOINT_NOT_AUTHORIZED");
  const { protocolVersion: version, agents } = matches[0];
  if (![CURRENT, LEGACY].includes(version)) deny("MCP_VERSION_MISMATCH");
  const origin = new URL(endpoint).origin;
  if (!discoveryOnly) {
    const router = validateLlmEndpoint(config?.endpoint);
    if (origin === router.origin || entries.some(e => e?.url === router.href)) deny("MCP_ROUTER_ORIGIN_CONFLICT");
  }
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort();
  externalSignal?.addEventListener("abort", cancel, { once: true });
  const deadline = budget.deadline;
  const timer = setTimeout(cancel, Math.max(0, deadline - Date.now()));
  const seen = new Map();
  const cursors = new Set();
  let started = false, discovered = false, completed = 0;
  const confirm = request.confirmContact;
  function remaining() {
    if (externalSignal?.aborted) deny("CANCELLED");
    const ms = deadline - Date.now();
    if (signal.aborted || ms <= 0) deny("TIMEOUT");
    return ms;
  }
  async function waitFor(operation) {
    remaining();
    let interrupt;
    const stopped = new Promise((_, reject) => {
      interrupt = () => reject(new McpError(externalSignal?.aborted ? "CANCELLED" : "TIMEOUT"));
      signal.addEventListener("abort", interrupt, { once: true });
    });
    try { const value = await Promise.race([stopped, operation()]); remaining(); return value; }
    finally { signal.removeEventListener("abort", interrupt); }
  }

  const transport = createMcpTransport({ endpoint, version, fetchImpl: request.fetchImpl ?? globalThis.fetch, signal,
    async review(operation, body, sessionId) {
      remaining();
      budget.check("mcp", operation);
      // Cursors and session IDs are server-controlled and may be echoed only
      // to their issuer. Keep the router credential out of those echoes too.
      if (config.apiKey && [endpoint, sessionId, body].some(text => text && (text.includes(config.apiKey)
        || text.includes(JSON.stringify(config.apiKey).slice(1, -1))))) deny("CREDENTIAL_IN_CONTEXT");
      const purpose = operation === "tools/call" ? "Read public store information." : operation === "DELETE"
        ? "Release the server-issued session." : "Discover available public store tools.";
      emit("mcp.consent.requested", { origin, operation });
      const approved = await waitFor(() => confirm?.({ network: caller.selectedNetwork, url: endpoint, origin, operation,
        title: "Approve MCP " + operation, purpose: [purpose, "Agent: " + selectedAgent, "Origin: " + origin,
          "Caller origin sent by the browser: " + new URL(caller.manifestUrl).origin, "Protocol: " + version,
          "Operation: " + operation, "Outgoing body: " + (body ?? "(empty)"),
          sessionId ? "Includes the session ID issued by this endpoint." : "No session ID."].join("\n") }, signal));
      if (approved !== true) deny("MCP_CONSENT_DENIED");
      emit("mcp.consent.approved", { origin, operation });
    }, charge(operation) { remaining(); budget.charge("mcp", operation); } });

  function checkTool(agent, name) {
    remaining();
    if (!discovered) deny("MCP_INVALID_SESSION");
    const entry = seen.get(name);
    if (caller.actionCatalog?.actions.some(a => a.name === name && a.effect !== "read_only") || entry?.write) deny("MCP_WRITE_BLOCKED");
    if (!entry) deny("MCP_TOOL_NOT_FOUND");
    if (agent !== selectedAgent || name !== CAPABILITY || !declarations.get(agent)?.includes(name) || !record(agents) || !Object.hasOwn(agents, agent)
      || !record(agents[agent]) || !Object.hasOwn(agents[agent], name) || agents[agent][name] !== "read_only") deny("MCP_TOOL_NOT_AUTHORIZED");
    if (request.requireReadOnlyHint && !entry.readOnly) deny("MCP_TOOL_NOT_AUTHORIZED");
    if (!entry.schemaOK) deny("MCP_INVALID_SCHEMA");
  }
  const descriptor = Object.freeze({ effect: "read_only", parameters: PARAMETERS, publicResult: value => value,
    async handler(args, { agentName }) {
      checkTool(agentName, CAPABILITY);
      if (!record(args) || Object.keys(args).length) deny("INVALID_ARGUMENTS");
      const result = publicResult(await waitFor(() => transport.send("tools/call", { name: CAPABILITY, arguments: {} })));
      completed++;
      return result;
    } });
  const scope = Object.freeze({
    signal, version, selectedAgent, waitFor, remaining, get completed() { return completed; },
    async load() {
      if (started) deny("MCP_INVALID_SESSION");
      started = true;
      await waitFor(() => transport.initialize());
      emit("mcp.session.initialized", { origin, version });
      let cursor;
      do {
        const page = await waitFor(() => transport.send("tools/list", cursor === undefined ? {} : { cursor }));
        if (!Array.isArray(page.tools) || page.tools.length + seen.size > 128) deny("MCP_INVALID_RESPONSE");
        for (const tool of page.tools) {
          if (!record(tool) || typeof tool.name !== "string" || !tool.name.length || tool.name.length > 128 || seen.has(tool.name)) deny("MCP_INVALID_RESPONSE");
          const hints = tool.annotations;
          if (hints !== undefined && (!record(hints) || ["destructiveHint", "readOnlyHint"].some(k => k in hints && typeof hints[k] !== "boolean"))) deny("MCP_INVALID_RESPONSE");
          seen.set(tool.name, { readOnly: hints?.readOnlyHint === true, write: hints?.destructiveHint === true || hints?.readOnlyHint === false,
            schemaOK: acceptedSchema(tool.inputSchema) && tool.outputSchema === undefined && tool.execution?.taskSupport !== "required" });
        }
        cursor = page.nextCursor;
        if (cursor !== undefined && (typeof cursor !== "string" || !cursor.length || cursor.length > 256 || cursors.has(cursor))) deny("MCP_PROTOCOL_ERROR");
        cursors.add(cursor);
      } while (cursor !== undefined);
      discovered = true;
      checkTool(selectedAgent, CAPABILITY);
      emit("mcp.tools.discovered", { origin, count: seen.size, authorized: [CAPABILITY] });
    },
    lookup(agent, name) { checkTool(agent, name); return descriptor; },
    definitions(agent) {
      checkTool(agent, CAPABILITY);
      return [{ type: "function", function: { name: CAPABILITY, description: "Read public store information.", parameters: PARAMETERS } }];
    },
    get routerRequestsAvailable() { return budget.available; },
    finish() { return waitFor(() => transport.finish()); },

    close() { clearTimeout(timer); externalSignal?.removeEventListener("abort", cancel); cancel(); owners.delete(scope); }
  });
  owners.set(scope, caller);
  return scope;
}
