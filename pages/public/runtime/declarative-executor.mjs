import { isValidatedLoadResult } from "./declarative-loader.mjs";
import { claimPeerSession } from "./peer-execution.mjs";
import { claimMcpSession } from "./mcp-client.mjs";
import { McpError } from "./mcp-transport.mjs";
import { BudgetError } from "./execution-budget.mjs";
import { CHECKOUT, VoltEdgeActionError } from "./voltedge-actions.mjs";
import { SiteActions } from "./public-field-view.mjs";

const READ_ONLY_EFFECT = "read_only";
const siteActions = new SiteActions();

export function bindGeneratedFields(page, catalog, registry) {
  siteActions.bindGeneratedFields(page, catalog, registry);
}

export class DeclarativeExecutionError extends Error {
  constructor(code, message, { phase = "execution", path = "$", details = null, cause = null } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "DeclarativeExecutionError";
    this.code = code;
    this.phase = phase;
    this.path = path;
    this.details = details;
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      phase: this.phase,
      path: this.path,
      details: this.details
    };
  }
}

function fail(code, message, options) {
  throw new DeclarativeExecutionError(code, message, options);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}

function cloneJson(value, path) {
  try {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  } catch (cause) {
    fail("NON_SERIALIZABLE_VALUE", `${path} must be JSON-serializable.`, { path, cause });
  }
}

function valueMatchesType(value, type) {
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isRecord(value);
  if (type === "integer") return Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === type;
}

export function canonicalArguments(value) {
  if (Array.isArray(value)) return value.map(canonicalArguments);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalArguments(value[key])]));
  }
  return value;
}

function sameJsonValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function argumentError(path, message, details = null) {
  fail("INVALID_ARGUMENTS", message, { phase: "arguments", path, details });
}

export function validateArgumentsAgainstSchema(value, schema, path = "$arguments") {
  if (!isRecord(schema) || typeof schema.type !== "string") {
    fail("INVALID_TOOL_SCHEMA", "The validated tool schema is unavailable or malformed.", {
      phase: "arguments",
      path: "$schema"
    });
  }
  if (!valueMatchesType(value, schema.type)) {
    argumentError(path, `${path} must be of type '${schema.type}'.`, {
      expected: schema.type,
      actual: value === null ? "null" : Array.isArray(value) ? "array" : typeof value
    });
  }

  if (schema.enum && !schema.enum.some((candidate) => sameJsonValue(candidate, value))) {
    argumentError(path, `${path} must match one of the declared enum values.`);
  }

  if (schema.type === "object") {
    const properties = schema.properties || {};
    for (const requiredName of schema.required || []) {
      if (!Object.hasOwn(value, requiredName)) {
        argumentError(`${path}.${requiredName}`, `Required argument '${requiredName}' is missing.`);
      }
    }
    for (const [name, child] of Object.entries(value)) {
      if (!Object.hasOwn(properties, name)) {
        argumentError(`${path}.${name}`, `Unexpected argument '${name}' is not declared by the tool schema.`);
      }
      validateArgumentsAgainstSchema(child, properties[name], `${path}.${name}`);
    }
  }

  if (schema.type === "array") {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      argumentError(path, `${path} must contain at least ${schema.minItems} items.`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      argumentError(path, `${path} must contain no more than ${schema.maxItems} items.`);
    }
    value.forEach((item, index) => validateArgumentsAgainstSchema(item, schema.items, `${path}[${index}]`));
  }

  if (schema.type === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      argumentError(path, `${path} must contain at least ${schema.minLength} characters.`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      argumentError(path, `${path} must contain no more than ${schema.maxLength} characters.`);
    }
    if (schema.pattern !== undefined && !(new RegExp(schema.pattern).test(value))) {
      argumentError(path, `${path} does not match the declared pattern.`);
    }
  }

  if (schema.type === "number" || schema.type === "integer") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      argumentError(path, `${path} must be greater than or equal to ${schema.minimum}.`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      argumentError(path, `${path} must be less than or equal to ${schema.maximum}.`);
    }
  }

  return value;
}

function assertVoltEdgeRoot(root) {
  if (!root || typeof root.querySelector !== "function") {
    fail("AUTHORIZED_DOM_UNAVAILABLE", "The authorized VoltEdge DOM root is unavailable.", {
      phase: "registry",
      path: "root"
    });
  }
  if (root.id !== "techStoreRoot" || root.parentElement?.id !== "authorizedVoltEdgeHost") {
    fail("UNAUTHORIZED_DOM_ROOT", "getPageState may only bind to the known VoltEdge root.", {
      phase: "registry",
      path: "root"
    });
  }

  const selectors = {
    form: "#hardwareOrderForm",
    product: "#productSelect",
    quantity: "#quantityInput",
    promo: "#promoCodeInput",
    status: "#livePreviewStatus"
  };
  const elements = {};
  for (const [name, selector] of Object.entries(selectors)) {
    const element = root.querySelector(selector);
    if (!element) {
      fail("AUTHORIZED_DOM_INCOMPLETE", `The authorized VoltEdge root is missing ${selector}.`, {
        phase: "registry",
        path: selector
      });
    }
    elements[name] = element;
  }
  return Object.freeze(elements);
}

