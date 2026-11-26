import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { createServer } from "node:https";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { startMcpFixture, tools as advertisedTools } from "./mcp-fixture.mjs";

export async function integrationFixture(temp, studio, host) {
  const keyPath = join(temp,"fixture.key"), certPath = join(temp,"fixture.crt");
  const binary = process.platform === "win32" ? join(process.env.ProgramFiles,"Git","usr","bin","openssl.exe") : "openssl";
  execFileSync(binary,["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=publication.test",
    "-addext","subjectAltName=DNS:publication.test","-keyout",keyPath,"-out",certPath],{stdio:"ignore",windowsHide:true});
  const tls = { key:await readFile(keyPath), cert:await readFile(certPath) };
  const spki = createHash("sha256").update(new X509Certificate(tls.cert).publicKey.export({type:"spki",format:"der"})).digest("base64");
  const mcp = await startMcpFixture([studio,host],0,tls);
  const peerName = "voltedge_public_guide", definition = peerName + ".network.json";
  const graph = await readFile(new URL("../standalone/"+definition,import.meta.url),"utf8");
  const reads = [];
  const server = createServer(tls,(req,res) => {
    const allowed = [studio,host].includes(req.headers.origin);
    reads.push({path:req.url,origin:req.headers.origin,method:req.method,private:!!(req.headers.cookie || req.headers.authorization || req.headers.referer)});
    if (!allowed || req.method !== "GET") return res.writeHead(403).end();
    res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
    res.setHeader("Content-Type","application/json");
    if (req.url === "/agent-manifest.json") return res.end(JSON.stringify({manifest_version:"0.2",site_name:"Public guide",
      networks:[{name:peerName,front_man:"VoltEdge_Public_Guide",hocon:"./"+definition}]}));
    if (req.url === "/"+definition) return res.end(graph);
    res.writeHead(404).end();
  });
  server.listen(0,"127.0.0.1"); await once(server,"listening");
  return { reads,mcp,peerName,peerOrigin:"https://publication.test:"+server.address().port,spki,
    async close() { await mcp.close(); const stopped=once(server,"close"); server.close(); server.closeAllConnections(); await stopped; } };
}

