import assert from "node:assert/strict";
import { join } from "node:path";

export async function checkStudioProfile({js,wait,press,cdp,root,studio,mock,requestCount,submitStudio,idle}) {
  const valid = "document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated · imported_page')";
  const input = (id,value) => js("document.getElementById("+JSON.stringify(id)+").value="+JSON.stringify(value));
  async function choose(id,value) {
    await input(id,value);
    await js("document.getElementById("+JSON.stringify(id)+").dispatchEvent(new Event('change'))");
  }
  async function importFile(name) {
    const {root:doc} = await cdp("DOM.getDocument");
    const {nodeId} = await cdp("DOM.querySelector",{nodeId:doc.nodeId,selector:"#importHtmlFile"});
    await cdp("DOM.setFileInputFiles",{nodeId,files:[join(root,"tests","fixtures",name+".html")]});
    await wait(valid+" && document.querySelector('#importHtmlFile').files.length === 0");
  }
  await importFile("notice-board");
  await js("document.querySelector('#fieldReviewPanel').open=true;document.querySelector('#publisherReviewPanel').open=true");
  const ids = await js("Object.fromEntries(Array.from(document.querySelectorAll('#fieldReviewRows label'),l=>[l.textContent.split(' · ')[0].trim(),l.querySelector('input').dataset.reviewField]))");
  const district = ids.District, output = ids.Notice;
  for (const id of [district,output]) {
    if (id===output) await js("document.querySelector('[data-review-values="+id+"]').value=JSON.stringify(['Queued','South','North'])");
    await press("[data-review-field="+id+"]");
    await wait(valid+" && !!document.querySelector('[data-public-field="+id+"]')");
  }
  await press("[data-review-write="+district+"]");
  await wait(valid+" && document.querySelector('[data-review-write="+district+"]').getAttribute('aria-pressed')==='true'");
  await choose("bindingHandler","copyPublicOutput");
  await input("bindingInput0",district);await input("bindingOutput",output);
  await press("#applyPublisherBinding");await wait(valid);
  await press('[data-codetab="discoveredJson"]');
  const catalog = await js("document.querySelector('#generatedCodeViewer').value");
  assert.ok(JSON.parse(catalog).actions.some(a=>a.handler_binding?.handler==="copyPublicOutput"));
  const live = "document.querySelector('[data-public-field="+district+"] select')";
  await js("window.testDistrict="+live+"; window.testDistrict.value='South'; window.testDistrict.dispatchEvent(new Event('change',{bubbles:true}))");
  await choose("p3DirectToolSelect","readPublicField");
  await input("p3DirectArgInput",district);
  await press("#p3DirectInvokeBtn");await idle();
  assert.match(await js("document.querySelector('#sandboxChatLog').textContent"),/South/);
  const log = await js("document.querySelector('#sandboxChatLog').textContent");
  await press("#openLlmSettingsBtn");
  await choose("llmProviderSelect","custom");
  await input("llmEndpointInput",mock+"/mock/chat/completions");
  await input("llmModelInput","studio-profile-test");
  await input("llmApiKeyInput","T25_PRIVATE_SYNTHETIC");
  await js("document.querySelector('#sandboxStream').checked=false");
  const beforeSave = requestCount();
  await press("#saveSettingsBtn");
  await js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  assert.equal(requestCount(),beforeSave,"Saving settings generated an HTTP request");
  assert.ok(await js(live+"===window.testDistrict && window.testDistrict.value==='South'"));
  assert.equal(await js("document.querySelector('#generatedCodeViewer').value"),catalog);
  assert.equal(await js("document.querySelector('#p3DirectToolSelect').value"),"readPublicField");
  assert.equal(await js("document.querySelector('#sandboxChatLog').textContent"),log);
  const saved = await js("JSON.parse(localStorage.getItem('agenticforge_byok_profile'))");
  assert.deepEqual(saved,{provider:"custom",endpoint:mock+"/mock/chat/completions",model:"studio-profile-test",requiresApiKey:true,stream:false});

  await importFile("counter-desk");
  assert.equal(await js("document.querySelectorAll('[data-public-field]').length"),0);
  assert.equal(await js("document.querySelectorAll('[data-review-field]:checked').length"),0);
  await press('[data-codetab="discoveredJson"]');
  assert.ok(!(await js("JSON.parse(document.querySelector('#generatedCodeViewer').value)")).actions.some(a=>a.handler_binding));
  assert.ok(!await js("window.testDistrict.isConnected"));
  await importFile("notice-board");
  assert.equal(await js("document.querySelectorAll('[data-review-field]:checked').length"),0);

  await cdp("Page.reload",{ignoreCache:true});
  await wait("document.querySelector('#p1ScanStatusBadge')?.textContent.includes('Validated · voltedge')");
  await press("#openLlmSettingsBtn");
  assert.deepEqual(await js("['llmProviderSelect','llmEndpointInput','llmModelInput','llmApiKeyInput'].map(id=>document.getElementById(id).value)"),
    ["custom",mock+"/mock/chat/completions","studio-profile-test",""]);
  assert.equal(await js("document.querySelector('#llmKeyRequired').checked"),true);
  assert.equal(await js("document.querySelector('#sandboxStream').checked"),false);
  assert.match(await js("document.querySelector('#settingsFeedback').textContent"),/Enter the key/);
  await press("#closeSettingsModalBtn");
  const beforeRun=requestCount();
  await submitStudio("Read the current page");await idle();
  assert.match(await js("document.querySelector('#sandboxChatLog').textContent"),/requires a BYOK key/);
  assert.equal(requestCount(),beforeRun);
  // Leave a fresh browser session for the other runner scenarios.
  await press("#openLlmSettingsBtn");await press("#deleteByokProfileBtn");
  assert.equal(await js("localStorage.getItem('agenticforge_byok_profile')"),null);
  await cdp("Page.navigate",{url:studio+"/"});
  await wait("document.querySelector('#p1ScanStatusBadge')?.textContent.includes('Validated · voltedge')");
  assert.equal(await js("document.querySelector('#llmEndpointInput').value"),"");
}
