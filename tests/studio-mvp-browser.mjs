import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function checkStudioMvp({ js, wait, press, root, idle, requestCount, invalid }) {
  const rows = "Array.from(document.querySelectorAll('#mvpChecks [data-status]'), r => ({status:r.dataset.status, text:r.innerText}))";
  const toolNodes = "Array.from(document.querySelectorAll('#topologySvg [data-kind=tool]'), n=>n.dataset.name).sort()";
  const options = "Array.from(document.querySelector('#p3DirectToolSelect').options, o=>o.value).sort()";
  const valid = "document.querySelector('#p1ScanStatusBadge').textContent.startsWith('Validated')";
  const button = '[data-prompt^="Run all 7"]';
  async function assertTools(names) {
    assert.deepEqual(await js(toolNodes), [...names].sort());
    assert.deepEqual(await js(options), [...names].sort());
  }
  async function verify(expected) {
    const before = requestCount();
    await press(button);
    await wait("!document.querySelector('#mvpTarget').textContent.includes('Checking') && document.querySelector('#p4MatrixSubpanel').classList.contains('active')");
    const observed = await js(rows);
    assert.deepEqual(observed.map(r=>r.status),expected,JSON.stringify(observed));
    assert.equal(requestCount(),before,"Local MVP button issued an HTTP request");
    assert.match(await js("document.querySelector('#p4MatrixSubpanel').innerText"),/Public validation · NOT TESTED[\s\S]*HTTPS[\s\S]*CORS[\s\S]*Real inference[\s\S]*External interoperability/);
    return observed;
  }
  const pending = Array(7).fill("NOT TESTED");
  assert.deepEqual((await js(rows)).map(r=>r.status), pending);
  await press('[data-codetab="networkJson"]');
  const store = await js("JSON.parse(document.querySelector('#generatedCodeViewer').value)");
  assert.deepEqual(await js("Array.from(document.querySelectorAll('#topologySvg [data-kind=agent]'),n=>n.dataset.name).sort()"),store.tools.map(a=>a.name).sort());
  const edges = await js("Array.from(document.querySelectorAll('#topologySvg [data-from]'),n=>[n.dataset.from,n.dataset.to].join('/')).sort()");
  assert.deepEqual(edges,store.tools.flatMap(a=>a.tools.map(t=>a.name+'/'+t)).sort());
  await press("#viewStudioGraphBtn");
  assert.match(await js("document.querySelector('#topologyTitleLabel').textContent"), /Studio reference/);
  assert.deepEqual(await js(toolNodes), []);
  await press("#viewTargetGraphBtn");
  await press('#topologySvg [data-name="public_guide"]');
  assert.equal(await js("document.querySelector('#agentInspName').textContent"), "public_guide");
  await press("#testPeerHandoffBtn"); await wait("document.querySelector('#agentInspTools').textContent.includes('voltedge_public_guide')");
  const storeRows = await verify(["PASS","FAIL","PASS","PASS","PASS","PASS","PASS"]);
  assert.match(storeRows[3].text,/voltedge_public_guide/);
  assert.match(storeRows[6].text,/DELEGATION_CYCLE/);

  const html = await readFile(join(root,"tests/fixtures/notice-board.html"),"utf8");
  await js("document.querySelector('#rawHtmlInput').value="+JSON.stringify(html)+";document.querySelector('#rawHtmlInput').dispatchEvent(new Event('input'))");
  await wait(valid);
  await assertTools(["getPageState"]);
  assert.deepEqual((await js(rows)).map(r=>r.status), pending);
  await js("document.querySelector('#fieldReviewPanel').open=true;document.querySelector('#publisherReviewPanel').open=true");
  const ids = await js("Object.fromEntries(Array.from(document.querySelectorAll('#fieldReviewRows label'),l=>[l.textContent.split(' · ')[0].trim(),l.querySelector('input').dataset.reviewField]))");
  for (const id of [ids.District,ids.Notice]) {
    await press('[data-review-field="'+id+'"]'); await wait(valid);
  }
  const permission = '[data-review-write="'+ids.District+'"]';
  await press(permission); await wait(valid);
  const three = ["getPageState","readPublicField","setPublicField"];
  await assertTools(three);
  const generic = await verify(["PASS","FAIL","PASS","NOT TESTED","PASS","PASS","PASS"]);
  assert.match(generic[0].text,/2 agent\(s\).*Page_Guide/);
  // Select the newly offered write through the real direct-tool control.
  await js("document.querySelector('#p3DirectToolSelect').value='setPublicField';document.querySelector('#p3DirectArgInput').value="+JSON.stringify(JSON.stringify({field:ids.District,value:"South"})));
  await press("#p3DirectInvokeBtn"); await wait("document.querySelector('#quoteConsent').open");
  await press('#quoteConsent [value="approve"]'); await idle();
  assert.equal(await js("document.querySelector('[data-public-field="+ids.District+"] select').value"),"South");

  await press(permission); await wait(valid);
  await assertTools(["getPageState","readPublicField"]);
  assert.deepEqual((await js(rows)).map(r=>r.status), pending);
  const action = await js("document.querySelector('#bindingAction').value");
  await js("const h=document.querySelector('#bindingHandler');h.value='copyPublicOutput';h.dispatchEvent(new Event('change'));document.querySelector('#bindingInput0').value="+JSON.stringify(ids.District)+";document.querySelector('#bindingOutput').value="+JSON.stringify(ids.Notice));
  await press("#applyPublisherBinding"); await wait(valid);
  await assertTools(["getPageState","readPublicField",action]);
  await js("document.querySelector('#bindingHandler').value='';document.querySelector('#bindingHandler').dispatchEvent(new Event('change'))");
  await press("#applyPublisherBinding"); await wait(valid);
  await assertTools(["getPageState","readPublicField"]);
  for (const id of [ids.Notice, ids.District]) {
    await press('[data-review-field="'+id+'"]'); await wait(valid);
  }
  await assertTools(["getPageState"]);
  // Start an audit, then replace its input in the same browser task.
  await js("document.querySelector("+JSON.stringify(button)+").click();document.querySelector('#rawHtmlInput').value='<main>New target</main>';document.querySelector('#rawHtmlInput').dispatchEvent(new Event('input'))");
  await wait(valid);
  assert.deepEqual((await js(rows)).map(r=>r.status), pending);
  invalid(true);
  try {
    await press('[data-template="store"]');
    await wait("document.querySelector('#p1ScanStatusBadge').textContent.includes('Generation blocked')");
    await assertTools([]);
    assert.ok(await js("document.querySelector('#p3DirectInvokeBtn').disabled"));
    const rejected = await verify(["FAIL",...pending.slice(1)]);
    assert.match(rejected[0].text,/UNRESOLVED_REFERENCE/);
  } finally { invalid(false); }
  await press('[data-template="store"]'); await wait(valid);
  assert.deepEqual((await js(rows)).map(r=>r.status),pending);
  return { store:storeRows.map(row=>row.status), generic:generic.map(row=>row.status), three, publisherAction:action };
}
