// Decode one Chat Completions choice. No delta from this module can dispatch a
// tool. Its completed envelope goes through the adapter's normal validator.
export async function readChatStream(response, { signal, checkActive, fail, maxBytes, stats, onTextDelta, onProgress }) {
  const mime = response.headers?.get("content-type")?.split(";")[0].trim().toLowerCase();
  const jsonResponse = mime === "application/json";
  if ((!jsonResponse && mime !== "text/event-stream") || typeof response.body?.getReader !== "function")
    fail("STREAM_UNSUPPORTED", "Expected an SSE response body.");
  const invalid = () => fail("INVALID_STREAM", "Invalid Chat Completions stream.");
  const tooLarge = () => fail("STREAM_LIMIT_EXCEEDED", "Inference stream exceeded a size or event limit.");
  const record = v => v !== null && typeof v === "object" && !Array.isArray(v);
  const calls = new Map();
  let content = "", finish = null, usage, model, completionId;
  let receivedTrailer = false;
  let line = "", fields = [], eventType = "", eventSize = 0, afterCR = false, done = false;

  function appendPart(target, key, part, limit) {
    if (part === undefined || part === null) return;
    if (typeof part !== "string") invalid();
    if (target[key].length + part.length > limit) tooLarge();
    target[key] += part;
  }

  function readCalls(parts) {
    if (!Array.isArray(parts) || parts.length > 16) invalid();
    const indices = new Set();
    for (const part of parts) {
      if (!record(part) || !Number.isInteger(part.index) || part.index < 0 || part.index >= 16 || indices.has(part.index)) invalid();
      indices.add(part.index);
      let call = calls.get(part.index);
      if (!call) {
        call = { id: "", type: null, function: { name: "", arguments: "" } };
        calls.set(part.index, call);
      }
      if (part.type != null) {
        if (part.type !== "function") invalid();
        call.type = part.type;
      }
      appendPart(call, "id", part.id, 128);
      if (part.function != null) {
        if (!record(part.function)) invalid();
        appendPart(call.function, "name", part.function.name, 128);
        appendPart(call.function, "arguments", part.function.arguments, 4096);
      }
    }
  }

  function readEvent(data) {
    checkActive();
    if (data === "[DONE]") {
      if (!finish) fail("STREAM_TRUNCATED", "Stream ended before a finish reason.");
      done = true;
      return;
    }
    let chunk;
    try { chunk = JSON.parse(data); } catch { invalid(); }
    if (!record(chunk)) invalid();
    if (chunk.error) fail("STREAM_PROVIDER_ERROR", "The router reported an error within the stream.");
    if (chunk.object !== undefined && chunk.object !== "chat.completion.chunk") invalid();
    if (chunk.id !== undefined) {
      if (typeof chunk.id !== "string" || (completionId !== undefined && chunk.id !== completionId)) invalid();
      completionId = chunk.id;
    }
    if (!Array.isArray(chunk.choices)) invalid();
    if (++stats.events > 4096) tooLarge();
    if (chunk.model !== undefined) model = chunk.model;
    if (chunk.usage != null) usage = chunk.usage;
    const choice = chunk.choices[0];
    if (finish) {
      if (receivedTrailer || !record(chunk.usage)) invalid();
      receivedTrailer = true;
      if (!chunk.choices.length) return;
      // OpenRouter repeats the terminal choice on its usage-only frame.
      if (choice?.finish_reason !== finish) invalid();
    }
    if (chunk.choices.length !== 1 || !record(choice) || choice.index !== 0 || !record(choice.delta)) invalid();
    const delta = choice.delta;
    if (receivedTrailer) {
      if (!Object.entries(delta).every(([key, value]) => value === null ||
        (key === "role" && value === "assistant") || (key === "content" && value === ""))) invalid();
      return;
    }
    if ((delta.role != null && delta.role !== "assistant") || delta.function_call != null || delta.refusal != null) invalid();
    if (delta.tool_calls != null) readCalls(delta.tool_calls);
    if (delta.content != null) {
      if (typeof delta.content !== "string") invalid();
      if (content.length + delta.content.length > 16_384) tooLarge();
      content += delta.content;
      stats.contentChars = content.length;
      if (delta.content) onTextDelta?.(delta.content);
      checkActive();
    }
    if (choice.finish_reason != null) {
      if (!["stop", "tool_calls", "length", "content_filter"].includes(choice.finish_reason)) invalid();
      finish = choice.finish_reason;
    }
    if (stats.events === 1 || stats.events % 256 === 0) onProgress();
  }

  function consumeLine() {
    if (line === "") {
      const data = fields.join("\n");
      fields = [];
      eventSize = 0;
      if (eventType === "error") fail("STREAM_PROVIDER_ERROR", "The router emitted a streaming error.");
      if (data && (!eventType || eventType === "message")) readEvent(data);
      eventType = "";
    } else if (line === "data" || line.startsWith("data:")) {
      fields.push(line.slice(5).replace(/^ /, ""));
    } else if (line === "event" || line.startsWith("event:")) {
      eventType = line.slice(6).replace(/^ /, "");
    }
    line = "";
  }

  function feed(text) {
    let start = 0;
    for (let i = 0; i < text.length && !done; i++) {
      const ch = text[i];
      if (afterCR) {
        afterCR = false;
        if (ch === "\n") { start = i + 1; continue; }
      }
      if (++eventSize > 32_768) tooLarge();
      if (ch === "\r" || ch === "\n") {
        line += text.slice(start, i);
        consumeLine();
        afterCR = ch === "\r";
        start = i + 1;
      }
    }
    if (!done) line += text.slice(start);
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  let jsonBody = "";
  try {
    while (!done) {
      checkActive();
      let part;
      try { part = await reader.read(); }
      catch { checkActive(); fail("NETWORK_OR_CORS_ERROR", "Connection lost while reading inference."); }
      checkActive();
      if (!part.done) {
        stats.chunks++;
        stats.bytes += part.value.byteLength;
        if (stats.bytes > maxBytes) tooLarge();
      }
      let text;
      try { text = decoder.decode(part.value, { stream: !part.done }); } catch {
        if (jsonResponse) fail("INVALID_JSON_RESPONSE", "Invalid router JSON response.");
        invalid();
      }
      if (jsonResponse) {
        jsonBody += text;
        if (!part.done) continue;
        let envelope;
        try { envelope = JSON.parse(jsonBody); } catch { fail("INVALID_JSON_RESPONSE", "Invalid router JSON response."); }
        if (record(envelope?.error)) fail("ROUTER_JSON_ERROR", "The router returned a JSON error instead of a stream.");
        fail("STREAM_UNSUPPORTED", "Expected SSE but received JSON.");
      }
      feed(text);
      if (part.done && !done) fail("STREAM_TRUNCATED", "Connection ended before the SSE completion marker.");
    }
    checkActive();
    const ordered = [], ids = new Set();
    for (let i = 0; i < calls.size; i++) {
      const call = calls.get(i);
      if (!call || !/^[A-Za-z0-9_-]{1,128}$/.test(call.id)) invalid();
      if (ids.has(call.id)) fail("DUPLICATE_TOOL_CALL", "Stream supplied duplicate tool call IDs.");
      ids.add(call.id);
      ordered.push(call);
    }
    if ((finish === "stop" && ordered.length) || (finish === "tool_calls" && !ordered.length)) invalid();
    return { choices: [{ message: { role: "assistant", content, tool_calls: ordered }, finish_reason: finish }], usage, model };
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}
