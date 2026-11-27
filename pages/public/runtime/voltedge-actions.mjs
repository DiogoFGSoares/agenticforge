// The publisher binds these exact controls. Catalog strings never select arbitrary DOM.
const bindings = [
  ["set_product_select", "product", "#productSelect", "select", "Select the reviewed product."],
  ["set_quantity_input", "quantity", "#quantityInput", "input", "Set the unit quantity."],
  ["set_promo_code_input", "promo", "#promoCodeInput", "input", "Replace the promo field."],
  ["exec_recalculate_quote", "quote", "#recalcCartBtn", "button", "Refresh the local quote total."]
];
export const CHECKOUT = "exec_submit_purchase_checkout";
const checkoutBinding = [CHECKOUT, "checkout", "#checkoutOrderBtn", "button",
  "Record one irreversible local checkout simulation. No payment or commercial order will be created."];

function observedQuote(fields) {
  const status = fields.status;
  const total = /\| Total: \$(\d+\.\d{2})$/.exec(status.textContent)?.[1];
  const quantity = Number(fields.quantity.value);
  const promo = fields.promo.value.trim().toUpperCase();
  const discount = promo ? " (-20% OFF Applied!)" : "";
  const summary = `Cart: ${quantity}x ${fields.product.value} | Promo: ${promo || "None"}${discount} | Total: $${total}`;
  if (!status.dataset.quoteRevision || !total || status.dataset.quoteTotal !== total
    || !status.textContent.endsWith(summary)) return null;
  return { total, currency: "USD", quantity, promoApplied: Boolean(promo) };
}

export class VoltEdgeActionError extends Error {
  constructor(code) { super(code); this.code = code; }
}

function stop(code) { throw new VoltEdgeActionError(code); }

// Each dispatcher binding owns its permits. No public factory can redeem a
// review or invoke a handler belonging to another instance.
export class VoltEdgeActions {
  #actions = new WeakMap();
  #approved = new WeakMap();
  #checkoutIds = new Set();
  #busyRoots = new WeakSet();

