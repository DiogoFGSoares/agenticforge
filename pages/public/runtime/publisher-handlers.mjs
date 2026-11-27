// The catalog carries data and identifiers. Only this static owner module supplies implementations.
import { registerPublisherHandlers } from "./publisher-site.mjs";
import { publicText } from "./public-field-policy.mjs";
import { VoltEdgeActionError } from "./voltedge-actions.mjs";

function loadHandlers() {
  const registrations = new Map();
  registerPublisherHandlers(({ name, title, effect, reads, schema, run }) => {
    if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) || registrations.has(name) ||
        !publicText(title) || !title || !["read_only","reversible_write"].includes(effect) ||
        !Number.isInteger(reads) || reads < 1 || reads > 32 || schema?.type !== "object" || typeof run !== "function")
      throw Error("Invalid publisher handler registration.");
    registrations.set(name, { name, title, effect, reads, schema: structuredClone(schema), run });
  });
  return new Map(registrations);
}
const handlers = loadHandlers();

export const publisherHandlers = Object.freeze([...handlers.values()].map(({name,title,effect,reads,schema}) =>
  Object.freeze({name,title,effect,reads,argumentSchema:JSON.stringify(schema)})));

function invalid() { throw Error("Invalid publisher action binding."); }

export function configurePublisherAction(action, binding, fields) {
  const handler = handlers.get(binding?.handler);
  if (!handler) throw new VoltEdgeActionError("ACTION_UNAVAILABLE");
  const match = /^(exec_button|set_input)_([1-9]\d{0,3})$/.exec(action?.name);
  if (!match || action.publisher_bindable !== true || action.tag !== (match[1] === "exec_button" ? "button" : "input") ||
      action.selector !== "#" + action.tag + "_" + match[2]) invalid();
  const writing = handler.effect === "reversible_write";
  const keys = writing ? "handler,read_fields,write_output" : "handler,read_fields";
  const inputs = binding.read_fields;
  if (Object.keys(binding).sort().join(",") !== keys || !Array.isArray(inputs) || inputs.length !== handler.reads ||
      new Set(inputs).size !== inputs.length || inputs.some(id => !fields.some(f => f.id === id))) invalid();
  if (writing && (inputs.includes(binding.write_output) || !fields.some(f => f.id === binding.write_output && f.kind === "output"))) invalid();
  return { handler_binding: { handler: handler.name, read_fields: [...inputs], ...(writing ? {write_output:binding.write_output} : {}) },
    enabled: true, effect: handler.effect, requires_user_confirmation: writing, input_schema: structuredClone(handler.schema),
    description: handler.title + " using " + inputs.map(id=>fields.find(f=>f.id===id).label).join(", ") +
      (writing ? " → " + fields.find(f=>f.id===binding.write_output).label : "") };
}

export function validatePublisherAction(action, fields) {
  const contract = configurePublisherAction(action, action.handler_binding, fields);
  for (const key of ["enabled","effect","requires_user_confirmation","input_schema","description"])
    if (JSON.stringify(action[key]) !== JSON.stringify(contract[key])) invalid();
  return contract.handler_binding;
}

export function registerActionBindings(actions, selections, fields) {
  if (!Array.isArray(selections) || selections.length > 32) invalid();
  const byName = new Map(actions.map(action => [action.name,action])), pending = new Map();
  for (const item of selections) {
    if (!item || Object.keys(item).sort().join(",") !== "action,binding" || pending.has(item.action)) invalid();
    const action = byName.get(item.action);
    if (!action || action.enabled !== false) invalid();
    pending.set(item.action,configurePublisherAction(action,item.binding,fields));
  }
  for (const [name, contract] of pending) {
    const action = byName.get(name);
    Object.assign(action,contract);
    delete action.unavailable_reason; delete action.unavailable_code;
  }
}

export function runPublisherHandler(name, values, args) {
  const handler = handlers.get(name);
  if (!handler) throw new VoltEdgeActionError("ACTION_UNAVAILABLE");
  const result = handler.run(Object.freeze([...values]), args);
  if (!publicText(result)) throw new VoltEdgeActionError("PUBLIC_RESULT_UNAVAILABLE");
  return result;
}
