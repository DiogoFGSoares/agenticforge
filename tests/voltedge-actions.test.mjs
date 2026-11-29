import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadAndValidateLocalNetwork } from "../runtime/declarative-loader.mjs";
import { createDeclarativeExecutor, createVoltEdgeToolRegistry } from "../runtime/declarative-executor.mjs";
import { prepareMockLoop } from "../runtime/mock-loop-diagnostic.mjs";
import { CHECKOUT } from "../runtime/voltedge-actions.mjs";
import { runAgentLoop } from "../runtime/agent-loop.mjs";
import { createLlmAdapter } from "../runtime/llm-adapter.mjs";
import { splitCall, streamResponse, frame, end } from "./stream-fixture.mjs";

const worker = "State_Form_Specialist";
const quantity = "set_quantity_input";
const promo = "set_promo_code_input";
const product = "set_product_select";
const quote = "exec_recalculate_quote";
const approve = request => request.approve();

async function loadNetwork(edit) {
  return loadAndValidateLocalNetwork({
    baseUrl: "https://local.invalid/index.html", networkName: "voltedge_hardware_store",
    async fetchImpl(url) {
      const name = new URL(url).pathname.slice(1);
      const json = JSON.parse(await readFile(new URL("../" + name, import.meta.url), "utf8"));
      edit?.(name, json);
      return { ok: true, url, status: 200, text: async () => JSON.stringify(json) };
    }
  });
}

function formFixture() {
  const form = {};
  const fields = new Map();
  const root = {
    id: "techStoreRoot", parentElement: { id: "authorizedVoltEdgeHost" }, isConnected: true,
    querySelector: selector => fields.get(selector), contains: el => [...fields.values()].includes(el),
    closest: () => null, ownerDocument: { location: { origin: "https://local.invalid" }, querySelector: () => root }
  };
  function control(id, localName, value) {
    const node = { localName, value, form, dispatchEvent() {} };
    fields.set("#" + id, node);
    return node;
  }
  fields.set("#hardwareOrderForm", form);
  const sku = control("productSelect", "select", "Router");
  sku.options = [{ value: "Router" }, { value: "Workstation" }];
  Object.defineProperty(sku, "selectedIndex", { get: () => sku.options.findIndex(o => o.value === sku.value) });
  const qty = control("quantityInput", "input", "1");
  const code = control("promoCodeInput", "input", "");
  const status = control("livePreviewStatus", "div", "");
  status.dataset = {};
  const button = control("recalcCartBtn", "button", "");
  button.type = "button";
  let clicks = 0;
  button.click = () => {
    clicks++;
    const total = (299 * Number(qty.value) * (code.value ? 0.8 : 1)).toFixed(2);
    status.dataset.quoteRevision = String(clicks);
    status.dataset.quoteTotal = total;
    status.textContent = `Cart: ${qty.value}x ${sku.value} | Promo: ${code.value || "None"}${code.value ? " (-20% OFF Applied!)" : ""} | Total: $${total}`;
  };
  return { root, sku, qty, code, button, status, fields, control, clicks: () => clicks };
}

async function setup(options = {}) {
  const form = formFixture();
  const network = await loadNetwork(options.edit);
  const toolRegistry = createVoltEdgeToolRegistry({ root: form.root, includeActions: true });
  const executor = createDeclarativeExecutor({
    validatedNetwork: network, toolRegistry, confirmAction: approve, ...options
  });
  const session = executor.openAgentSession(options.signal);
  const dispatch = (name, args) => session.delegate(worker, () => session.dispatch(name, args));
  return { ...form, network, toolRegistry, executor, session, dispatch };
}

test("product, quantity and promo require their own approvals and produce observed, redacted receipts", async () => {
  const proposals = [];
  const f = await setup({ quoteScenario: true, confirmAction(req) { proposals.push(req); return req.approve(); } });
  await f.dispatch(product, { value: "Workstation" });
  await f.dispatch(quantity, { value: "2" });
  await f.dispatch(promo, { value: "PRIVATE_CODE" });
  assert.deepEqual([f.sku.value, f.qty.value, f.code.value], ["Workstation", "2", "PRIVATE_CODE"]);
  assert.deepEqual(proposals.map(p => p.action), [product, quantity, promo]);
  assert.equal(proposals[2].arguments.value, "PRIVATE_CODE");
  for (const [i, receipt] of f.session.receipts.entries()) {
    assert.equal(receipt.request_id, proposals[i].request_id);
    assert.equal(receipt.execution_id, proposals[i].execution_id);
    assert.equal(receipt.final_state, "verified_success");
    assert.equal(receipt.consent, "approved");
    assert.ok(Number.isFinite(Date.parse(receipt.timestamp)));
    assert.ok(proposals[i].expected_effect && proposals[i].destination.startsWith("https://local.invalid #authorizedVoltEdgeHost"));
  }
  assert.equal(new Set(f.session.receipts.map(r => r.request_id)).size, 3);
  assert.deepEqual(f.session.receipts[0].arguments, { optionIndex: 1 });
  assert.ok(!JSON.stringify([f.session.receipts, f.executor.getTrace()]).includes("PRIVATE_CODE"));
  assert.deepEqual(f.session.receipts.map(r => r.evidence), [
    { selectedIndex: 1, matchesRequested: true }, { quantity: 2 }, { matchesRequested: true, populated: true }
  ]);
});

