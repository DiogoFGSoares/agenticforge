import assert from "node:assert/strict";
import test from "node:test";
import { artifacts, network, documentFixture } from "./public-site-fixture.mjs";
import { bindGeneratedFields, createDeclarativeExecutor } from "../runtime/declarative-executor.mjs";
import { approvePublicFields } from "../runtime/public-field-discovery.mjs";
import { openExecutionBudget } from "../runtime/execution-budget.mjs";
import { openPeerExecution } from "../runtime/peer-execution.mjs";
import { createLlmAdapter } from "../runtime/llm-adapter.mjs";
import { runAgentLoop } from "../runtime/agent-loop.mjs";

const dispatch = await artifacts("dispatch-board"), stage = await artifacts("stage-settings");
const write = "setPublicField";
const route = {field:"field_5",value:"West"};
const approve = request => request.approve();

async function setup({files=dispatch, confirmAction=approve, signal, edit, ...timing}={}) {
  const validated = await network(files,edit);
  const registry = new Map(), page = documentFixture();
  bindGeneratedFields(page,validated.actionCatalog,registry);
  const executor = createDeclarativeExecutor({validatedNetwork:validated,toolRegistry:registry,confirmAction,...timing});
  const session = executor.openAgentSession(signal);
  return {page,registry,executor,session,validated,send:args=>session.dispatch(write,args),
    node:(id="field_5",index=0)=>page.querySelector("#af_public_"+id+"_"+index)};
}

