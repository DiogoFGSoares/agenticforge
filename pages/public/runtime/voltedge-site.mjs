import { createDeclarativeExecutor, createVoltEdgeToolRegistry } from "./declarative-executor.mjs";
import { confirmVoltEdgeAction } from "./action-consent.mjs";
import { CHECKOUT } from "./voltedge-actions.mjs";

export const confirmAction = (request, signal) => confirmVoltEdgeAction(request, signal, { trustedClicks: true });

// Only publisher-owned SKU values may be disclosed to the router.
const prices = new Map([
  ["Otari Local Router Box ($299)", 299],
  ["AI Workstation GPU 24GB ($1,199)", 1199],
  ["Zero-Trust Hardware Security Key ($59)", 59]
]);

export function bindTarget(page, catalog) {
  const root = page.querySelector("#authorizedVoltEdgeHost > #techStoreRoot");
  const registry = createVoltEdgeToolRegistry({ root, includeActions: true, includeCheckout: true });
  const form = root.querySelector("#hardwareOrderForm");
  for (const action of catalog.actions) {
    const element = root.querySelector(action.selector);
    const bound = action.name === "getPageState" ? element === form && action.effect === "read_only" : element?.form === form;
    if (!registry.has(action.name) || !bound || !element || element.localName !== action.tag || element.disabled)
      throw new Error("Missing site binding for " + action.name);
  }
  if (!root.querySelector("#demoCheckoutLog")) throw new Error("Missing checkout evidence log");
  const read = registry.get("getPageState");
  registry.set("getPageState", { ...read, publicResult(snapshot) {
    const product = snapshot.fields.productSelect;
    return { ...read.publicResult(snapshot), product: prices.has(product) ? product : null };
  } });
  return registry;
}

export function bindQuote(page) {
  const form = page.querySelector("#hardwareOrderForm");
  const banner = page.querySelector("#livePreviewStatus");
  function quote(reviewed) {
    const product = form.elements.sku.value, qty = Number(form.elements.quantity.value);
    const promo = form.elements.promoCode.value.trim().toUpperCase();
    delete banner.dataset.quoteTotal;
    if (!prices.has(product) || !Number.isInteger(qty) || qty < 1 || qty > 20) {
      banner.textContent = "Choose a product and 1–20 units."; return;
    }
    const total = (prices.get(product) * qty * (promo ? 0.8 : 1)).toFixed(2);
    banner.textContent = "Cart: " + qty + "x " + product + " | Promo: " + (promo || "None")
      + (promo ? " (-20% OFF Applied!)" : "") + " | Total: $" + total;
    if (reviewed) {
      banner.dataset.quoteTotal = total;
      banner.dataset.quoteRevision = String(Number(banner.dataset.quoteRevision || 0) + 1);
    }
  }
  form.addEventListener("submit", event => event.preventDefault());
  form.addEventListener("change", () => quote(false));
  form.addEventListener("input", () => quote(false));
  page.querySelector("#recalcCartBtn").addEventListener("click", () => quote(true));
  quote(false);
}

export function activateTarget(page, execute, network, registry) {
  bindQuote(page);
  page.querySelector("#checkoutOrderBtn").addEventListener("click", () => execute(async signal => {
    const executor = createDeclarativeExecutor({ validatedNetwork: network, toolRegistry: registry,
      checkoutRequestId: crypto.randomUUID(), confirmAction });
    const session = executor.openAgentSession(signal);
    try {
      await session.delegate("Critical_Action_Specialist", () => session.dispatch(CHECKOUT, {}));
      return { content: "Recorded one local simulation.", receipts: session.receipts, trace: executor.getTrace() };
    } catch (error) {
      error.receipts = session.receipts; error.trace = executor.getTrace(); throw error;
    } finally { session.close(); }
  }));
}
