import assert from "node:assert/strict";
import { mkdir, readFile, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { frame, splitCall, end } from "./stream-fixture.mjs";

export function publisherReply(body,posts,raw,res) {
  assert.doesNotMatch(raw,/PRIVATE_BOARD_CANARY|T14_PRIVATE|sly_data/);
  const agent = body.messages[0].content.split("\n")[0];
  assert.equal(agent, "Active agent: Page_State_Specialist");
  const { inquiry } = JSON.parse(body.messages.find(m=>m.role==="user").content);
  const plan=JSON.parse(inquiry), last=body.messages.at(-1);
  const result=last.role==="tool" ? JSON.parse(last.content) : null;
  const call=!result || result.action;
  const name=result && !plan.duplicate ? "readPublicField" : plan.name;
  const args=result && !plan.duplicate ? {field:plan.output} : plan.args;
  posts.push({agent:"Page_State_Specialist",role:last.role,result,offered:body.tools.map(t=>t.function.name)});
  const content=call ? null : "Observed "+JSON.stringify(result.value);
  const id=result ? "second" : "first";
  if (body.stream) {
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    for(const part of call ? splitCall(name,args,id) : [frame({content}),frame({},"stop")]) res.write(part);
    res.end(end);
  } else {
    const message=call ? {role:"assistant",content:null,tool_calls:[{type:"function",id,function:{name,arguments:JSON.stringify(args)}}]} : {role:"assistant",content};
    res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({choices:[{message,finish_reason:call?"tool_calls":"stop"}]}));
  }
}

const pages = [
  {file:"notice-board",handler:"copyPublicOutput",inputs:["District"],out:"Notice",initial:"Queued",result:"South",changed:"North",
    fields:{"District":["North","South"],"Notice":["Queued","South","North"]},args:{}},
  {file:"counter-desk",handler:"calculatePublicOutput",inputs:["First count","Second count"],out:"Total",initial:"0",result:"7",changed:"2",
    fields:{"First count":["2","4"],"Second count":["3"],"Total":["0","5","7"]},args:{operation:"sum"}}
];

