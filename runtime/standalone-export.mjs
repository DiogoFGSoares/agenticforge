import { loadAndValidateLocalNetwork } from "./declarative-loader.mjs";
import { CAPABILITY, inspectMcpDeclaration } from "./mcp-client.mjs";
import { CURRENT, LEGACY } from "./mcp-transport.mjs";
import { publicEndpoint, publicationIntegrations } from "./publication-integrations.mjs";
import { discoverPeer } from "./peer-discovery.mjs";
import { validateArgumentsAgainstSchema } from "./declarative-executor.mjs";
import { openExecutionBudget } from "./execution-budget.mjs";
import { verifyBindings } from "./standalone-validation.mjs";
import { bindTarget as bindStore } from "./voltedge-site.mjs";
import { bindTarget as bindImport } from "./imported-site.mjs";
import { zipTextFiles } from "./static-zip.mjs";
import { discoverControls, publicControlName } from "./dom-discovery.mjs";
import { discoverPublicFields, approvePublicFields, reviewableButtons } from "./public-field-discovery.mjs";
import { registerActionBindings } from "./publisher-handlers.mjs";
import { fieldSchema, writeFieldSchema } from "./public-field-policy.mjs";

const publicBase = "https://package.invalid/published/";
const storeName = "voltedge_hardware_store";
const guideName = "voltedge_public_guide";
const json = value => JSON.stringify(value, null, 2) + "\n";
const safeTags = new Set("main article section header footer div span p h1 h2 h3 h4 h5 h6 strong em ul ol li br form fieldset legend label input button select option textarea output title".split(" "));

function structuralImport(html, threshold, selections, handlerSelections) {
  if (!html.trim() || html.length > 500000) throw new Error("Supply a static HTML page under 500 KB.");
  // Fragment parsing ignores wrapper attributes. Reject active attributes on those wrappers too.
  if (/<(?:html|head|body)\b[^>]*\s(?:on[\w:-]+|style|background|manifest)\s*=/i.test(html))
    throw new Error("Active imported HTML cannot be exported.");
  const fragment = document.createElement("template");
  fragment.innerHTML = html;
  const nodes = fragment.content.querySelectorAll("*");
  if (!nodes.length || nodes.length > 2000) throw new Error("Unsupported page size.");
  for (const node of nodes) {
    if (node.localName === "meta" && node.getAttributeNames().length === 1 && node.getAttribute("charset")?.toLowerCase() === "utf-8") continue;
    if (!safeTags.has(node.localName) || node.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
      node.getAttributeNames().some(name => !/^(id|class|for|name|type|value|placeholder|disabled|readonly|selected|checked|required|min|max|lang|role|title|hidden|autocomplete|inert|multiple|data-[\w-]+|aria-[\w-]+)$/.test(name)))
      throw new Error("Active or unsupported imported HTML cannot be exported. Use static markup.");
    if (node.localName === "input" && node.type === "image") throw new Error("Active imported input cannot be exported.");
  }
  const counts = { outputs: 0, forms: 0, fields: 0 };
  const controls = discoverControls(fragment.content, threshold);
  const actions = [];
  const buttons = reviewableButtons(fragment.content, html);
  const preview = document.createElement("div");
  function project(parent, destination, depth) {
    if (depth > 50) throw new Error("Page nesting limit exceeded.");
    for (const node of parent.children) {
      const tag = node.localName;
      if (tag === "title" || tag === "meta") continue;
      const copy = document.createElement(tag);
      if (tag === "form") counts.forms++;
      if (tag === "output") { counts.outputs++; copy.textContent = "Output"; }
      if (["input", "select", "textarea"].includes(tag)) { counts.fields++; copy.disabled = true; }
      if (tag === "button") { copy.type = "button"; copy.disabled = true; copy.textContent = "Unavailable action"; }
      if (["input", "select", "textarea", "button"].includes(tag)) {
        const cap = controls[actions.length];
        const id = tag + "_" + cap.index;
        copy.id = id;
        actions.push({ name: publicControlName(cap), tag, selector: "#" + id,
          actionability_score: cap.actionability, mutation_risk_score: cap.riskScore,
          effect: tag === "button" ? "irreversible_write" : "reversible_write", enabled: false,
          ...(buttons.has(node) ? {publisher_bindable:true} : {}),
          requires_user_confirmation: true, unavailable_code: "ACTION_UNAVAILABLE", unavailable_reason: "A publisher-authorized handler is required.",
          input_schema: { type: "object", properties: {} } });
      }
      destination.append(copy);
      project(node, copy, depth + 1);
    }
  }
  project(fragment.content, preview, 0);
  const review = discoverPublicFields(fragment.content, html);
  const fields = approvePublicFields(review, selections);
  registerActionBindings(actions, handlerSelections, fields);
  return {
    actions, counts, review, fields,
    preview: '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; form-action \'none\'; base-uri \'none\'"><title>Page structure</title>' + preview.innerHTML,
    markup: '<h2>Imported page structure</h2><p>' + (fields.length ? 'Only the reviewed fields below can be queried individually.' : 'Only structural counts are public.') + '</p><dl id="publicStructure">' +
      Object.entries(counts).map(([key, count]) => '<dt>' + key + '</dt><dd data-count="' + key + '">' + count + '</dd>').join("") +
      '</dl><section id="publicFields"></section><iframe inert sandbox="" title="Isolated form structure" src="./preview.html"></iframe>'
  };
}

