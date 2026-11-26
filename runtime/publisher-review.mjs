import { publisherHandlers, configurePublisherAction } from "./publisher-handlers.mjs";

// Studio-only editor. The publication receives the reviewed identifiers, never this UI or source code.
export function showPublisherReview(panel, actions, fields, labels, apply) {
  const choices = actions.filter(a => a.publisher_bindable);
  const body = panel.querySelector("div");
  body.replaceChildren();
  panel.hidden = !choices.length;
  if (!choices.length) return;
  function select(label, id, entries, parent) {
    const wrap = document.createElement("label"), input = document.createElement("select");
    input.id = id;
    wrap.append(label + " ",input); parent.append(wrap);
    for (const [value,title] of entries) input.add(new Option(title,value));
    return input;
  }
  const action = select("Discovered action","bindingAction",choices.map(a=>[a.name,a.name + " · " + (labels.get(a.name) || a.tag)]),body);
  const settings = document.createElement("div"); body.append(settings);
  function editAction() {
    settings.replaceChildren();
    const selected = choices.find(a => a.name === action.value);
    const current = selected.handler_binding;
    const handlers = select("Local handler","bindingHandler",[["","Unavailable"],...publisherHandlers.map(h=>[h.name,h.title + " (" + h.name + ")"])],settings);
    handlers.value = current?.handler || "";
    const permissions = document.createElement("div"); settings.append(permissions);
    function editPermissions() {
      permissions.replaceChildren();
      const impl = publisherHandlers.find(h => h.name === handlers.value);
      const saved = current?.handler === impl?.name ? current : undefined;
      const inputs = [];
      if (impl) {
        const contract = document.createElement("code");
        contract.textContent = impl.effect + " · Arguments " + impl.argumentSchema;
        permissions.append(contract,document.createElement("br"));
      }
      for (let i=0; i<(impl?.reads ?? 0); i++) {
        const input = select("Read field " + (i+1),"bindingInput"+i,fields.map(f=>[f.id,f.label]),permissions);
        if (saved) input.value = saved.read_fields[i];
        else input.selectedIndex = i < fields.length ? i : -1;
        inputs.push(input);
      }
      let output;
      if (impl?.effect === "reversible_write") {
        output = select("Authorize writing this output","bindingOutput",fields.filter(f=>f.kind==="output").map(f=>[f.id,f.label]),permissions);
        if (saved) output.value = saved.write_output;
      }
      const save = document.createElement("button"), status = document.createElement("p");
      save.type = "button"; save.id = "applyPublisherBinding";
      save.textContent = impl ? "Authorize binding" : "Remove binding";
      save.disabled = !impl && !current;
      status.setAttribute("role","status");
      status.textContent = impl ? impl.effect === "read_only" ? "Returns a public result." : "Each output change requires confirmation." : "ACTION_UNAVAILABLE until a local handler is authorized.";
      permissions.append(save,status);
      save.onclick = e => {
        if (!e.isTrusted) return;
        let binding = null;
        if (impl) {
          binding = {handler:impl.name,read_fields:inputs.map(el=>el.value),...(output ? {write_output:output.value} : {})};
          try { configurePublisherAction(selected,binding,fields); }
          catch { status.textContent = "Choose distinct reviewed inputs and, for a write, a separate reviewed output."; return; }
        }
        apply(selected.name,binding);
      };
    }
    handlers.onchange = editPermissions; editPermissions();
  }
  action.onchange = editAction; editAction();
}
