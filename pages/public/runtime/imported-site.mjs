import { bindGeneratedFields } from "./declarative-executor.mjs";
import { confirmVoltEdgeAction } from "./action-consent.mjs";

export const confirmAction = (request, signal) => confirmVoltEdgeAction(request, signal, { trustedClicks: true });

export function bindTarget(page, catalog = { actions: [] }) {
  const summary = page.querySelector("#publicStructure");
  const keys = ["outputs", "forms", "fields"];
  function readCounts() {
    if (!summary || page.querySelector("#publicStructure") !== summary) throw new Error("Imported structure is unavailable");
    return Object.fromEntries(keys.map(key => {
      const cells = summary.querySelectorAll('[data-count="' + key + '"]');
      if (cells.length !== 1 || !/^\d{1,4}$/.test(cells[0].textContent)) throw new Error("Invalid public structure summary");
      return [key, Number(cells[0].textContent)];
    }));
  }
  readCounts();
  const registry = new Map([["getPageState", { effect: "read_only",
    handler: readCounts,
    publicResult: counts => counts
  }]]);
  bindGeneratedFields(page, catalog, registry);
  return registry;
}
