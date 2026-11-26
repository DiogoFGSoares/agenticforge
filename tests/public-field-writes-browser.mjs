import assert from "node:assert/strict";
import { frame, splitCall, end } from "./stream-fixture.mjs";

export function fieldWriteReply(body, posts, raw, res) {
  assert.doesNotMatch(raw, /Cobalt|Harbor|PRIVATE_SENTINEL|sly_data/);
  const { inquiry } = JSON.parse(body.messages.find(m => m.role === "user").content);
  const args = JSON.parse(inquiry);
  const last = body.messages.at(-1);
  const result = last.role === "tool" ? JSON.parse(last.content) : null;
  const write = result === null, complete = result && !result.action;
  const tool = write ? "setPublicField" : "readPublicField";
  const parameters = write ? args : {field:args.field};
  posts.push({model:body.model,role:last.role,stream:body.stream,result});
  if (!complete) assert.ok(body.tools.some(t => t.function.name === tool));
  const content = complete ? "Observed " + JSON.stringify(result.value) : null;
  if (body.stream) {
    res.writeHead(200, {"Content-Type":"text/event-stream"});
    for (const chunk of complete ? [frame({content}),frame({},"stop")] : splitCall(tool,parameters,tool)) res.write(chunk);
    res.end(end);
  } else {
    const message = complete ? {role:"assistant",content} : {role:"assistant",content:null,
      tool_calls:[{id:tool,type:"function",function:{name:tool,arguments:JSON.stringify(parameters)}}]};
    res.writeHead(200, {"Content-Type":"application/json"});
    res.end(JSON.stringify({choices:[{message,finish_reason:complete ? "stop" : "tool_calls"}]}));
  }
}

