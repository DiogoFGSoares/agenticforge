import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function checkIntake({ js, wait, nav, cdp, press, root, studio }) {
  const valid = name => wait("document.querySelector('#p1ScanStatusBadge').textContent === " + JSON.stringify("Validated · " + name));
  const text = id => js("document.getElementById(" + JSON.stringify(id) + ").textContent");
  const rows = () => js("document.querySelectorAll('#capabilitiesTableBody tr[data-toolidx]').length");
  const directory = process.env.FORGE_SCREENSHOTS;
  if (directory) await mkdir(directory, { recursive: true });
  async function enter(selector) {
    await js("document.querySelector(" + JSON.stringify(selector) + ").focus()");
    for (const type of ["keyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  }
  async function stage(discover) {
    await enter(discover ? "#stepPill2" : "#stepPill1");
    const target = discover ? "discoverTitle" : "panel1Title";
    await wait("document.activeElement.id === " + JSON.stringify(target));
  }
  async function search(term) {
    await js("document.querySelector('#controlSearch').value=" + JSON.stringify(term) + ";document.querySelector('#controlSearch').dispatchEvent(new Event('input'))");
  }
  async function upload(file) {
    const { root: doc } = await cdp("DOM.getDocument");
    const { nodeId } = await cdp("DOM.querySelector", { nodeId: doc.nodeId, selector: "#importHtmlFile" });
    await cdp("DOM.setFileInputFiles", { nodeId, files: [file] });
    await valid("imported_page");
    await wait("document.querySelector('#importHtmlFile').files.length === 0");
    assert.equal(await js("document.querySelector('#untrustedPreviewHost iframe').contentDocument"), null);
    assert.equal(await js("document.querySelector('#untrustedPreviewHost iframe').getAttribute('sandbox')"), "");
  }
  async function screenshot(name, width) {
    assert.ok(await js("document.documentElement.scrollWidth <= document.documentElement.clientWidth"));
    if (!directory) return;
    await js("document.querySelector('.intake').scrollIntoView({block:'start'})");
    const { data } = await cdp("Page.captureScreenshot", { format: "png" });
    const png = Buffer.from(data, "base64");
    assert.equal(png.readUInt32BE(16), width);
    await writeFile(join(directory, name + "-" + width + ".png"), png);
  }

  await nav(studio + "/");
  await valid("voltedge_hardware_store");
  for (const [width, height] of [[360, 900], [768, 1024], [1440, 900]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, mobile: false, deviceScaleFactor: 1 });
    await stage(false);
    await screenshot("import", width);
    await stage(true);
    assert.equal(await rows(), 5);
    await screenshot("discover", width);
  }
  await stage(false);
  await press("#toggleHighlightNodes");
  assert.equal(await js("document.querySelector('#targetPreviewWrap').classList.contains('highlight-nodes')"), false);
  await press("#toggleHighlightNodes");
  await js("window.quantityNode=document.querySelector('#quantityInput');quantityNode.value='3';quantityNode.dispatchEvent(new Event('input',{bubbles:true}))");
  await press("#scanDomBtn");
  await valid("voltedge_hardware_store");
  const row = "#capabilitiesTableBody .inspect-control";
  await press('[data-capfilter="hitl"]');
  assert.equal(await rows(), 1);
  await enter(row);
  assert.equal(await text("mathInspSelector"), "#checkoutOrderBtn");
  assert.match(await text("capabilitiesTableBody"), /Required/);
  await press('[data-capfilter="safe"]');
  assert.equal(await rows(), 4);
  await search("#quantityInput");
  assert.equal(await rows(), 1);
  await enter(row);
  assert.equal(await text("mathInspSelector"), "#quantityInput");
  await js("window.selectedRow = document.querySelector('#capabilitiesTableBody [data-toolidx]')");
  await stage(false);
  await stage(true);
  assert.ok(await js("selectedRow === document.querySelector('#capabilitiesTableBody [data-toolidx]') && quantityNode === document.querySelector('#quantityInput') && quantityNode.value === '3'"));
  assert.equal(await text("mathInspSelector"), "#quantityInput");
  await search("no such control");
  assert.equal(await rows(), 0);
  assert.ok(await js("document.querySelector('#nodeMathInspector').hidden"));
  await search("quantity");
  await press("#mathInspRunBtn");
  await wait("document.querySelector('#p3DirectToolSelect').value === 'set_quantity_input'");
  await js("document.querySelector('#p3DirectArgInput').value='4'");
  await press("#p3DirectInvokeBtn");
  await wait("document.querySelector('#quoteConsent').open || document.querySelector('#cancelTarget').disabled");
  assert.ok(await js("document.querySelector('#quoteConsent').open"), await text("sandboxChatLog"));
  assert.equal(await js("quantityNode.value"), "3");
  await press("#quoteConsent [value=approve]");
  await wait("quantityNode.value === '4' && document.querySelector('#p3ReceiptsList').textContent.includes('verified_success')");
  await stage(true);
  await press('[data-capfilter="all"]');
  await search("");
  await stage(false);
  await upload(join(root, "standalone", "voltedge.html"));
  assert.match(await text("documentSource"), /File · voltedge.html/);
  assert.ok(await js("document.querySelector('#authorizedVoltEdgePanel').hidden"));
  await upload(join(root, "tests", "fixtures", "notice-board.html"));
  assert.equal(await text("documentSource"), "File · notice-board.html");
  await js("document.querySelector('#fieldReviewPanel').open=true");
  const district = await js("Array.from(document.querySelectorAll('#fieldReviewRows label')).find(label=>label.textContent.trimStart().startsWith('District')).querySelector('input').dataset.reviewField");
  await press('[data-review-field="' + district + '"]');
  await wait("!!document.querySelector('#publicFields select')");
  await valid("imported_page");
  await press('[data-review-write="' + district + '"]');
  await valid("imported_page");
  assert.equal(await js("document.querySelector(" + JSON.stringify('[data-review-write="' + district + '"]') + ").getAttribute('aria-pressed')"), "true");
  await js("window.district=document.querySelector('#publicFields select');district.value='South';district.dispatchEvent(new Event('change',{bubbles:true}))");
  await js("window.previewFrame=document.querySelector('#untrustedPreviewHost iframe'); window.sourceArea=document.querySelector('#rawHtmlInput'); window.sourceCopy=sourceArea.value");
  await press("#tabBtnHtml");
  await js("sourceArea.focus();sourceArea.setSelectionRange(10,18)");
  await stage(true);
  await search("update notice");
  await enter(row);
  assert.ok(await js("document.querySelector('#mathInspRunBtn').disabled"));
  assert.match(await text("capabilitiesTableBody"), /Unavailable/);
  await stage(false);
  assert.ok(await js("sourceArea===document.querySelector('#rawHtmlInput') && sourceArea.value===sourceCopy && sourceArea.selectionStart===10 && sourceArea.selectionEnd===18"));
  await press("#tabBtnPreview");
  assert.ok(await js("previewFrame===document.querySelector('#untrustedPreviewHost iframe') && previewFrame.contentDocument===null"));
  assert.ok(await js("district===document.querySelector('#publicFields select') && district.value==='South'"));
  await stage(true);
  await js("history.back()");
  await wait("!document.querySelector('#importStage').hidden");
  await js("history.forward()");
  await wait("!document.querySelector('#discoverStage').hidden");
  assert.equal(await js("document.querySelector('#controlSearch').value"), "update notice");
  await stage(false);
  await press("#tabBtnHtml");
  await js("sourceArea.value='<main><label>Name<input id=visitor></label></main>';sourceArea.dispatchEvent(new Event('input'))");
  await valid("imported_page");
  assert.equal(await text("documentSource"), "HTML editor");
  await press('[data-inject="select"]');
  await valid("imported_page");
  assert.equal(await text("p1TotalToolsVal"), "2");
  await press("#tabBtnPreview");
  assert.ok(await js("document.querySelector('#untrustedPreviewHost iframe').contentDocument===null"));
  return { widths: [360,768,1440], storeControls: 5, approvedQuantity: 4, receipt: "verified_success", opaqueUploads: ["voltedge.html","notice-board.html"], districtAfterNavigation: "South", sourceSelection: [10,18] };
}