export async function checkPublication({fixture,studio,host,mock,temp,js,nav,wait,press,download,posts,origin,read}) {
  const {mcp,reads,peerOrigin,peerName} = fixture;
  const endpoint = mcp.origin+"/mcp", peerUrl = peerOrigin+"/"+peerName;
  const valid = "document.querySelector('#p1ScanStatusBadge').textContent.includes('Validated · imported_page')";
  const ready = "document.querySelector('#run') && !document.querySelector('#run').disabled";
  async function set(id,value,change=false) {
    await js("document.getElementById("+JSON.stringify(id)+").value="+JSON.stringify(value));
    if (change) await js("document.getElementById("+JSON.stringify(id)+").dispatchEvent(new Event('change'))");
  }
  async function review(id,match,button) {
    const dialog = "document.querySelector('#"+id+"')";
    await wait(dialog+".open && "+dialog+".textContent.includes("+JSON.stringify(match)+")");
    await press("#"+id+" "+button);
  }
  await nav(host+"/other/"); await wait(ready);
  assert.match(await read("#integrationsStatus"),/External peers · NOT CONFIGURED.*MCP · NOT CONFIGURED/);
  assert.equal(await js("document.querySelector('#peerBinding').options.length"),1);
  assert.equal(reads.length,0); assert.equal(mcp.traffic.length,0);
  await nav(studio+"/"); await wait("document.querySelector('#p1ScanStatusBadge')?.textContent.includes('Validated')");
  await press('[data-template="clinic"]'); await wait(valid);
  await js("document.querySelector('#publicationIntegrations').open=true");
  // A syntactically valid but unpublished network cannot be exported.
  await set("exportPeerUrls",peerOrigin+"/Missing",true); await wait(valid);
  await press("#exportBundleBtn");
  await review("peerConsentModalBackdrop","agent-manifest.json","#peerApproveBtn");
  await wait("document.querySelector('#exportFeedback').textContent.includes('PEER_NETWORK_NOT_FOUND')");
  assert.equal(await js("document.querySelector('#bundleModalBackdrop').classList.contains('open')"),false);
  await set("exportPeerUrls","partner "+peerUrl,true); await wait(valid);
  await set("exportMcpUrls",endpoint,true); await wait(valid);
  const dir=join(temp,"integration-download"); await mkdir(dir);
  await download("imported_page","configured",dir, async () => {
    for (const term of ["agent-manifest.json",peerName+".network.json","server/discover","tools/list"])
      await review("peerConsentModalBackdrop",term,"#peerApproveBtn");
  });
  assert.deepEqual(mcp.traffic.filter(h=>h.http!=="OPTIONS").map(h=>h.operation),["server/discover","tools/list"]);
  await nav(host+"/configured/"); await wait(ready); origin(host);
  assert.deepEqual(await js("Array.from(document.querySelector('#peerBinding').options,o=>o.value)"),["","partner","mcp:"+endpoint]);
  await set("endpoint",mock+"/mock/chat/completions"); await set("apiKey","T14_PRIVATE_SYNTHETIC");
  await js("document.querySelector('#stream').checked=false");
  await set("peerBinding","partner",true); await set("model","studio-guide"); await set("inquiry","Explain the guide");
  const initial=reads.length, initialPosts=posts.length;
  await press("#run"); await review("routerConsent","agent-manifest.json","[value=deny]"); await wait(ready);
  assert.match(await read("#status"),/PEER_CONSENT_DENIED/); assert.equal(reads.length,initial); assert.equal(posts.length,initialPosts);
  await press("#run");
  for (const term of ["agent-manifest.json",peerName+".network.json",mock]) await review("routerConsent",term,"[value=approve]");
  await wait(ready); assert.equal(await read("#answer"),"Published guide reached");
  assert.deepEqual(reads.slice(initial).map(r=>r.path),["/agent-manifest.json","/"+peerName+".network.json"]);
  assert.ok(reads.every(r=>r.method==="GET" && !r.private));
  assert.ok(reads.slice(initial).every(r=>r.origin===host)); assert.equal(posts.length-initialPosts,3);
  await set("peerBinding","mcp:"+endpoint,true); await set("model","publication-mcp");
  await set("inquiry","Private text must stay in the browser");
  const mark=mcp.traffic.length, modelMark=posts.length;
  await press("#run"); await review("routerConsent","server/discover","[value=deny]"); await wait(ready);
  assert.match(await read("#status"),/MCP_CONSENT_DENIED/); assert.equal(mcp.traffic.length,mark); assert.equal(posts.length,modelMark);
  await press("#run");
  for (const term of ["server/discover","tools/list",mock,"tools/call"]) await review("routerConsent",term,"[value=approve]");
  await wait(ready); assert.equal(await read("#answer"),"VoltEdge Demo",await read("#status"));
  const evidence=JSON.parse(await read("#evidence"));
  assert.equal(evidence.mcpResult.structuredContent.store,"VoltEdge Demo"); assert.equal(evidence.budget.mcp_requests,3);
  assert.deepEqual(mcp.traffic.slice(mark).filter(h=>h.http!=="OPTIONS").map(h=>h.operation),["server/discover","tools/list","tools/call"]);
  assert.ok(mcp.traffic.slice(mark).every(h=>h.origin===host && !h.privateHeader)); assert.deepEqual(mcp.violations,[]);
  assert.equal(posts.length-modelMark,2);
  const preflights=mcp.traffic.slice(mark).filter(h=>h.http==="OPTIONS").length;
  const callCount=()=>mcp.traffic.filter(h=>h.operation==="tools/call").length;
  const calls=callCount();
  await press("#run");
  for (const term of ["server/discover","tools/list",mock]) await review("routerConsent",term,"[value=approve]");
  await review("routerConsent","tools/call","[value=deny]"); await wait(ready);
  assert.match(await read("#status"),/MCP_CONSENT_DENIED/); assert.equal(callCount(),calls);
  const savedSchema = advertisedTools[0].inputSchema;
  try {
    advertisedTools[0].inputSchema={type:"object",properties:{region:{type:"string"}}};
    const before=posts.length;
    await press("#run");
    for (const term of ["server/discover","tools/list"]) await review("routerConsent",term,"[value=approve]");
    await wait(ready);
    assert.match(await read("#status"),/UNAVAILABLE.*MCP_INVALID_SCHEMA/);
    assert.equal(posts.length,before);assert.equal(callCount(),calls);
  } finally { advertisedTools[0].inputSchema=savedSchema; }
  // The other exposed protocol has a session handshake and an independently reviewed DELETE.
  const legacy=mcp.origin+"/mcp/legacy";
  await nav(studio+"/"); await wait("document.querySelector('#p1ScanStatusBadge')?.textContent.includes('Validated')");
  await press('[data-template="clinic"]'); await wait(valid);
  await js("document.querySelector('#publicationIntegrations').open=true");
  await set("exportMcpVersion","2025-11-25",true); await wait(valid);
  await set("exportMcpUrls",legacy,true); await wait(valid);
  const legacyDir=join(temp,"legacy-download"); await mkdir(legacyDir);
  await download("imported_page","configured-legacy",legacyDir, async () => {
    for (const term of ["Operation: initialize","notifications/initialized","tools/list","DELETE"])
      await review("peerConsentModalBackdrop",term,"#peerApproveBtn");
  });
  await nav(host+"/configured-legacy/"); await wait(ready);
  await set("endpoint",mock+"/mock/chat/completions"); await set("apiKey","T14_PRIVATE_SYNTHETIC");
  await set("model","publication-mcp"); await set("peerBinding","mcp:"+legacy,true);
  await js("document.querySelector('#stream').checked=false");
  const legacyMark=mcp.traffic.length;
  await press("#run");
  for (const term of ["Operation: initialize","notifications/initialized","tools/list",mock,"tools/call","DELETE"])
    await review("routerConsent",term,"[value=approve]");
  await wait(ready); assert.equal(await read("#answer"),"VoltEdge Demo",await read("#status"));
  const legacyWire=mcp.traffic.slice(legacyMark).filter(h=>h.http!=="OPTIONS");
  assert.deepEqual(legacyWire.map(h=>h.operation),["initialize","notifications/initialized","tools/list","tools/call","DELETE"]);
  assert.ok(legacyWire.every(h=>h.origin===host && !h.privateHeader));assert.deepEqual(mcp.violations,[]);
  assert.equal(JSON.parse(await read("#evidence")).budget.remote_calls,7);
  return {legacyOperations:legacyWire.map(h=>h.operation),peerGets:reads.length-initial,peerModelPosts:3,mcpPosts:3,mcpModelPosts:2,mcpPreflights:preflights,deniedToolCalls:0,changedSchema:"MCP_INVALID_SCHEMA",
    deniedContacts:0, absent:"NOT CONFIGURED",wrongNetwork:"PEER_NETWORK_NOT_FOUND"};
}
