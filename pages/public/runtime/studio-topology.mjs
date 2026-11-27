// Only the target view receives routes verified against the local executor.
export function renderTopology(svg, { graph, routes, peerNames = [], selected, onSelect }) {
  svg.replaceChildren();
  if (!graph) return;
  const agents = graph.tools;
  const byName = new Map(agents.map(agent => [agent.name, agent]));
  const peers = new Set(peerNames);
  const leaves = new Set(), mcp = new Set();
  const edges = [];
  for (const agent of agents) {
    for (const ref of agent.tools) {
      const name = typeof ref === "string" ? ref : ref.tools.join(", ") + " @ " + ref.url;
      if (typeof ref !== "string") mcp.add(name);
      const delegate = byName.has(name);
      if (!delegate && !mcp.has(name) && !peers.has(name) && routes && !routes.has(name)) continue;
      if (!delegate) leaves.add(name);
      edges.push({ from: agent.name, to: name, delegate });
    }
  }
  const height = Math.max(120, Math.max(leaves.size, agents.length) * 45 + 14);
  svg.setAttribute("viewBox", "0 0 620 " + height);
  svg.style.height = height + "px";
  function element(tag, attrs, parent = svg) {
    const node = document.createElementNS(svg.namespaceURI, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    parent.append(node);
    return node;
  }
  const marker = element("marker", { id: "topology-arrow", viewBox: "0 0 10 10", refX: 10, refY: 5,
    markerWidth: 6, markerHeight: 6, orient: "auto" }, element("defs", {}));
  element("path", { d: "M0 0L10 5L0 10Z", fill: "#94a3b8" }, marker);
  const coords = new Map();
  function position(names, x) {
    names.forEach((name, i) => coords.set(name, { x, y: height * (i + 0.5) / names.length }));
  }
  position([...byName.keys()], 56);
  position([...leaves], 350);
  for (const { from, to, delegate } of edges) {
    const a = coords.get(from), b = coords.get(to);
    const d = delegate
      ? "M " + a.x + " " + a.y + " C 5 " + a.y + ", 5 " + b.y + ", " + b.x + " " + (b.y - 5)
      : "M " + (a.x + 211) + " " + a.y + " L " + b.x + " " + b.y;
    element("path", { d, fill: "none", stroke: delegate ? "#38bdf8" : "#94a3b8",
      "marker-end": "url(#topology-arrow)", "data-from": from, "data-to": to });
  }
  for (const [name, { x, y }] of coords) {
    const agent = byName.get(name);
    const kind = agent ? "agent" : peers.has(name) ? "peer" : mcp.has(name) ? "MCP · read_only" : routes ? "tool" : "reference";
    const width = agent ? 211 : 262;
    const group = element("g", { "data-kind": kind, "data-name": name });
    const isFront = agent && name === graph.metadata.front_man;
    const category = agent ? (isFront ? "front agent" : "delegate") : kind === "peer" ? "peer · requires consent" : kind;
    element("title", {}, group).textContent = name + " · " + category;
    element("rect", { x, y: y - 19, width, height: 38, rx: 6, fill: "#111827",
      stroke: agent && name === selected ? "#ffffff" : agent ? "#38bdf8" : "#a855f7" }, group);
    const text = element("text", { x: x + 9, y: y - 2, fill: "#f1f5f9", "font-size": 12 }, group);
    text.textContent = name;
    if (name.length * 7 > width - 18) {
      text.setAttribute("textLength", width - 18);
      text.setAttribute("lengthAdjust", "spacingAndGlyphs");
    }
    element("text", { x: x + 9, y: y + 12, fill: "#94a3b8", "font-size": 10 }, group).textContent = category;
    if (agent || kind === "peer") {
      group.setAttribute("class", "svg-agent-node");
      group.setAttribute("role", "button");
      group.setAttribute("tabindex", "0");
      group.setAttribute("aria-label", "Inspect " + name);
      group.setAttribute("aria-pressed", String(name === selected));
      group.onclick = () => onSelect(name);
      group.onkeydown = event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(name); }
      };
    }
  }
}
