import { fieldSchema, validatePublicFields, writeFieldSchema } from "./public-field-policy.mjs";
import { VoltEdgeActions, VoltEdgeActionError } from "./voltedge-actions.mjs";
import { validatePublisherAction, runPublisherHandler } from "./publisher-handlers.mjs";

function deny(code) { throw new VoltEdgeActionError(code); }

function createFieldReviewer(page, host, group, field, controls, read) {
  const first = controls[0];
  const options = field.kind === "select" ? [...first.options] : [];
  const radioName = first.name;
  const surfaceParent = host.parentNode;
  let busy = false;
  function observe() {
    if (page !== host.ownerDocument || !host.isConnected || host.parentNode !== surfaceParent ||
        page.querySelectorAll("#publicFields").length !== 1 || globalThis.document && globalThis.document !== page ||
        controls.some(el => el.form || el.hasAttribute("form") || el.disabled || el.readOnly ||
          el.closest("[hidden],[inert],[disabled],[readonly],[aria-hidden=true],[data-private],[data-sensitive]"))) deny("ACTION_TARGET_UNAVAILABLE");
    if (field.kind === "select" && (first.multiple || first.options.length !== options.length ||
        options.some((o,i) => first.options[i] !== o || o.parentNode !== first || o.disabled || o.value !== field.allowed[i]))) deny("ACTION_TARGET_UNAVAILABLE");
    if (field.kind === "radio" && (controls.some((el,i) => el.name !== radioName || el.value !== field.allowed[i]) ||
        [...page.getElementsByName(radioName)].some(el => !controls.includes(el)))) deny("ACTION_TARGET_UNAVAILABLE");
    try { return read().value; } catch { deny("PUBLIC_FIELD_UNAVAILABLE"); }
  }
  return (args, sources = []) => {
    const key = field.kind === "checkbox" ? "checked" : "value";
    if (Object.keys(args).length !== 2 || !Object.hasOwn(args,key) || !field.allowed.includes(args[key])) deny("INVALID_ARGUMENTS");
    if (busy) deny("FIELD_REVIEW_IN_PROGRESS");
    const current = observe(), proposed = args[key];
    if (current === proposed) deny("FIELD_ALREADY_AT_VALUE");
    const snapshot = Object.freeze({ field: field.id, label: field.label, kind: field.kind, current, proposed,
      ...(sources.length ? {sources:Object.freeze(sources.map(s => Object.freeze({field:s.field.id, value:s.value})))} : {}) });
    let changed = false;
    const markChanged = () => { changed = true; };
    const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(markChanged);
    const groups = [group, ...sources.map(s => s.group)];
    for (const scope of groups) {
      observer?.observe(scope, { subtree: true, childList: true, attributes: true, characterData: true });
      scope.addEventListener("input", markChanged, true);
      scope.addEventListener("change", markChanged, true);
    }
    observer?.observe(host, { childList: true });
    busy = true;
    return {
      snapshot,
      checkCurrent() {
        if (changed || observer?.takeRecords().length || observe() !== current || sources.some(s=>s.read().value !== s.value)) deny("FIELD_REVIEW_CHANGED");
      },
      write() {
        if (field.kind === "radio") controls[field.allowed.indexOf(proposed)].checked = true;
        else if (field.kind === "checkbox") first.checked = proposed;
        else first.value = proposed;
      },
      verify() {
        const observed = observe();
        if (observed !== proposed) deny("FIELD_VERIFICATION_FAILED");
        return { field: field.id, before: current, proposed, observed };
      },
      close() {
        observer?.disconnect();
        for (const scope of groups) {
          scope.removeEventListener("input", markChanged, true);
          scope.removeEventListener("change", markChanged, true);
        }
        busy = false;
      }
    };
  };
}

