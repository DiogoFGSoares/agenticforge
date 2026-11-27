import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";

const sections = ["panel1Title","discoverTitle","panel2Title","panel3Title","exportTitle","panel4Title"];

export async function checkPolish({ js, wait, nav, press, send, cdp, root, studio }) {
  const dir = process.env.FORGE_SCREENSHOTS;
  if (dir) await mkdir(dir,{recursive:true});
  const valid = name => wait("document.querySelector('#p1ScanStatusBadge')?.textContent.includes(" + JSON.stringify("Validated · "+name) + ")");
  async function key(key,code) {
    for (const type of ["keyDown","keyUp"]) await cdp("Input.dispatchKeyEvent",{type,key,code:key,windowsVirtualKeyCode:code});
  }
  async function follow(selector) {
    await js("document.querySelector("+JSON.stringify(selector)+").focus()");
    await key("Enter",13);
  }
  async function stage(id) {
    await follow('.pipeline-steps a[href="#'+id+'"]');
    await wait("document.activeElement.id === "+JSON.stringify(id));
    assert.equal(await js("getComputedStyle(document.activeElement).outlineStyle"),"solid");
  }
  async function fit() {
    assert.ok(await js("document.documentElement.scrollWidth <= document.documentElement.clientWidth"),"Horizontal page overflow");
  }
  await cdp("Page.enable");
  await cdp("Page.addScriptToEvaluateOnNewDocument",{source:"Object.defineProperty(Element.prototype,'moveBefore',{value:undefined})"});
  await cdp("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-motion",value:"reduce"}]});
  await nav(studio+"/?polish");
  await valid("voltedge_hardware_store");
  assert.equal(await js("typeof document.querySelector('#playPreview').moveBefore"),"undefined");
  const contrast = await js(`(() => {
    const luminance = rgb => rgb.match(/[\\d.]+/g).slice(0,3).map(Number).map(n=>n/255)
      .map(n=>n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4).reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
    return ['body','.btn-primary','.btn-purple','.btn-secondary','.step-pill'].map(selector=>{
      const style=getComputedStyle(document.querySelector(selector));
      const [a,b]=[style.color,style.backgroundColor].map(luminance).sort((a,b)=>b-a);
      return [selector,(a+.05)/(b+.05)];
    });
  })()`);
  for (const [selector,ratio] of contrast) assert.ok(ratio>=4.5,selector+" contrast "+ratio);
  assert.equal(await js("getComputedStyle(document.querySelector('.btn')).transitionDuration"),"0s");
  await press("#tabBtnHtml");
  await stage("panel3Title");
  assert.match(await js("document.querySelector('#playPreviewLink').innerText"),/Import/);
  await follow("#playPreviewLink");
  await wait("document.querySelector('#targetPreviewWrap').getClientRects().length > 0");
  const {root:doc}=await cdp("DOM.getDocument");
  const {nodeId}=await cdp("DOM.querySelector",{nodeId:doc.nodeId,selector:"#importHtmlFile"});
  await cdp("DOM.setFileInputFiles",{nodeId,files:[join(root,"tests","fixtures","notice-board.html")]});
  await valid("imported_page");
  await js("document.querySelector('#fieldReviewPanel').open=true");
  const district=await js("Array.from(document.querySelectorAll('#fieldReviewRows label')).find(l=>l.textContent.trim().startsWith('District')).querySelector('input').dataset.reviewField");
  await press('[data-review-field="'+district+'"]'); await valid("imported_page");
  await press('[data-review-write="'+district+'"]'); await valid("imported_page");
  await press("#openLlmSettingsBtn");
  await js("document.querySelector('#llmProviderSelect').value='custom';document.querySelector('#llmEndpointInput').value='https://example.invalid/chat/completions';document.querySelector('#llmModelInput').value='local-test';document.querySelector('#llmApiKeyInput').value='TEST_ONLY_38'");
  await press("#saveSettingsBtn");
  await js("document.querySelector('#p3DirectToolSelect').value='setPublicField';document.querySelector('#p3DirectArgInput').value="+JSON.stringify(JSON.stringify({field:district,value:"South"})));
  await press("#p3DirectInvokeBtn");await wait("document.querySelector('#quoteConsent').open");
  await press("#quoteConsent [value=approve]");
  await wait("document.querySelector('#p3ReceiptsList').textContent.includes('verified_success')");
  assert.equal(await js("document.activeElement.id"),"p3DirectInvokeBtn");
  const remember = `({log:document.querySelector('#sandboxChatLog').textContent,receipts:document.querySelector('#p3ReceiptsList').textContent,
    value:document.querySelector('#publicFields select').value, grants:[...document.querySelectorAll('[data-review-field]:checked')].map(x=>x.dataset.reviewField),
    write:document.querySelector('[data-review-write="${district}"]').getAttribute('aria-pressed'),profile:localStorage.getItem('agenticforge_byok_profile')})`;
  const before=await js(remember);
  assert.equal(before.value,"South"); assert.equal(before.write,"true"); assert.doesNotMatch(before.profile,/TEST_ONLY_38/);
  await js("window.frameBefore=document.querySelector('#untrustedPreviewHost iframe');window.winBefore=frameBefore.contentWindow");
  for (const id of sections) await stage(id);
  assert.deepEqual(await js(remember),before);
  assert.ok(await js("document.querySelectorAll('#untrustedPreviewHost iframe').length===1 && document.querySelector('#untrustedPreviewHost iframe')===frameBefore && frameBefore.contentWindow===winBefore && frameBefore.contentDocument===null"));
  await press("#openLlmSettingsBtn");
  assert.ok(await js("document.querySelector('#llmApiKeyInput').value==='TEST_ONLY_38'"));
  await key("Escape",27);
  for (const [width,height] of [[360,900],[768,1024],[1440,960]]) {
    await cdp("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
    await stage("exportTitle");
    assert.ok(await js(`(() => {
      const field = document.querySelector("#publicFields select");
      field.focus(); field.scrollIntoView({block:"center"});
      const rect = field.getBoundingClientRect();
      return location.hash === "#exportTitle" && field.value === "South" && document.activeElement === field &&
        rect.width > 0 && rect.height > 0 && document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2) === field;
    })()`), "Live District control must be visible and focusable on Your Website without moveBefore");
    await press("#exportBundleBtn");await wait("document.querySelector('#hitlModalBackdrop').matches(':modal')");
    assert.equal(await js("document.activeElement.id"),"hitlRejectBtn");
    await key("Tab",9); assert.equal(await js("document.activeElement.id"),"hitlApproveBtn");
    const fits=await js("(()=>{const r=document.querySelector('#hitlModalBackdrop .modal-card').getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight+1})()");
    assert.ok(fits);
    if (dir) {
      const {data}=await cdp("Page.captureScreenshot",{format:"png"});await writeFile(join(dir,"consent-"+width+".png"),Buffer.from(data,"base64"));
    }
    await key("Escape",27);await wait("document.querySelector('#exportFeedback').textContent.includes('declined')");
    await wait("document.activeElement.id === 'exportBundleBtn'");
  }
  // Set Chrome's real browser zoom in the disposable test profile.
  await cdp("Emulation.clearDeviceMetricsOverride");
  const baseline=await js("devicePixelRatio");
  const {targetId}=await send("Target.createTarget",{url:"chrome://settings/appearance"});
  const {sessionId}=await send("Target.attachToTarget",{targetId,flatten:true});
  try {
    const change=await send("Runtime.evaluate",{expression:"chrome.settingsPrivate.setDefaultZoom(2)",awaitPromise:true},sessionId);
    assert.ok(!change.exceptionDetails,change.exceptionDetails?.exception?.description);
    await wait("Math.abs(devicePixelRatio/"+baseline+" - 2)<0.05");
    await nav(studio+"/welcome.html");await fit();
    await nav(studio+"/");await valid("voltedge_hardware_store");
    for (const id of sections) {await stage(id);await fit();}
    await press("#openLlmSettingsBtn");await wait("document.querySelector('#settingsModalBackdrop').matches(':modal')");
    assert.ok(await js("document.querySelector('#settingsModalBackdrop .modal-card').getBoundingClientRect().width<=innerWidth"));
  } finally {await send("Target.closeTarget",{targetId});}
  return {browserZoom:"200%",fallback:true,statePreserved:true,consentFocus:true,contrast};
}
