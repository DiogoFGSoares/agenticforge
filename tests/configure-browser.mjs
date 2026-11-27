import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function checkConfigure({ js, wait, nav, press, cdp, root, studio }) {
  const read = id => js("document.getElementById(" + JSON.stringify(id) + ").textContent");
  const valid = name => wait("document.querySelector('#p1ScanStatusBadge')?.textContent === " + JSON.stringify("Validated · " + name));
  const selected = name => press('#topologySvg [data-name="' + name + '"]');
  async function follow(id) {
    await js("document.getElementById(" + JSON.stringify(id) + ").focus()");
    for (const type of ["keyDown","keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key:"Enter", code:"Enter", windowsVirtualKeyCode:13 });
    await wait("location.hash === document.getElementById(" + JSON.stringify(id) + ").hash");
  }
  const dir = process.env.FORGE_SCREENSHOTS;
  if (dir) await mkdir(dir,{recursive:true});
  await nav(studio + "/#panel2Title");
  await valid("voltedge_hardware_store");
  for (const [width,height] of [[1440,960],[768,1024],[360,900]]) {
    if (width === 768) {
      // Resize is delivered before the media-query change notification. Exercise
      // a selection in that window, then observe the final state after delivery.
      await js(`window.resizeSelection = new Promise(resolve => {
        window.addEventListener("resize", () => {
          const node = document.querySelector('#topologySvg [data-name="State_Form_Specialist"]');
          node.dispatchEvent(new MouseEvent("click", {bubbles:true}));
          const inspector = document.querySelector("#agentNodeInspector");
          const atSelection = [matchMedia("(max-width:960px)").matches, inspector.open];
          requestAnimationFrame(() => requestAnimationFrame(() => resolve([...atSelection, inspector.open])));
        }, {once:true});
      }); void 0`);
    }
    await cdp("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
    if (width === 768) assert.deepEqual(await js("window.resizeSelection"), [true,true,true], "A late breakpoint update closed the selected inspector");
    await wait("matchMedia('(max-width:600px)').matches === " + String(width <= 600));
    if (width === 360) {
      await wait("document.querySelector('#topologySvg [role=listitem]')");
      assert.ok(await js("document.querySelectorAll('#topologySvg [role=listitem]').length === document.querySelectorAll('#topologySvg [data-name]').length"));
    }
    await selected("set_quantity_input");
    assert.equal(await read("agentInspName"),"set_quantity_input");
    assert.match(await read("configNodeConnections"),/State_Form_Specialist/);
    assert.match(await read("configNodePermissions"),/reversible_write/);
    assert.ok(await js("document.querySelector('#agentNodeInspector').open"));
    if (width <= 768) {
      await press("#agentNodeInspector summary");
      assert.ok(await js("!document.querySelector('#agentNodeInspector').open"));
      await selected("State_Form_Specialist");
      assert.ok(await js("document.querySelector('#agentNodeInspector').open"));
    }
    assert.ok(await js("document.documentElement.scrollWidth <= document.documentElement.clientWidth"));
    if (dir) {
      await js("document.querySelector('#configureStage').scrollIntoView()");
      const {data} = await cdp("Page.captureScreenshot",{format:"png"});
      const png=Buffer.from(data,"base64");
      assert.equal(png.readUInt32BE(16),width);
      await writeFile(join(dir,"configure-"+width+".png"),png);
    }
  }
  await follow("stepPill1");
  const {root:doc} = await cdp("DOM.getDocument");
  const {nodeId} = await cdp("DOM.querySelector",{nodeId:doc.nodeId, selector:"#importHtmlFile"});
  await cdp("DOM.setFileInputFiles",{nodeId,files:[join(root,"tests","fixtures","notice-board.html")]});
  await valid("imported_page");
  await follow("stepPill3");
  await press("#fieldReviewPanel summary");
  const district = await js("Array.from(document.querySelectorAll('#fieldReviewRows label')).find(label => label.textContent.trimStart().startsWith('District')).querySelector('input').dataset.reviewField");
  await press('[data-review-field="' + district + '"]');
  await valid("imported_page");
  await press('[data-review-write="' + district + '"]');
  await valid("imported_page");
  await selected("getPageState");
  assert.match(await read("configNodeConnections"),/Page_State_Specialist/);
  await js("document.querySelector('#p3DirectToolSelect').value='setPublicField';document.querySelector('#p3DirectArgInput').value=" + JSON.stringify(JSON.stringify({field:district,value:"South"})));
  await press("#p3DirectInvokeBtn");
  await wait("document.querySelector('#quoteConsent').open");
  await press('#quoteConsent [value=approve]');
  await wait("document.querySelector('#cancelTarget').disabled && document.querySelector('#p3ReceiptsList').textContent.includes('verified_success')");
  const receipts = await read("p3ReceiptsList");
  await js("window.savedFrame=document.querySelector('#untrustedPreviewHost iframe');window.savedGraphNode=document.querySelector('#topologySvg [data-name=getPageState]')");
  for (const link of ["stepPill1","stepPill2","stepPill3"]) await follow(link);
  assert.ok(await js("document.querySelector('#untrustedPreviewHost iframe')===savedFrame && document.querySelector('#topologySvg [data-name=getPageState]')===savedGraphNode"));
  assert.equal(await read("agentInspName"),"getPageState");
  assert.equal(await read("p3ReceiptsList"),receipts);
  assert.equal(await js("document.querySelector('#publicFields select').value"),"South");
  assert.match(await read("configMcpStatus"),/NOT CONFIGURED/);
  assert.match(await read("configPeerStatus"),/NOT CONFIGURED/);
  await js("const u=document.querySelector('#exportMcpUrls');u.value='invalid';u.dispatchEvent(new Event('change'))");
  await wait("document.querySelector('#p1ScanStatusBadge').textContent.startsWith('Generation blocked')");
  assert.match(await read("configMcpStatus"),/UNAVAILABLE/);
  assert.equal(await js("document.querySelectorAll('#topologySvg [data-name]').length"),0);
  return { widths:[360,768,1440], noticeBoardSelection:"getPageState", receiptPreserved:true, invalidMcp:"UNAVAILABLE" };
}
