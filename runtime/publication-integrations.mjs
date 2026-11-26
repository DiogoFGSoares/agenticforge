import { resolvePeerResource } from "./declarative-loader.mjs";
import { resolvePeerTarget } from "./peer-discovery.mjs";
import { CAPABILITY } from "./mcp-client.mjs";
import { CURRENT, LEGACY } from "./mcp-transport.mjs";

export function publicEndpoint(value) {
  const url = resolvePeerResource(value);
  if (url.href !== value || url.search || value.includes("?") || url.protocol !== "https:" ||
      ["localhost", "[::1]"].includes(url.hostname) || url.hostname.startsWith("127.") || url.hostname.endsWith(".localhost"))
    throw new Error("Expected a canonical public HTTPS URL without query, fragment or credentials.");
  return url;
}

export function publicationIntegrations(caller) {
  const { network, validation, manifestEntry, manifest, selectedNetwork } = caller;
  const front = network.tools[0];
  const links = caller.links?.networks?.[selectedNetwork] ?? {};
  const peers = [];
  const localNames = new Set([...validation.agentNames, ...validation.actionNames, ...validation.runtimeToolNames]);
  const origins = new Set();
  for (const name of validation.linkNames) {
    if (localNames.has(name) || !Object.hasOwn(links, name) || front.tools.filter(t => t === name).length !== 1)
      throw new Error("UNAVAILABLE · Ambiguous or unreachable peer " + name);
    const target = resolvePeerTarget(caller, name);
    const bundled = !/^https?:/i.test(links[name]);
    if (bundled && (target.siteBase.href !== new URL(".", caller.manifestUrl).href ||
        target.name === selectedNetwork || !manifest.networks.some(e => e.name === target.name)))
      throw new Error("UNAVAILABLE · Unknown bundled peer");
    if (!bundled) origins.add(target.origin);
    peers.push({ name, exactName: target.name, origin: target.origin, bundled });
  }
  const policy = manifest.peer_policy;
  if (policy?.require_user_consent !== true || policy.sly_data_default !== "deny" || network.metadata.sly_data_policy?.default !== "deny" ||
      policy.allow_cross_origin_peers !== Boolean(origins.size) || !Array.isArray(policy.allowed_peers) ||
      policy.allowed_peers.length !== origins.size || policy.allowed_peers.some(o => !origins.has(o)))
    throw new Error("UNAVAILABLE · Inconsistent publication peer policy");

  const mcp = manifestEntry.mcp_endpoints ?? [];
  const refs = front.tools.filter(t => typeof t !== "string");
  if (!Array.isArray(mcp) || refs.length !== mcp.length || network.tools.slice(1).some(a => a.tools.some(t => typeof t !== "string")) ||
      new Set(mcp.map(e => e?.url)).size !== mcp.length) throw new Error("UNAVAILABLE · Inconsistent MCP declarations");
  for (const e of mcp) {
    const matching = refs.filter(ref => ref.url === e?.url);
    if (!e || Object.keys(e).some(k => !["url","agents","protocolVersion"].includes(k)) ||
        ![CURRENT, LEGACY].includes(e.protocolVersion) || !e.agents || Object.keys(e.agents).length !== 1 ||
        !Object.hasOwn(e.agents,front.name) || !e.agents[front.name] || Object.keys(e.agents[front.name]).length !== 1 ||
        e.agents[front.name][CAPABILITY] !== "read_only" || matching.length !== 1 || matching[0].tools.length !== 1 ||
        matching[0].tools[0] !== CAPABILITY || localNames.has(CAPABILITY) || Object.hasOwn(links,CAPABILITY))
      throw new Error("UNAVAILABLE · Unsupported MCP permission, protocol or tool");
    publicEndpoint(e.url);
  }
  return { peers, mcp };
}

export function remoteSelection(caller, value, { confirmContact, fetchPackage, routerEndpoint }) {
  const { peers, mcp } = publicationIntegrations(caller);
  const routerOrigin = new URL(routerEndpoint).origin;
  if (mcp.some(e => new URL(e.url).origin === routerOrigin) || peers.some(p => !p.bundled && p.origin === routerOrigin))
    throw new Error("UNAVAILABLE · Router and external integration require separate origins");
  if (!value) return {};
  const endpoint = mcp.find(e => "mcp:" + e.url === value);
  if (endpoint) return { mcpRequest: { endpoint: endpoint.url, requireReadOnlyHint: true, confirmContact } };
  const peer = peers.find(p => p.name === value);
  if (!peer) throw new Error("UNAVAILABLE · Undeclared integration");
  return { peerRequest: { reference: peer.name, networkName: peer.exactName,
    ...(peer.bundled && fetchPackage ? { fetchImpl: fetchPackage } : {}),
    confirmContact: (review, signal) => review.origin === peer.origin && confirmContact(review, signal) } };
}

export function fillIntegrationSelector(select, caller) {
  const { peers, mcp } = caller ? publicationIntegrations(caller) : { peers: [], mcp: [] };
  select.replaceChildren(new Option("This page · local tools", ""),
    ...peers.map(p => new Option(p.bundled ? "Bundled peer · " + p.exactName :
      "External peer · " + p.name + " → " + p.exactName + " (" + p.origin + ")", p.name)),
    ...mcp.map(e => new Option("MCP · " + CAPABILITY + " · " + e.url, "mcp:" + e.url)));
  return "External peers · " + (peers.filter(p => !p.bundled).map(p => p.exactName).join(", ") || "NOT CONFIGURED") +
    " | MCP · " + (mcp.length ? CAPABILITY + " (read_only)" : "NOT CONFIGURED");
}
