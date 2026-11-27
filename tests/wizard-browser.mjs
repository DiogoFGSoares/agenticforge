import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function checkWizard({js, wait, press, nav, cdp, root, studio, host, download}) {
  const steps = ["panel1Title","discoverTitle","panel2Title","panel3Title","exportTitle"];
  const names = ["import","discover","configure","test","your-website"];
  const folder = process.env.FORGE_SCREENSHOTS;
  if (folder) await mkdir(folder, {recursive:true});
  async function step(i) {
    await wait("document.querySelector('.pipeline-steps [aria-current]').hash === " + JSON.stringify("#"+steps[i]));
    assert.equal(await js("document.querySelectorAll('.ide-workspace > .panel:not([hidden])').length"),1);
    assert.equal(await js("document.querySelector('#wizardProgress').value"),i+1);
  }
  await nav(studio + "/");
  await wait("!document.querySelector('#wizardNext').disabled");
  await press("#tabBtnHtml");
  await js("const source=document.querySelector('#rawHtmlInput');source.value='';source.dispatchEvent(new Event('input'))");
  await wait("document.querySelector('#wizardNext').disabled");
  await press('[data-template="store"]');
  await wait("!document.querySelector('#wizardNext').disabled");
  await press("#tabBtnPreview");
  await js("window.quantity=document.querySelector('#quantityInput')");
  for (const [width,height] of [[360,900],[768,1024],[1440,960]]) {
    await cdp("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
    await js("document.querySelector('#stepPill1').click()");
    for (const [i,name] of names.entries()) {
      if (i) await press("#wizardNext");
      await step(i);
      assert.ok(await js("document.documentElement.scrollWidth <= innerWidth"));
      if (folder) {
        await js("window.scrollTo(0,0)");
        const {data} = await cdp("Page.captureScreenshot",{format:"png"});
        await writeFile(join(folder,name+"-"+width+".png"),Buffer.from(data,"base64"));
      }
    }
  }
  assert.ok(await js("quantity===document.querySelector('#websitePreview #quantityInput') && quantity.getClientRects().length>0"));
  assert.match(await js("document.querySelector('#websiteSummary').textContent"),/agents.*FrontDesk_Coordinator.*authorized tools/);
  await press("#wizardBack"); await step(3);
  await js("history.back()"); await step(4);
  await js("history.forward()"); await step(3);
  await press("#wizardNext"); await step(4);
  await js("document.querySelector('a[href=\"#generatedFilesHeading\"]').click()");
  await wait("document.activeElement.id === 'generatedFilesHeading'");
  assert.equal(await js("document.querySelector('#llmModeBadge').textContent"),"CONFIGURATION REQUIRED");
  const files = await download("voltedge_hardware_store","wizard");
  await nav(host + "/wizard/index.html");
  await wait("document.querySelector('#networkStatus')?.textContent.includes('FrontDesk_Coordinator')");
  assert.equal(await js("document.querySelector('#inferenceState').textContent"),"CONFIGURATION REQUIRED");
  assert.notEqual(new URL(host).origin,new URL(studio).origin);
  await nav(studio + "/pages/public/index.html#rawHtmlInput");
  await wait("!document.querySelector('#wizardNext').disabled && document.querySelector('#rawHtmlInput').getClientRects().length");
  const {root:doc} = await cdp("DOM.getDocument");
  const {nodeId} = await cdp("DOM.querySelector",{nodeId:doc.nodeId,selector:"#importHtmlFile"});
  await cdp("DOM.setFileInputFiles",{nodeId,files:[join(root,"tests","fixtures","notice-board.html")]});
  await wait("document.querySelector('#exportValidation').textContent.includes('Validated · imported_page')");
  await js("document.querySelector('#stepPill3').click()");
  await step(2);
  await press("#fieldReviewPanel summary");
  const field = await js("Array.from(document.querySelectorAll('#fieldReviewRows label')).find(l=>l.textContent.trimStart().startsWith('District')).querySelector('input').dataset.reviewField");
  await press('[data-review-field="' + field + '"]');
  await wait("!!document.querySelector('#publicFields select')");
  await press("#wizardNext"); await step(3);
  await press("#wizardNext"); await step(4);
  assert.match(await js("document.querySelector('#websiteSummary').textContent"),/2 agents.*Page_Guide/);
  assert.ok(await js("document.querySelector('#websitePreview #publicFields select').getClientRects().length>0 && document.querySelector('#websitePreview iframe').contentDocument===null"));
  const noticeFiles = await download("imported_page","board");
  await nav(host + "/board/index.html");
  await wait("document.querySelector('#networkStatus')?.textContent.includes('Page_Guide')");
  assert.equal(await js("document.querySelector('#publicFields select').value"),"North");
  return {steps:5,widths:[360,768,1440],voltEdgeFiles:files.length,noticeBoardFiles:noticeFiles.length,routerRequests:0};
}