test("a fresh publication review grants reading only and old read-only declarations remain valid", () => {
  const item = {id:"field_1",source:"element_1",kind:"text",label:"Route",initial:"East",allowed:["East","West"]};
  assert.equal(approvePublicFields([{id:item.id,field:item}],[item])[0].permission,"read_only");
  assert.throws(()=>approvePublicFields([{id:item.id,field:{...item,kind:"output"}}],[{...item,permission:"reversible_write"}]));
  assert.throws(()=>approvePublicFields([{id:item.id,reason:"private"}],[{...item,permission:"reversible_write"}]));
});
test("no consent callback, no managed binding, or a direct invocation cannot authorize a write",async()=>{
  const f=await setup({confirmAction:null});
  assert.ok(!f.session.definitions().some(d=>d.function.name===write));
  await assert.rejects(f.send(route),{code:"WRITE_TOOL_NOT_ALLOWED"});
  assert.throws(()=>f.registry.get(write).handler(route),{code:"CONSENT_REQUIRED"});
  const g=await setup();
  await assert.rejects(g.executor.dispatch({agentName:"Page_Guide",toolName:write,arguments:route}),{code:"WRITE_TOOL_NOT_ALLOWED"});
  const fake = new Map(g.registry); fake.set(write,{effect:"reversible_write",handler:()=>assert.fail()});
  const other=createDeclarativeExecutor({validatedNetwork:g.validated,toolRegistry:fake,confirmAction:approve});
  await assert.rejects(other.openAgentSession().dispatch(write,route),{code:"WRITE_TOOL_NOT_ALLOWED"});
});
for (const [label,files,id,before,after] of [
  ["text",dispatch,"field_5","East","West"], ["select",dispatch,"field_7","Amber","Violet"],
  ["checkbox",stage,"field_9",false,true], ["radio",stage,"field_11","Upper","Lower"],
  ["textarea",stage,"field_15","Morning","Evening"]
]) test(label+" checks the proposed value, obtains approval, verifies it and permits an explicit reversal",async()=>{
  const requests=[];
  const f=await setup({files,confirmAction:req=>{requests.push(req);return req.approve();}});
  const args=value=>typeof value==="boolean"?{field:id,checked:value}:{field:id,value};
  const receipt=await f.send(args(after));
  assert.equal(receipt.final_state,"verified_success"); assert.equal(receipt.request_id,requests[0].request_id);
  assert.deepEqual(receipt.evidence,{field:id,before,proposed:after,observed:after});
  assert.equal(requests[0].snapshot.current,before);
  assert.equal(f.session.receipts[0].reviewed_snapshot.proposed,after);
  assert.deepEqual(await f.session.dispatch("readPublicField",{field:id}),{field:id,value:after});
  assert.equal((await f.send(args(before))).evidence.observed,before);
});
for (const [label,files,args] of [
  ["read-only",dispatch,{field:"field_19",value:"Flashing"}],["private",dispatch,{field:"field_11",value:"East"}],
  ["unknown",dispatch,{field:"field_999",value:"East"}],["outside vocabulary",dispatch,{...route,value:"Unlisted"}],
  ["select missing option",dispatch,{field:"field_7",value:"Blue"}],["radio missing option",stage,{field:"field_11",value:"Side"}],
  ["checkbox as string",stage,{field:"field_9",checked:"true"}],["wrong value property",stage,{field:"field_9",value:"true"}],
  ["extra operation",dispatch,{...route,selector:"#apiKey"}],["ambiguous value",stage,{field:"field_9",checked:true,value:"on"}]
]) test("rejects "+label+" before review",async()=>{
  const f=await setup({files,confirmAction:()=>assert.fail("Unexpected consent prompt")});
  await assert.rejects(f.send(args),{code:"INVALID_ARGUMENTS"});
  assert.ok(f.session.receipts.every(r=>r.consent==="not_requested"));
});
test("rejects no-op proposals before review",async()=>{
  const f=await setup({confirmAction:()=>assert.fail()});
  await assert.rejects(f.send({...route,value:"East"}),{code:"FIELD_ALREADY_AT_VALUE"});
});
test("an unreviewed current value stays out of the consent dialog and receipts",async()=>{
  const f=await setup({confirmAction:()=>assert.fail()});
  f.node().value="PRIVATE_CANARY";
  await assert.rejects(f.send(route),{code:"PUBLIC_FIELD_UNAVAILABLE"});
  assert.doesNotMatch(JSON.stringify(f.session.receipts),/PRIVATE_CANARY/);
});
test("a contradictory field catalog fails binding before the tool can be used",async()=>{
  await assert.rejects(setup({edit:(name,data)=>{
    if(name==="discovered-actions.json") data.unexposed_fields.push({id:route.field,permission:"unavailable"});
  }}),/Invalid field access catalog/);
});
test("a model can read the same field again after a verified write within the three-request limit",async()=>{
  const f=await setup(), endpoint="https://router.example/chat", observations=[];
  const tool=(id,name,args)=>({id,type:"function",function:{name,arguments:JSON.stringify(args)}});
  const adapter=createLlmAdapter({fetchImpl:async(url,init)=>{
    const {messages}=JSON.parse(init.body);
    const results=messages.filter(m=>m.role==="tool").map(m=>JSON.parse(m.content));
    observations.push(results);
    const calls=results.length===0 ? [tool("before","readPublicField",{field:route.field}),tool("write",write,route)]
      : results.length===2 ? [tool("after","readPublicField",{field:route.field})] : null;
    return Response.json({choices:[{finish_reason:calls?"tool_calls":"stop",message:calls
      ? {role:"assistant",content:null,tool_calls:calls} : {role:"assistant",content:"Observed "+results.at(-1).value}}]});
  }});
  const result=await runAgentLoop({validatedNetwork:f.validated,toolRegistry:f.registry,adapter,
    config:{endpoint,model:"fixture",provider:"fixture"},confirmAction:approve,inquiry:"Review and change Route",
    authorization:adapter.authorizeDestination({endpoint,maxRequests:3,userApproved:true,allowSensitiveContent:true})});
  assert.equal(result.content,"Observed West"); assert.equal(result.receipts.length,1);
  assert.equal(observations[2][0].value,"East"); assert.equal(observations[2][2].value,"West");
});
test("denial preserves the old field and records a confirmed failure",async()=>{
  const f=await setup({confirmAction:()=>null}); await assert.rejects(f.send(route),{code:"CONSENT_DENIED"});
  assert.equal(f.node().value,"East"); assert.equal(f.session.receipts[0].final_state,"confirmed_failure");
  assert.equal(f.session.receipts[0].consent,"denied");
});
test("cancellation before mutation invalidates a delayed approval and releases the lock",async()=>{
  const controller=new AbortController(), started=Promise.withResolvers(), choice=Promise.withResolvers();
  const f=await setup({signal:controller.signal,confirmAction:req=>{started.resolve(req);return choice.promise;}});
  const pending=f.send(route); const req=await started.promise; controller.abort();
  await assert.rejects(pending,{code:"CANCELLED"}); choice.resolve(req.approve()); await Promise.resolve();
  assert.equal(f.node().value,"East"); assert.equal(f.session.receipts[0].evidence.mutationStarted,false);
});
test("a changed property with no input event invalidates a pending snapshot",async()=>{
  const f=await setup({confirmAction:req=>{f.node().value="West";return req.approve();}});
  await assert.rejects(f.send(route),{code:"FIELD_REVIEW_CHANGED"});
  assert.equal(f.session.receipts[0].evidence.mutationStarted,false);
});
test("a control moved outside the live group cannot be changed by an old approval",async()=>{
  const f=await setup({confirmAction:req=>{f.node().parentNode=f.page;return req.approve();}});
  await assert.rejects(f.send(route),{code:"PUBLIC_FIELD_UNAVAILABLE"});
  assert.equal(f.node().value,"East");
});
test("a radio group sharing a name with an out-of-surface control is unavailable",async()=>{
  const f=await setup({files:stage,confirmAction:()=>assert.fail()});
  const external=f.page.createElement("input"); external.name=f.node("field_11").name;
  await assert.rejects(f.send({field:"field_11",value:"Lower"}),{code:"ACTION_TARGET_UNAVAILABLE"});
});
for (const reason of ["readback","deadline","abort"]) test("after assignment "+reason+" produces an unknown receipt without a retry",async()=>{
  let clock=0,value="East",assignments=0;
  const controller=new AbortController();
  const f=await setup({signal:controller.signal,now:()=>clock});
  Object.defineProperty(f.node(),"value",{get:()=>value,set(next){
    assignments++; if (reason!=="readback") value=next;
    if (reason==="deadline") clock=60_001;
    if (reason==="abort") controller.abort();
  }});
  await assert.rejects(f.send(route),{code:"ACTION_OUTCOME_UNKNOWN"});
  const [receipt]=f.session.receipts;
  assert.equal(receipt.final_state,"unknown"); assert.equal(receipt.evidence.mutationStarted,true);
  assert.equal(receipt.evidence.reason,{readback:"FIELD_VERIFICATION_FAILED",deadline:"TIMEOUT",abort:"CANCELLED"}[reason]);
  assert.equal(assignments,1);
});
test("a second session cannot review the same control while the first is pending",async()=>{
  const started=Promise.withResolvers(), choice=Promise.withResolvers();
  const f=await setup({confirmAction:req=>{started.resolve(req);return choice.promise;}});
  const pending=f.send(route); const request=await started.promise;
  const other=f.executor.openAgentSession();
  await assert.rejects(other.dispatch(write,route),{code:"FIELD_REVIEW_IN_PROGRESS"});
  choice.resolve(request.approve()); assert.equal((await pending).evidence.observed,"West");
});
test("a repeated proposal consumes no second consent even if the user has reset the value",async()=>{
  let reviews=0;const f=await setup({confirmAction:req=>{reviews++;return req.approve();}});
  await f.send(route); f.node().value="East";
  await assert.rejects(f.send(route),{code:"DUPLICATE_TOOL_CALL"}); assert.equal(reviews,1); assert.equal(f.node().value,"East");
});
test("a proposal cannot exceed the execution budget",async()=>{
  const f=await setup({confirmAction:()=>assert.fail(), edit:(name,data)=>{
    if(name.endsWith(".network.json")) data.metadata.execution_limits.max_agent_invocations=1;
  }});
  await assert.rejects(f.send(route),{code:"BUDGET_EXCEEDED"}); assert.equal(f.node().value,"East");
});
for (const allowDiscovery of [false,true]) test(allowDiscovery
  ? "a fully discovered external peer cannot offer or dispatch the published write"
  : "the exported site's three-request budget bounds external discovery",async()=>{
  const peerBase="https://peer.example/";
  const caller=await network(dispatch,(name,data)=>{
    if(name==="agent-manifest.json") Object.assign(data.peer_policy,{allow_cross_origin_peers:true,allowed_peers:["https://peer.example"]});
    if(name==="links.json") data.networks.imported_page.board=peerBase;
    if(name.endsWith(".network.json")) {data.tools[0].tools.push("board");data.metadata.execution_limits.max_remote_calls=8;}
  });
  const budget=openExecutionBudget(caller,"peer");
  const scope=openPeerExecution(caller,{reference:"board",networkName:"imported_page",confirmContact:()=>true,
    fetchImpl:async url=>{
      const name=new URL(url).pathname.slice(1), data=structuredClone(dispatch.get(name));
      if (allowDiscovery && name.endsWith(".network.json")) data.metadata.execution_limits.max_remote_calls=8;
      return Response.json(data);
    }},{endpoint:"https://router.example/chat"},undefined,budget);
  try {
    if (!allowDiscovery) {
      await assert.rejects(scope.load(),{code:"PEER_REQUEST_LIMIT"});
      assert.equal(budget.snapshot().artifact_gets,3); return;
    }
    await scope.load(); assert.ok(scope.peer.validation.actionNames.includes(write));
    assert.deepEqual(scope.definitions(scope.front),[]);
    assert.throws(()=>scope.unavailable(write,scope.front),{code:"PEER_CAPABILITY_DENIED"});
    const registry=new Map(), page=documentFixture(); bindGeneratedFields(page,caller.actionCatalog,registry);
    const executor=createDeclarativeExecutor({validatedNetwork:caller,toolRegistry:registry,confirmAction:()=>assert.fail()});
    const session=executor.openAgentSession(scope.signal,scope);
    assert.ok(!session.definitions().some(t=>t.function.name===write));
    await assert.rejects(session.dispatch(write,route),{code:"WRITE_TOOL_NOT_ALLOWED"});
    session.close();
  } finally {scope.close();budget.close();}
});
