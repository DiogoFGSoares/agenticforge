export const CURRENT = "2026-07-28";
export const LEGACY = "2025-11-25";
const CLIENT = Object.freeze({ name: "AgenticForge", version: "1.0" });
const MAX_BYTES = 64 * 1024;
export const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
export class McpError extends Error {
  constructor(code) { super(code); this.code = code; }
}
export function deny(code) { throw new McpError(code); }

function parse(text) {
  try { return JSON.parse(text); } catch { deny("MCP_INVALID_RESPONSE"); }
}

function envelope(message, id) {
  if (!record(message) || message.jsonrpc !== "2.0" || message.id !== id || "method" in message
    || Object.hasOwn(message, "result") === Object.hasOwn(message, "error")) deny("MCP_INVALID_RESPONSE");
  if ("error" in message) {
    if (!record(message.error) || !Number.isInteger(message.error.code) || typeof message.error.message !== "string") deny("MCP_INVALID_RESPONSE");
    deny(message.error.code === -32022 ? "MCP_VERSION_MISMATCH" : "MCP_PROTOCOL_ERROR");
  }
  if (!record(message.result)) deny("MCP_INVALID_RESPONSE");
  return message.result;
}

async function readReply(response, id) {
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (!["application/json", "text/event-stream"].includes(type) || !response.body) deny("MCP_INVALID_RESPONSE");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, buffer = "", pendingCR = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      bytes += value?.length ?? 0;
      if (bytes > MAX_BYTES) deny("MCP_RESPONSE_LIMIT");
      const chunk = decoder.decode(value, { stream: !done });
      if (type === "application/json") {
        buffer += chunk;
        if (done) return envelope(parse(buffer), id);
      } else {
        const raw = pendingCR + chunk;
        pendingCR = !done && raw.endsWith("\r") ? "\r" : "";
        buffer += raw.slice(0, raw.length - pendingCR.length).replace(/\r\n?/g, "\n");
        let end;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const lines = buffer.slice(0, end).split("\n");
          buffer = buffer.slice(end + 2);
          const event = lines.filter(line => /^event:/.test(line)).at(-1)?.slice(6).trim();
          if (event && event !== "message") continue;
          const data = lines.filter(line => /^data(?:[:]|$)/.test(line)).map(line => line.replace(/^data:? ?/, "")).join("\n");
          if (!data) continue;
          const message = parse(data);
          if (record(message) && message.jsonrpc === "2.0" && !("id" in message)
            && typeof message.method === "string" && message.method.startsWith("notifications/")) continue;
          return envelope(message, id);
        }
        if (done) deny("MCP_INVALID_RESPONSE");
      }
    }
  } catch (error) {
    if (error instanceof McpError) throw error;
    deny("MCP_INVALID_RESPONSE");
  } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
}

// The only outbound channel. The caller owns the destination, version and review.
export function createMcpTransport({ endpoint, version, fetchImpl, signal, review, charge }) {
  const modern = version === CURRENT;
  let nextId = 0, sessionId, busy = false;
  async function send(method, params) {
    if (busy) deny("MCP_CONCURRENCY_LIMIT");
    busy = true;
    try { return await post(method, params); }
    finally { busy = false; }
  }
  async function post(method, params = {}) {
    const terminate = method === "DELETE";
    const notification = method === "notifications/initialized";
    const headers = { Accept: "application/json, text/event-stream" };
    if (!terminate) headers["Content-Type"] = "application/json";
    if (modern || method !== "initialize") headers["MCP-Protocol-Version"] = version;
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;
    if (modern) {
      headers["Mcp-Method"] = method;
      if (method === "tools/call") headers["Mcp-Name"] = params.name;
      params = { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": version,
        "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": CLIENT } };
    }
    const id = notification || terminate ? undefined : ++nextId;
    const message = terminate ? undefined : { jsonrpc: "2.0", id, method, ...(notification ? {} : { params }) };
    const body = JSON.stringify(message);
    await review(method, body, sessionId);
    charge(method);
    let response;
    try {
      response = await fetchImpl(endpoint, { method: terminate ? "DELETE" : "POST", mode: "cors", headers, body,
        credentials: "omit", redirect: "manual", cache: "no-store", referrerPolicy: "no-referrer", signal });
    } catch { deny("MCP_CORS_OR_NETWORK"); }
    if (response.type === "opaqueredirect" || response.redirected || (response.status >= 300 && response.status < 400)
      || (response.url && response.url !== endpoint)) deny("MCP_REDIRECT_DENIED");
    if (response.type === "opaque") deny("MCP_CORS_OR_NETWORK");
    if ([401, 403].includes(response.status)) deny("MCP_AUTH_UNSUPPORTED");
    if (terminate && response.status === 405) return;
    if (!response.ok) {
      if (response.status === 404 && sessionId) deny("MCP_SESSION_EXPIRED");
      if (response.status === 400 && response.headers.get("content-type")?.startsWith("application/json")) {
        await readReply(response, id);
      }
      deny("MCP_HTTP_ERROR");
    }
    if (terminate) return;
    if (notification) {
      if (response.status !== 202) deny("MCP_PROTOCOL_ERROR");
      const reader = response.body?.getReader();
      if (reader) {
        try { if (!(await reader.read()).done) deny("MCP_PROTOCOL_ERROR"); }
        finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
      }
      return;
    }
    if (method === "initialize") {
      sessionId = response.headers.get("Mcp-Session-Id");
      if (sessionId !== null && !/^[\x21-\x7e]{1,256}$/.test(sessionId)) deny("MCP_PROTOCOL_ERROR");
    }
    const result = await readReply(response, id);
    if (modern && result.resultType !== "complete") deny("MCP_PROTOCOL_ERROR");
    return result;
  }
  return {
    async initialize() {
      const result = modern ? await send("server/discover") : await send("initialize", {
        protocolVersion: version, capabilities: {}, clientInfo: CLIENT
      });
      if (modern ? !Array.isArray(result.supportedVersions) || !result.supportedVersions.includes(version)
        : result.protocolVersion !== version) deny("MCP_VERSION_MISMATCH");
      if (!record(result.capabilities?.tools)) deny("MCP_PROTOCOL_ERROR");
      if (!modern) {
        if (typeof result.serverInfo?.name !== "string" || typeof result.serverInfo?.version !== "string") deny("MCP_INVALID_RESPONSE");
        await send("notifications/initialized");
      }
    },
    send,
    async finish() { if (sessionId) await send("DELETE"); sessionId = undefined; }
  };
}
