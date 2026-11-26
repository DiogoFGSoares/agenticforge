import test from "node:test";
import assert from "node:assert/strict";
import { loadAndValidateLocalNetwork } from "../runtime/declarative-loader.mjs";
import { publicEndpoint, publicationIntegrations, remoteSelection } from "../runtime/publication-integrations.mjs";
import { CURRENT } from "../runtime/mcp-transport.mjs";

const peer = "https://partner.example/sites/Guide", mcp = "https://tools.example/mcp";
const router = "https://router.example/chat/completions";
async function fixture(change = () => {}) {
  const entry = { name:"example",front_man:"Front",hocon:"./example.network.json",links:"./links.json",
    mcp_endpoints:[{url:mcp, protocolVersion:CURRENT, agents:{Front:{getStoreInformation:"read_only"}}}] };
  const policy = {allow_cross_origin_peers:true,allowed_peers:["https://partner.example"],require_user_consent:true,sly_data_default:"deny"};
  const front = { name:"Front",function:{description:"Front",parameters:{type:"object",properties:{}}},
    instructions:"Use public information.",tools:["partner",{url:mcp,tools:["getStoreInformation"]}] };
  const links = {partner:peer};
  change({entry,policy,front,links});
  const files={
    "agent-manifest.json":{manifest_version:"0.2",site_name:"Example",peer_policy:policy,networks:[entry]},
    "links.json":{version:1,networks:{example:links}},
    "example.network.json":{metadata:{description:"Public test site",network_name:"example",front_man:"Front",sly_data_policy:{default:"deny"}},tools:[front]}
  };
  return loadAndValidateLocalNetwork({baseUrl:"https://site.example/",networkName:"example",
    fetchImpl:async url=>Response.json(files[new URL(url).pathname.slice(1)])});
}

test("the external alias pins the exact remote name and origin for every artifact review",async()=>{
  const caller=await fixture(); let reviews=0;
  const {peerRequest}=remoteSelection(caller,"partner",{routerEndpoint:router,confirmContact:()=>{reviews++;return true;}});
  assert.equal(peerRequest.networkName,"Guide");
  assert.equal(peerRequest.confirmContact({origin:"https://other.example"}),false);
  assert.equal(peerRequest.confirmContact({origin:"https://partner.example"}),true);
  assert.equal(reviews,1);
  const {mcpRequest}=remoteSelection(caller,"mcp:"+mcp,{routerEndpoint:router,confirmContact:()=>false});
  assert.equal(mcpRequest.requireReadOnlyHint,true);
  assert.deepEqual(remoteSelection(caller,"",{routerEndpoint:router}),{});
  for (const endpoint of [mcp,peer]) assert.throws(()=>remoteSelection(caller,"",{routerEndpoint:endpoint}),/separate origins/);
  assert.throws(()=>remoteSelection(caller,"unlisted",{routerEndpoint:router}),/Undeclared/);
});

for (const [label, change] of [
  ["network-only MCP",({entry})=>delete entry.mcp_endpoints],
  ["manifest-only MCP",({front})=>front.tools.pop()],
  ["duplicate endpoint",({entry})=>entry.mcp_endpoints.push(entry.mcp_endpoints[0])],
  ["unknown capability",({front})=>front.tools[1].tools=["other"]],
  ["unapproved agent",({entry})=>entry.mcp_endpoints[0].agents={Other:{getStoreInformation:"read_only"}}],
  ["write permission",({entry})=>entry.mcp_endpoints[0].agents.Front.getStoreInformation="write"],
  ["extra manifest permission",({entry})=>entry.mcp_endpoints[0].agents.Front.secret="read_only"],
  ["unsupported protocol",({entry})=>entry.mcp_endpoints[0].protocolVersion="unknown"],
  ["orphan peer",({front})=>front.tools.shift()],
  ["missing exact name",({links})=>links.partner="https://partner.example/sites/"],
  ["overbroad origin list",({policy})=>policy.allowed_peers.push("https://other.example")],
  ["disabled review",({policy})=>policy.require_user_consent=false]
]) test("publication rejects "+label,async()=>{
  await assert.rejects(async()=>publicationIntegrations(await fixture(change)), /UNAVAILABLE|UNRESOLVED_REFERENCE|require_user_consent/);
});

test("publisher inputs accept only portable canonical HTTPS endpoints",()=>{
  assert.equal(publicEndpoint(mcp).href,mcp);
  for (const value of ["http://tools.example/mcp","https://a:b@tools.example/mcp","https://tools.example/mcp?key=x",
    "https://tools.example/mcp#fragment","https://localhost/mcp","https://127.0.0.1/mcp","./mcp"])
    assert.throws(()=>publicEndpoint(value));
});