test("a declined request never begins a mutation", async () => {
  const f = await setup({ confirmAction: () => null });
  await assert.rejects(f.dispatch(quantity, { value: "2" }), { code: "CONSENT_DENIED" });
  assert.equal(f.qty.value, "1");
  assert.equal(f.session.receipts[0].consent, "denied");
  assert.deepEqual(f.session.receipts[0].evidence, { mutationStarted: false, reason: "CONSENT_DENIED" });
});

test("consent from a different invocation cannot be replayed for another quantity", async () => {
  let token;
  const f = await setup({ confirmAction(req) { return token ??= req.approve(); } });
  await f.dispatch(quantity, { value: "2" });
  await assert.rejects(f.dispatch(quantity, { value: "3" }), { code: "INVALID_APPROVAL" });
  assert.equal(f.qty.value, "2");
  assert.notEqual(f.session.receipts[0].request_id, f.session.receipts[1].request_id);
});

test("rejects calls without runtime consent, including direct handler or agent-name dispatch", async () => {
  const f = await setup({ confirmAction: undefined });
  await assert.rejects(f.dispatch(quantity, { value: "2" }), { code: "WRITE_TOOL_NOT_ALLOWED" });
  assert.throws(() => f.toolRegistry.get(quantity).handler({ value: "2" }), { code: "CONSENT_REQUIRED" });
  const g = await setup();
  await assert.rejects(g.executor.dispatch({ agentName: worker, toolName: quantity, arguments: { value: "2" } }), { code: "WRITE_TOOL_NOT_ALLOWED" });
  assert.equal(g.qty.value, "1");
});

test("denies a write by the coordinator and irreversible checkout even inside the critical specialist", async () => {
  const f = await setup({ confirmAction: () => assert.fail("Unexpected approval") });
  await assert.rejects(f.session.dispatch(quantity, { value: "2" }), { code: "TOOL_NOT_AUTHORIZED" });
  await f.session.delegate("Critical_Action_Specialist", async () => {
    assert.deepEqual(f.session.definitions(), []);
    await assert.rejects(f.session.dispatch("exec_submit_purchase_checkout", {}), { code: "TOOL_NOT_FOUND" });
    await assert.rejects(f.session.dispatch(quantity, { value: "2" }), { code: "TOOL_NOT_AUTHORIZED" });
  });
  assert.equal(f.qty.value, "1");
});

for (const [label, name, args] of [
  ["typed schema", quantity, { value: 2 }], ["additional argument", quantity, { value: "2", approved: true }],
  ["quantity outside form range", quantity, { value: "21" }], ["missing promo value", promo, {}],
  ["unknown product", product, { value: "Missing" }]
]) {
  test("rejects " + label + " before asking for consent", async () => {
    const f = await setup({ confirmAction: () => assert.fail("Unexpected approval") });
    await assert.rejects(f.dispatch(name, args), { code: "INVALID_ARGUMENTS" });
    assert.equal(f.qty.value, "1");
    assert.equal(f.code.value, "");
    assert.equal(f.sku.value, "Router");
  });
}

test("honors the catalog selector, effect, risk and enabled flag", async () => {
  for (const change of [{ selector: "#other" }, { effect: "irreversible_write" }, { mutation_risk_score: 0.8 }, { enabled: false }]) {
    const f = await setup({ edit(name, json) {
      if (name === "discovered-actions.json") Object.assign(json.actions.find(a => a.name === quantity), change);
    } });
    await assert.rejects(f.dispatch(quantity, { value: "2" }), { code: "WRITE_TOOL_NOT_ALLOWED" });
    assert.equal(f.qty.value, "1");
  }
});