function assertCapturedDomStillAuthorized(root, elements) {
  if (root.isConnected === false) {
    fail("AUTHORIZED_DOM_DETACHED", "The authorized VoltEdge DOM root is no longer connected.", {
      phase: "handler",
      path: "#techStoreRoot"
    });
  }
  if (root.parentElement?.id !== "authorizedVoltEdgeHost") {
    fail("AUTHORIZED_DOM_REPARENTED", "The captured VoltEdge root left its authorized host.", {
      phase: "handler",
      path: "#authorizedVoltEdgeHost > #techStoreRoot"
    });
  }
  if (typeof root.contains === "function") {
    for (const [name, element] of Object.entries(elements)) {
      if (!root.contains(element)) {
        fail("AUTHORIZED_DOM_CHANGED", `The captured VoltEdge '${name}' node is no longer inside the authorized root.`, {
          phase: "handler",
          path: `#techStoreRoot.${name}`
        });
      }
    }
  }
}

export function createVoltEdgeToolRegistry({ root, includeActions = false, includeCheckout = false, now = () => Date.now() } = {}) {
  const elements = assertVoltEdgeRoot(root);
  const registry = new Map();

  registry.set("getPageState", Object.freeze({
    name: "getPageState",
    effect: READ_ONLY_EFFECT,
    timeoutMs: 1000,
    publicResult(snapshot) {
      // Only these derived values from the authorized form may enter model history.
      const quantity = snapshot.fields.quantityInput;
      return {
        productSelected: snapshot.fields.productSelect.length > 0,
        quantity: /^\d{1,6}$/.test(quantity) ? Number(quantity) : null
      };
    },
    async handler(_arguments, { signal }) {
      if (signal.aborted) {
        fail("TOOL_ABORTED", "getPageState was aborted before reading the authorized DOM.", {
          phase: "handler",
          path: "getPageState"
        });
      }
      assertCapturedDomStillAuthorized(root, elements);
      const snapshot = {
        observedAt: new Date(now()).toISOString(),
        source: "authorized-volt-edge-dom",
        fields: {
          productSelect: String(elements.product.value ?? ""),
          quantityInput: String(elements.quantity.value ?? ""),
          promoCodeInput: String(elements.promo.value ?? "")
        },
        statusBanner: String(elements.status.textContent ?? "").trim()
      };
      if (signal.aborted) {
        fail("TOOL_ABORTED", "getPageState was aborted while reading the authorized DOM.", {
          phase: "handler",
          path: "getPageState"
        });
      }
      return deepFreeze(snapshot);
    }
  }));

  if (includeActions) siteActions.register(registry, root, elements, () => assertCapturedDomStillAuthorized(root, elements), includeCheckout);
  return registry;
}

function normalizeToolRegistry(toolRegistry) {
  if (!(toolRegistry instanceof Map)) {
    fail("INVALID_TOOL_REGISTRY", "toolRegistry must be an explicit Map of tool descriptors.", {
      phase: "initialization",
      path: "toolRegistry"
    });
  }
  const normalized = new Map();
  for (const [name, descriptor] of toolRegistry) {
    if (typeof name !== "string" || name.trim() === "" || !isRecord(descriptor)) {
      fail("INVALID_TOOL_REGISTRY", "Every tool registry entry must have a name and descriptor object.", {
        phase: "initialization",
        path: `toolRegistry.${String(name)}`
      });
    }
    if (typeof descriptor.handler !== "function") {
      fail("INVALID_TOOL_REGISTRY", `Tool '${name}' must provide a handler function.`, {
        phase: "initialization",
        path: `toolRegistry.${name}.handler`
      });
    }
    if (typeof descriptor.effect !== "string") {
      fail("INVALID_TOOL_REGISTRY", `Tool '${name}' must declare its effect.`, {
        phase: "initialization",
        path: `toolRegistry.${name}.effect`
      });
    }
    normalized.set(name, Object.freeze({ ...descriptor, name }));
  }
  return normalized;
}

