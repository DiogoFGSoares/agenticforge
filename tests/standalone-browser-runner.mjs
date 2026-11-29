import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { withBrowserPage } from "./checkout-chrome.mjs";
import { frame, splitCall, end } from "./stream-fixture.mjs";
import { createExportPeerHttp } from "./export-peer-http.mjs";
import { checkExportPeers } from "./export-peer-browser.mjs";
import { checkPublicFields, publicFieldReply } from "./public-fields-browser.mjs";
import { fieldWriteReply } from "./public-field-writes-browser.mjs";
import { checkPublisherHandlers, publisherReply } from "./publisher-handlers-browser.mjs";
import { integrationFixture, checkPublication } from "./publication-integrations-browser.mjs";
import { checkStudioMvp } from "./studio-mvp-browser.mjs";
import { checkStudioProfile } from "./studio-profile-browser.mjs";
import { checkLanding } from "./landing-browser.mjs";
import { checkConfigure } from "./configure-browser.mjs";
import { checkWorkflow } from "./workflow-browser.mjs";
import { checkPolish } from "./polish-browser.mjs";
import { checkIntake } from "./intake-browser.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const tempPrefix = join(tmpdir(), "agenticforge-export-");
const temp = await mkdtemp(tempPrefix);
const windowsTar = process.platform === "win32" && join(process.env.SystemRoot, "System32", "tar.exe");
const downloads = join(temp, "downloads"), published = join(temp, "published");
await mkdir(downloads); await mkdir(published);
const servers = [], posts = [], hits = [];
let publication;
const expectedSku = "AI Workstation GPU 24GB ($1,199)";
let missingModule = false, badBinding = false, invalidNetwork = false, child, permittedOrigin;
let cancelledProbeClosed = false;
let requestCount = 0;
let expectRouterKey = true;
const evidence = {};
const firstAccess = process.argv.includes("--first-access");
const interoperability = process.argv.includes("--interop") ? createExportPeerHttp() : null;
const mimes = { ".html": "text/html", ".css": "text/css", ".json": "application/json", ".js": "text/javascript", ".mjs": "text/javascript" };
function pageGuideReply(body, res) {
  const delegate = "Page_State_Specialist", id = "page_handoff";
  const last = body.messages.at(-1);
  const returned = last.role === "tool";
  // A reserved final inference may only summarize the delegation result.
  if (!returned || body.tools !== undefined)
    assert.deepEqual(body.tools.map(t => t.function.name), [delegate]);
  const answer = returned ? JSON.parse(last.content) : null;
  if (returned) {
    assert.equal(last.tool_call_id, body.stream ? "call_" + id : id);
    assert.equal(typeof answer, "string");
  }
  posts.push({ model: body.model, agent: "Page_Guide", role: last.role, stream: body.stream, result: answer });
  const args = { inquiry: body.messages[1].content };
  if (body.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    return res.end((returned ? frame({ content: answer }) + frame({}, "stop") : splitCall(delegate, args, id).join("")) + end);
  }
  const message = returned ? { role: "assistant", content: answer } : { role: "assistant", content: null,
    tool_calls: [{ id, type: "function", function: { name: delegate, arguments: JSON.stringify(args) } }] };
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message, finish_reason: returned ? "stop" : "tool_calls" }] }));
}
async function router(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString();
  assert.doesNotMatch(raw, /T14_PRIVATE/);
  const body = JSON.parse(raw), last = body.messages.at(-1);
  if (body.messages[0].content.startsWith("Active agent: Page_Guide\n") && body.model !== "studio-guide")
    return pageGuideReply(body, res);
  if (body.model === "router-check" || body.model === "router-check-cancel" || (body.model === "structure" && body.max_tokens === 64)) {
    posts.push({ probe:body.stream ? "SSE" : body.tools ? "tool" : "JSON" });
    if (body.model === "router-check-cancel" && body.tools) {
      res.once("close", () => { cancelledProbeClosed = !res.writableEnded; });
      res.writeHead(200, {"Content-Type":"application/json"});
      return res.flushHeaders();
    }
    if (body.stream) {
      res.writeHead(200, {"Content-Type":"text/event-stream"});
      return res.end(frame({content:"ready"}) + frame({},"stop") + end);
    }
    const message = body.tools ? {role:"assistant",content:null,tool_calls:[{type:"function",id:"probe",
      function:{name:"checkConnection",arguments:JSON.stringify({sample:"ready"})}}]} : {role:"assistant",content:"ready"};
    res.writeHead(200, {"Content-Type":"application/json"});
    return res.end(JSON.stringify({choices:[{message,finish_reason:body.tools ? "tool_calls" : "stop"}]}));
  }
  if (body.model === "publisher-handler") return publisherReply(body,posts,raw,res);
  if (body.model === "field-writes") return fieldWriteReply(body, posts, raw, res);
  if (body.model === "public-fields") {
    const message = publicFieldReply(body, posts, raw);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }] }));
    return;
  }
  const worker = body.messages[0].content.startsWith("Active agent: State_Form_Specialist");
  const checkout = body.model === "checkout";
  const critical = body.messages[0].content.startsWith("Active agent: Critical_Action_Specialist");
  const write = checkout || ["deny", "allow", "cancel", "unknown"].includes(body.model);
  const guide = body.model === "studio-guide";
  const mcp = body.model === "publication-mcp";
  if (mcp) assert.doesNotMatch(raw,/Private text must stay/);
  const name = mcp ? "getStoreInformation" : guide ? "call_selected_peer" : body.model === "unsupported" ? "exec_button_2" : checkout ? critical ? "exec_submit_purchase_checkout" : "Critical_Action_Specialist"
    : write ? worker ? "set_quantity_input" : "State_Form_Specialist" : "getPageState";
  const args = checkout ? critical ? {} : { inquiry: "Review local demo checkout" }
    : write ? worker ? { value: "4" } : { inquiry: "Set the quantity to four" } : {};
  posts.push({ model: body.model, role: last.role, tool_call_id: last.tool_call_id,
    ...(last.role === "tool" ? { result: JSON.parse(last.content) } : {}) });
  let answer;
  if (guide && body.messages[0].content.startsWith("You are a read-only local peer agent.")) {
    assert.equal(JSON.parse(last.content).agent, "VoltEdge_Public_Guide");
    assert.deepEqual(body.tools ?? [], []);
    answer = "Published guide reached";
  } else if (last.role === "tool") {
    const data = JSON.parse(last.content);
    answer = mcp ? data.structuredContent.store : guide ? data.content : write ? "Quantity reviewed." : data.product ? "Selected product: " + data.product : "Public forms: " + data.forms;
  } else assert.equal(body.tools.some(tool => tool.function.name === name), body.model !== "unsupported");
  if (body.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (answer) {
      res.write(frame({ content: answer.slice(0, 6) }));
      await delay(100);
      res.write(frame({ content: answer.slice(6) }) + frame({}, "stop"));
    } else {
      const parts = splitCall(name, args, worker ? "worker" : "front");
      for (const part of parts) { res.write(part); await delay(5); }
    }
    res.end(end);
  } else {
    const message = answer ? { role: "assistant", content: answer } : { role: "assistant", content: null,
      tool_calls: [{ id: worker || critical ? "worker" : "front", type: "function", function: { name, arguments: JSON.stringify(args) } }] };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message, finish_reason: answer ? "stop" : "tool_calls" }] }));
  }
}
async function serve(directory, studio, routerOnly = false, mount = "") {
  const server = createServer(async (req, res) => {
    requestCount++;
    try {
      const requested = new URL(req.url, "http://test.invalid").pathname;
      if (!requested.startsWith(mount + "/")) throw Error("Outside test mount");
      const path = requested.slice(mount.length);
      if (!studio) hits.push(req.method + " " + path);
      if (routerOnly) {
        if (interoperability?.current && await interoperability.router(req, res, path)) return;
        assert.equal(path, "/mock/chat/completions"); assert.equal(req.headers.origin, permittedOrigin);
        res.setHeader("Access-Control-Allow-Origin", permittedOrigin);
        if (req.method === "OPTIONS") {
          res.writeHead(204, { "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Authorization, Content-Type" });
          return res.end();
        }
        assert.equal(req.method, "POST");
        assert.equal(req.headers.authorization, expectRouterKey ? "Bearer T14_PRIVATE_SYNTHETIC" : undefined);
        return await router(req, res);
      }
      interoperability?.artifact(req, res, "http://" + req.headers.host, path);
      assert.ok(!req.headers.authorization && !req.headers.cookie);
      let file = resolve(directory, "." + path + (path.endsWith("/") ? "index.html" : ""));
      if (!file.startsWith(resolve(directory) + sep)) throw Error("Invalid path");
      if (studio && missingModule && path.endsWith("/chat-stream.mjs")) throw Error("Missing module fixture");
      let source = await readFile(file, "utf8");
      if (studio && interoperability) source = interoperability.callerAsset(path, source);
      if (studio && badBinding && path.endsWith("/standalone/voltedge.html")) source = source.replace('id="quantityInput"', 'id="missingQuantity"');
      if (studio && invalidNetwork && path.endsWith("/voltedge_hardware_store.network.json")) {
        const graph = JSON.parse(source); graph.tools[1].tools.push("MissingBinding"); source = JSON.stringify(graph);
      }
      if (!studio && invalidNetwork && path.endsWith(".network.json")) {
        const graph = JSON.parse(source); graph.metadata.front_man = "Absent_Agent"; source = JSON.stringify(graph);
      }
      res.writeHead(200, { "Content-Type": mimes[extname(file)] + "; charset=utf-8", "Cache-Control": "no-store" });
      res.end(source);
    } catch (error) {
      if (interoperability?.current) interoperability.errors.push(error.message);
      res.writeHead(404); res.end(error.message);
    }
  });
  servers.push(server); server.listen(0, "127.0.0.1"); await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port + mount;
}
async function until(probe, label, timeout = 10000) {
  const start = Date.now();
  do { const result = await probe(); if (result) return result; await delay(30); } while (Date.now() - start < timeout);
  throw Error("Timed out: " + label);
}
try {
  const studio = await serve(root, true), host = await serve(published, false);
  permittedOrigin = host;
  const mock = await serve(null, false, true);
  evidence.origins = { studio, staticSite: host, router: mock };
  if (process.argv.includes("--publication")) publication = await integrationFixture(temp,studio,host);
  const chrome = process.env.CHROME_PATH || (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe"
    : process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");
  child = spawn(chrome, ["--headless=new", "--disable-background-networking", "--disable-extensions", "--no-first-run", "--no-proxy-server",
    ...(publication ? ["--ignore-certificate-errors-spki-list="+publication.spki] : []),
    "--host-resolver-rules="+(publication ? "MAP publication.test 127.0.0.1, " : "")+"MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    "--user-data-dir=" + join(temp, "profile"), "about:blank"], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  let startup = "", launchError;
  child.on("error", error => { launchError = error; });
  child.stderr.on("data", chunk => { if (startup.length < 20000) startup += chunk; });
  const ws = await until(() => { if (launchError) throw launchError; return startup.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1]; }, "Chrome DevTools");
  await withBrowserPage(ws, studio, async (send, sessionId) => {
    const cdp = (method, params) => send(method, params, sessionId);
    async function js(expression) {
      const response = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
      return response.result.value;
    }
    const wait = expression => until(() => js(expression), expression);
    async function press(selector) {
      const literal = JSON.stringify(selector);
      const route = await js(`(() => {
        const control = document.querySelector(${literal});
        const panel = control?.closest(".ide-workspace > .panel");
        if (!panel?.hidden) return "";
        return panel.querySelector("h2").id;
      })()`);
      if (route) {
        await js("document.querySelector('.pipeline-steps a[href=\"#" + route + "\"]').click()");
        await wait("!document.getElementById(" + JSON.stringify(route) + ").closest('.panel').hidden");
      }
      await js("document.querySelector(" + literal + ").focus()");
      const key = { key: " ", code: "Space", windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 };
      for (const type of ["keyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { ...key, type });
    }
    const nav = async url => { await cdp("Page.navigate", { url }); await wait("location.href === " + JSON.stringify(url) + " && document.readyState === 'complete'"); };
    if (process.argv.includes("--polish")) {
      evidence.polish = await checkPolish({ js, wait, nav, press, send, cdp, root, studio });
      return;
    }
    if (process.argv.includes("--workflow")) {
      evidence.workflow = await checkWorkflow({ js, wait, nav, press, cdp, root, studio });
      return;
    }
    if (process.argv.includes("--configure")) {
      evidence.configure = await checkConfigure({ js, wait, nav, press, cdp, root, studio });
      return;
    }
    if (process.argv.includes("--intake")) {
      evidence.intake = await checkIntake({ js, wait, nav, cdp, press, root, studio });
      return;
    }
    if (process.argv.includes("--landing")) {
      const nested = await serve(root, true, false, "/examples/agenticforge");
      evidence.landing = await checkLanding({ js, wait, nav, cdp, nested, root, studio });
      return;
    }
    await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
    await wait("document.querySelector('#rawHtmlInput')?.value.length > 0");
    await js("localStorage.setItem('T14_PRIVATE_KEY','T14_PRIVATE_STORAGE'); document.querySelector('#promoCodeInput').value='T14_PRIVATE_PROMO'");
    async function download(name, folder, destination = downloads, verifyContacts) {
      await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: destination });
      await wait("document.querySelector('#p1ScanStatusBadge').textContent.startsWith('Validated')");
      const visibleFiles = {};
      const codeTabs = { manifestJson: "agent-manifest.json", networkJson: name + ".network.json",
        linksJson: "links.json", discoveredJson: "discovered-actions.json", siteJs: "site.js" };
      for (const [tab, path] of Object.entries(codeTabs)) {
        await press('[data-codetab="' + tab + '"]');
        visibleFiles[path] = await js("document.querySelector('#generatedCodeViewer').value");
      }
      await press("#exportBundleBtn");
      if (verifyContacts) await verifyContacts();
      await until(async () => {
        const error = await js("document.querySelector('#exportFeedback').textContent");
        if (error.startsWith("Export blocked")) throw Error(error);
        return js("document.querySelector('#hitlModalBackdrop').classList.contains('open')");
      }, "validated export review");
      await press("#hitlApproveBtn");
      await wait("document.querySelector('#bundleModalBackdrop').classList.contains('open')");
      await press("#triggerZipDownloadBtn");
      const archive = join(destination, name + ".zip");
      await until(async () => (await readdir(destination)).includes(name + ".zip"), name + " download");
      const names = execFileSync(windowsTar || "unzip", windowsTar ? ["-tf", archive] : ["-Z1", archive], { encoding: "utf8" }).trim().split(/\r?\n/);
      assert.equal(new Set(names).size, names.length);
      assert.ok(names.every(file => /^(?:runtime\/)?[\w-]+(?:\.[\w-]+)+$/.test(file)));
      for (const entry of ["index.html", "agent-manifest.json", "links.json", "discovered-actions.json", "styles.css", "site.js", name + ".network.json"]) assert.ok(names.includes(entry));
      const dir = join(published, folder); await mkdir(dir);
      execFileSync(windowsTar || "unzip", windowsTar ? ["-xf", archive, "-C", dir] : ["-q", archive, "-d", dir]);
      for (const file of names) {
        const source = await readFile(join(dir, file), "utf8");
        if (Object.hasOwn(visibleFiles, file)) assert.equal(source.replaceAll("\r\n", "\n"), visibleFiles[file]);
        assert.doesNotMatch(source, /T14_PRIVATE|https?:\/\/(?:localhost|127\.0\.0\.1)|[a-z]:[\\/]Users[\\/]|AgenticForgeRuntime|RegisteredSiteActions|devstudio_assistant/i);
      }
      assert.doesNotMatch(await readFile(join(dir, "index.html"), "utf8"), /rawHtmlInput|exportBundleBtn|studioChatLog/);
      await press("#closeBundleModalBtn"); return names;
    }
    if (process.argv.includes("--wizard")) {
      const { checkWizard } = await import("./wizard-browser.mjs");
      evidence.wizard = await checkWizard({ js, wait, press, nav, cdp, root, studio, host, download });
      assert.equal(posts.length, 0);
      return;
    }
    // Exercise the editor's normal form with the same loopback HTTP fixture as the downloaded website.
    const studioLog = "document.querySelector('#sandboxChatLog').textContent";
    const idle = () => wait("document.querySelector('#cancelTarget').disabled");
    async function submitStudio(prompt) {
      await js("document.querySelector('#sandboxInput').value=" + JSON.stringify(prompt));
      await press("#sandboxForm [type=submit]");
    }
    await wait("document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated')");
    permittedOrigin = studio;
    await submitStudio("Read the current page"); await idle();
    assert.match(await js(studioLog), /CONFIGURATION REQUIRED.*Enter a Chat Completions endpoint/);
    assert.equal(await js("document.querySelector('#llmModeBadge').textContent"), "CONFIGURATION REQUIRED");
    assert.equal(posts.length, 0);
    async function configureStudio(model) {
      await press("#openLlmSettingsBtn");
      await js("document.querySelector('#llmProviderSelect').value='custom';document.querySelector('#llmModelInput').value=" + JSON.stringify(model)
        + ";document.querySelector('#llmEndpointInput').value=" + JSON.stringify(mock + "/mock/chat/completions")
        + ";document.querySelector('#llmApiKeyInput').value='T14_PRIVATE_SYNTHETIC'");
      await press("#saveSettingsBtn");
      await wait("document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated')");
      assert.doesNotMatch(await js("JSON.stringify(localStorage.getItem('agenticforge_byok_profile'))"), /T14_PRIVATE/);
    }
    async function approveStudio(prompt) {
      await submitStudio(prompt);
      await wait("document.querySelector('#peerConsentModalBackdrop').open");
      assert.equal(await js("document.querySelector('#peerModalUrl').textContent"), mock + "/mock/chat/completions");
      await press("#peerApproveBtn");
    }
    if (process.argv.includes("--studio-mvp")) {
      evidence.studioMvp = await checkStudioMvp({js,wait,press,root,idle,requestCount:()=>requestCount,
        invalid: value => { invalidNetwork = value; }});
    }
    if (firstAccess) {
      const file = join(root, "tests", "fixtures", "notice-board.html");
      const { root: doc } = await cdp("DOM.getDocument");
      const { nodeId } = await cdp("DOM.querySelector", { nodeId: doc.nodeId, selector: "#importHtmlFile" });
      await cdp("DOM.setFileInputFiles", { nodeId, files: [file] });
      await wait("document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated · imported_page')");
      await press("#checkRunRouter");
      assert.ok(await js("document.querySelector('#settingsModalBackdrop').classList.contains('open')"));
      await press("#closeSettingsModalBtn");
      const destination = join(temp, "first-access-download");
      await mkdir(destination);
      await download("imported_page", "first-access", destination);
      const manifest = JSON.parse(await readFile(join(published, "first-access", "agent-manifest.json"), "utf8"));
      assert.deepEqual(manifest.llm_router, { router_profile: "configuration_required", byok_supported: true });
      assert.equal(hits.filter(hit => hit.endsWith(" /mock/chat/completions")).length, 0);
      await nav(studio + "/");
      await wait("document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated · voltedge')");
    }
    if (process.argv.includes("--studio-profile") || firstAccess) {
      await checkStudioProfile({js,wait,press,cdp,root,studio,mock,requestCount:()=>requestCount,submitStudio,idle});
    }
    if (process.argv.includes("--router-check") || firstAccess) {
      await configureStudio("router-check");
      assert.equal(await js("document.querySelector('#llmModeBadge').textContent"), "CONFIGURED · Capability check: NOT TESTED");
      await press('[data-p4tab="otari"]');
      const diagnostic = "document.querySelector('#routerDiagnosticResult').textContent";
      const startCheck = async () => {
        await press("#checkRunRouter");await wait("document.querySelector('#peerConsentModalBackdrop').open");
        assert.match(await js("document.querySelector('#peerModalPayloadPre').textContent"),/3 potentially billable POSTs/);
      };
      const routerHits = () => hits.filter(hit=>hit.endsWith(" /mock/chat/completions"));
      await startCheck();await press("#peerRejectBtn");await wait(diagnostic + ".includes('CONSENT_DENIED')");
      assert.deepEqual(routerHits(),[]);assert.equal(posts.length,0);
      permittedOrigin = host;
      await startCheck();await press("#peerApproveBtn");await wait(diagnostic + ".includes('NETWORK_OR_CORS_ERROR')");
      assert.deepEqual(routerHits(),["OPTIONS /mock/chat/completions"]);assert.equal(posts.length,0);
      permittedOrigin = studio;
      await startCheck();await press("#peerApproveBtn");await wait(diagnostic + ".includes('Streaming / SSE · CONFIRMED')");
      evidence.routerCheck = await js(diagnostic);
      assert.equal(await js("document.querySelector('#llmModeBadge').textContent"), "CONFIGURED · Capability check: HTTP OBSERVED");
      assert.doesNotMatch(evidence.routerCheck,/T14_PRIVATE/);
      assert.equal((evidence.routerCheck.match(/CONFIRMED · HTTP 200/g) || []).length,3);
      assert.deepEqual(posts.splice(0).map(p=>p.probe),["JSON","tool","SSE"]);
      await configureStudio("router-check-cancel");
      await startCheck();await press("#peerApproveBtn");
      await until(()=>posts.length===2,"partial tool response");
      await press("#cancelRouterDiagnostic");await wait(diagnostic + ".includes('CANCELLED')");
      await until(()=>cancelledProbeClosed,"browser closing the HTTP request");
      assert.match(await js(diagnostic),/Streaming \/ SSE · NOT TESTED/);
      assert.deepEqual(posts.splice(0).map(p=>p.probe),["JSON","tool"]);
      // A profile change must also retire an already authorized Agent Loop request.
      cancelledProbeClosed = false;
      await js("document.querySelector('#sandboxStream').checked=false");
      await approveStudio("Read the current page");
      await until(()=>posts.length===1,"authorized request on old profile");
      const beforeSave = requestCount;
      await configureStudio("read");await idle();
      await until(()=>cancelledProbeClosed,"old profile connection closing");
      assert.equal(requestCount,beforeSave);
      assert.deepEqual(posts.splice(0).map(p=>p.probe),["tool"]);
    }
    await configureStudio("read");
    await js("document.querySelector('#productSelect').selectedIndex=1");
    await approveStudio("Which product is selected?"); await idle();
    assert.ok((await js(studioLog)).includes(expectedSku));
    assert.deepEqual(posts.map(post => post.role), ["user", "tool"]);
    assert.equal(posts.at(-1).result.product, expectedSku);
    await configureStudio("deny");
    await approveStudio("Set the quantity to four");
    await wait("document.querySelector('#quoteConsent').open");
    await press("#quoteConsent [value=deny]"); await idle();
    assert.equal(await js("document.querySelector('#quantityInput').value"), "1");
    assert.match(await js("document.querySelector('#p3ReceiptsList').textContent"), /confirmed_failure/);
    await configureStudio("studio-guide");
    await js("document.querySelector('#studioPeer').value='public_guide';document.querySelector('#studioPeer').dispatchEvent(new Event('change'))");
    await submitStudio("Read the published guide");
    for (const path of ["agent-manifest.json", "voltedge_public_guide.network.json", null]) {
      const expected = path ? studio + "/__generated__/" + path : mock + "/mock/chat/completions";
      await wait("document.querySelector('#peerConsentModalBackdrop').open && document.querySelector('#peerModalUrl').textContent===" + JSON.stringify(expected));
      await press("#peerApproveBtn");
    }
    await idle();
    assert.match(await js(studioLog), /Published guide reached/);
    assert.equal(posts.at(-1).result.network, "voltedge_public_guide");
    evidence.studioStore = { sku: expectedSku, declinedQuantity: 1, router: "synthetic HTTP fixture" };
    evidence.files = await download("voltedge_hardware_store", "shop");
    async function refuses(toggle, expected) {
      toggle(true); await press("#exportBundleBtn"); await wait("document.querySelector('#exportFeedback').textContent.startsWith('Export blocked')");
      assert.match(await js("document.querySelector('#exportFeedback').textContent"), expected); toggle(false);
    }
    await refuses(value => { missingModule = value; }, /chat-stream/);
    await refuses(value => { badBinding = value; }, /quantityInput/);
    const strict = await js("(async () => {const {buildStandalone}=await import('./runtime/standalone-export.mjs');" +
      "const {files}=await buildStandalone({store:true,threshold:0.15}); return [JSON.parse(files.get('discovered-actions.json'))," +
      "JSON.parse(files.get('voltedge_hardware_store.network.json'))]})()");
    assert.equal(strict[0].actions.find(action => action.name === "exec_recalculate_quote").enabled, false);
    assert.ok(strict[1].tools.every(agent => !agent.tools.includes("exec_recalculate_quote")));
    async function importPage(markup) {
      await js("document.querySelector('#rawHtmlInput').value=" + JSON.stringify(markup) +
        "; document.querySelector('#rawHtmlInput').dispatchEvent(new Event('input',{bubbles:true}))");
    }
    await press('[data-template="clinic"]');
    await wait("document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated · imported_page')");
    assert.equal(await js("document.querySelector('#p1TotalToolsVal').textContent"), "6");
    await js("document.querySelector('#p3DirectToolSelect').value='getPageState'");
    await press("#p3DirectInvokeBtn"); await idle();
    assert.match(await js(studioLog), /"forms":1,"fields":3/);
    assert.doesNotMatch(await js(studioLog), /Diogo Soares/);
    const secondPage = join(temp, "second.html");
    await writeFile(secondPage, '<main><output>T14_PRIVATE_NAME</output><form><label>Name<input value="T14_PRIVATE_FIELD"></label><button>Save</button></form></main>');
    const { root: dom } = await cdp("DOM.getDocument");
    const { nodeId } = await cdp("DOM.querySelector", { nodeId: dom.nodeId, selector: "#importHtmlFile" });
    await cdp("DOM.setFileInputFiles", { nodeId, files: [secondPage] });
    await wait("document.querySelector('#rawHtmlInput').value.includes('T14_PRIVATE_NAME')");
    await wait("document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated · imported_page')");
    assert.equal(await js("document.querySelector('#p1TotalToolsVal').textContent"), "2");
    assert.equal(await js("document.querySelector('#untrustedPreviewFrame').contentDocument"), null);
    await configureStudio("structure");
    await js("document.querySelector('#sandboxStream').checked=false");
    await approveStudio("How many forms are there?"); await idle();
    assert.match(await js(studioLog), /Public forms: 1/);
    assert.deepEqual(posts.at(-2).result, { outputs: 1, forms: 1, fields: 1 });
    assert.equal(posts.at(-1).result, "Public forms: 1");
    const beforeInvoke = posts.length;
    assert.deepEqual(await js("Array.from(document.querySelector('#p3DirectToolSelect').options,o=>o.value)"),["getPageState"]);
    assert.equal(posts.length, beforeInvoke);
    await configureStudio("unsupported");
    await approveStudio("Use the save button"); await idle();
    assert.match(await js(studioLog), /ACTION_UNAVAILABLE/);
    assert.equal(posts.length, beforeInvoke + 2);
    assert.equal(await js("document.querySelector('#p3ReceiptsVal').textContent"), "0");
    await press('[data-p3tab="drills"]'); await press('[data-drill="malformed"]');
    await wait(studioLog + ".includes('FRONT_AGENT_MISMATCH')");
    evidence.studioImport = { observed: posts.findLast(post => post.model === "structure" && post.tool_call_id).result, disabled: "exec_button_2" };
    evidence.importFiles = await download("imported_page", "other");
    posts.length = 0; permittedOrigin = host;
    await importPage('<main onclick="void 0"><script>void 0</script></main>');
    await refuses(() => {}, /Active/);
    await submitStudio("Read the previous form"); await idle();
    assert.equal(posts.length, 0);
    assert.match(await js(studioLog), /Generation blocked/);
    const configure = async (model, stream) => js("document.querySelector('#endpoint').value=" + JSON.stringify(mock + "/mock/chat/completions")
      + "; document.querySelector('#model').value=" + JSON.stringify(model) + "; document.querySelector('#stream').checked=" + stream
      + "; document.querySelector('#apiKey').value='T14_PRIVATE_SYNTHETIC'"
      + "; document.querySelector('#inquiry').value='Which product or page structure is selected?'");
    const read = selector => js("document.querySelector(" + JSON.stringify(selector) + ").textContent");
    async function start(model, stream, consent = "approve") {
      await configure(model, stream); await press("#run"); await wait("document.querySelector('#routerConsent').open");
      await press("#routerConsent [value=" + consent + "]");
    }
    const completed = () => wait("!document.querySelector('#run').disabled");
    const evidenceNow = async () => JSON.parse(await read("#evidence"));
    await nav(host + "/shop/");
    await completed();
    assert.match(await read("#networkStatus"), /voltedge_hardware_store · FrontDesk_Coordinator/);
    assert.equal(await js("typeof AgenticForgeRuntime === 'undefined' && !document.querySelector('#rawHtmlInput')"), true);
    await press("#run"); assert.match(await read("#status"), /endpoint and model/);
    await start("read", true, "deny"); await completed(); assert.equal(await read("#status"), "ROUTER_CONSENT_DENIED"); assert.equal(posts.length, 0);
    await js("document.querySelector('#productSelect').selectedIndex=1; document.querySelector('#promoCodeInput').value='T14_PRIVATE_PROMO'");
    await start("read", true); await completed();
    assert.equal(await read("#answer"), "Selected product: " + expectedSku, await read("#status"));
    assert.deepEqual(posts[1].result, { productSelected: true, quantity: 1, product: expectedSku });
    evidence.read = await evidenceNow(); evidence.readHttp = hits.slice(); evidence.readPosts = posts.slice();
    for (const mode of ["deny", "cancel", "allow", "unknown"]) {
      await js("document.querySelector('#quantityInput').value='1'");
      if (mode === "unknown") await js("document.querySelector('#quantityInput').addEventListener('input',()=>document.querySelector('#cancel').click(), {once:true})");
      await start(mode, false);
      await wait("document.querySelector('#quoteConsent').open");
      assert.equal(await js("document.querySelector('#quantityInput').value"), "1");
      await js("document.querySelector('#quoteConsent [value=approve]').click()");
      assert.equal(await js("document.querySelector('#quoteConsent').open"), true);
      await press(mode === "cancel" ? "#cancelQuoteConsent" : "#quoteConsent [value=" + (mode === "deny" ? "deny" : "approve") + "]");
      await completed();
      const log = await evidenceNow(), receipt = log.receipts.at(-1);
      evidence[mode] = { status: await read("#status"), receipt: receipt?.final_state, consent: receipt?.consent };
      assert.equal(receipt?.action, "set_quantity_input", JSON.stringify(log));
      assert.equal(await js("document.querySelector('#quantityInput').value"), ["allow","unknown"].includes(mode) ? "4" : "1");
      if (mode === "unknown") assert.match(receipt.final_state, /unknown/i);
      else if (mode === "allow") assert.equal(receipt.final_state, "verified_success");
      else assert.equal(receipt.final_state, "confirmed_failure");
      if (mode === "unknown") assert.equal(posts.filter(post => post.model === mode).length, 2);
    }
    await press("#recalcCartBtn");
    await js("document.querySelector('#reviewCheckout').checked=true");
    await start("checkout", false);
    await wait("document.querySelector('#quoteConsent').open");
    assert.equal(await js("document.querySelector('#quoteConsent [value=approve]').disabled"), true);
    await press("#quoteConsent [name=acknowledgeDemo]"); await press("#quoteConsent [value=approve]"); await completed();
    const critical = (await evidenceNow()).receipts.at(-1);
    assert.equal(critical.action, "exec_submit_purchase_checkout"); assert.equal(critical.final_state, "verified_success");
    assert.equal(await js("document.querySelectorAll('#demoCheckoutLog li').length"), 1);
    evidence.checkout = { demo_only: critical.demo_only, final_state: critical.final_state, evidence: critical.evidence };
    invalidNetwork = true; const before = posts.length;
    await nav(host + "/shop/index.html"); await wait("document.querySelector('#networkStatus').textContent.includes('unavailable')");
    assert.equal(await js("document.querySelector('#run').disabled"), true); assert.equal(posts.length, before);
    evidence.invalid = await read("#networkStatus"); invalidNetwork = false;
    await nav(host + "/other/"); await wait("!document.querySelector('#run').disabled");
    assert.equal(await js("document.querySelector('iframe').contentDocument === null"), true);
    await start("structure", false); await completed();
    assert.equal(await read("#answer"), "Public forms: 1", await read("#status"));
    assert.deepEqual(posts.at(-2).result, { outputs: 1, forms: 1, fields: 1 });
    assert.equal(posts.at(-1).result, "Public forms: 1");
    evidence.second = posts.at(-2).result;
    if (process.argv.includes("--publisher-handlers")) evidence.publisherHandlers = await checkPublisherHandlers({
      js,wait,cdp,nav,press,studio,host,root,temp,published,posts,configure,configureStudio,approveStudio,idle,completed,download,read,
      origin:value=>{permittedOrigin=value;},save:process.argv.includes("--save-handler-examples"),importPage,refuses,submitStudio
    });
    if (process.argv.includes("--public-fields") || process.argv.includes("--field-writes")) evidence.publicFields = await checkPublicFields({
      js, wait, cdp, nav, press, studio, host, root, temp, published, posts, configure, configureStudio,
      approveStudio, idle, download, completed, read, origin: value => { permittedOrigin = value; }
    });
    if (publication) evidence.publication = await checkPublication({fixture:publication,studio,host,mock,temp,js,nav,wait,press,download,posts,
      origin:value=>{permittedOrigin=value;},read});
    if (interoperability) evidence.interoperability = await checkExportPeers({ http: interoperability, origins: evidence.origins, published, nav, js, wait, press, until });
    if (firstAccess) {
      permittedOrigin = host;
      await nav(host + "/first-access/"); await completed();
      const state = () => read("#inferenceState");
      assert.equal(await state(), "CONFIGURATION REQUIRED");
      const count = () => hits.filter(hit => hit.endsWith(" /mock/chat/completions")).length;
      const before = count();
      await press("#run"); assert.match(await read("#status"), /CONFIGURATION REQUIRED.*endpoint and model/);
      await press("#checkRouter"); assert.equal(count(), before);
      await configure("structure", false);
      await press("#saveRouter");
      assert.equal(await state(), "CONFIGURED · Capability check: NOT TESTED");
      assert.equal(count(), before);
      await press("#checkRouter"); await wait("document.querySelector('#routerConsent').open");
      assert.match(await read("#routerConsent pre"), /3 potentially billable POSTs/);
      await press("#routerConsent [value=deny]"); await completed();
      assert.equal(count(), before); assert.match(await read("#routerDiagnosticResult"), /CONSENT_DENIED/);
      await press("#checkRouter"); await wait("document.querySelector('#routerConsent').open");
      assert.equal(count(), before);
      const mark = posts.length;
      await press("#routerConsent [value=approve]"); await completed();
      assert.deepEqual(posts.slice(mark).map(p=>p.probe), ["JSON","tool","SSE"]);
      const diagnostics = await read("#routerDiagnosticResult");
      assert.equal((diagnostics.match(/CONFIRMED · HTTP 200/g) || []).length, 3);
      assert.equal(await state(), "CONFIGURED · Capability check: HTTP OBSERVED");
      await press("#run"); await wait("document.querySelector('#routerConsent').open");
      assert.equal(posts.length, mark + 3);
      await press("#routerConsent [value=approve]"); await completed();
      assert.match(await read("#answer"), /Public forms: \d+/);
      const calls = (await evidenceNow()).budget.llm_calls;
      assert.equal(calls, 4);
      const afterRun = count();
      await cdp("Page.reload", { ignoreCache:true }); await wait("document.querySelector('#run')?.disabled === false");
      assert.equal(await state(), "CONFIGURATION REQUIRED");
      assert.deepEqual(await js("['endpoint','model','apiKey'].map(id=>document.getElementById(id).value)"),
        [mock+"/mock/chat/completions", "structure", ""]);
      assert.ok(await js("document.getElementById('requiresKey').checked && !document.getElementById('stream').checked"));
      assert.deepEqual(await js("JSON.parse(localStorage.getItem('agenticforge_byok_profile:/first-access/'))"),
        { provider:"custom", endpoint:mock+"/mock/chat/completions", model:"structure", requiresApiKey:true, stream:false });
      await press("#run"); assert.match(await read("#status"), /requires a BYOK key/);
      await press("#checkRouter"); assert.equal(count(), afterRun);
      assert.ok(!await js("document.querySelector('#routerConsent').open"));
      await press("#requiresKey"); await press("#saveRouter");
      assert.equal(await state(), "CONFIGURED · Capability check: NOT TESTED");
      await press("#checkRouter"); await wait("document.querySelector('#routerConsent').open");
      assert.match(await read("#routerConsent pre"), /Attach BYOK credential: no/);
      await press("#routerConsent [value=deny]"); await completed(); assert.equal(count(), afterRun);
      expectRouterKey = false;
      try {
        await press("#checkRouter"); await wait("document.querySelector('#routerConsent').open");
        const keylessStart = posts.length;
        await press("#routerConsent [value=approve]"); await completed();
        assert.deepEqual(posts.slice(keylessStart).map(p=>p.probe), ["JSON","tool","SSE"]);
        assert.equal(await read("#routerDiagnosticResult"), diagnostics);
      } finally { expectRouterKey = true; }
      evidence.firstAccess = { offlineExport:true, diagnostics, authorizedModelCalls:calls, reloadRequiredFreshKey:true,
        keylessProbePosts:3 };
    }
  });
  if (process.argv.includes("--save-example")) {
    await mkdir(join(root, "exports"), { recursive: true });
    await copyFile(join(downloads, "voltedge_hardware_store.zip"), join(root, "exports/voltedge_hardware_store.zip"));
  }
  if (process.argv.includes("--save-studio-examples")) {
    const directory = join(root, "exports", "tarefa-19");
    await mkdir(directory, { recursive: true });
    for (const name of ["voltedge_hardware_store.zip", "imported_page.zip"]) {
      await copyFile(join(downloads, name), join(directory, name));
    }
  }
  console.log(JSON.stringify(evidence, null, 2));
  console.log("PASS · " + (evidence.polish ? "Chrome final UX regression" : evidence.workflow ? "Chrome Test, Export and Advanced" : evidence.configure ? "Chrome Configure" : evidence.intake ? "Chrome Import and Discover" : evidence.landing ? "Chrome landing and Studio navigation" : "isolated Chrome standalone exports"));
} finally {
  if (child && child.exitCode === null && child.pid) { const closed = once(child, "close"); child.kill(); await closed; }
  if (publication) await publication.close();
  for (const server of servers) { server.closeAllConnections(); await new Promise(done => server.close(done)); }
  if (dirname(temp) !== resolve(tmpdir()) || !temp.startsWith(tempPrefix)) throw Error("Invalid temporary test directory");
  await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}