test("rechecks the exact trusted target after approval, including a hidden or replaced root", async () => {
  for (const replace of [f => { f.root.closest = () => ({}); }, f => { f.root.ownerDocument.querySelector = () => ({}); }]) {
    const f = await setup({ confirmAction(req) { replace(f); return req.approve(); } });
    await assert.rejects(f.dispatch(quantity, { value: "2" }), { code: "ACTION_TARGET_UNAVAILABLE" });
    assert.equal(f.qty.value, "1");
    assert.equal(f.session.receipts[0].evidence.mutationStarted, false);
  }
});

test("cancelling pending consent leaves the form unchanged even after a late approval", async () => {
  const controller = new AbortController();
  let late;
  const f = await setup({ signal: controller.signal, confirmAction(req) {
    controller.abort();
    return new Promise(resolve => { late = () => resolve(req.approve()); });
  } });
  await assert.rejects(f.dispatch(quantity, { value: "2" }), { code: "CANCELLED" });
  late();
  await new Promise(r => setImmediate(r));
  assert.equal(f.qty.value, "1");
  assert.equal(f.session.receipts.length, 1);
});

test("an expired deadline before mutation invalidates a late approval", async () => {
  let time = 0;
  const f = await setup({ now: () => time, confirmAction(req) { time = 20001; return req.approve(); } });
  await assert.rejects(f.dispatch(quantity, { value: "2" }), { code: "TIMEOUT" });
  assert.equal(f.session.receipts[0].final_state, "confirmed_failure");
  assert.equal(f.qty.value, "1");
});

test("a deadline crossed during a write records unknown and does not repeat events", async () => {
  let time = 0, events = 0;
  const f = await setup({ now: () => time });
  f.qty.dispatchEvent = () => { events++; time = 20001; };
  await assert.rejects(f.dispatch(quantity, { value: "2" }), { code: "ACTION_OUTCOME_UNKNOWN" });
  const [receipt] = f.session.receipts;
  assert.equal(receipt.final_state, "unknown");
  assert.deepEqual(receipt.evidence, { mutationStarted: true, reason: "TIMEOUT" });
  assert.equal(events, 1);
  assert.equal(f.qty.value, "2");
});

test("reports confirmed failure when the observed field rejects the proposed value", async () => {
  const f = await setup();
  f.qty.dispatchEvent = () => { f.qty.value = "1"; };
  await assert.rejects(f.dispatch(quantity, { value: "2" }), { code: "ACTION_STATE_MISMATCH" });
  assert.equal(f.session.receipts[0].final_state, "confirmed_failure");
});

test("a click with stale quote evidence is unknown and stops the entire agent loop", async () => {
  const f = await setup();
  let clicks = 0;
  f.status.dataset = { quoteRevision: "1", quoteTotal: "478.40" };
  f.status.textContent = "Cart: 2x Router | Promo: OPENWEB26 (-20% OFF Applied!) | Total: $478.40";
  f.button.click = () => { clicks++; };
  await assert.rejects(runQuote(f), error => {
    assert.equal(error.code, "ACTION_OUTCOME_UNKNOWN");
    assert.deepEqual(error.receipts.map(r => r.final_state), ["verified_success", "verified_success", "unknown"]);
    return true;
  });
  assert.equal(clicks, 1);
});

function runQuote(f, confirmAction = approve) {
  const d = prepareMockLoop({ validatedNetwork: f.network, toolRegistry: f.toolRegistry, scenario: "quote", confirmAction });
  return d.run(d.authorizeDestination({ endpoint: d.endpoint, userApproved: true, maxRequests: d.maxRequests, allowSensitiveContent: true }));
}

test("quote E2E delegates, performs two confirmed writes, recalculates and returns real evidence", async () => {
  const f = await setup();
  const result = await runQuote(f);
  assert.equal(result.content, "Verified quote: 2 units, promo applied, USD 478.40.");
  assert.equal(result.iterations, 5);
  assert.equal(result.invocations, 12);
  assert.deepEqual(result.receipts.map(r => r.action), [quantity, promo, quote]);
  assert.equal(new Set(result.receipts.map(r => r.execution_id)).size, 1);
  assert.equal(f.clicks(), 1);
  assert.ok(!JSON.stringify([result.trace, result.receipts]).includes("OPENWEB26"));
});