export async function checkPublisherHandlers({js,wait,cdp,nav,press,studio,host,root,temp,published,posts,configure,configureStudio,
  approveStudio,idle,completed,download,read,origin,save,importPage,refuses,submitStudio}) {
  const evidence={};
  const valid="document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated · imported_page')";
  const val=(id,value)=>js("document.getElementById("+JSON.stringify(id)+").value="+JSON.stringify(value));
  const choose=async(id,value)=>{await val(id,value);await js("document.getElementById("+JSON.stringify(id)+").dispatchEvent(new Event('change'))");};
  for(const page of pages) {
    origin(studio);await nav(studio+"/");await wait("document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated')");
    await configureStudio("publisher-handler");
    const {root:dom}=await cdp("DOM.getDocument");
    const {nodeId}=await cdp("DOM.querySelector",{nodeId:dom.nodeId,selector:"#importHtmlFile"});
    await cdp("DOM.setFileInputFiles",{nodeId,files:[join(root,"tests","fixtures",page.file+".html")]});await wait(valid);
    await js("document.querySelector('#fieldReviewPanel').open=true;document.querySelector('#publisherReviewPanel').open=true");
    const rows=await js("Array.from(document.querySelectorAll('#fieldReviewRows label'), l=>[l.textContent.trim().split(' · ')[0],l.querySelector('input').dataset.reviewField])");
    const ids=Object.fromEntries(rows);
    for(const [label,allowed] of Object.entries(page.fields)){
      const id=ids[label];assert.ok(id,label);
      await js("document.querySelector('[data-review-values="+id+"]').value="+JSON.stringify(JSON.stringify(allowed)));
      await press("[data-review-field="+id+"]");await wait(valid+" && !!document.querySelector('[data-public-field="+id+"]')");
    }
    const names=await js("Array.from(document.querySelector('#bindingAction').options,o=>o.value)");
    const name=names[0],unbound=names.at(-1),output=ids[page.out];assert.notEqual(name,unbound);
    async function bind(action,handler) {
      await choose("bindingAction",action);await choose("bindingHandler",handler);
      for(const [i,label] of page.inputs.entries()) await val("bindingInput"+i,ids[label]);
      if(handler!=="calculatePublicResult") await val("bindingOutput",output);
      await press("#applyPublisherBinding");await wait(valid);
      await press('[data-codetab="discoveredJson"]');
      assert.equal((await js("JSON.parse(document.querySelector('#generatedCodeViewer').value)")).actions.find(a=>a.name===action).handler_binding?.handler,handler);
    }
    await bind(name,page.handler);
    if(page.file==="counter-desk") await bind(names[1],"calculatePublicResult");
    const approvedTools = await js("JSON.parse(document.querySelector('#generatedCodeViewer').value).actions.filter(a=>a.enabled).map(a=>a.name)");
    await press('[data-codetab="networkJson"]');
    const network = await js("JSON.parse(document.querySelector('#generatedCodeViewer').value)");
    const [guide, specialist] = network.tools;
    assert.deepEqual(network.tools.map(a=>a.name), ["Page_Guide","Page_State_Specialist"]);
    assert.equal(network.metadata.front_man, guide.name);
    assert.deepEqual(guide.tools,[specialist.name]);
    assert.deepEqual([...specialist.tools].sort(),approvedTools.sort());
    const edges = await js("Array.from(document.querySelectorAll('#topologySvg [data-from]'),n=>[n.dataset.from,n.dataset.to])");
    assert.deepEqual(edges,network.tools.flatMap(a=>a.tools.map(t=>[a.name,t])));
    await press('[data-prompt^="Run all 7"]');
    await wait("document.querySelector('#mvpChecks [data-status]')?.dataset.status === 'PASS'");
    assert.match(await read("#mvpChecks"),/2 agent\(s\).*Page_Guide/);
    async function exercise(isStudio) {
      const finish=isStudio?idle:completed;
      const log=isStudio?"#sandboxChatLog > :last-child":"#status";
      const current=()=>js("document.querySelector('[data-public-field="+output+"] output').value");
      const input="document.querySelector('[data-public-field="+ids[page.inputs[0]]+"] :is(select,input)')";
      const next=page.file==="notice-board"?"South":"4";
      await js(input+".value="+JSON.stringify(next));
      const p={name,args:page.args,output};
      async function run(plan) {
        const prompt=JSON.stringify(plan);
        if(isStudio){await js("document.querySelector('#sandboxStream').checked=false");await approveStudio(prompt);}
        else {await configure("publisher-handler",true);await val("inquiry",prompt);await press("#run");
          await wait("document.querySelector('#routerConsent').open");await press("#routerConsent [value=approve]");}
      }
      const frameSelector=isStudio?"#untrustedPreviewFrame":"iframe";
      const frameState=()=>js("(()=>{const f=document.querySelector("+JSON.stringify(frameSelector)+");return [f.contentDocument===null,f.getAttribute('sandbox'),f.outerHTML]})()");
      const sandbox=await frameState();assert.deepEqual(sandbox.slice(0,2),[true,""]);
      for(const [plan,error] of [[{...p,name:unbound},"ACTION_UNAVAILABLE"],[{...p,args:{selector:"body"}},"INVALID_ARGUMENTS"]]){
        const mark=posts.length;await run(plan);await finish();assert.ok((await read(log)).includes(error),await read(log));
        assert.equal(posts.length,mark+2);assert.ok(!posts.at(-1).offered.includes(unbound));
        assert.equal(await current(),page.initial);
      }
      if(page.file==="counter-desk"){
        await run({...p,name:names[1]});await finish();
        assert.deepEqual(posts.at(-2).result,{value:page.result});assert.equal(await current(),page.initial);
      }
      let receipt, delegation;
      for(const mode of ["deny","stale","approve"]) {
        const mark=posts.length;
        await run(p);await wait("document.querySelector('#quoteConsent').open");
        assert.equal(await current(),page.initial);
        const detail=await read("#quoteConsent pre");
        for(const part of [name,page.handler,"Current: "+JSON.stringify(page.initial),"Proposed: "+JSON.stringify(page.result),ids[page.inputs[0]]]) assert.ok(detail.includes(part),detail);
        if(mode==="stale")await js(input+".value="+JSON.stringify(page.changed)+";"+input+".dispatchEvent(new Event('input',{bubbles:true}));"+input+".value="+JSON.stringify(next));
        await press("#quoteConsent [value="+(mode==="deny"?"deny":"approve")+"]");await finish();
        if(mode==="approve"){
          assert.equal(await current(),page.result);assert.equal(posts.length,mark+5,await read(log));
          assert.deepEqual(posts.slice(mark).map(p=>p.agent),[guide.name,specialist.name,specialist.name,specialist.name,guide.name]);
          receipt=posts[mark+2].result;assert.equal(receipt.action,name);assert.equal(receipt.final_state,"verified_success");
          assert.deepEqual(receipt.evidence,{field:output,before:page.initial,proposed:page.result,observed:page.result});
          assert.deepEqual(posts.at(-2).result,{field:output,value:page.result});
          assert.equal(posts.at(-1).result,"Observed "+JSON.stringify(page.result));
          assert.ok((await read(isStudio ? log : "#answer")).includes(posts.at(-1).result));
          if (!isStudio) {
            const {trace,budget} = JSON.parse(await read("#evidence"));
            delegation = trace.filter(e=>["agent.delegated","tool.completed","loop.completed"].includes(e.type))
              .map(({type,agent,target,tool})=>[type,agent,target ?? tool].filter(Boolean));
            assert.deepEqual(delegation, [["agent.delegated",guide.name,specialist.name],
              ["tool.completed",specialist.name,name],["tool.completed",specialist.name,"readPublicField"],["loop.completed",guide.name]]);
            assert.deepEqual([budget.delegations,budget.tool_calls,budget.llm_calls,budget.remote_limit,budget.invocations],
              [1,2,5,5,10]);
          }
        } else {
          assert.equal(posts.length,mark+2);assert.equal(await current(),page.initial);
          assert.ok((await read(log)).includes(mode==="deny"?"CONSENT_DENIED":"FIELD_REVIEW_CHANGED"),await read(log));
        }
      }
      await js(input+".value="+JSON.stringify(page.changed));
      const mark=posts.length;await run({...p,duplicate:true});await wait("document.querySelector('#quoteConsent').open");
      await press("#quoteConsent [value=approve]");await finish();assert.equal(posts.length,mark+3);
      assert.ok((await read(log)).includes("DUPLICATE_TOOL_CALL"),await read(log));
      assert.deepEqual(await frameState(),sandbox);
      return {receipt,delegation};
    }
    evidence[page.file]={studio:await exercise(true)};
    const dest=join(temp,"download-"+page.file);await mkdir(dest);
    const files=await download("imported_page",page.file,dest);
    for(const file of files)assert.doesNotMatch(await readFile(join(published,page.file,file),"utf8"),/PRIVATE_BOARD_CANARY/);
    await choose("bindingAction",name);await choose("bindingHandler","");
    await press("#applyPublisherBinding");await wait(valid);
    await press('[data-codetab="discoveredJson"]');
    const revoked = (await js("JSON.parse(document.querySelector('#generatedCodeViewer').value)")).actions.find(a=>a.name===name);
    assert.equal(revoked.enabled,false);assert.equal(revoked.unavailable_code,"ACTION_UNAVAILABLE");
    assert.equal(revoked.handler_binding,undefined);
    origin(host);await nav(host+"/"+page.file+"/");await completed();
    evidence[page.file].zip=await exercise(false);
    if(save){const dir=join(root,"exports","tarefa-22");await mkdir(dir,{recursive:true});await copyFile(join(dest,"imported_page.zip"),join(dir,page.file+".zip"));}
  }
  origin(studio);await nav(studio+"/");await wait("document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated')");
  const before=posts.length;
  await importPage('<main><button data-handler="copyPublicOutput">Copy</button><script>window.publisherImportMarker=1</script></main>');
  await refuses(()=>{},/Active/);await submitStudio("Use the imported button");await idle();
  assert.match(await read("#sandboxChatLog"),/Generation blocked/);assert.equal(posts.length,before);
  assert.equal(await js("typeof window.publisherImportMarker"),"undefined");
  assert.equal(await js("document.querySelector('#untrustedPreviewFrame').contentDocument"),null);
  return evidence;
}
