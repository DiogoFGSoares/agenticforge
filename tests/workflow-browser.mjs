import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function checkWorkflow({ js, wait, nav, press, cdp, root, studio }) {
  const dir = process.env.FORGE_SCREENSHOTS;
  if (dir) await mkdir(dir,{recursive:true});
  async function key(key,code) {
    for (const type of ["keyDown","keyUp"]) await cdp("Input.dispatchKeyEvent",{key,code:key,windowsVirtualKeyCode:code,type});
  }
  async function stage(id) {
    await js("document.querySelector('.pipeline-steps a[href=\"#"+id+"\"]').focus()");
    await key("Enter",13);
    await wait("document.activeElement.id === "+JSON.stringify(id));
  }
  await nav(studio+"/");
  await wait("document.querySelector('#p1ScanStatusBadge')?.textContent.includes('Validated · voltedge')");
  await stage("panel3Title");
  await js("window.originalQty=document.querySelector('#quantityInput');document.querySelector('#p3DirectToolSelect').value='set_quantity_input';document.querySelector('#p3DirectArgInput').value='3'");
  for (const decision of ["deny","approve"]) {
    await press("#p3DirectInvokeBtn");
    await wait("document.querySelector('#quoteConsent').open");
    assert.match(await js("document.querySelector('#currentActionValue').innerText"),/Current: 1/);
    assert.match(await js("document.querySelector('#quoteConsent pre').textContent"),/3/);
    await press('#quoteConsent [value='+decision+']');
    await wait("document.querySelector('#cancelTarget').disabled");
    assert.equal(await js("originalQty.value"),decision === "approve" ? "3" : "1");
  }
  const history = await js("document.querySelector('#sandboxChatLog').textContent");
  const receipts = await js("document.querySelector('#p3ReceiptsList').textContent");
  assert.match(receipts,/CONSENT_DENIED/);
  assert.match(receipts,/"quantity": 3/);
  for (const [width,height] of [[1440,960],[768,1024],[360,900]]) {
    await cdp("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
    for (const [heading,section] of [["panel3Title","testStage"],["exportTitle","exportStage"],["panel4Title","advancedStage"]]) {
      await stage(heading);
      if (section === "advancedStage") await press('[data-p4tab=otari]');
      await js("document.getElementById("+JSON.stringify(section)+").scrollIntoView()");
      assert.ok(await js("document.documentElement.scrollWidth <= document.documentElement.clientWidth"));
      if (dir) {
        const {data}=await cdp("Page.captureScreenshot",{format:"png"});
        const png=Buffer.from(data,"base64"); assert.equal(png.readUInt32BE(16),width);
        await writeFile(join(dir,section+"-"+width+".png"),png);
      }
    }
  }
  assert.equal(await js("document.querySelector('#sandboxChatLog').textContent"),history);
  assert.equal(await js("document.querySelector('#p3ReceiptsList').textContent"),receipts);
  await stage("panel3Title");
  assert.ok(await js("originalQty===document.querySelector('#playPreview #quantityInput') && originalQty.value==='3'"));
  await stage("exportTitle"); await press("#exportBundleBtn");
  await wait("document.querySelector('#hitlModalBackdrop').matches(':modal')");
  assert.equal(await js("document.activeElement.id"),"hitlRejectBtn");
  await key("Escape",27);
  await wait("document.querySelector('#exportFeedback').textContent.includes('declined')");
  await stage("panel1Title");
  const {root:doc}=await cdp("DOM.getDocument");
  const {nodeId}=await cdp("DOM.querySelector",{nodeId:doc.nodeId,selector:"#importHtmlFile"});
  await cdp("DOM.setFileInputFiles",{nodeId,files:[join(root,"tests","fixtures","notice-board.html")]});
  await wait("document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated · imported_page')");
  await js("window.frameNode=document.querySelector('#untrustedPreviewHost iframe');window.originalWindow=frameNode.contentWindow");
  for (const id of ["panel3Title","exportTitle","panel4Title","panel1Title"]) await stage(id);
  assert.ok(await js("frameNode===document.querySelector('#untrustedPreviewHost iframe') && originalWindow===frameNode.contentWindow && frameNode.contentDocument===null"));
  return {widths:[360,768,1440],quantity:3,historyPreserved:true,receiptsPreserved:true,opaqueFramePreserved:true};
}