test("smaller quote budgets fail closed and larger published values are capped at 13", async () => {
  const f = await setup({ edit(name, json) {
    if (name.endsWith(".network.json")) json.metadata.execution_limits.voltedge_quote_invocations = 9;
  } });
  await assert.rejects(runQuote(f), { code: "BUDGET_EXCEEDED" });
  assert.equal(f.clicks(), 0);
  const g = await setup({ quoteScenario: true, edit(name, json) {
    if (name.endsWith(".network.json")) json.metadata.execution_limits.voltedge_quote_invocations = 1000;
  } });
  assert.equal(g.executor.getState().limits.maxInvocations, 13);
  assert.equal(f.executor.getState().limits.maxInvocations, 8);
});

const criticalAgent = "Critical_Action_Specialist";

async function checkoutFixture(options = {}) {
  const f = formFixture();
  const { root } = f;
  const events = new EventTarget();
  root.addEventListener = events.addEventListener.bind(events);
  root.removeEventListener = events.removeEventListener.bind(events);
  root.ownerDocument.createElement = () => ({ dataset: {}, textContent: "" });
  const button = f.control("checkoutOrderBtn", "button");
  button.type = "button";
  button.click = () => assert.fail("The checkout must never submit or click a purchase form.");
  const log = f.control("demoCheckoutLog", "ol");
  const entries = [];
  log.appendChild = el => { el.parentElement = log; entries.push(el); };
  f.qty.value = "2";
  f.code.value = "PRIVATE_PROMO";
  f.button.click();
  const validatedNetwork = await loadNetwork(options.edit);
  const registry = createVoltEdgeToolRegistry({ root, includeActions: true, includeCheckout: true });
  const requestId = crypto.randomUUID();
  function open(override = {}) {
    return createDeclarativeExecutor({ validatedNetwork, toolRegistry: registry, checkoutRequestId: requestId,
      confirmAction: approve, ...options, ...override }).openAgentSession(override.signal ?? options.signal);
  }
  const session = open();
  const checkout = (args = {}) => session.delegate(criticalAgent, () => session.dispatch(CHECKOUT, args));
  return { ...f, log, events, entries, validatedNetwork, registry, requestId, session, open, checkout };
}

