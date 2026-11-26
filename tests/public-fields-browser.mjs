import assert from "node:assert/strict";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { checkFieldWrites } from "./public-field-writes-browser.mjs";

const pages = [
  { file: "dispatch-board", blocked: 4, unapproved: "Annotation", fields: [
    ["Route","text","East","West"], ["Lane","select","Amber","Violet"], ["Signal","output","Steady","Flashing"]
  ]},
  { file: "stage-settings", blocked: 1, fields: [
    ["Bulletin","semantic","Quiet","Applause"], ["Spotlight","checkbox",false,true],
    ["zone","radio","Upper","Lower"], ["Caption","textarea","Morning","Evening"]
  ]}
];

export function publicFieldReply(body, posts, raw) {
  assert.doesNotMatch(raw, /Cobalt|Harbor|PRIVATE_SENTINEL/);
  const last = body.messages.at(-1);
  const field = body.messages.find(msg => msg.role === "user").content.match(/field_\d+/)[0];
  const current = last.role === "tool" ? JSON.parse(last.content) : undefined;
  if (current) assert.deepEqual(Object.keys(current).sort(), ["field","value"]);
  const schema = body.tools.find(tool => tool.function.name === "readPublicField").function.parameters;
  for (const {fields} of pages) for (const [, , before, after] of fields) {
    for (const value of [before,after].filter(v => typeof v === "string")) {
      assert.ok(!JSON.stringify(schema).includes(value));
      if (value !== current?.value) assert.ok(!raw.includes('"' + value + '"') && !raw.includes('\\"' + value + '\\"'));
    }
  }
  posts.push({model:body.model, role:last.role, field, result:current});
  if (current) return {role:"assistant",content:JSON.stringify(current.value)};
  const args = {field};
  if (last.content.includes("extra command")) args.command = "executeJavaScript";
  if (last.content.includes("extra write")) args.value = "Modified";
  return {role:"assistant",content:null,tool_calls:[{id:"one",type:"function",
    function:{name:"readPublicField",arguments:JSON.stringify(args)}}]};
}

