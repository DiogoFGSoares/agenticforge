import assert from "node:assert/strict";
import test from "node:test";
import { artifacts, documentFixture, network } from "./public-site-fixture.mjs";
import { configurePublisherAction, registerActionBindings } from "../runtime/publisher-handlers.mjs";
import { bindGeneratedFields, createDeclarativeExecutor } from "../runtime/declarative-executor.mjs";
import { openExecutionBudget } from "../runtime/execution-budget.mjs";
import { openPeerExecution } from "../runtime/peer-execution.mjs";

const files = await artifacts("counter-desk", "tarefa-22");
const catalog = files.get("discovered-actions.json");
const [update, preview] = catalog.actions.filter(action => action.handler_binding);
const binding = update.handler_binding;
const sum = {operation:"sum"};
const approve = request => request.approve();
const noConsent = () => assert.fail("Unexpected consent request");

async function mount({edit, confirmAction = approve, now} = {}) {
  const validated = await network(files,edit);
  const registry = new Map(), page = documentFixture();
  bindGeneratedFields(page,validated.actionCatalog,registry);
  const executor = createDeclarativeExecutor({validatedNetwork:validated,toolRegistry:registry,confirmAction,now});
  return { validated,registry,executor,session:executor.openAgentSession(),
    field:id => page.querySelector("#af_public_" + id + "_0") };
}
const configure = (action, config) => configurePublisherAction(action,config,catalog.public_fields);
for (const [label, change] of [
  ["an executable string", {handler:"function () { return 1 }"}],
  ["a remote module", {handler:"https://peer.example/handler.mjs"}],
  ["an imported script property", {script:"void 0"}],
  ["a module override", {module:"./other.js"}],
  ["a DOM selector", {selector:"output"}],
  ["an undisclosed input", {read_fields:["field_900",binding.read_fields[0]]}],
  ["a repeated input", {read_fields:[binding.read_fields[0],binding.read_fields[0]]}],
  ["an output used as its own source", {read_fields:[binding.read_fields[0],binding.write_output]}],
  ["a writable target other than an output", {write_output:binding.read_fields[1]}]
]) test("a publisher binding rejects " + label, () => {
  assert.throws(() => configure(update,{...binding,...change}));
});
test("only an eligible discovered action with its generated tag and selector can be bound", () => {
  for (const edit of [{publisher_bindable:false},{tag:"form"},{selector:"#other"},{name:"exec_button_99"}])
    assert.throws(() => configure({...update,...edit},binding));
});
test("a duplicate registration rejects the whole selection before applying any binding", () => {
  const action = {...update,enabled:false};
  delete action.handler_binding;
  const item = {action:action.name,binding};
  assert.throws(() => registerActionBindings([action],[item,item],catalog.public_fields));
  assert.equal(action.enabled,false);assert.equal(action.handler_binding,undefined);
});
for (const [label, edit] of [
  ["manifest entry removed", (key,data) => { if(key==="agent-manifest.json") delete data.networks[0].publisher_actions; }],
  ["duplicate declaration", (key,data) => { if(key==="agent-manifest.json") data.networks[0].publisher_actions.push(update.name); }],
  ["network grant removed", (key,data) => { if(key.endsWith(".network.json")) data.tools[0].tools=data.tools[0].tools.filter(v=>v!==preview.name); }],
  ["schema drift", (key,data) => { if(key==="discovered-actions.json") data.actions.find(a=>a.name===update.name).input_schema={type:"object",properties:{}}; }],
  ["effect downgrade", (key,data) => { if(key==="discovered-actions.json") Object.assign(data.actions.find(a=>a.name===update.name),{effect:"read_only",requires_user_confirmation:false}); }],
  ["unknown handler", (key,data) => { if(key==="discovered-actions.json") data.actions.find(a=>a.name===update.name).handler_binding.handler="notRegistered"; }]
]) test("a publication with " + label + " fails before binding or dispatch", async () => {
  await assert.rejects(mount({edit,confirmAction:noConsent}));
});
test("read-only calculation returns the current result without mutation or consent", async () => {
  const f = await mount({confirmAction:null});
  assert.ok(f.session.definitions().some(t=>t.function.name===preview.name));
  assert.ok(!f.session.definitions().some(t=>t.function.name===update.name));
  assert.deepEqual(await f.session.dispatch(preview.name,sum),{value:"5"});
  assert.deepEqual(await f.session.dispatch(preview.name,{operation:"difference"}),{value:"-1"});
  assert.equal(f.field(binding.write_output).value,"0");
});
test("the executor checks argument shape and the reviewed output vocabulary before consent", async () => {
  const f = await mount({confirmAction:noConsent});
  for (const args of [{},{operation:"multiply"},{...sum,field:"other"},{operation:"difference"}])
    await assert.rejects(f.session.dispatch(update.name,args),{code:"INVALID_ARGUMENTS"});
  assert.equal(f.field(binding.write_output).value,"0");
});
test("an unavailable action, missing registry or substituted reader cannot execute", async () => {
  const f = await mount({confirmAction:noConsent});
  await assert.rejects(f.session.dispatch("exec_button_5",{}),{code:"ACTION_UNAVAILABLE"});
  assert.throws(()=>f.registry.get(update.name).handler(sum),{code:"CONSENT_REQUIRED"});
  f.registry.delete(update.name);
  f.registry.set(preview.name,{effect:"read_only",handler:()=>assert.fail()});
  const executor=createDeclarativeExecutor({validatedNetwork:f.validated,toolRegistry:f.registry,confirmAction:noConsent});
  const session=executor.openAgentSession();
  assert.ok(session.definitions().every(t=>![update.name,preview.name].includes(t.function.name)));
  await assert.rejects(session.dispatch(update.name,sum),{code:"ACTION_UNAVAILABLE"});
  await assert.rejects(session.dispatch(preview.name,sum));
});
test("a source changed during consent invalidates the reviewed result even without an event", async () => {
  const f=await mount({confirmAction:request=>{
    assert.deepEqual(request.snapshot.sources,binding.read_fields.map((field,i)=>({field,value:["2","3"][i]})));
    f.field(binding.read_fields[0]).value="4";
    return request.approve();
  }});
  await assert.rejects(f.session.dispatch(update.name,sum),{code:"FIELD_REVIEW_CHANGED"});
  assert.equal(f.field(binding.write_output).value,"0");assert.equal(f.session.receipts[0].evidence.mutationStarted,false);
});
test("an approval from an earlier session cannot authorize another proposal", async () => {
  let previous;
  const f = await mount({confirmAction:request => previous ??= request.approve()});
  await f.session.dispatch(update.name,sum);
  f.field(binding.read_fields[0]).value = "4";
  const other = f.executor.openAgentSession();
  await assert.rejects(other.dispatch(update.name,sum),{code:"INVALID_APPROVAL"});
  assert.equal(other.receipts[0].evidence.mutationStarted,false);
  assert.equal(f.field(binding.write_output).value,"5");
});
test("a timeout immediately after an output assignment creates one unknown receipt", async () => {
  let clock=0, mutations=0;
  const f=await mount({now:()=>clock});
  const target=f.field(binding.write_output);
  Object.defineProperty(target,"value",{set(value){mutations++;target.firstChild.data=value;clock=60001;}});
  await assert.rejects(f.session.dispatch(update.name,sum),{code:"ACTION_OUTCOME_UNKNOWN"});
  assert.equal(mutations,1);assert.equal(target.firstChild.data,"5");assert.equal(f.session.receipts.length,1);
  assert.equal(f.session.receipts[0].final_state,"unknown");
  assert.deepEqual(f.session.receipts[0].evidence,{mutationStarted:true,reason:"TIMEOUT"});
});
test("a peer session cannot inherit either local publisher capability", async () => {
  const peerBase="https://peer.example/";
  const f=await mount({confirmAction:noConsent,edit:(name,data)=>{
    if(name==="agent-manifest.json") Object.assign(data.peer_policy,{allow_cross_origin_peers:true,allowed_peers:["https://peer.example"]});
    if(name==="links.json") data.networks.imported_page.board=peerBase;
    if(name.endsWith(".network.json")) {data.tools[0].tools.push("board");data.metadata.execution_limits.max_remote_calls=8;}
  }});
  const budget=openExecutionBudget(f.validated,"peer");
  const peer=openPeerExecution(f.validated,{reference:"board",networkName:"imported_page",confirmContact:()=>true,
    fetchImpl:async url=>{
      const key=new URL(url).pathname.slice(1), data=structuredClone(files.get(key));
      if(key.endsWith(".network.json")) data.metadata.execution_limits.max_remote_calls=8;
      return Response.json(data);
    }},{endpoint:"https://router.example/chat"},undefined,budget);
  try {
    await peer.load();
    const local=f.executor.openAgentSession(peer.signal,peer);
    for(const {name} of [preview,update]){
      assert.ok(!local.definitions().some(t=>t.function.name===name));
      assert.ok(!peer.definitions(peer.front).some(t=>t.function.name===name));
      assert.throws(()=>peer.unavailable(name,peer.front),{code:"PEER_CAPABILITY_DENIED"});
      await assert.rejects(local.dispatch(name,sum),{code:"WRITE_TOOL_NOT_ALLOWED"});
    }
    local.close();
  } finally {peer.close();budget.close();}
});