test("critical consent binds exact arguments, destination, expiry, form and one demonstrative receipt", async () => {
  let proposal;
  const f = await checkoutFixture({ confirmAction(req) {
    assert.equal(f.entries.length, 0);
    proposal = req;
    return req.approve();
  } });
  const result = await f.checkout({ value: "PRIVATE_ARG" });
  assert.equal(proposal.snapshot.promo, "PRIVATE_PROMO");
  assert.equal(proposal.snapshot.product, f.sku.value);
  assert.equal(proposal.snapshot.total, "478.40");
  assert.equal(proposal.arguments.value, "PRIVATE_ARG");
  assert.equal(proposal.effect, "irreversible_write");
  assert.match(proposal.destination, /#checkoutOrderBtn$/);
  assert.ok(Date.parse(proposal.expires_at) > Date.now());
  const [receipt] = f.session.receipts;
  assert.equal(receipt.request_id, f.requestId);
  assert.equal(receipt.execution_id, proposal.execution_id);
  assert.deepEqual(receipt.approved_snapshot, {
    product_index: 0, quantity: 2, promo_present: true, total: "478.40", currency: "USD", quote_revision: "1"
  });
  assert.equal(receipt.consent, "approved");
  assert.equal(receipt.final_state, "verified_success");
  assert.equal(result.evidence.local_record_id, f.entries[0].dataset.requestId);
  assert.ok(!JSON.stringify(receipt).includes("PRIVATE_"));
  assert.equal(result.evidence.demo_only, true);
});

for (const [label, respond, code] of [
  ["refusal", () => null, "CONSENT_DENIED"],
  ["boolean self-approval", () => true, "INVALID_APPROVAL"],
  ["forged approval object", () => ({ approved: true }), "INVALID_APPROVAL"]
]) {
  test("checkout rejects " + label + " and consumes the request", async () => {
    const f = await checkoutFixture({ confirmAction: respond });
    await assert.rejects(f.checkout(), { code });
    assert.equal(f.entries.length, 0);
    assert.equal(f.session.receipts[0].approved_snapshot, null);
    f.session.close();
    assert.throws(() => f.open(), { code: "DUPLICATE_CHECKOUT_REQUEST" });
  });
}

test("cancelling a pending checkout ignores its late approval", async () => {
  const controller = new AbortController();
  let release;
  const f = await checkoutFixture({ signal: controller.signal, confirmAction(req) {
    controller.abort();
    return new Promise(resolve => { release = () => resolve(req.approve()); });
  } });
  await assert.rejects(f.checkout(), { code: "CANCELLED" });
  release();
  await new Promise(r => setImmediate(r));
  assert.equal(f.entries.length, 0);
  assert.equal(f.session.receipts[0].final_state, "confirmed_failure");
});

test("only a bound critical tool and the published caller can reach checkout consent", async () => {
  const f = await checkoutFixture({ confirmAction: () => assert.fail("Unexpected consent") });
  assert.throws(() => f.registry.get(CHECKOUT).handler({}), { code: "CONSENT_REQUIRED" });
  assert.ok(!f.session.definitions().some(t => t.function.name === CHECKOUT));
  await assert.rejects(f.session.dispatch(CHECKOUT, {}), { code: "TOOL_NOT_AUTHORIZED" });
  await f.session.delegate(worker, async () => {
    await assert.rejects(f.session.dispatch(CHECKOUT, {}), { code: "TOOL_NOT_AUTHORIZED" });
    await assert.rejects(f.session.delegate(criticalAgent, () => f.session.dispatch(CHECKOUT, {})), { code: "DELEGATION_NOT_AUTHORIZED" });
  });
  const unauthorized = f.open({ confirmAction: undefined, checkoutRequestId: undefined });
  await unauthorized.delegate(criticalAgent, async () => {
    assert.deepEqual(unauthorized.definitions(), []);
    await assert.rejects(unauthorized.dispatch(CHECKOUT, {}), { code: "WRITE_TOOL_NOT_ALLOWED" });
  });
  assert.equal(f.entries.length, 0);
});

test("caller-supplied policy and request fields are rejected by the checkout schema", async () => {
  const f = await checkoutFixture({ confirmAction: () => assert.fail("Unexpected consent") });
  for (const args of [{ value: 2 }, { approved: true }, { request_id: f.requestId }, { effect: "read_only" }]) {
    await assert.rejects(f.checkout(args), { code: "INVALID_ARGUMENTS" });
  }
  assert.equal(f.entries.length, 0);
});

test("replaying a permit on a fresh checkout intent cannot repeat an approved or failed action", async () => {
  let token;
  const f = await checkoutFixture({ confirmAction(req) { return token ??= req.approve(); } });
  await f.checkout();
  f.session.close();
  for (let i = 0; i < 2; i++) {
    const s = f.open({ checkoutRequestId: crypto.randomUUID() });
    await assert.rejects(s.delegate(criticalAgent, () => s.dispatch(CHECKOUT, {})), { code: "INVALID_APPROVAL" });
    s.close();
  }
  assert.equal(f.entries.length, 1);
});

for (const [label, mutate] of [
  ["product", f => { f.sku.value = "Workstation"; }],
  ["quantity", f => { f.qty.value = "3"; }],
  ["promo", f => { f.code.value = "OTHER"; }],
  ["displayed total", f => { f.status.textContent += " changed"; }],
  ["quote revision", f => { f.status.dataset.quoteRevision = "2"; }],
  ["form binding", f => { f.fields.set("#quantityInput", { value: "2" }); }],
  ["edit followed by restoration", f => { f.events.dispatchEvent(new Event("input")); }]
]) {
  test("critical review invalidated by changed " + label, async () => {
    const f = await checkoutFixture({ confirmAction(req) { mutate(f); return req.approve(); } });
    await assert.rejects(f.checkout(), { code: "CHECKOUT_REVIEW_CHANGED" });
    assert.equal(f.entries.length, 0);
    assert.equal(f.session.receipts[0].approved_snapshot, null);
  });
}

for (const [elapsed, code] of [[30001, "APPROVAL_EXPIRED"], [90001, "TIMEOUT"]]) {
  test("checkout before write fails with " + code, async () => {
    let time = 1000;
    // Isolate the 30-second approval expiry from the enclosing request deadline.
    const f = await checkoutFixture({ now: () => time, edit(name, json) {
      if (code === "APPROVAL_EXPIRED" && name.endsWith(".network.json")) json.metadata.execution_limits.timeout_ms = 45_000;
    }, confirmAction(req) { time += elapsed; return req.approve(); } });
    await assert.rejects(f.checkout(), { code });
    assert.equal(f.entries.length, 0);
    assert.equal(f.session.receipts[0].evidence.mutationStarted, false);
    f.session.close();
    assert.throws(() => f.open(), { code: "DUPLICATE_CHECKOUT_REQUEST" });
  });
}

test("same request ID is single use across dispatches and executor instances", async () => {
  const f = await checkoutFixture();
  await f.checkout();
  await assert.rejects(f.checkout({ value: "different" }), { code: "DUPLICATE_CHECKOUT_REQUEST" });
  assert.equal(f.session.receipts.length, 1);
  f.session.close();
  assert.throws(() => f.open(), { code: "DUPLICATE_CHECKOUT_REQUEST" });
  assert.equal(f.entries.length, 1);
});

test("two concurrent checkout intents cannot review or mutate the same form together", async () => {
  let release;
  const f = await checkoutFixture({ confirmAction: req => new Promise(resolve => { release = () => resolve(req.approve()); }) });
  const pending = f.checkout();
  await new Promise(r => setImmediate(r));
  assert.throws(() => f.open(), { code: "DUPLICATE_CHECKOUT_REQUEST" });
  assert.throws(() => f.open({ checkoutRequestId: crypto.randomUUID() }), { code: "CHECKOUT_IN_PROGRESS" });
  assert.equal(f.entries.length, 0);
  release(); await pending; f.session.close();
  assert.equal(f.entries.length, 1);
});

for (const interruption of ["timeout", "handler failure", "unobserved append", "cancellation"]) {
  test("checkout reports unknown and never retries after " + interruption, async () => {
    let time = 1000;
    let attempts = 0;
    const controller = new AbortController();
    const f = await checkoutFixture({ now: () => time, signal: controller.signal });
    const append = f.log.appendChild;
    f.log.appendChild = node => {
      attempts++;
      if (interruption === "unobserved append") return;
      append(node);
      if (interruption === "timeout") time += 90001;
      if (interruption === "handler failure") throw new Error("private failure");
      if (interruption === "cancellation") controller.abort();
    };
    await assert.rejects(f.checkout(), { code: "ACTION_OUTCOME_UNKNOWN" });
    const [receipt] = f.session.receipts;
    assert.equal(receipt.final_state, "unknown");
    assert.equal(receipt.evidence.mutationStarted, true);
    assert.equal(receipt.approved_snapshot.quantity, 2);
    assert.ok(!JSON.stringify(receipt).includes("private failure"));
    f.session.close();
    assert.throws(() => f.open({ signal: new AbortController().signal }), { code: "DUPLICATE_CHECKOUT_REQUEST" });
    assert.equal(attempts, 1);
  });
}

test("real adapter rejects model-authored consent even after valid delegation", async () => {
  const f = await checkoutFixture();
  f.session.close();
  const endpoint = "https://mock.invalid/chat";
  let turns = 0;
  const adapter = createLlmAdapter({ async fetchImpl() {
    turns++;
    const name = turns === 1 ? criticalAgent : CHECKOUT;
    const args = turns === 1 ? { inquiry: "Review checkout" } : { approved: true };
    return new Response(JSON.stringify({ choices: [{ finish_reason: "tool_calls", message: {
      role: "assistant", content: null, tool_calls: [{ id: "call_" + turns, type: "function",
        function: { name, arguments: JSON.stringify(args) } }]
    } }] }));
  } });
  await assert.rejects(runAgentLoop({ validatedNetwork: f.validatedNetwork, toolRegistry: f.registry, adapter,
    config: { endpoint, model: "mock", provider: "local" }, checkoutRequestId: crypto.randomUUID(),
    authorization: adapter.authorizeDestination({ endpoint, userApproved: true, maxRequests: 2 }),
    confirmAction: () => assert.fail("A model-approved call reached the consent UI")
  }), { code: "INVALID_ARGUMENTS" });
  assert.equal(turns, 2);
  assert.equal(f.entries.length, 0);
});

test("a streamed checkout interrupted after the approved demo append remains unknown and is never replayed", async () => {
  const f = await checkoutFixture(); f.session.close();
  let requests = 0, approvals = 0, appends = 0;
  const stop = new AbortController();
  const append = f.log.appendChild;
  f.log.appendChild = node => { appends++; append(node); stop.abort(); };
  const endpoint = "https://mock.invalid/chat";
  const adapter = createLlmAdapter({ fetchImpl() {
    requests++;
    const parts = requests === 1 ? splitCall(criticalAgent, { inquiry: "Review demo" }, "delegate") : splitCall(CHECKOUT, {}, "submit");
    return streamResponse(parts.join("") + end);
  } });
  await assert.rejects(runAgentLoop({ validatedNetwork: f.validatedNetwork, toolRegistry: f.registry, adapter,
    config: { endpoint, model: "mock", provider: "local" }, checkoutRequestId: crypto.randomUUID(), stream: true, signal: stop.signal,
    authorization: adapter.authorizeDestination({ endpoint, userApproved: true, maxRequests: 3 }),
    confirmAction(request) { approvals++; return request.approve(); }
  }), error => {
    assert.equal(error.code, "ACTION_OUTCOME_UNKNOWN");
    assert.equal(error.receipts[0].final_state, "unknown");
    assert.equal(error.receipts[0].evidence.mutationStarted, true);
    return true;
  });
  assert.deepEqual([requests, approvals, appends], [2, 1, 1]);
});

for (const approved of [true, false]) test("streamed reversible write honours consent " + approved, async () => {
  const f = await setup(); f.session.close();
  const endpoint = "https://mock.invalid/chat";
  let requests = 0, reviews = 0;
  const adapter = createLlmAdapter({ fetchImpl() {
    requests++;
    const wire = requests === 1 ? splitCall(worker, { inquiry: "Set quantity" }, "delegate").join("")
      : requests === 2 ? splitCall(quantity, { value: "2" }, "quantity").join("") : frame({ content: "Done" }, "stop");
    return streamResponse(wire + end);
  } });
  const run = runAgentLoop({ validatedNetwork: f.network, toolRegistry: f.toolRegistry, adapter, stream: true,
    config: { endpoint, model: "mock", provider: "local" },
    authorization: adapter.authorizeDestination({ endpoint, userApproved: true, maxRequests: 4 }),
    confirmAction(req) { reviews++; assert.equal(f.qty.value, "1"); return approved ? req.approve() : null; } });
  if (approved) {
    const result = await run;
    assert.equal(result.receipts[0].final_state, "verified_success");
    assert.equal(result.receipts[0].evidence.quantity, 2);
  } else await assert.rejects(run, { code: "CONSENT_DENIED" });
  assert.equal(reviews, 1); assert.equal(requests, approved ? 4 : 2); assert.equal(f.qty.value, approved ? "2" : "1");
});

for (const stream of [false, true]) {
  for (const scenario of ["approve", "decline", "unknown", "pre-read", "reserve", "before-write"]) {
    test(`delegated quantity change · ${stream ? "SSE" : "JSON"} · ${scenario}`, async () => {
      const f = await setup();
      f.session.close();
      let reviews = 0, requests = 0;
      if (scenario === "unknown") f.qty.dispatchEvent = () => { throw Error("Observation interrupted"); };
      const endpoint = "https://mock.invalid/chat";
      const adapter = createLlmAdapter({ async fetchImpl(url, options) {
        requests++;
        const { messages, tools } = JSON.parse(options.body);
        const last = messages.at(-1);
        const specialist = messages[0].content.startsWith("Active agent: " + worker);
        let name, args, content;
        if (last.role === "user" && scenario === "pre-read" && !specialist) {
          name = "getPageState"; args = {};
        } else if (!specialist && (last.role === "user" || last.tool_call_id === "getPageState")) {
          name = worker; args = { inquiry: "Set the quantity to 2" };
        } else if (specialist && last.role === "user") {
          name = quantity; args = { value: "2" };
        } else if (specialist) {
          const receipt = JSON.parse(last.content);
          assert.equal(receipt.final_state, "verified_success");
          content = "Verified quantity: " + receipt.evidence.quantity;
        } else {
          assert.equal(tools, undefined, "last available coordinator turn is reserved for text");
          content = JSON.parse(last.content);
          if (scenario === "reserve") {
            assert.match(content, /verified_success.*quantity: 2/);
            content = "Coordinator confirms two units.";
          }
        }
        const finish_reason = name ? "tool_calls" : "stop";
        const tool_calls = name && [{ id: name, type: "function", function: { name, arguments: JSON.stringify(args) } }];
        if (stream) return streamResponse(frame(name ? { tool_calls: [{ index: 0, ...tool_calls[0] }] } : { content }, finish_reason) + end);
        return Response.json({ choices: [{ message: { role: "assistant", content: content ?? null, ...(name && { tool_calls }) }, finish_reason }] });
      } });
      const run = runAgentLoop({ validatedNetwork: f.network, toolRegistry: f.toolRegistry, stream, adapter,
        inquiry: "Set the quantity to 2", config: { endpoint, model: "fixture", provider: "local" },
        authorization: adapter.authorizeDestination({ endpoint, userApproved: true, allowSensitiveContent: true,
          maxRequests: scenario === "reserve" ? 3 : scenario === "before-write" ? 1 : 5 }),
        confirmAction(req) { reviews++; return scenario === "decline" ? null : req.approve(); } });
      if (["approve", "reserve", "pre-read"].includes(scenario)) {
        const result = await run;
        if (scenario === "pre-read") {
          assert.equal(result.sender, "Runtime receipt");
          assert.equal(result.content, "Runtime receipt (verified_success): set_quantity_input. Observed quantity: 2.");
          assert.equal(result.trace.at(-2).type, "loop.receipt_finalized");
          assert.equal(result.trace.at(-2).request_id, result.receipts[0].request_id);
        } else {
          assert.equal(result.sender, undefined);
          assert.equal(result.content, scenario === "reserve" ? "Coordinator confirms two units." : "Verified quantity: 2");
        }
        assert.equal(result.iterations, requests);
        assert.equal(result.budget.llm_calls, requests);
        assert.equal(result.trace.filter(e => e.type === "llm.requested").length, requests);
        assert.equal(result.trace.filter(e => e.type === "llm.stream.started").length, stream ? requests : 0);
        assert.equal(result.trace.filter(e => e.type === "tool.completed" && e.tool === quantity).length, 1);
        assert.equal(result.invocations, scenario === "reserve" ? 7 : 8);
        assert.equal(result.receipts.length, 1);
        assert.equal(result.receipts[0].final_state, "verified_success");
      } else await assert.rejects(run, error => {
        if (scenario === "before-write") {
          assert.equal(error.code, "GRANT_EXHAUSTED");
          assert.equal(error.receipts.length, 0);
        } else {
          assert.equal(error.code, scenario === "unknown" ? "ACTION_OUTCOME_UNKNOWN" : "CONSENT_DENIED");
          assert.equal(error.receipts[0].final_state, scenario === "unknown" ? "unknown" : "confirmed_failure");
        }
        return true;
      });
      assert.equal(reviews, scenario === "before-write" ? 0 : 1);
      assert.equal(f.qty.value, ["decline", "before-write"].includes(scenario) ? "1" : "2");
      assert.equal(requests, {approve:4, decline:2, unknown:2, "pre-read":3, reserve:3, "before-write":1}[scenario]);
    });
  }
}

test("checkout blocks a downgraded catalog effect, missing human confirmation or low risk before a run", async () => {
  for (const delta of [{ effect: "read_only" }, { requires_user_confirmation: false }, { mutation_risk_score: 0.2 }]) {
    await assert.rejects(checkoutFixture({ edit(name, json) {
      if (name === "discovered-actions.json") Object.assign(json.actions.find(a => a.name === CHECKOUT), delta);
    } }), { code: "CHECKOUT_NOT_AUTHORIZED" });
  }
});

test("failure constructing the demo record before append is confirmed and its request cannot be retried", async () => {
  const f = await checkoutFixture();
  f.root.ownerDocument.createElement = () => { throw new Error("PRIVATE_HANDLER_MESSAGE"); };
  await assert.rejects(f.checkout(), { code: "HANDLER_FAILED" });
  assert.equal(f.session.receipts[0].final_state, "confirmed_failure");
  assert.equal(f.session.receipts[0].evidence.mutationStarted, false);
  assert.equal(f.entries.length, 0);
  f.session.close();
  assert.throws(() => f.open(), { code: "DUPLICATE_CHECKOUT_REQUEST" });
});

test("a checkout-specific invocation budget can halt the specialist before the write", async () => {
  const f = await checkoutFixture({ edit(name, json) {
    if (name.endsWith(".network.json")) json.metadata.execution_limits.voltedge_checkout_invocations = 3;
  } });
  await assert.rejects(f.checkout(), { code: "BUDGET_EXCEEDED" });
  assert.equal(f.entries.length, 0);
});

test("checkout-specific allowances cannot extend a shorter published network deadline", async () => {
  let time = 0;
  const f = await checkoutFixture({ now: () => time, confirmAction(req) { time += 20_001; return req.approve(); } });
  await assert.rejects(f.checkout(), { code: "TIMEOUT" });
  assert.equal(f.entries.length, 0);
  assert.equal(f.session.receipts[0].evidence.mutationStarted, false);
  f.session.close();
});

test("quote step allowance cannot raise the published agent invocation limit", async () => {
  const f = await setup({ edit(name, json) {
    if (name.endsWith(".network.json")) json.metadata.execution_limits.max_agent_invocations = 2;
  } });
  await assert.rejects(runQuote(f), e => e.code === "BUDGET_EXCEEDED" && e.blocked.metric === "agent_invocations"
    && e.blocked.consumed === 2 && e.blocked.limit === 2);
  assert.equal(f.clicks(), 0);
});