// All elements below are application-created. Only the closed-over references
// can be read. Neither messages nor selectors supplied by a caller are used.
function mountFields(page, catalog, registerWrite, registerRead) {
  const fields = validatePublicFields(catalog.public_fields ?? []);
  const boundActions = catalog.actions.filter(action => Object.hasOwn(action, "handler_binding"));
  for (const action of boundActions) validatePublisherAction(action, fields);
  if (catalog.unexposed_fields !== undefined) {
    const seen = new Set(fields.map(field => field.id));
    if (!Array.isArray(catalog.unexposed_fields) || catalog.unexposed_fields.length > 2000) throw Error("Invalid field access catalog.");
    for (const entry of catalog.unexposed_fields) {
      if (!entry || Object.keys(entry).length !== 2 || typeof entry.id !== "string" || !/^field_[1-9]\d{0,3}$/.test(entry.id) ||
          seen.has(entry.id) || !["not_exposed","unavailable"].includes(entry.permission)) throw Error("Invalid field access catalog.");
      seen.add(entry.id);
    }
  }
  const action = catalog.actions.find(item => item.name === "readPublicField");
  const write = catalog.actions.find(item => item.name === "setPublicField");
  const writable = fields.filter(f => f.permission === "reversible_write");
  if (writable.length ? write?.effect !== "reversible_write" || write.enabled !== true || write.requires_user_confirmation !== true ||
      write.selector !== "#publicFields" || write.tag !== "section" || JSON.stringify(write.input_schema) !== JSON.stringify(writeFieldSchema(writable)) : !!write)
    throw Error("Public write contract mismatch.");
  if (!fields.length && !action) return null;
  if (!fields.length || action?.effect !== "read_only" || action.enabled !== true || action.requires_user_confirmation !== false ||
      JSON.stringify(action.input_schema) !== JSON.stringify(fieldSchema(fields))) throw Error("Public field contract mismatch.");
  const hosts = page.querySelectorAll("#publicFields");
  if (hosts.length !== 1 || hosts[0].closest("form")) throw Error("Public field surface unavailable.");
  const host = hosts[0], doc = host.ownerDocument, readers = new Map();
  const reviewers = new Map();
  const sources = new Map(), outputs = new Map();
  const body = doc.createDocumentFragment();
  const heading = doc.createElement("h2");
  heading.textContent = "Live public fields"; body.append(heading);
  for (const field of fields) {
    const group = doc.createElement("div");
    group.dataset.publicField = field.id;
    const caption = doc.createElement("label");
    caption.textContent = field.label;
    group.append(caption);
    const controls = [];
    function add(tag, type) {
      const control = doc.createElement(tag);
      if (type) control.type = type;
      if (control.matches("input,select,textarea")) control.setAttribute("autocomplete", "off");
      control.id = "af_public_" + field.id + "_" + controls.length;
      if (!controls.length) caption.htmlFor = control.id;
      group.append(control); controls.push(control);
      return control;
    }
    if (field.kind === "radio") {
      const groupName = "af_radio_" + crypto.randomUUID();
      for (const value of field.allowed) {
        const input = add("input", "radio");
        input.name = groupName; input.value = value; input.checked = field.initial === value;
        const label = doc.createElement("label"); label.htmlFor = input.id; label.textContent = value; group.append(label);
      }
    } else if (field.kind === "select") {
      const select = add("select");
      for (const value of field.allowed) {
        const option = doc.createElement("option"); option.value = value; option.textContent = value; select.append(option);
      }
      select.value = field.initial;
    } else if (field.kind === "semantic" || field.kind === "output") {
      add(field.kind === "output" ? "output" : "span").append(doc.createTextNode(field.initial));
    } else if (field.kind === "checkbox") add("input", "checkbox").checked = field.initial;
    else {
      const control = field.kind === "textarea" ? add("textarea") : add("input", "text");
      control.maxLength = 96; control.value = field.initial;
      const hint = doc.createElement("small");
      hint.id = control.id + "_values";
      hint.textContent = "Public values: " + field.allowed.map(v => v || "(empty)").join(", ");
      control.setAttribute("aria-describedby", hint.id); group.append(hint);
    }
    function read() {
      if (page.querySelector("#publicFields") !== host || group.parentNode !== host ||
          controls.some(el => el.parentNode !== group || el.closest("form") ||
            (el.localName === "input" && el.type !== field.kind))) throw Error("Public field binding unavailable.");
      const [first] = controls;
      let value;
      if (field.kind === "checkbox") value = first.checked;
      else if (field.kind === "radio") value = controls.find(el => el.checked)?.value ?? null;
      else if (field.kind === "semantic" || field.kind === "output") {
        if (first.childNodes.length > 1 || first.firstChild && first.firstChild.nodeType !== 3) throw Error("Public text binding unavailable.");
        value = first.firstChild?.data ?? "";
      } else value = first.value;
      if (!field.allowed.includes(value)) throw Error("Current value outside the reviewed public vocabulary.");
      return { field: field.id, value };
    }
    readers.set(field.id, read);
    sources.set(field.id, { field, group, read: () => {
      if (page !== doc || !host.isConnected || group.closest("[hidden],[inert],[aria-hidden=true],[data-private],[data-sensitive]") ||
          controls.some(el => el.disabled || el.hasAttribute("form") || el.closest("[hidden],[disabled],[inert],[aria-hidden=true],[data-private],[data-sensitive]")))
        deny("PUBLIC_FIELD_UNAVAILABLE");
      try { return read(); } catch { deny("PUBLIC_FIELD_UNAVAILABLE"); }
    } });
    if (field.kind === "output" && boundActions.some(a => a.handler_binding.write_output === field.id))
      outputs.set(field.id, createFieldReviewer(page, host, group, field, controls, read));
    if (field.permission === "reversible_write") reviewers.set(field.id, createFieldReviewer(page, host, group, field, controls, read));
    body.append(group);
  }
  host.replaceChildren(body);
  for (const action of boundActions) {
    const binding = action.handler_binding;
    function compute(args) {
      const inputs = binding.read_fields.map(id => {
        const source = sources.get(id);
        return { ...source, value:source.read().value };
      });
      const value = runPublisherHandler(binding.handler, inputs.map(s => s.value), args);
      return {inputs,value};
    }
    if (action.effect === "read_only") {
      registerRead?.(action, args => ({ value:compute(args).value }));
    } else {
      registerWrite?.(action, doc.location.origin + " · " + action.name + " · " + binding.handler, args => {
        const {inputs,value} = compute(args);
        return outputs.get(binding.write_output)({field:binding.write_output,value}, inputs);
      });
    }
  }
  if (write) registerWrite?.(write, doc.location.origin + " · Live public fields", args => {
    const open = reviewers.get(args.field);
    if (!open) deny("FIELD_WRITE_NOT_AUTHORIZED");
    return open(args);
  });
  return { effect: "read_only", parameters: action.input_schema, timeoutMs: 1000, publicResult: result => result,
    handler(args, {signal} = {}) {
      signal?.throwIfAborted();
      if (!args || Object.keys(args).length !== 1 || !Object.hasOwn(args, "field") || !readers.has(args.field))
        throw Error("Public field not authorized.");
      return readers.get(args.field)();
    } };
}

export function bindPublicFields(page, catalog) { return mountFields(page, catalog); }

export class SiteActions extends VoltEdgeActions {
  #publisherReads = new WeakMap();
  matchesPublisherRead(tool, action) {
    return !!action && this.#publisherReads.get(tool?.handler) === action && tool.effect === "read_only";
  }
  bindGeneratedFields(page, catalog, registry) {
    const read = mountFields(page, catalog, (action, destination, openReview) =>
      this.registerReviewedField(registry, action, destination, openReview), (action, handler) => {
        this.#publisherReads.set(handler, action);
        registry.set(action.name, Object.freeze({ effect:"read_only", handler, publicResult: result => result }));
      });
    if (read) registry.set("readPublicField", read);
  }
}

