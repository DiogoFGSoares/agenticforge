import { renderTopology } from "./runtime/studio-topology.mjs";

const element = id => document.getElementById(id);
const mobile = matchMedia("(max-width: 600px)");
const compact = matchMedia("(max-width: 960px)");

// Use the same nodes and verified edges in both layouts. The inspector exposes
// incoming and outgoing links even when the small-screen list hides the lines.
function arrangeList(svg, nodes) {
  svg.setAttribute("viewBox", "0 0 320 " + nodes.length * 50);
  const list = document.createElementNS(svg.namespaceURI, "g");
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", "Network nodes");
  svg.append(list);
  nodes.forEach((node, index) => {
    const item = document.createElementNS(svg.namespaceURI, "g");
    item.setAttribute("role", "listitem");
    list.append(item);
    item.append(node);
    const rect = node.querySelector("rect");
    rect.setAttribute("x", 2);
    rect.setAttribute("y", index * 50 + 3);
    rect.setAttribute("width", 316);
    rect.setAttribute("height", 44);
    const [name, kind] = node.querySelectorAll("text");
    for (const text of [name,kind]) text.setAttribute("x", 13);
    name.setAttribute("y", index * 50 + 21);
    kind.setAttribute("y", index * 50 + 37);
  });
}

function describeNode(name, kind, bundle, reference, graph, links) {
  const agent = graph.tools.find(item => item.name === name);
  if (reference) return [agent?.function.description || "Declared Studio capability.", "Studio reference only."];
  if (agent) return [agent.function.description, "May call the outgoing connections listed below. Private data policy: " + graph.metadata.sly_data_policy.default + "."];
  if (kind === "peer") return [links[name], "Contact requires consent. Local handlers and router credentials stay on this origin."];
  if (kind.startsWith("MCP")) return ["Declared remote MCP tool.", "Read only. Contact requires consent."];
  const catalog = bundle.validated.actionCatalog;
  const action = catalog.actions.find(entry => entry.name === name);
  if (!action) return ["Local runtime tool in the validated network.", "Available through the verified local route."];
  const binding = action.handler_binding;
  let role = action.description || action.input_schema?.description || "Local site action.";
  if (binding) role = "Calls the publisher handler " + binding.handler + ".";
  else if (name === "getPageState") role = "Reads the public state of the current page.";
  else if (name === "readPublicField") role = "Reads a field approved by the publisher.";
  else if (name === "setPublicField") role = "Proposes a value for a writable public field.";
  else if (action.selector) role = "Runs the registered " + action.effect.replaceAll("_", " ") + " action for " + action.selector + ".";
  const detail = [action.effect, action.requires_user_confirmation ? "Human approval required" : "No additional approval declared"];
  if (binding?.read_fields?.length) detail.push("Read: " + binding.read_fields.join(", "));
  if (binding?.write_output) detail.push("Write: " + binding.write_output);
  if (name === "readPublicField" || name === "setPublicField") {
    const fields = (catalog.public_fields || []).filter(field => name === "readPublicField" || field.permission === "reversible_write");
    detail.push("Public fields: " + fields.map(field => field.label).join(", "));
  }
  return [role, detail.join(" · ")];
}

export function createConfigureGraph(onSelect) {
  const svg = element("topologySvg"), inspector = element("agentNodeInspector");
  const selection = { target: "", studio: "" };
  let compactLayout;
  function syncInspectorLayout() {
    if (compactLayout === compact.matches) return;
    compactLayout = compact.matches;
    inspector.open = !compactLayout;
  }
  let current;
  function draw({ bundle, reference, graph, generationStatus }) {
    current = { bundle, reference, graph, generationStatus };
    const mode = reference ? "studio" : "target";
    const links = reference ? {} : bundle?.validated.links?.networks?.[bundle.validated.selectedNetwork] || {};
    const title = reference ? "Studio reference · declared architecture" : bundle?.validated.manifestEntry.hocon || generationStatus;
    element("topologyTitleLabel").textContent = title;
    element("viewTargetGraphBtn").setAttribute("aria-pressed", String(!reference));
    element("viewStudioGraphBtn").setAttribute("aria-pressed", String(reference));
    element("configGraphEmpty").hidden = !!graph;
    const previousFocus = svg.contains(document.activeElement) && document.activeElement.dataset.name;
    renderTopology(svg, { graph, routes: reference ? null : bundle?.routes, peerNames: Object.keys(links), selected: selection[mode], onSelect: name => select(name, true) });
    const nodes = [...svg.querySelectorAll("g[data-name]")];
    const edges = [...svg.querySelectorAll("path[data-from]")].map(path => {
      const { from, to } = path.dataset;
      if (graph.tools.some(agent => agent.name === to)) path.setAttribute("data-delegation", "");
      return { from, to };
    });
    function select(name, interactive) {
      const node = nodes.find(item => item.dataset.name === name);
      const kind = node?.dataset.kind || "";
      const front = graph && name === graph.metadata.front_man;
      const role = kind === "agent" ? (front ? "Front agent" : "Delegate") : kind;
      for (const item of nodes) item.setAttribute("aria-pressed", String(item === node));
      if (node) selection[mode] = name;
      onSelect(node ? name : "");
      element("agentInspName").textContent = node ? name : "Network unavailable";
      element("agentInspRoleBadge").textContent = role;
      const [description, permissions] = node ? describeNode(name, kind, bundle, reference, graph, links) : [generationStatus, "Unavailable"];
      element("agentInspDesc").textContent = description;
      element("configNodePermissions").textContent = permissions;
      const incoming = edges.filter(edge => edge.to === name).map(edge => edge.from);
      const outgoing = edges.filter(edge => edge.from === name).map(edge => edge.to);
      element("configNodeConnections").textContent = [
        incoming.length ? "Called by: " + incoming.join(", ") : "",
        outgoing.length ? "Calls: " + outgoing.join(", ") : ""
      ].filter(Boolean).join("\n") || "None";
      element("testPeerHandoffBtn").hidden = !(kind === "peer" && links[name]?.startsWith("./"));
      element("agentInspTools").textContent = "";
      if (interactive) {
        // Consume a pending breakpoint transition before honoring this selection.
        syncInspectorLayout();
        inspector.open = true;
        if (compact.matches) inspector.querySelector("summary").focus();
      }
    }
    for (const node of nodes) {
      node.setAttribute("aria-controls", inspector.id);
      if (node.getAttribute("role") === "button") continue;
      node.setAttribute("role", "button");
      node.setAttribute("tabindex", "0");
      node.setAttribute("aria-label", "Inspect " + node.dataset.name);
      node.onclick = () => select(node.dataset.name, true);
      node.onkeydown = event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          select(node.dataset.name, true);
        }
      };
    }
    if (mobile.matches && nodes.length) arrangeList(svg, nodes);
    select(nodes.some(node => node.dataset.name === selection[mode]) ? selection[mode] : graph?.metadata.front_man, false);
    if (previousFocus) nodes.find(node => node.dataset.name === previousFocus)?.focus({ preventScroll: true });
  }
  syncInspectorLayout();
  compact.addEventListener("change", syncInspectorLayout);
  mobile.addEventListener("change", () => { if (current) draw(current); });
  return draw;
}