function localPath(from, ref) {
  if (!/^\.\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:js|mjs|css|html|json)$/.test(ref)) throw new Error("Invalid local reference: " + ref);
  return new URL(ref, publicBase + from).href.slice(publicBase.length);
}

function moduleImports(path, source) {
  if (/\bimport\s*\(/.test(source)) throw new Error("Dynamic dependencies are unsupported in " + path);
  return [...source.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:(?:[^"'();]+?)\s+from\s+)?["']([^"']+)["']/g)]
    .map(match => localPath(path, match[1]));
}

export async function validateStandalone(files, store) {
  const template = document.createElement("template");
  for (const [path, source] of files) {
    if (!source.trim()) throw new Error("Empty asset: " + path);
    if (/(?:https?:\/\/(?:localhost|127(?:\.\d+){3}|\[::1\])\b|file:\/\/|[a-z]:[\\/]Users[\\/])/i.test(source))
      throw new Error("Private location in export asset: " + path);
    let dependencies = [];
    if (/\.(m?js)$/.test(path)) dependencies = moduleImports(path, source);
    if (path.endsWith(".css") && /url\s*\(|@import/i.test(source)) throw new Error("External stylesheet dependencies are unsupported.");
    if (path.endsWith(".html")) {
      template.innerHTML = source;
      for (const element of template.content.querySelectorAll("[src], [href]")) {
        for (const attr of ["src", "href"]) if (element.hasAttribute(attr)) dependencies.push(localPath(path, element.getAttribute(attr)));
      }
    }
    for (const ref of dependencies) if (!files.has(ref)) throw new Error("Missing dependency: " + ref);
  }
  for (const required of ["index.html", "styles.css", "site.js", "agent-manifest.json", "links.json", "discovered-actions.json"])
    if (!files.has(required)) throw new Error("Missing asset: " + required);
  // Preview the publication under the actual caller origin. Only generated JSON can
  // be read through this transport, including when a bundled peer is reviewed.
  const previewBase = new URL("./__generated__/", document.baseURI).href;
  const fetchPackage = async (url, options) => {
    options.signal?.throwIfAborted();
    const path = url.startsWith(previewBase) ? url.slice(previewBase.length) : "";
    if (options.method !== "GET" || options.credentials !== "omit" || !/^[\w-]+(?:\.[\w-]+)*\.json$/.test(path)) {
      throw new Error("Unsupported package resource.");
    }
    const data = files.get(path);
    return new Response(data, { status: data ? 200 : 404, headers: { "Content-Type": "application/json" } });
  };
  const localName = store ? storeName : "imported_page";
  const validated = await loadAndValidateLocalNetwork({ baseUrl: previewBase, fetchImpl: fetchPackage, networkName: localName });
  if (store) {
    // Validate both published contracts with an empty external runtime registry.
    for (const networkName of [storeName, guideName]) {
      await loadAndValidateLocalNetwork({ baseUrl: previewBase, fetchImpl: fetchPackage, networkName, runtimeCapabilities: {} });
    }
  }
  template.innerHTML = files.get("index.html");
  const page = document.importNode(template.content, true);
  if (page.querySelectorAll("script").length !== 1 || !page.querySelector('script[type="module"][src="./site.js"]') ||
    !page.querySelector('link[rel="stylesheet"][href="./styles.css"]') || !page.querySelector('link[href="./agent-manifest.json"]'))
    throw new Error("Missing or unexpected target bootstrap reference.");
  for (const id of ["networkStatus", "conversation", "run", "cancel", "inquiry", "model", "endpoint", "apiKey", "stream",
    "inferenceState", "routerSettings", "routerFields", "requiresKey", "settingsFeedback", "saveRouter", "checkRouter", "routerDiagnosticResult",
    "status", "answer", "evidence", "routerConsent", "reviewCheckout", "checkoutOption", "peerBinding", "peerOption", "integrationsStatus", "cancelQuoteConsent", "quoteConsent"]) {
    if (page.querySelectorAll("#" + id).length !== 1) throw new Error("Missing or ambiguous interface binding: " + id);
  }
  if (!store && !page.querySelector('iframe[sandbox=""][src="./preview.html"]')) throw new Error("Missing isolated import preview.");
  await verifyBindings(validated, (store ? bindStore : bindImport)(page, validated.actionCatalog));
  return { validated, fetchPackage, structure: store ? null : page.querySelector("#publicStructure") };
}

export async function finalizeStandalone(bundle, confirmContact, signal) {
  if (bundle.blob) return bundle.blob;
  const files = new Map(bundle.files);
  const { validated: caller } = await validateStandalone(files, bundle.validated.selectedNetwork === storeName);
  signal.throwIfAborted();
  const { peers, mcp } = publicationIntegrations(caller);
  for (const peer of peers.filter(p => !p.bundled)) {
    const budget = openExecutionBudget(caller, "peer");
    try {
      const remote = await discoverPeer({ caller, reference: peer.name, networkName: peer.exactName, signal, budget,
        confirmContact: (review, contactSignal) => review.origin === peer.origin && confirmContact(review, contactSignal),
        onDefinition: limits => budget.restrictPeer(limits) });
      const schema = remote.definition.tools.find(a => a.name === remote.validation.frontMan).function.parameters;
      validateArgumentsAgainstSchema(Object.hasOwn(schema.properties ?? {}, "inquiry") ? { inquiry: "Describe the public service." } : {}, schema);
      if (budget.available < 3) throw new Error("Peer budget cannot complete a round trip.");
    } finally { budget.close(); }
  }
  for (const entry of mcp) {
    const budget = openExecutionBudget(caller, "mcp");
    try {
      await inspectMcpDeclaration(caller, { endpoint: entry.url, confirmContact, requireReadOnlyHint: true }, signal, budget);
      const { remote_limit, remote_calls } = budget.snapshot();
      if (budget.available < 2 || remote_limit - remote_calls < 3)
        throw new Error("MCP budget cannot complete a read and two model turns.");
    } finally { budget.close(); }
  }
  signal.throwIfAborted();
  return zipTextFiles(files);
}

export async function buildStandalone({ store, html, threshold = 0.65, publicSelections = [], handlerSelections = [],
  peerUrls = [], mcpUrls = [], mcpVersion = CURRENT, fetchImpl = fetch, signal }) {
  const files = new Map();
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) throw new Error("Invalid action review threshold.");
  const imported = store ? null : structuralImport(html, threshold, publicSelections, handlerSelections);
  const name = store ? storeName : "imported_page";
  const title = store ? "VoltEdge Hardware" : "Imported page";
  async function asset(path) {
    const url = new URL("../" + path, import.meta.url);
    const response = await fetchImpl(url, { mode: "same-origin", credentials: "omit", redirect: "error", cache: "no-store", signal });
    if (!response.ok) throw new Error("Missing export asset " + path + " (HTTP " + response.status + ")");
    const source = await response.text();
    if (!source.trim() || (/\.(?:m?js|css|json)$/.test(path) && source.trimStart().startsWith("<")))
      throw new Error("Invalid export asset: " + path);
    return source;
  }
  const [shell, entry, css, markup] = await Promise.all([asset("standalone/index.html"), asset("standalone/site.js"),
    asset("standalone/styles.css"), store ? asset("standalone/voltedge.html") : imported.markup]);
  const targetModule = store ? "voltedge-site" : "imported-site";
  files.set("index.html", shell.replaceAll("__SITE_NAME__", title).replace("<!--TARGET-->", () => markup));
  files.set("styles.css", css);
  files.set("site.js", entry.replace("__TARGET_MODULE__", targetModule).replace("__LOCAL_NETWORK__", name));
  if (imported) files.set("preview.html", imported.preview);
  let network, catalog;
  if (store) {
    const [graph, actions] = await Promise.all([asset(name + ".network.json"), asset("discovered-actions.json")]);
    network = JSON.parse(graph); catalog = JSON.parse(actions);
    catalog.hitl_threshold = threshold;
    const unavailable = new Set();
    for (const action of catalog.actions) {
      action.requires_user_confirmation = true;
      if (action.effect !== "irreversible_write" && action.mutation_risk_score >= threshold) {
        action.enabled = false;
        action.unavailable_reason = "This action reaches the selected risk threshold and has no higher-risk handler.";
        unavailable.add(action.name);
      }
    }
    catalog.actions.push({ name: "getPageState", description: "Read the local hardware configuration form.",
      selector: "#hardwareOrderForm", tag: "form", effect: "read_only", enabled: true, requires_user_confirmation: false,
      input_schema: { type: "object", properties: {} } });
    files.set(guideName + ".network.json", await asset("standalone/" + guideName + ".network.json"));
    files.set("PEERS.md", await asset("standalone/PEERS.md"));
    for (const agent of network.tools) agent.tools = agent.tools.filter(ref => !unavailable.has(ref));
    const front = network.tools.find(agent => agent.name === network.metadata.front_man);
    front.tools = front.tools.filter(ref => typeof ref === "string" && (ref === "getPageState" || network.tools.some(agent => agent.name === ref)));
    front.tools.push("public_guide");
    front.instructions = "Read the selected product with getPageState. Delegate form changes or local demo checkout to the declared specialist. Report only observed results.";
    front.function.description = "Answer questions about the local hardware desk and route approved actions.";
    network.tools.find(agent => agent.name === "State_Form_Specialist").instructions =
      "Use only the offered site actions. The runtime reviews each action and verifies its observed result.";
  } else {
    const { forms, fields, outputs } = imported.counts;
    catalog = { schema_version: "1.0", source_template: "structural_import", hitl_threshold: threshold,
      actions: [...imported.actions, { name: "getPageState", description: "Read public structural counts.",
        selector: "#publicStructure", tag: "dl", effect: "read_only", enabled: true, requires_user_confirmation: false,
        input_schema: { type: "object", properties: {} } }] };
    const exposed = new Set(imported.fields.map(f => f.id));
    const instructions = ["Use getPageState for public structural counts."];
    if (imported.actions.some(action => action.handler_binding))
      instructions.push("Use the declared publisher tools for their described operations. Report the observed public result or verified receipt.");
    catalog.unexposed_fields = imported.review.filter(row => !exposed.has(row.id))
      .map(row => ({ id: row.id, permission: row.field ? "not_exposed" : "unavailable" }));
    if (imported.fields.length) {
      catalog.public_fields = imported.fields;
      catalog.actions.push({ name: "readPublicField", description: "Read one current reviewed public value.",
        selector: "#publicFields", tag: "section", effect: "read_only", enabled: true, requires_user_confirmation: false,
        input_schema: fieldSchema(imported.fields) });
      instructions.push("Use readPublicField with a reviewed field identifier for its current value. Report unavailable values explicitly.");
      const writable = imported.fields.filter(f => f.permission === "reversible_write");
      if (writable.length) {
        catalog.actions.push({ name: "setPublicField", effect: "reversible_write", enabled: true, requires_user_confirmation: true,
          selector: "#publicFields", tag: "section", input_schema: writeFieldSchema(writable),
          description: "Propose one reversible change to a generated live public control." });
        instructions.push("For a requested change use setPublicField with field and exactly one of value or checked. Report the verified receipt.");
      }
    }
    const parameters = { type: "object", properties: { inquiry: { type: "string", minLength: 1 } }, required: ["inquiry"] };
    const specialist = {
      name: "Page_State_Specialist",
      function: { description: "Inspect the page and perform requested operations with its authorized local tools.", parameters },
      instructions: instructions.join(" "),
      tools: catalog.actions.filter(action => action.enabled === true).map(action => action.name)
    };
    network = {
      metadata: {
        network_name: name, description: `Structural inspection of ${forms} forms, ${fields} fields and ${outputs} outputs.`,
        front_man: "Page_Guide",
        // One handoff, a tool call and its verification read, then the specialist and guide answers.
        execution_limits: { max_composition_depth: 1, max_agent_invocations: 10, max_remote_calls: 5, timeout_ms: 20000 },
        sly_data_policy: { default: "deny", allowed_downstream_fields: [] }
      },
      tools: [{
        name: "Page_Guide", function: { description: "Coordinate requests about the imported page.", parameters },
        instructions: "Delegate requests about local page state and actions to Page_State_Specialist. Pass the public inquiry needed for the task. Summarize the returned observations and report any unavailable action.",
        tools: [specialist.name]
      }, specialist]
    };
  }
  const manifest = { manifest_version: "0.2", site_name: title,
    llm_router: { router_profile: "configuration_required", byok_supported: true },
    peer_policy: { allow_cross_origin_peers: false, allowed_peers: [], require_user_consent: true, sly_data_default: "deny" },
    networks: [{ name, front_man: network.metadata.front_man, hocon: "./" + name + ".network.json",
      links: "./links.json", discovered_actions: "./discovered-actions.json", ...(store ? {
        description: "Local store application. Open the store page for live form state and confirmed actions. Use voltedge_public_guide for public peer questions."
      } : { description: imported.fields.some(f => f.permission === "reversible_write")
        ? "Generated Live public fields with individually reviewed reads and confirmation-gated reversible edits."
        : "Imported static page with public read-only tools." }) }] };
  if (store) manifest.networks.push({ name: guideName, front_man: "VoltEdge_Public_Guide", hocon: "./" + guideName + ".network.json",
    description: "Public informational agent for other callers. Live form state and actions belong to the store page." });
  if (imported && handlerSelections.length) {
    manifest.networks[0].publisher_actions = imported.actions.filter(a => a.handler_binding).map(a => a.name);
    manifest.networks[0].description = "Local publisher actions on reviewed data and generated outputs.";
  }
  const bindings = store ? { public_guide: "./" + guideName } : {};
  const front = network.tools[0];
  for (const value of peerUrls) {
    const parts = value.split(/\s+/);
    const url = publicEndpoint(parts.at(-1)), exactName = url.pathname.split("/").at(-1);
    const symbol = parts.length === 2 ? parts[0] : exactName;
    const identifier = /^[A-Za-z][A-Za-z0-9_-]{0,127}$/;
    if (parts.length > 2 || !identifier.test(exactName) || !identifier.test(symbol) || symbol in bindings ||
        network.tools.some(a => a.name === symbol) || catalog.actions.some(a => a.name === symbol))
      throw new Error("Expected a distinct exact peer network name at the end of the URL.");
    bindings[symbol] = url.href;
    front.tools.push(symbol);
    const policy = manifest.peer_policy;
    policy.allow_cross_origin_peers = true;
    if (!policy.allowed_peers.includes(url.origin)) policy.allowed_peers.push(url.origin);
  }
  if (mcpUrls.length) {
    if (![CURRENT, LEGACY].includes(mcpVersion)) throw new Error("Unsupported MCP protocol.");
    manifest.networks[0].mcp_endpoints = mcpUrls.map(value => {
      const url = publicEndpoint(value).href;
      front.tools.push({ url, tools: [CAPABILITY] });
      return { url, protocolVersion: mcpVersion, agents: { [front.name]: { [CAPABILITY]: "read_only" } } };
    });
  }
  if (peerUrls.length || mcpUrls.length) {
    const limits = network.metadata.execution_limits;
    limits.max_llm_calls = Math.min(limits.max_llm_calls ?? limits.max_remote_calls, limits.max_remote_calls);
    limits.max_remote_calls = Math.max(limits.max_remote_calls, 8);
  }
  files.set("agent-manifest.json", json(manifest));
  files.set(name + ".network.json", json(network));
  files.set("links.json", json({ version: 1, networks: { [name]: bindings } }));
  files.set("discovered-actions.json", json(catalog));
  const pending = new Set(moduleImports("site.js", files.get("site.js")));
  for (const path of pending) {
    if (!/^runtime\/[\w-]+\.mjs$/.test(path)) throw new Error("Unsupported runtime dependency: " + path);
    const source = await asset(path);
    files.set(path, source);
    for (const dependency of moduleImports(path, source)) pending.add(dependency);
  }
  const checked = await validateStandalone(files, store);
  return { files, ...checked, fieldReview: imported?.review ?? [], filename: name + ".zip", blob: peerUrls.length || mcpUrls.length ? null : zipTextFiles(files) };
}
