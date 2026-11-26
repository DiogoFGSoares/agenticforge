import { MAX_PUBLIC_FIELDS, publicText, sensitiveText, validatePublicFields } from "./public-field-policy.mjs";

const candidates = "input,select,textarea,output,h1,h2,h3,h4,h5,h6,p,span";
const textTags = new Set(["h1","h2","h3","h4","h5","h6","p","span"]);

function blockedNode(node) {
  if (node.matches("[hidden],[disabled],[readonly],[data-private],[data-sensitive],[inert],[aria-labelledby],[aria-describedby],.sr-only,.d-none") ||
      node.hasAttribute("data-public") && node.getAttribute("data-public") !== "true" ||
      node.hasAttribute("data-classification") && node.getAttribute("data-classification") !== "public" ||
      node.hasAttribute("aria-hidden") && node.getAttribute("aria-hidden") !== "false" ||
      node.hasAttribute("autocomplete") && node.getAttribute("autocomplete") !== "off") return true;
  return [...node.attributes].some(({name, value}) =>
    (name.startsWith("data-") && sensitiveText(name.slice(5))) ||
    (!["type","value","checked","selected","for","autocomplete"].includes(name) && sensitiveText(value)));
}
function labelText(label) {
  return [...label.childNodes].filter(n => n.nodeType === 3 || n.nodeType === 1 && !n.matches("input,select,textarea,output"))
    .map(n => n.textContent).join(" ").trim();
}
function restrictedWrapper(html) {
  return [...html.matchAll(/<(?:html|body|head)\b([^>]*)>/gi)]
    .some(match => !/^\s*(?:lang\s*=\s*["'][\w-]+["']\s*)?$/i.test(match[1]));
}
function restricted(node) {
  for (let parent = node; parent; parent = parent.parentElement) {
    if (blockedNode(parent)) return true;
    if (parent.localName === "fieldset" && [...parent.children].some(el => el.localName === "legend" &&
        (blockedNode(el) || sensitiveText(el.textContent)))) return true;
  }
  return false;
}
export function reviewableButtons(fragment, html) {
  if (restrictedWrapper(html)) return new Set();
  return new Set([...fragment.querySelectorAll("button,input")].filter(node =>
    ["button","submit"].includes(node.type) && !restricted(node) &&
    ![...(node.labels ?? [])].some(label => restricted(label) || sensitiveText(labelText(label)) ||
      [...label.querySelectorAll("*")].some(blockedNode)) &&
    ![...node.querySelectorAll("*")].some(blockedNode) && !sensitiveText(node.textContent) && !sensitiveText(node.value)));
}

// Reads inert template nodes only. No source selectors, handlers or raw attributes become bindings.
export function discoverPublicFields(fragment, html) {
  // Template fragment parsing drops document wrapper attributes. An annotated
  // wrapper could mark the entire page private, so do not infer any fields there.
  const wrapperPolicy = restrictedWrapper(html);
  const nodes = [...fragment.querySelectorAll("*")];
  const positions = new Map(nodes.map((node, i) => [node, i + 1]));
  const byId = new Map(), labels = new Map();
  for (const node of nodes) {
    if (node.id) byId.set(node.id, (byId.get(node.id) || 0) + 1);
    if (node.localName === "label" && node.htmlFor) {
      if (!labels.has(node.htmlFor)) labels.set(node.htmlFor, []);
      labels.get(node.htmlFor).push(node);
    }
  }
  const groups = new Map(), rows = [];
  for (const node of fragment.querySelectorAll(candidates)) {
    let kind = node.localName === "input" ? (node.getAttribute("type") || "text").toLowerCase() : node.localName;
    if (textTags.has(kind)) {
      if (node.children.length || !(node.id || node.hasAttribute("aria-label") || /^h\d$/.test(kind))) continue;
      kind = "semantic";
    }
    const id = "field_" + positions.get(node);
    const relevantLabels = [...(labels.get(node.id) || []), node.closest("label")].filter(Boolean);
    const names = relevantLabels.map(labelText);
    const label = (kind === "radio" ? node.name : "") || node.getAttribute("aria-label") || names.find(Boolean) || node.id || node.getAttribute("name") || id;
    let blocked = wrapperPolicy || restricted(node) || byId.get(node.id) > 1 ||
      relevantLabels.some((el, i) => restricted(el) || [...el.querySelectorAll("*")].some(blockedNode) || sensitiveText(names[i])) || !publicText(label) ||
      !["text","select","checkbox","radio","textarea","output","semantic"].includes(kind);
    let allowed = [], initial;
    if (!blocked) {
      if (kind === "checkbox") { allowed = [false, true]; initial = node.checked; }
      else if (kind === "select") {
        allowed = [...node.options].map(o => o.value);
        blocked = node.multiple || [...node.options].some(o => restricted(o) || !publicText(o.textContent.trim()));
        initial = node.value;
      } else if (kind === "radio") {
        blocked = !node.name || !node.hasAttribute("value");
        allowed = [node.value]; initial = node.checked ? node.value : null;
      } else {
        blocked = node.children.length > 0;
        initial = kind === "semantic" ? node.textContent.trim() : node.value;
        allowed = [initial];
      }
    }
    const field = { id, source: "element_" + positions.get(node), label, kind, initial, allowed };
    let row = { id, field, blocked };
    if (kind === "radio" && node.name) {
      const key = (positions.get(node.closest("form")) || 0) + "/" + node.name;
      if (groups.has(key)) {
        row = groups.get(key);
        row.blocked ||= blocked;
        row.field.allowed.push(...allowed);
        if (initial != null) row.field.initial = initial;
        continue;
      }
      groups.set(key, row);
    }
    rows.push(row);
  }
  return rows.map(({ id, field, blocked }) => {
    if (!blocked) {
      try { validatePublicFields([field]); return { id, field }; } catch { /* unavailable */ }
    }
    return { id, reason: "Unavailable under the field privacy or supported-type policy." };
  });
}

export function approvePublicFields(rows, selections) {
  if (!Array.isArray(selections) || selections.length > MAX_PUBLIC_FIELDS) throw Error("Review up to 32 public fields.");
  const index = new Map(rows.map(row => [row.id, row.field]));
  return validatePublicFields(selections.map(({id, allowed, permission = "read_only"}) => {
    const field = index.get(id);
    if (!field) throw Error("Field unavailable for publication.");
    if (["radio", "select", "checkbox"].includes(field.kind)) {
      if (JSON.stringify(allowed) !== JSON.stringify(field.allowed)) throw Error("Choice list differs from the source.");
    }
    return { ...field, allowed, permission };
  }));
}