  reserveCheckout(handler, id) {
    const binding = this.#actions.get(handler);
    if (binding?.name !== CHECKOUT || typeof id !== "string" || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(id)) stop("INVALID_CHECKOUT_REQUEST");
    if (this.#checkoutIds.has(id)) stop("DUPLICATE_CHECKOUT_REQUEST");
    if (this.#busyRoots.has(binding.root)) stop("CHECKOUT_IN_PROGRESS");
    this.#checkoutIds.add(id);
    this.#busyRoots.add(binding.root);
    let active = true;
    let used = false;
    return {
      id,
      consume() {
        if (!active || used) stop("DUPLICATE_CHECKOUT_REQUEST");
        used = true;
      },
      close: () => {
        if (active) this.#busyRoots.delete(binding.root);
        active = false;
      }
    };
  }

  register(registry, root, fields, assertBoundary, includeCheckout) {
    const permits = this.#approved;
    const host = root.parentElement;
    const doc = root.ownerDocument;
    const controls = { ...fields, quote: root.querySelector("#recalcCartBtn") };
    if (includeCheckout) controls.checkout = root.querySelector("#checkoutOrderBtn");
    const checkoutLog = includeCheckout && root.querySelector("#demoCheckoutLog");
    for (const [name, field, selector, tag, expectedEffect] of includeCheckout ? [...bindings, checkoutBinding] : bindings) {
      const element = controls[field];
      const critical = field === "checkout";
      const effect = critical ? "irreversible_write" : field === "quote" ? "read_only" : "reversible_write";
      const destination = `${doc.location.origin} #authorizedVoltEdgeHost > #techStoreRoot ${selector}`;
      function checkBinding() {
        assertBoundary();
        if (doc !== globalThis.document && typeof globalThis.document !== "undefined") stop("UNAUTHORIZED_DOM_ROOT");
        if (root.parentElement !== host || doc.querySelector("#authorizedVoltEdgeHost > #techStoreRoot") !== root
          || root.closest("[hidden]") || !element || root.querySelector(selector) !== element
          || element.localName !== tag || element.form !== fields.form
          || (tag === "button" && element.type !== "button") || element.disabled) stop("ACTION_TARGET_UNAVAILABLE");
        if (critical && (!checkoutLog || root.querySelector("#demoCheckoutLog") !== checkoutLog
          || !root.contains(checkoutLog))) stop("ACTION_TARGET_UNAVAILABLE");
      }
      function snapshot() {
        checkBinding();
        if (root.querySelector("#hardwareOrderForm") !== fields.form || root.querySelector("#livePreviewStatus") !== fields.status
          || root.querySelector("#productSelect") !== fields.product || fields.product.form !== fields.form
          || root.querySelector("#quantityInput") !== fields.quantity || fields.quantity.form !== fields.form
          || root.querySelector("#promoCodeInput") !== fields.promo || fields.promo.form !== fields.form) stop("ACTION_TARGET_UNAVAILABLE");
        const quote = observedQuote(fields);
        if (!quote || !/^[1-9]\d{0,12}$/.test(fields.status.dataset.quoteRevision)
          || !Number.isInteger(quote.quantity) || quote.quantity < 1 || quote.quantity > 20
          || fields.product.selectedIndex < 0) stop("CHECKOUT_REQUIRES_CURRENT_QUOTE");
        return Object.freeze({ product: fields.product.value, productIndex: fields.product.selectedIndex,
          quantity: quote.quantity, quantityText: fields.quantity.value, promo: fields.promo.value,
          total: quote.total, currency: quote.currency, revision: fields.status.dataset.quoteRevision });
      }
      function validate(args) {
        checkBinding();
        if (field === "quantity") {
          if (!/^(?:[1-9]|1[0-9]|20)$/.test(args.value ?? "")) stop("INVALID_ARGUMENTS");
          return { value: Number(args.value) };
        }
        if (field === "product") {
          const optionIndex = Array.from(element.options).findIndex(o => !o.disabled && o.value === args.value);
          if (optionIndex < 0) stop("INVALID_ARGUMENTS");
          return { optionIndex };
        }
        if (field === "promo" && typeof args.value !== "string") stop("INVALID_ARGUMENTS");
        return args.value === undefined ? {} : { value: "[redacted]" };
      }
      function handler(args, { permit } = {}) {
        const call = permits.get(permit);
        if (!call || call.handler !== handler || call.args !== args) stop("CONSENT_REQUIRED");
        permits.delete(permit);
        validate(args);
        call.guard();
        if (critical) {
          const entry = doc.createElement("li");
          const message = `Local checkout simulation · ${call.snapshot.currency} ${call.snapshot.total} · ${call.id} · no payment or order`;
          entry.textContent = message;
          entry.dataset.requestId = call.id;
          call.start();
          checkoutLog.appendChild(entry);
          call.guard();
          checkBinding();
          if (entry.parentElement !== checkoutLog || entry.dataset.requestId !== call.id || entry.textContent !== message) {
            stop("ACTION_OUTCOME_UNKNOWN");
          }
          return { demo_only: true, local_record_id: call.id, total: call.snapshot.total, currency: call.snapshot.currency };
        }
        if (field === "quote") {
          const before = fields.status.dataset.quoteRevision;
          call.start();
          element.click();
          call.guard();
          checkBinding();
          const result = observedQuote(fields);
          if (!result || fields.status.dataset.quoteRevision === before) stop("ACTION_OUTCOME_UNKNOWN");
          return result;
        }
        call.start();
        element.value = args.value;
        for (const event of ["input", "change"]) {
          call.guard();
          checkBinding();
          element.dispatchEvent(new Event(event, { bubbles: true }));
        }
        call.guard();
        checkBinding();
        if (element.value !== args.value) stop("ACTION_STATE_MISMATCH");
        if (field === "quantity") return { quantity: Number(element.value) };
        if (field === "product") return { selectedIndex: element.selectedIndex, matchesRequested: true };
        return { matchesRequested: true, populated: element.value.length > 0 };
      }
      this.#actions.set(handler, { name, effect, selector, tag, destination, expectedEffect, validate, root, snapshot, status: fields.status });
      registry.set(name, Object.freeze({ name, effect, handler, publicResult: receipt => ({
        action: receipt.action, final_state: receipt.final_state, evidence: receipt.evidence
      }) }));
    }
  }

  has(handler) { return this.#actions.has(handler); }

  // Shares the dispatcher's private, one-use permits and receipt lifecycle.
  registerReviewedField(registry, action, destination, openReview) {
    const permits = this.#approved;
    function handler(args, { permit } = {}) {
      const call = permits.get(permit);
      if (!call || call.handler !== handler || call.args !== args) stop("CONSENT_REQUIRED");
      permits.delete(permit);
      call.guard();
      call.fieldReview.checkCurrent();
      call.start();
      call.fieldReview.write();
      call.guard();
      return call.fieldReview.verify();
    }
    this.#actions.set(handler, { name: action.name, effect: action.effect, action, openReview, destination,
      expectedEffect: "Update only this generated Live public fields control." });
    registry.set(action.name, Object.freeze({ effect: action.effect, handler, publicResult: receipt => ({
      request_id: receipt.request_id, action: receipt.action, final_state: receipt.final_state, evidence: receipt.evidence
    }) }));
  }

  matches(tool, catalog, threshold) {
    const binding = this.#actions.get(tool.handler);
    if (binding?.openReview) return catalog === binding.action && tool.name === binding.name && tool.effect === binding.effect;
    return binding && catalog?.enabled === true && catalog.name === binding.name
      && catalog.effect === binding.effect && tool.effect === binding.effect
      && catalog.selector === binding.selector && catalog.tag === binding.tag
      && Number.isFinite(threshold) && threshold > 0 && threshold <= 1
      && Number.isFinite(catalog.mutation_risk_score) && catalog.mutation_risk_score >= 0
      && (binding.name === CHECKOUT
        ? catalog.requires_user_confirmation === true && catalog.mutation_risk_score >= Math.max(0.65, threshold)
          && catalog.mutation_risk_score <= 1
        : catalog.mutation_risk_score < Math.min(0.65, threshold));
  }

  prepare(tool, args, executionId, ask, guard, signal, now, claim, deadline) {
    const binding = this.#actions.get(tool.handler);
    if (!binding) stop("UNREGISTERED_ACTION");
    const permits = this.#approved;
    const critical = binding.name === CHECKOUT;
    const requestId = critical ? claim.id : crypto.randomUUID();
    const expires = Math.min(deadline, now() + 30_000);
    const permit = Object.freeze({});
    let consent = "not_requested";
    let started = false;
    let closed = false;
    let publicArgs = {};
    let reviewed;
    let approvedSnapshot = null;
    let changed = false;
    let observer;
    let fieldReview;
    const markChanged = () => { changed = true; };
    function check() {
      if (closed) stop("ACTION_CLOSED");
      guard();
    }
    return {
      get started() { return started; },
      async run() {
        check();
        if (binding.openReview) {
          fieldReview = binding.openReview(args);
          publicArgs = args;
        } else publicArgs = binding.validate(args);
        if (critical) {
          claim.consume();
          reviewed = binding.snapshot();
          binding.root.addEventListener("input", markChanged, true);
          binding.root.addEventListener("change", markChanged, true);
          if (typeof MutationObserver !== "undefined") {
            observer = new MutationObserver(markChanged);
            observer.observe(binding.status, { subtree: true, childList: true, characterData: true, attributes: true });
          }
        }
        consent = "pending";
        const response = await ask(Object.freeze({
          request_id: requestId, execution_id: executionId, action: binding.name,
          destination: binding.destination, arguments: args, expected_effect: binding.expectedEffect,
          ...(fieldReview ? { effect: binding.effect, snapshot: fieldReview.snapshot } : {}),
          ...(critical ? { effect: binding.effect, snapshot: reviewed, expires_at: new Date(expires).toISOString() } : {}),
          approve: () => permit
        }), signal);
        check();
        if ((critical || fieldReview) && now() >= expires) stop("APPROVAL_EXPIRED");
        if (response !== permit) {
          consent = "denied";
          stop(response == null || response === false ? "CONSENT_DENIED" : "INVALID_APPROVAL");
        }
        consent = "approved";
        if (critical) {
          if (changed || observer?.takeRecords().length) stop("CHECKOUT_REVIEW_CHANGED");
          let current;
          try { current = binding.snapshot(); } catch { stop("CHECKOUT_REVIEW_CHANGED"); }
          if (JSON.stringify(current) !== JSON.stringify(reviewed)) stop("CHECKOUT_REVIEW_CHANGED");
          approvedSnapshot = Object.freeze({ product_index: reviewed.productIndex, quantity: reviewed.quantity,
            promo_present: Boolean(reviewed.promo), total: reviewed.total, currency: reviewed.currency, quote_revision: reviewed.revision });
        }
        permits.set(permit, { handler: tool.handler, args, id: requestId, snapshot: reviewed, fieldReview, guard: check, start() {
          if ((critical || fieldReview) && now() >= expires) stop("APPROVAL_EXPIRED");
          started = true;
        } });
        return tool.handler(args, { permit });
      },
      finish(finalState, evidence) {
        closed = true;
        permits.delete(permit);
        fieldReview?.close();
        if (critical) {
          observer?.disconnect();
          binding.root.removeEventListener("input", markChanged, true);
          binding.root.removeEventListener("change", markChanged, true);
        }
        return Object.freeze({
          request_id: requestId, execution_id: executionId, action: binding.name, destination: binding.destination,
          arguments: Object.freeze(publicArgs), consent: consent === "pending" ? "unanswered" : consent,
          ...(fieldReview ? { reviewed_snapshot: fieldReview.snapshot } : {}),
          ...(critical ? { demo_only: true, approved_snapshot: approvedSnapshot, expires_at: new Date(expires).toISOString() } : {}),
          final_state: finalState, evidence: Object.freeze(evidence), timestamp: new Date(now()).toISOString()
        });
      }
    };
  }
}