export async function checkPublicFields({js, wait, cdp, nav, press, studio, host, root, temp, published,
  posts, configure, configureStudio, approveStudio, idle, download, completed, read, origin}) {
  const evidence = {};
  const writing = process.argv.includes("--field-writes");
  const valid = "document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated · imported_page')";
  for (const sample of pages) {
    origin(studio); await nav(studio + "/");
    await wait("document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated')");
    await configureStudio(writing ? "field-writes" : "public-fields");
    const {root:dom} = await cdp("DOM.getDocument");
    const {nodeId} = await cdp("DOM.querySelector", {nodeId:dom.nodeId,selector:"#importHtmlFile"});
    await cdp("DOM.setFileInputFiles", {nodeId, files:[join(root,"tests","fixtures",sample.file + ".html")]});
    await wait(valid);
    await js("document.querySelector('#fieldReviewPanel').open=true;document.querySelector('#sandboxStream').checked=false");
    const review = await js("Array.from(document.querySelectorAll('#fieldReviewRows label'),l=>[l.querySelector('input').dataset.reviewField,l.textContent.trim().split(' · ')[0]])");
    const blocked = await js("Array.from(document.querySelectorAll('#fieldReviewRows > div:not(:has(label))'),row=>row.textContent.split(' ')[0])");
    assert.equal(blocked.length, sample.blocked);
    assert.equal(review.length, sample.fields.length + Number(!!sample.unapproved));
    assert.equal(await js("document.querySelector('#publicFields').childElementCount"), 0);
    const ids = Object.fromEntries(review.map(([id,label]) => [label,id]));
    for (const [label,kind,before,after] of sample.fields) {
      const id = ids[label]; assert.ok(id, JSON.stringify(review));
      if (!["select","checkbox","radio"].includes(kind)) {
        await js("document.querySelector('[data-review-values=" + id + "]').value=" + JSON.stringify(JSON.stringify([before,after])));
      }
      await press("[data-review-field=" + id + "]");
      await wait(valid + " && !!document.querySelector('[data-public-field=" + id + "]')");
    }
    const observations = evidence[sample.file] = {};
    async function run(isStudio, prompt, expected, failure = false) {
      const previous = posts.length;
      if (isStudio) { await approveStudio(prompt); await idle(); }
      else {
        await configure("public-fields", false);
        await js("document.querySelector('#inquiry').value=" + JSON.stringify(prompt));
        await press("#run"); await wait("document.querySelector('#routerConsent').open");
        await press("#routerConsent [value=approve]"); await completed();
      }
      const actual = await read(isStudio ? "#sandboxChatLog > :last-child" : failure ? "#status" : "#answer");
      if (failure) {
        assert.equal(posts.length, previous + 2, actual);
        assert.ok(actual.includes(failure === "value" ? "PUBLIC_FIELD_UNAVAILABLE" : "INVALID_ARGUMENTS"), actual);
      } else {
        assert.deepEqual(posts.slice(previous).map(p => p.role), ["user","user","tool","tool"], actual);
        const field = prompt.match(/field_\d+/)[0];
        assert.deepEqual(posts.at(-2).result, {field,value:expected});
        assert.equal(posts.at(-1).result, JSON.stringify(expected));
        assert.ok(actual.includes(JSON.stringify(expected)), actual);
      }
    }
    async function verify(isStudio) {
      const traces = [];
      const surface = "document.querySelector('#publicFields')";
      const snapshot = "() => ["+surface+".outerHTML,Array.from("+surface+".querySelectorAll('input,select,textarea'),e=>[e.value,e.checked])]";
      assert.equal(await js("document.querySelector(" + JSON.stringify(isStudio ? "#untrustedPreviewFrame" : "iframe") + ").contentDocument===null"),true);
      assert.equal(await js("document.querySelector(" + JSON.stringify(isStudio ? "#untrustedPreviewFrame" : "iframe") + ").getAttribute('sandbox')"),"");
      for (const [label,kind,before,after] of sample.fields) {
        const id = ids[label], prompt = "Read " + id;
        const sel = "[data-public-field=" + id + "] ";
        const tag = {text:"input",select:"select",output:"output",semantic:"span",checkbox:"input",radio:"input:last-of-type",textarea:"textarea"}[kind];
        const selector = sel + tag, node = "document.querySelector(" + JSON.stringify(selector) + ")";
        const first = await js("("+snapshot+")()"); await run(isStudio,prompt,before);
        assert.deepEqual(await js("("+snapshot+")()"), first);
        if (kind === "checkbox" || kind === "radio") await press(selector);
        else if (["text","textarea"].includes(kind)) {
          await js(node+".focus();"+node+".select()"); await cdp("Input.insertText",{text:after});
        } else if (kind === "select") {
          await js(node+".focus()");
          for (const type of ["keyDown","keyUp"]) await cdp("Input.dispatchKeyEvent",{type,key:"ArrowDown",code:"ArrowDown",windowsVirtualKeyCode:40});
        } else await js(node+".textContent="+JSON.stringify(after)); // publisher-side DOM update, outside the agent
        const second = await js("("+snapshot+")()"); await run(isStudio,prompt,after);
        assert.deepEqual(await js("("+snapshot+")()"), second);
        if (!isStudio) {
          const {trace,receipts} = JSON.parse(await read("#evidence"));
          assert.deepEqual(trace.filter(event=>event.tool==="readPublicField").map(event=>event.type),["tool.requested","tool.completed"]);
          assert.deepEqual(receipts,[]);
        }
        traces.push({field:id,kind,before,after});
      }
      const id = ids[sample.fields[0][0]];
      const intact = await js("("+snapshot+")()");
      for (const denied of [...blocked, ids[sample.unapproved] || "field_9999"]) await run(isStudio,"Read "+denied,null,true);
      for (const suffix of [" extra command"," extra write"]) await run(isStudio,"Read "+id+suffix,null,true);
      const count = posts.length;
      const windowObject = await cdp("Runtime.evaluate", {expression:"window",objectGroup:"read-boundary"});
      const {listeners} = await cdp("DOMDebugger.getEventListeners", {objectId:windowObject.result.objectId});
      assert.equal(listeners.some(listener => listener.type === "message"),false);
      await cdp("Runtime.releaseObjectGroup",{objectGroup:"read-boundary"});
      await js("(async()=>{const source=document.querySelector("+JSON.stringify(isStudio ? "#untrustedPreviewFrame" : "iframe")+").contentWindow; for(const instance of ['unknown','previous']) window.dispatchEvent(new MessageEvent('message',{source,origin:'null',data:{command:'readPublicField',instance,field:"+JSON.stringify(id)+"}})); await new Promise(resolve=>setTimeout(resolve,30))})()");
      assert.deepEqual(await js("("+snapshot+")()"), intact);
      assert.equal(posts.length,count);
      const radio = sample.fields.find(f => f[1] === "radio");
      if (radio) {
        const radioId = ids[radio[0]];
        await js("document.querySelectorAll('[data-public-field="+radioId+"] input').forEach(el=>el.checked=false)");
        await run(isStudio,"Read "+radioId,null,"value");
      }
      const editable = sample.fields.find(f => ["text","textarea"].includes(f[1]));
      const eid = ids[editable[0]];
      await js("document.querySelector('[data-public-field="+eid+"] "+(editable[1]==="text"?"input":"textarea")+"').value='x'.repeat(32768)");
      await run(isStudio,"Read "+eid, null,"value");
      return traces;
    }
    const editable = sample.fields.filter(([,kind]) => !["output","semantic"].includes(kind));
    if (writing) {
      const validPublicContract = () => js("JSON.parse(document.querySelector('#generatedCodeViewer').value)");
      await press('[data-codetab="discoveredJson"]');
      assert.equal((await validPublicContract()).actions.some(a => a.name === "setPublicField"),false);
      for (const [label] of editable) {
        const id = ids[label];
        await press("[data-review-write=" + id + "]");
        await wait(valid + " && document.querySelector('[data-review-write=" + id + "]').getAttribute('aria-pressed')==='true'");
      }
      assert.ok((await validPublicContract()).actions.some(a => a.name === "setPublicField"));
    }
    const exercise = isStudio => writing ? checkFieldWrites({isStudio,sample,editable,ids,blocked,js,wait,press,
      posts,configure,approveStudio,idle,completed,read}) : verify(isStudio);
    observations.studio = await exercise(true);
    const dest = join(temp,"download-"+sample.file); await mkdir(dest);
    const files = await download("imported_page",sample.file,dest);
    const path = file => join(published,sample.file,file);
    for (const file of files) assert.doesNotMatch(await readFile(path(file),"utf8"),/Cobalt|Harbor/);
    const catalog = JSON.parse(await readFile(path("discovered-actions.json"),"utf8"));
    assert.deepEqual(catalog.public_fields.map(f => f.id),sample.fields.map(([label])=>ids[label]));
    for (const [label,kind,before,after] of sample.fields) {
      const f = catalog.public_fields.find(f=>f.id===ids[label]);
      assert.deepEqual([f.kind,f.initial,f.allowed],[kind,before,[before,after]]);
      if (writing) assert.equal(f.permission,editable.some(([l])=>l===label) ? "reversible_write" : "read_only");
    }
    if (writing) {
      assert.deepEqual(catalog.unexposed_fields.filter(f=>f.permission==="unavailable").map(f=>f.id),blocked);
      for (const [label] of editable) {
        const id = ids[label]; await press("[data-review-write=" + id + "]");
        await wait(valid + " && document.querySelector('[data-review-write=" + id + "]').getAttribute('aria-pressed')==='false'");
        assert.ok(await js("!!document.querySelector('[data-public-field=" + id + "]')"));
      }
      await press('[data-codetab="discoveredJson"]');
      assert.ok(!(await js("JSON.parse(document.querySelector('#generatedCodeViewer').value)")).actions.some(a=>a.name==="setPublicField"));
    }
    // Revocation and source edits invalidate the runnable selection in the Studio.
    const firstId = ids[sample.fields[0][0]];
    await press("[data-review-field=" + firstId + "]");
    await wait(valid + " && !document.querySelector('[data-public-field=" + firstId + "]')");
    await js("const area=document.querySelector('#rawHtmlInput');area.value+=' ';area.dispatchEvent(new Event('input'))");
    await wait(valid + " && !document.querySelector('[data-public-field]')");
    assert.equal(await js("document.querySelector('#fieldReviewRows input:checked')===null"),true);
    origin(host); await nav(host+"/"+sample.file+"/"); await completed();
    observations.export = await exercise(false);
    const cancelled = await js("(async()=>{const {bindTarget}=await import('./runtime/imported-site.mjs');const catalog=await (await fetch('./discovered-actions.json')).json();const page=document.querySelector('main').cloneNode(true);const reader=bindTarget(page,catalog).get('readPublicField');try{reader.handler({field:catalog.public_fields[0].id},{signal:AbortSignal.abort()});return false}catch(e){return e.name==='AbortError'}})()");
    assert.equal(cancelled,true);
    if (writing ? process.argv.includes("--save-write-examples") : process.argv.includes("--save-public-examples")) {
      const dir = join(root,"exports",writing ? "tarefa-21" : "tarefa-20"); await mkdir(dir,{recursive:true});
      await copyFile(join(dest,"imported_page.zip"),join(dir,sample.file+".zip"));
    }
  }
  return evidence;
}