export async function checkFieldWrites({isStudio,sample,editable,ids,blocked,js,wait,press,posts,configure,
  approveStudio,idle,completed,read}) {
  const frameSelector = isStudio ? "#untrustedPreviewFrame" : 'iframe[sandbox]';
  const source = "document.querySelector(" + JSON.stringify(frameSelector) + ")";
  assert.equal(await js(source+".contentDocument===null && "+source+".getAttribute('sandbox')===''"),true);
  const sourceBefore = await js(source+".outerHTML");
  const records = [];
  const idsUsed = new Set();
  const log = isStudio ? "#sandboxChatLog > :last-child" : "#status";
  async function propose(args, stream) {
    const prompt = JSON.stringify(args);
    if (isStudio) {
      await js("document.querySelector('#sandboxStream').checked="+stream); await approveStudio(prompt);
    } else {
      await configure("field-writes",stream); await js("document.querySelector('#inquiry').value="+JSON.stringify(prompt));
      await press("#run"); await wait("document.querySelector('#routerConsent').open"); await press("#routerConsent [value=approve]");
    }
  }
  const finish = isStudio ? idle : completed;
  for (const [label,kind,before,after] of editable) {
    const field = ids[label], selector = "[data-public-field="+field+"]";
    const group = "document.querySelector("+JSON.stringify(selector)+")";
    const tag = kind === "radio" ? "input:checked" : kind === "select" ? "select" : kind === "textarea" ? "textarea" : "input";
    const node = group+".querySelector("+JSON.stringify(tag)+")";
    const value = node+(kind === "checkbox" ? ".checked" : ".value");
    const args = kind === "checkbox" ? {field,checked:after} : {field,value:after};
    for (const mode of ["deny","stale","approve"]) {
      const mark = posts.length;
      const stream = isStudio ? mode === "stale" : mode !== "stale";
      await propose(args,stream); await wait("document.querySelector('#quoteConsent').open");
      const review = await read("#quoteConsent pre");
      for (const part of [label,field,"Live public fields","Current: "+JSON.stringify(before),"Proposed: "+JSON.stringify(after)]) assert.ok(review.includes(part),review);
      assert.equal(await js(value),before);
      const id = review.match(/Request: ([a-f0-9-]{36})/)[1]; assert.ok(!idsUsed.has(id)); idsUsed.add(id);
      if (mode === "stale") {
        // A user edit followed by restoration of the same displayed value invalidates the snapshot.
        if (kind === "radio") await js(group+".querySelectorAll('input')[1].checked=true;"+node+".dispatchEvent(new Event('input',{bubbles:true}));"+group+".querySelector('input').checked=true");
        else await js(value+"="+JSON.stringify(after)+";"+node+".dispatchEvent(new Event('input',{bubbles:true}));"+value+"="+JSON.stringify(before));
      }
      if (mode === "approve") {
        await js("document.querySelector('#quoteConsent [value=approve]').click()");
        assert.equal(await js("document.querySelector('#quoteConsent').open"),true);
        await js("window.fieldEvents=[];for(const e of ['input','change','click','submit']) "+group+".addEventListener(e,()=>window.fieldEvents.push(e),{once:true})");
      }
      await press("#quoteConsent [value="+(mode === "deny" ? "deny" : "approve")+"]"); await finish();
      if (mode !== "approve") {
        assert.equal(await js(value),before);
        assert.equal(posts.length,mark+2);
        assert.ok((await read(log)).includes(mode==="deny" ? "CONSENT_DENIED" : "FIELD_REVIEW_CHANGED"));
      } else {
        assert.equal(await js(value),after);
        assert.deepEqual(await js("window.fieldEvents"),[]);
        const responses = posts.slice(mark);
        assert.deepEqual(responses.map(post=>post.role),["user","user","tool","tool","tool"],await read(log));
        assert.ok(responses.every(post => !!post.stream === stream));
        const receipt = responses[2].result;
        assert.equal(receipt.request_id,id); assert.equal(receipt.final_state,"verified_success");
        assert.deepEqual(receipt.evidence,{field,before,proposed:after,observed:after});
        assert.deepEqual(responses[3].result,{field,value:after});
        assert.equal(responses[4].result,"Observed "+JSON.stringify(after));
        if (!isStudio) {
          assert.equal(await read("#answer"),"Observed "+JSON.stringify(after));
          const {receipts,trace} = JSON.parse(await read("#evidence"));
          const [local] = receipts;
          assert.equal(local.request_id,id); assert.equal(local.consent,"approved");
          assert.ok(trace.some(event=>event.type==="tool.completed" && event.tool==="setPublicField" && event.request_id===id));
        }
        records.push({field,kind,before,after,request_id:id,stream});
      }
    }
  }
  const [first,kind,before] = editable[0], field = ids[first];
  const readOnly = ids[sample.fields.find(([,type])=>["output","semantic"].includes(type))[0]];
  const proposal = kind==="checkbox" ? {field,checked:before} : {field,value:before};
  for (const invalid of [{...proposal,field:blocked[0]},{...proposal,field:readOnly},{...proposal,selector:"#apiKey"},
    kind==="checkbox" ? {field,checked:"true"} : {field,value:"Unlisted"}]) {
    const mark = posts.length; await propose(invalid,false); await finish();
    assert.equal(await js("document.querySelector('#quoteConsent').open"),false);
    assert.equal(posts.length,mark+2);
    assert.ok((await read(log)).includes("INVALID_ARGUMENTS"),await read(log));
  }
  // Move the captured node, then present the original approval to the dispatcher.
  // A rejected stale binding must leave the moved control untouched.
  const movable = "document.querySelector('[data-public-field="+field+"] input')";
  const prop = kind==="checkbox" ? "checked" : "value";
  const beforeMove = await js(movable+"."+prop);
  const mark = posts.length;
  await propose(proposal,false); await wait("document.querySelector('#quoteConsent').open");
  await js("window.movedField="+movable+";window.originalGroup=movedField.parentNode;document.body.append(movedField)");
  await press("#quoteConsent [value=approve]"); await finish();
  assert.equal(await js("window.movedField."+prop),beforeMove);
  assert.equal(posts.length,mark+2); assert.ok((await read(log)).includes("FIELD_REVIEW_CHANGED"));
  await js("window.originalGroup.append(window.movedField)");
  assert.equal(await js(source+".outerHTML"),sourceBefore);
  assert.equal(await js(source+".contentDocument===null"),true);
  return records;
}