export function createDeclarativeExecutor({
  validatedNetwork,
  toolRegistry,
  confirmAction,
  quoteScenario = false,
  checkoutRequestId,
  now = () => Date.now(),
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout
} = {}) {
  if (!isValidatedLoadResult(validatedNetwork)) {
    fail("UNVALIDATED_NETWORK", "Executor requires the exact immutable result returned by the declarative loader.", {
      phase: "initialization",
      path: "validatedNetwork"
    });
  }
  if (typeof setTimer !== "function" || typeof clearTimer !== "function") {
    fail("INVALID_TIMER_API", "Executor requires timer functions.", {
      phase: "initialization",
      path: "timers"
    });
  }

  const registry = normalizeToolRegistry(toolRegistry);
  const agents = new Map(validatedNetwork.network.tools.map((agent) => [agent.name, agent]));
  const schemas = validatedNetwork.validation.runtimeToolSchemas;
  const catalog = new Map((validatedNetwork.actionCatalog?.actions ?? []).map(action => [action.name, action]));
  const peers = new Set(validatedNetwork.validation.linkNames);
  const limits = validatedNetwork.network.metadata.execution_limits || {};
  const maxDepth = Math.min(8, limits.max_depth ?? Infinity, limits.max_composition_depth);
  const agentLimit = Math.min(32, limits.max_agent_invocations);
  const actionMode = validatedNetwork.selectedNetwork === "voltedge_hardware_store" && typeof confirmAction === "function";
  const imported = validatedNetwork.selectedNetwork === "imported_page";
  const published = new Set(validatedNetwork.manifestEntry.publisher_actions ?? []);
  const fieldMode = imported && (catalog.has("setPublicField") || published.size > 0) && typeof confirmAction === "function";
  const generatedWrite = name => name === "setPublicField" || published.has(name) && catalog.get(name)?.effect === "reversible_write";
  const quoteMax = limits.voltedge_quote_invocations;
  const boundQuote = registry.get("exec_recalculate_quote");
  const quoteEnabled = actionMode && boundQuote && siteActions.matches(
    boundQuote, catalog.get(boundQuote.name), validatedNetwork.actionCatalog?.hitl_threshold
  );
  const boundCheckout = registry.get(CHECKOUT);
  const checkoutEnabled = checkoutRequestId !== undefined && actionMode && boundCheckout
    && siteActions.matches(boundCheckout, catalog.get(CHECKOUT), validatedNetwork.actionCatalog?.hitl_threshold);
  if (checkoutRequestId !== undefined && !checkoutEnabled) {
    fail("CHECKOUT_NOT_AUTHORIZED", "The validated local checkout and runtime consent are required for this request.");
  }
  const checkoutMax = limits.voltedge_checkout_invocations;
  const maxInvocations = checkoutEnabled && Number.isSafeInteger(checkoutMax) ? Math.min(19, checkoutMax)
    : quoteScenario && quoteEnabled && Number.isSafeInteger(quoteMax)
    ? Math.min(13, quoteMax) : agentLimit;
  const executionTimeoutMs = Math.min(60_000, limits.timeout_ms, checkoutEnabled ? limits.voltedge_checkout_timeout_ms ?? Infinity : Infinity);
  if (
    !Number.isInteger(maxDepth) || maxDepth <= 0
    || !Number.isInteger(maxInvocations) || maxInvocations <= 0
    || !Number.isInteger(executionTimeoutMs) || executionTimeoutMs <= 0
  ) {
    fail("INVALID_EXECUTION_LIMITS", "Validated network does not provide usable invocation and timeout limits.", {
      phase: "initialization",
      path: "$network.metadata.execution_limits"
    });
  }

  const trace = [];
  let eventSequence = 0;
  let invocationSequence = 0;
  let executionSequence = 0;
  let sessionStartedAt = null;
  let directExecution = null;
  const executions = new Map();
  const stats = {
    invocations: 0,
    completed: 0,
    rejected: 0,
    failed: 0,
    timedOut: 0,
    active: 0
  };

  function emit(type, {
    execution = null,
    invocationId = null,
    agentName = null,
    toolName = null,
    details = null
  } = {}) {
    const event = deepFreeze({
      sequence: ++eventSequence,
      type,
      timestamp: new Date(now()).toISOString(),
      executionId: execution?.executionId ?? null,
      depth: execution ? Math.max(0, execution.agentChain.length - 1) : null,
      invocationId,
      agentName,
      toolName,
      details: details === null ? null : cloneJson(details, "$trace.details")
    });
    trace.push(event);
    return event;
  }

  function rejectInvocation(error, context = {}) {
    stats.rejected += 1;
    emit("invocation.rejected", {
      ...context,
      details: { code: error.code, path: error.path }
    });
    throw error;
  }

  emit("executor.initialized", {
    agentName: validatedNetwork.validation.frontMan,
    details: {
      networkName: validatedNetwork.selectedNetwork,
      maxDepth,
      maxInvocations,
      timeoutMs: executionTimeoutMs,
      registeredTools: [...registry.keys()]
    }
  });

  function createExecutionContext(sharedId) {
    const startedAt = now();
    const execution = {
      executionId: sharedId ?? (actionMode || fieldMode ? `exec_${crypto.randomUUID()}` : `exec_${++executionSequence}`),
      receipts: [],
      startedAt,
      deadlineAt: startedAt + executionTimeoutMs,
      abortController: new AbortController(),
      currentAgent: null,
      agentChain: [],
      inputs: [],
      agentEntries: 0, handoffs: 0, toolCalls: 0, modelTurns: 0,
      invocationsConsumed: 0,
      activeInvocations: 0
    };
    executions.set(execution.executionId, execution);
    if (sessionStartedAt === null) sessionStartedAt = startedAt;
    return execution;
  }

  function getDirectExecution() {
    if (!directExecution) directExecution = createExecutionContext();
    return directExecution;
  }

  function executionTrace(executionId) {
    return Object.freeze(trace.filter((event) => event.executionId === executionId));
  }

  function snapshotExecution(execution) {
    return Object.freeze({
      execution_id: execution.executionId,
      current_agent: execution.currentAgent,
      agent_chain: Object.freeze([...execution.agentChain]),
      depth: Math.max(0, execution.agentChain.length - 1),
      invocations_consumed: execution.invocationsConsumed,
      budget_remaining: Math.max(0, maxInvocations - execution.invocationsConsumed),
      deadline: new Date(execution.deadlineAt).toISOString(),
      signal: execution.abortController.signal,
      trace: executionTrace(execution.executionId)
    });
  }

  function timeoutError(message = "The shared execution deadline has expired.") {
    return new DeclarativeExecutionError("TIMEOUT", message, {
      phase: "timeout",
      path: "$network.metadata.execution_limits.timeout_ms",
      details: { timeoutMs: executionTimeoutMs }
    });
  }

  function assertExecutionActive(execution) {
    if (execution.externalSignal?.aborted) {
      fail("CANCELLED", "The execution was cancelled.", { phase: "cancellation" });
    }
    if (execution.abortController.signal.aborted || now() >= execution.deadlineAt) {
      if (!execution.abortController.signal.aborted) execution.abortController.abort();
      throw timeoutError();
    }
  }

  function consumeInvocation(execution, context = {}, count = 1, operation = "tool.dispatch") {
    const agentTurns = execution.agentEntries + execution.modelTurns;
    if (operation !== "tool.dispatch" && agentTurns >= agentLimit) {
      throw new BudgetError("BUDGET_EXCEEDED", operation, "agent_invocations", agentTurns, agentLimit);
    }
    if (execution.invocationsConsumed + count > (execution.invocationLimit ?? maxInvocations)) {
      const error = new DeclarativeExecutionError(
        "BUDGET_EXCEEDED",
        `Shared execution budget ${maxInvocations} has been exhausted.`,
        { phase: "budget", path: "$network.metadata.execution_limits.max_agent_invocations" }
      );
      emit("budget.exceeded", {
        execution,
        ...context,
        details: { maxInvocations, invocationsConsumed: execution.invocationsConsumed }
      });
      error.blocked = { operation, metric: "execution_steps", consumed: execution.invocationsConsumed, limit: execution.invocationLimit ?? maxInvocations, reason: error.code };
      throw error;
    }
    execution.invocationsConsumed += count;
    if (operation === "router.post") execution.modelTurns++;
    else if (operation === "tool.dispatch") execution.toolCalls++;
    else { execution.agentEntries++; if (operation === "agent.delegate") execution.handoffs++; }
  }

  async function dispatchInternal(
    { agentName, toolName, arguments: rawArguments = {} } = {},
    execution = null
  ) {
    const invocationId = `inv_${++invocationSequence}`;
    const activeExecution = execution || getDirectExecution();
    const context = {
      execution: activeExecution,
      invocationId,
      agentName: agentName ?? null,
      toolName: toolName ?? null
    };
    const agent = agents.get(agentName);
    if (!agent) {
      return rejectInvocation(new DeclarativeExecutionError(
        "AGENT_NOT_FOUND",
        `Agent '${String(agentName)}' is not defined in the validated network.`,
        { path: "agentName", details: { agentName } }
      ), context);
    }

    const mcp = execution?.mcpScope;
    const tool = mcp ? mcp.lookup(agentName, toolName) : registry.get(toolName);
    if (!tool) {
      return rejectInvocation(new DeclarativeExecutionError(
        imported && !mcp && (catalog.get(toolName)?.enabled === false || published.has(toolName)) ? "ACTION_UNAVAILABLE" : "TOOL_NOT_FOUND",
        `Tool '${String(toolName)}' is not registered for execution.`,
        { path: "toolName", details: { toolName } }
      ), context);
    }
    if (mcp ? execution.currentAgent !== agentName : !agent.tools.includes(toolName)) {
      return rejectInvocation(new DeclarativeExecutionError(
        "TOOL_NOT_AUTHORIZED",
        `Agent '${agentName}' is not authorized to invoke '${toolName}'.`,
        { path: `$network.tools.${agentName}.tools`, details: { agentName, toolName } }
      ), context);
    }
    const managed = siteActions.has(tool.handler);
    const schema = mcp ? tool.parameters : allowedSchema(toolName);
    if ((!schema && !isReadOnly(toolName)) || (managed && execution?.currentAgent !== agentName)
      || (generatedWrite(toolName) && (!managed || !fieldMode || !execution || execution.remoteScope))
      || (published.has(toolName) && execution?.remoteScope)
      || (toolName === CHECKOUT && !execution?.checkoutClaim)) {
      return rejectInvocation(new DeclarativeExecutionError(
        "WRITE_TOOL_NOT_ALLOWED",
        `Tool '${toolName}' is not enabled for read-only execution.`,
        { path: `toolRegistry.${toolName}.effect`, details: { effect: tool.effect } }
      ), context);
    }

    if (!schema) {
      return rejectInvocation(new DeclarativeExecutionError(
        "TOOL_SCHEMA_NOT_VALIDATED",
        `Tool '${toolName}' has no schema in the validated runtime capability registry.`,
        { path: `$runtimeCapabilities.${toolName}.input_schema` }
      ), context);
    }
    let safeArguments;
    try {
      safeArguments = deepFreeze(cloneJson(rawArguments, "$arguments"));
      validateArgumentsAgainstSchema(safeArguments, schema);
    } catch (error) {
      const structured = error instanceof DeclarativeExecutionError
        ? error
        : new DeclarativeExecutionError("INVALID_ARGUMENTS", "Tool arguments failed validation.", {
            phase: "arguments",
            path: "$arguments",
            cause: error
          });
      return rejectInvocation(structured, context);
    }

    try {
      assertExecutionActive(activeExecution);
      consumeInvocation(activeExecution, context);
      if (generatedWrite(toolName)) {
        const key = JSON.stringify([toolName, canonicalArguments(safeArguments)]);
        const writes = activeExecution.fieldWrites ??= new Set();
        if (writes.has(key)) throw new DeclarativeExecutionError("DUPLICATE_TOOL_CALL", "This field proposal was already processed in this run.");
        writes.add(key);
      }
    } catch (error) {
      if (error.code === "TIMEOUT") {
        emit("tool.timed_out", { ...context, details: { timeoutMs: executionTimeoutMs } });
        stats.timedOut += 1;
      }
      return rejectInvocation(error, context);
    }

    const remainingSessionMs = activeExecution.deadlineAt - now();
    if (remainingSessionMs <= 0) {
      const error = timeoutError("Execution time budget expired before the tool could start.");
      activeExecution.abortController.abort();
      emit("tool.timed_out", { ...context, details: { timeoutMs: executionTimeoutMs } });
      stats.timedOut += 1;
      return rejectInvocation(error, context);
    }

    const descriptorTimeout = Number.isInteger(tool.timeoutMs) && tool.timeoutMs > 0
      ? tool.timeoutMs
      : executionTimeoutMs;
    const timeoutMs = Math.min(remainingSessionMs, descriptorTimeout);
    const startedAt = now();
    stats.invocations += 1;
    stats.active += 1;
    activeExecution.activeInvocations += 1;
    emit("invocation.started", { ...context, details: { invocationNumber: stats.invocations } });
    emit("arguments.validated", { ...context, details: { argumentNames: Object.keys(safeArguments) } });
    emit("tool.started", { ...context, details: { effect: tool.effect, timeoutMs } });

    let timerId;
    let timeoutTriggered = false;
    const attempt = managed ? siteActions.prepare(tool, safeArguments, activeExecution.executionId, confirmAction, () => {
      assertExecutionActive(activeExecution);
      if (now() - startedAt >= timeoutMs) throw timeoutError();
    }, activeExecution.abortController.signal, now, activeExecution.checkoutClaim, startedAt + timeoutMs) : null;
    const handlerPromise = Promise.resolve().then(() => {
      assertExecutionActive(activeExecution);
      if (attempt) return attempt.run();
      return tool.handler(safeArguments, {
        signal: activeExecution.abortController.signal, invocationId, agentName, toolName,
        executionContext: snapshotExecution(activeExecution)
      });
    });
    let onCancel;
    const cancellation = new Promise((_, reject) => {
      onCancel = () => reject(new DeclarativeExecutionError("CANCELLED", "The execution was cancelled."));
      activeExecution.externalSignal?.addEventListener("abort", onCancel, { once: true });
    });
    const timeoutPromise = new Promise((_, reject) => {
      timerId = setTimer(() => {
        timeoutTriggered = true;
        activeExecution.abortController.abort();
        reject(new DeclarativeExecutionError(
          "TIMEOUT",
          `Tool '${toolName}' exceeded its ${timeoutMs}ms execution budget.`,
          { phase: "timeout", path: `toolRegistry.${toolName}`, details: { timeoutMs } }
        ));
      }, timeoutMs);
    });

    try {
      const output = await Promise.race([handlerPromise, timeoutPromise, cancellation]);
      assertExecutionActive(activeExecution);
      const durationMs = Math.max(0, now() - startedAt);
      if (durationMs >= timeoutMs) {
        activeExecution.abortController.abort();
        throw timeoutError("The tool exceeded its execution deadline.");
      }
      const safeOutput = attempt ? attempt.finish("verified_success", output) : deepFreeze(cloneJson(output, "$result.output"));
      if (attempt) activeExecution.receipts.push(safeOutput);
      stats.completed += 1;
      emit("tool.succeeded", { ...context, details: { durationMs } });
      return deepFreeze({
        status: "success",
        invocationId,
        agentName,
        toolName,
        output: safeOutput,
        durationMs
      });
    } catch (error) {
      if (attempt) {
        const reason = activeExecution.externalSignal?.aborted ? "CANCELLED"
          : error instanceof DeclarativeExecutionError || error instanceof VoltEdgeActionError ? error.code : "HANDLER_FAILED";
        const ambiguous = attempt.started && reason !== "ACTION_STATE_MISMATCH";
        const code = ambiguous ? "ACTION_OUTCOME_UNKNOWN" : reason;
        const receipt = attempt.finish(ambiguous ? "unknown" : "confirmed_failure", {
          mutationStarted: attempt.started, reason
        });
        if (reason !== "DUPLICATE_CHECKOUT_REQUEST") activeExecution.receipts.push(receipt);
        stats.failed += 1;
        if (reason === "TIMEOUT") stats.timedOut += 1;
        emit("tool.failed", { ...context, details: { code, request_id: receipt.request_id } });
        throw new DeclarativeExecutionError(code, "The site action did not produce verified success.", { details: { receipt } });
      }
      if (activeExecution.externalSignal?.aborted) {
        throw new DeclarativeExecutionError("CANCELLED", "The execution was cancelled.");
      }
      if (timeoutTriggered || (error instanceof DeclarativeExecutionError && error.code === "TIMEOUT")) {
        stats.timedOut += 1;
        emit("tool.timed_out", { ...context, details: { timeoutMs } });
        throw error instanceof DeclarativeExecutionError
          ? error
          : new DeclarativeExecutionError("TIMEOUT", `Tool '${toolName}' timed out.`, {
              phase: "timeout",
              path: `toolRegistry.${toolName}`,
              cause: error
            });
      }
      stats.failed += 1;
      if (mcp && (error instanceof McpError || error instanceof BudgetError)) throw error;
      const fieldUnavailable = toolName === "readPublicField" && validatedNetwork.selectedNetwork === "imported_page" && !mcp;
      if (!mcp && published.has(toolName) && error instanceof VoltEdgeActionError)
        throw new DeclarativeExecutionError(error.code, "The publisher handler could not produce a public result.");
      const structured = new DeclarativeExecutionError(
        fieldUnavailable ? "PUBLIC_FIELD_UNAVAILABLE" : "HANDLER_FAILED",
        fieldUnavailable ? "The live field or its current value is outside the reviewed projection." : `Tool '${toolName}' failed without producing a successful result.`,
        {
          phase: "handler",
          path: `toolRegistry.${toolName}.handler`,
          details: { errorName: error?.name || "Error" },
          cause: error
        }
      );
      emit("tool.failed", { ...context, details: { code: structured.code } });
      throw structured;
    } finally {
      activeExecution.externalSignal?.removeEventListener("abort", onCancel);
      clearTimer(timerId);
      stats.active = Math.max(0, stats.active - 1);
      activeExecution.activeInvocations = Math.max(0, activeExecution.activeInvocations - 1);
    }
  }

  function dispatch(request) {
    return dispatchInternal(request);
  }

  function isReadOnly(name) {
    const action = catalog.get(name);
    if (published.has(name)) return imported && siteActions.matchesPublisherRead(registry.get(name), action);
    return registry.get(name)?.effect === READ_ONLY_EFFECT
      && name !== "setPublicField" && !siteActions.has(registry.get(name)?.handler)
      && !(validatedNetwork.selectedNetwork === "voltedge_hardware_store" && (name === "exec_recalculate_quote" || name === CHECKOUT))
      && (!action || (action.enabled !== false && !action.requires_user_confirmation && action.effect === READ_ONLY_EFFECT));
  }

  function allowedSchema(name) {
    const tool = registry.get(name);
    const action = catalog.get(name);
    if (name === CHECKOUT && !checkoutEnabled) return null;
    if (tool && (generatedWrite(name) ? fieldMode : actionMode) && siteActions.matches(tool, action, validatedNetwork.actionCatalog?.hitl_threshold)) {
      return action.input_schema;
    }
    if (!isReadOnly(name)) return null;
    if (published.has(name)) return action.input_schema;
    if (name === "readPublicField" && validatedNetwork.selectedNetwork === "imported_page")
      return action?.enabled === true && tool.parameters === action.input_schema ? action.input_schema : null;
    return Object.hasOwn(schemas, name) ? schemas[name] : null;
  }

  function delegationError(execution, code, message, path, details) {
    const error = new DeclarativeExecutionError(code, message, {
      phase: "delegation",
      path,
      details
    });
    emit("delegation.rejected", {
      execution,
      agentName: execution.currentAgent,
      details: { code, path, ...details }
    });
    throw error;
  }

  function startAgent(execution, agentName) {
    assertExecutionActive(execution);
    consumeInvocation(execution, { agentName }, 1, "agent.start");
    execution.agentChain.push(agentName);
    execution.currentAgent = agentName;
    emit("agent.started", {
      execution,
      agentName,
      details: {
        agentChain: [...execution.agentChain],
        invocationsConsumed: execution.invocationsConsumed,
        budgetRemaining: maxInvocations - execution.invocationsConsumed
      }
    });
  }

  function delegateAgent(execution, targetAgentName, invocationCost = 1, inputKey) {
    const sourceAgentName = execution.currentAgent;
    const sourceAgent = agents.get(sourceAgentName);
    if (!agents.has(targetAgentName)) {
      delegationError(
        execution,
        "AGENT_NOT_FOUND",
        `Delegated agent '${String(targetAgentName)}' is not defined in the validated network.`,
        "delegateAgent",
        { sourceAgent: sourceAgentName, targetAgent: targetAgentName }
      );
    }
    if (!sourceAgent.tools.includes(targetAgentName)) {
      delegationError(
        execution,
        "DELEGATION_NOT_AUTHORIZED",
        `Agent '${sourceAgentName}' is not authorized to delegate to '${targetAgentName}'.`,
        `$network.tools.${sourceAgentName}.tools`,
        { sourceAgent: sourceAgentName, targetAgent: targetAgentName }
      );
    }
    if (execution.agentChain.some((name, i) => name === targetAgentName && execution.inputs[i] === inputKey)) {
      delegationError(
        execution,
        "DELEGATION_CYCLE",
        `Delegation to '${targetAgentName}' would create an agent cycle.`,
        "agent_chain",
        { agentChain: [...execution.agentChain], targetAgent: targetAgentName }
      );
    }
    const nextDepth = execution.agentChain.length;
    if (nextDepth > maxDepth) {
      delegationError(
        execution,
        "MAX_DEPTH_EXCEEDED",
        `Delegation depth ${nextDepth} exceeds the declared maximum ${maxDepth}.`,
        "$network.metadata.execution_limits.max_composition_depth",
        { maxDepth, attemptedDepth: nextDepth }
      );
    }
    try {
      assertExecutionActive(execution);
      consumeInvocation(execution, { agentName: sourceAgentName }, invocationCost, "agent.delegate");
    } catch (error) {
      emit("delegation.rejected", {
        execution,
        agentName: sourceAgentName,
        details: { code: error.code, targetAgent: targetAgentName }
      });
      throw error;
    }
    emit("agent.delegated", {
      execution,
      agentName: sourceAgentName,
      details: { fromAgent: sourceAgentName, toAgent: targetAgentName }
    });
    execution.agentChain.push(targetAgentName);
    execution.inputs.push(inputKey);
    execution.currentAgent = targetAgentName;
    emit("agent.started", {
      execution,
      agentName: targetAgentName,
      details: {
        agentChain: [...execution.agentChain],
        invocationsConsumed: execution.invocationsConsumed,
        budgetRemaining: maxInvocations - execution.invocationsConsumed
      }
    });
  }

  async function executeDelegationPath({ agentPath, toolName, arguments: argumentsValue = {} } = {}) {
    if (!Array.isArray(agentPath) || agentPath.length === 0 || agentPath.some((name) => typeof name !== "string" || name.trim() === "")) {
      throw new DeclarativeExecutionError(
        "INVALID_DELEGATION_PATH",
        "agentPath must be a non-empty array of exact agent names.",
        { phase: "delegation", path: "agentPath" }
      );
    }
    const execution = createExecutionContext();
    const startedAgents = [];
    try {
      const frontAgentName = validatedNetwork.validation.frontMan;
      startAgent(execution, frontAgentName);
      startedAgents.push(frontAgentName);
      for (const targetAgentName of agentPath) {
        delegateAgent(execution, targetAgentName);
        startedAgents.push(targetAgentName);
      }

      const toolResult = await dispatchInternal({
        agentName: execution.currentAgent,
        toolName,
        arguments: argumentsValue
      }, execution);

      for (let index = startedAgents.length - 1; index >= 0; index -= 1) {
        const agentName = startedAgents[index];
        execution.currentAgent = agentName;
        emit("agent.completed", {
          execution,
          agentName,
          details: {
            returnedFrom: index + 1 < startedAgents.length ? startedAgents[index + 1] : toolName
          }
        });
      }
      execution.currentAgent = null;
      return Object.freeze({
        status: "success",
        executionId: execution.executionId,
        frontAgent: validatedNetwork.validation.frontMan,
        delegatedAgent: startedAgents.at(-1),
        agentChain: Object.freeze([...startedAgents]),
        toolResult,
        context: snapshotExecution(execution)
      });
    } catch (error) {
      for (let index = startedAgents.length - 1; index >= 0; index -= 1) {
        const agentName = startedAgents[index];
        execution.currentAgent = agentName;
        emit("agent.failed", {
          execution,
          agentName,
          details: { code: error?.code || "UNEXPECTED_EXECUTION_ERROR" }
        });
      }
      execution.currentAgent = null;
      throw error;
    }
  }

  function executeVoltEdgeDiagnostic() {
    return executeDelegationPath({
      agentPath: ["State_Form_Specialist"],
      toolName: "getPageState",
      arguments: {}
    });
  }

  // The model never receives this session. The loop uses the same dispatcher,
  // delegation stack, invocation counter and deadline as deterministic execution.
  function openAgentSession(signal, peerScope, mcpScope, rootKey, runDeadline = Infinity) {
    if (peerScope) claimPeerSession(peerScope, validatedNetwork, signal);
    if (mcpScope) claimMcpSession(mcpScope, validatedNetwork, signal);
    const execution = createExecutionContext(peerScope?.executionId);
    execution.remoteScope = Boolean(peerScope || mcpScope);
    execution.deadlineAt = Math.min(execution.deadlineAt, runDeadline);
    if (mcpScope) {
      execution.mcpScope = mcpScope;
      execution.deadlineAt = Math.min(execution.deadlineAt, now() + mcpScope.remaining());
    }
    if (peerScope) {
      execution.invocationLimit = Math.min(maxInvocations, peerScope.limits.max_agent_invocations);
      execution.deadlineAt = Math.min(execution.deadlineAt, now() + peerScope.remaining());
    }
    execution.externalSignal = signal;
    startAgent(execution, validatedNetwork.validation.frontMan);
    execution.inputs.push(rootKey);
    if (checkoutEnabled) {
      try { execution.checkoutClaim = siteActions.reserveCheckout(boundCheckout.handler, checkoutRequestId); }
      catch (error) {
        executions.delete(execution.executionId);
        fail(error.code, "The local checkout request could not be reserved.");
      }
    }
    const cancel = () => execution.abortController.abort();
    signal?.addEventListener("abort", cancel, { once: true });

    function definitions() {
      if (mcpScope) return mcpScope.definitions(execution.currentAgent);
      const tools = [];
      for (const name of new Set(agents.get(execution.currentAgent).tools)) {
        if (typeof name !== "string" || peers.has(name) || execution.remoteScope && (name === "setPublicField" || published.has(name))) continue;
        const target = agents.get(name);
        if (target && !registry.has(name) && !catalog.has(name)) {
          const { description, parameters } = target.function;
          tools.push({ type: "function", function: { name, description, parameters } });
        } else if (!target) {
          const parameters = allowedSchema(name);
          if (parameters) tools.push({ type: "function", function: { name, parameters,
            ...(published.has(name) ? {description:catalog.get(name).description} : {}) } });
        }
      }
      return tools;
    }

    let currentPeer = null;
    return Object.freeze({
      get agent() { return agents.get(execution.currentAgent); },
      get consumed() { return execution.invocationsConsumed; },
      get accounting() { return { agent_entries: execution.agentEntries, delegations: execution.handoffs, tool_calls: execution.toolCalls,
        agent_invocations: execution.agentEntries + execution.modelTurns, agent_limit: Math.min(agentLimit, peerScope?.limits.max_agent_invocations ?? agentLimit), step_limit: execution.invocationLimit ?? maxInvocations,
        depth_limit: Math.min(maxDepth, peerScope?.limits.max_composition_depth ?? maxDepth), timeout_ms: executionTimeoutMs }; },
      remaining() { assertExecutionActive(execution); return Math.max(1, execution.deadlineAt - now()); },
      get receipts() { return Object.freeze([...execution.receipts]); },
      get signal() { return execution.abortController.signal; },
      definitions,
      checkActive() { assertExecutionActive(execution); },
      async visitPeerAgent(agent, visit, inputKey) {
        if (!peerScope || peerScope.agent(agent.name) !== agent) fail("UNVALIDATED_PEER", "A validated peer agent is required.");
        if (currentPeer ? !peerScope.definitions(currentPeer).some(t => t.function.name === agent.name)
          : execution.currentAgent !== validatedNetwork.validation.frontMan || agent !== peerScope.front) {
          fail("DELEGATION_NOT_AUTHORIZED", "This peer delegation is not declared.");
        }
        const target = peerScope.agentId(agent.name);
        if (execution.agentChain.some((name, i) => name === target && execution.inputs[i] === inputKey)) fail("DELEGATION_CYCLE", "Identical active peer invocation.");
        peerScope.enter(execution.agentChain.length);
        assertExecutionActive(execution);
        consumeInvocation(execution, { agentName: execution.currentAgent }, 2, "agent.delegate");
        execution.currentAgent = target;
        execution.inputs.push(inputKey);
        execution.agentChain.push(execution.currentAgent);
        const parentPeer = currentPeer;
        currentPeer = agent;
        try { return await visit(); }
        finally { currentPeer = parentPeer; execution.inputs.pop(); execution.agentChain.pop(); execution.currentAgent = execution.agentChain.at(-1); }
      },
      chargeInference() {
        assertExecutionActive(execution);
        consumeInvocation(execution, { agentName: execution.currentAgent }, 1, "router.post");
        return Math.max(1, execution.deadlineAt - now());
      },
      async dispatch(name, args) {
        const result = await dispatchInternal({ agentName: execution.currentAgent, toolName: name, arguments: args }, execution);
        const project = (mcpScope ? mcpScope.lookup(execution.currentAgent, name) : registry.get(name)).publicResult;
        return project ? project(result.output) : { completed: true };
      },
      async delegate(name, visit, inputKey) {
        // A model-directed handoff consumes one delegation and one agent entry.
        delegateAgent(execution, name, 2, inputKey);
        try {
          return await visit();
        } finally {
          execution.inputs.pop();
          execution.agentChain.pop();
          execution.currentAgent = execution.agentChain.at(-1);
        }
      },
      close() {
        execution.checkoutClaim?.close();
        signal?.removeEventListener("abort", cancel);
        execution.abortController.abort();
        executions.delete(execution.executionId);
      }
    });
  }

  function executeFrontTool(toolName, argumentsValue = {}) {
    return dispatch({
      agentName: validatedNetwork.validation.frontMan,
      toolName,
      arguments: argumentsValue
    });
  }

  function getTrace() {
    return Object.freeze([...trace]);
  }

  function getExecutionContext(executionId) {
    const execution = executions.get(executionId);
    return execution ? snapshotExecution(execution) : null;
  }

  function getState() {
    return deepFreeze({
      networkName: validatedNetwork.selectedNetwork,
      frontAgent: validatedNetwork.validation.frontMan,
      limits: { maxDepth, maxInvocations, timeoutMs: executionTimeoutMs },
      stats: { ...stats },
      sessionStartedAt
    });
  }

  return Object.freeze({
    networkName: validatedNetwork.selectedNetwork,
    frontAgent: validatedNetwork.validation.frontMan,
    dispatch,
    executeFrontTool,
    executeDelegationPath,
    openAgentSession,
    executeVoltEdgeDiagnostic,
    getTrace,
    getExecutionContext,
    getState
  });
}
