import { createDeclarativeExecutor } from "./declarative-executor.mjs";
import { publicationIntegrations } from "./publication-integrations.mjs";
import { CHECKOUT } from "./voltedge-actions.mjs";

// Use the executor's own authorization and binding checks, without calling a tool.
export async function inspectBindings(network, registry) {
  publicationIntegrations(network);
  const actions = network.actionCatalog.actions;
  const checkout = actions.some(action => action.name === CHECKOUT && action.enabled !== false);
  const executor = createDeclarativeExecutor({ validatedNetwork: network, toolRegistry: registry,
    confirmAction: () => null, ...(checkout ? { checkoutRequestId: crypto.randomUUID() } : {}) });
  const session = executor.openAgentSession();
  const seen = new Set(), routes = new Map();
  async function inspect(path = []) {
    const agent = session.agent;
    seen.add(agent.name);
    const names = session.definitions().map(tool => tool.function.name);
    for (const name of agent.tools) {
      // Peer edges are resolved by the consent-gated composition path.
      if (typeof name !== "string" || network.validation.linkNames.includes(name)) continue;
      if (!names.includes(name)) throw new Error("Unbound capability in " + agent.name + ": " + name);
      if (network.validation.agentNames.includes(name)) {
        if (!seen.has(name)) await session.delegate(name, () => inspect([...path, name]));
      } else if (!routes.has(name) || path.length < routes.get(name).length) routes.set(name, path);
    }
  }
  try {
    await inspect();
    if (seen.size !== network.network.tools.length || !routes.has("getPageState")
      || actions.some(action => routes.has(action.name) !== (action.enabled !== false))) throw new Error("Unreachable or disabled action in graph");
  } finally { session.close(); }
  return { frontAgent: executor.frontAgent, routes };
}

export async function verifyBindings(network, registry) {
  return (await inspectBindings(network, registry)).frontAgent;
}
