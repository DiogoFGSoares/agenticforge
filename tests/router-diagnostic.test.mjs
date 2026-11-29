import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseRouter } from "../runtime/router-diagnostic.mjs";
import { frame, end, streamResponse } from "./stream-fixture.mjs";

const config = {endpoint:"https://router.example/v1/chat/completions",provider:"custom",model:"fixture"};
const json = (message, finish_reason = "stop") => Response.json({choices:[{message:{role:"assistant",...message},finish_reason}]});
const text = () => json({content:"ready"});
const tool = (args = {sample:"ready"}, name = "checkConnection") => json({content:null,
  tool_calls:[{id:"probe_1",type:"function",function:{name,arguments:JSON.stringify(args)}}]},"tool_calls");
const sse = () => streamResponse(frame({content:"ready"}) + frame({},"stop") + end);

async function probe(replies, settings = {}) {
  const calls = [];
  const result = await diagnoseRouter({config,signal:new AbortController().signal,approve:async () => true,
    fetchImpl:async (url,options) => {
      const reply = replies[calls.length];
      calls.push({url,body:JSON.parse(options.body),headers:options.headers});
      assert.ok(reply,"Unexpected POST");
      return reply(options);
    }, ...settings});
  return {result,calls};
}
test("consent covers one exact endpoint, fixed public probes and a bounded request count", async () => {
  const profile = {...config,apiKey:"synthetic-test-credential"};
  const {calls,result} = await probe([text,()=>tool(),sse],{config:profile,approve(review){
    assert.deepEqual(review,{endpoint:config.endpoint,model:config.model,attachKey:true,maxRequests:3,mode:"full"});return true;
  }});
  assert.deepEqual(result,{endpoint:"HTTP OBSERVED",model:"CONFIRMED",tools:"CONFIRMED",stream:"CONFIRMED",
    http:{model:200,tools:200,stream:200},reason:""});
  assert.equal(calls.length,3);
  for(const {url,headers,body} of calls){
    assert.equal(url,config.endpoint);assert.equal(headers.Authorization,"Bearer "+profile.apiKey);
    assert.equal(body.max_tokens,64);assert.equal(body.model,config.model);
    assert.equal(body.messages.length,1);assert.ok(!JSON.stringify(body).includes(profile.apiKey));
  }
  assert.equal(calls[0].body.tools,undefined);assert.equal(calls[1].body.tools[0].function.name,"checkConnection");
  assert.equal(calls[2].body.stream,true);assert.ok(!JSON.stringify(result).includes(profile.apiKey));
});
for (const [label,settings,reason] of [
  ["denial",{approve:()=>false},"CONSENT_DENIED"],
  ["abort before consent",{signal:AbortSignal.abort()},"CANCELLED"],
  ["empty endpoint",{config:{...config,endpoint:""}},"INCOMPLETE_CONFIGURATION"],
  ["required key missing",{config:{...config,requiresApiKey:true}},"MISSING_CREDENTIAL"]
]) test(label + " leaves every probe untested and sends zero requests", async()=>{
  const {result,calls} = await probe([],settings);assert.equal(calls.length,0);assert.equal(result.reason,reason);
  for(const key of ["endpoint","model","tools","stream"]) assert.equal(result[key],"NOT TESTED");
});
for(const [label,reply,code,status] of [
  ["CORS or network failure",()=>{throw new TypeError("Failed to fetch");},"NETWORK_OR_CORS_ERROR",undefined],
  ["unauthorized",()=>new Response(null,{status:401}),"HTTP_UNAUTHORIZED",401],
  ["rate limit",()=>new Response(null,{status:429}),"RATE_LIMITED",429],
  ["HTML at the wrong path",()=>new Response("<html></html>"),"INVALID_JSON_RESPONSE",200]
]) test(label + " is distinct from model or tool support and makes no retry",async()=>{
  const {result,calls}=await probe([reply]);assert.equal(calls.length,1);assert.equal(result.reason,code);
  assert.equal(result.http.model,status);assert.equal(result.endpoint,status?"HTTP OBSERVED":"NO READABLE HTTP RESPONSE");
  assert.equal(result.tools,"NOT TESTED");assert.equal(result.stream,"NOT TESTED");
});
for(const [label,reply,status] of [
  ["plain text",text,"NOT DEMONSTRATED"],["wrong tool",()=>tool({sample:"ready"},"other"),"NOT DEMONSTRATED"],
  ["wrong arguments",()=>tool({sample:"other"}),"NOT DEMONSTRATED"],
  ["tool parameter rejected",()=>new Response(null,{status:400}),"INCONCLUSIVE (HTTP_ERROR)"]
]) test(label + " cannot confirm tool calling and leaves SSE independently testable",async()=>{
  const {result}=await probe([text,reply,sse]);
  assert.equal(result.model,"CONFIRMED");assert.equal(result.tools,status);assert.equal(result.stream,"CONFIRMED");
});
test("HTTP 200 with JSON cannot confirm SSE",async()=>{
  const {result}=await probe([text,()=>tool(),text]);
  assert.equal(result.stream,"INCONCLUSIVE (STREAM_UNSUPPORTED)");assert.equal(result.http.stream,200);
});

for (const [label, replies, reason, statuses] of [
  ["first probe is unreachable", [() => { throw new TypeError("Failed to fetch"); }], "NETWORK_OR_CORS_ERROR", {}],
  ["first probe is rate limited", [() => new Response(null,{status:429})], "RATE_LIMITED", {model:429}],
  ["tool schema rejected", [text, () => new Response(null,{status:400})], "HTTP_ERROR", {model:200,tools:400}],
  ["tool payload rejected", [text, () => new Response(null,{status:422})], "HTTP_ERROR", {model:200,tools:422}],
  ["tool response malformed", [text, () => new Response("{")], "INVALID_JSON_RESPONSE", {model:200,tools:200}],
  ["HTTP 200 without required tool", [text,text], "TOOLS_NOT_DEMONSTRATED", {model:200,tools:200}],
  ["SSE receives ordinary JSON", [text,tool,text], "STREAM_UNSUPPORTED", {model:200,tools:200,stream:200}],
  ["all three capabilities", [text,tool,sse], "", {model:200,tools:200,stream:200}]
]) test("fail-fast: " + label, async () => {
  const {calls,result} = await probe(replies.map(reply => () => reply()), {
    mode:"fail-fast", approve(review) { assert.equal(review.mode,"fail-fast"); return true; }
  });
  assert.equal(calls.length,replies.length);
  assert.deepEqual(calls.map(({body}) => body.stream ? "stream" : body.tools ? "tools" : "model"),
    ["model","tools","stream"].slice(0,replies.length));
  assert.equal(result.reason,reason);
  assert.deepEqual(result.http,statuses);
  for (const key of ["model","tools","stream"].slice(replies.length)) assert.equal(result[key],"NOT TESTED");
  if (!reason) assert.deepEqual([result.model,result.tools,result.stream],Array(3).fill("CONFIRMED"));
});
test("cancelling an in-flight probe releases the transport and prevents other POSTs",async()=>{
  const controller=new AbortController();
  let cancelled=false;
  const {result,calls}=await probe([options=>new Promise((resolve,reject)=>{
    options.signal.addEventListener("abort",()=>{cancelled=true;reject(new Error("closed"));});
    controller.abort();
  })],{signal:controller.signal});
  assert.ok(cancelled);assert.equal(calls.length,1);assert.equal(result.reason,"CANCELLED");
  assert.equal(result.tools,"NOT TESTED");assert.equal(result.stream,"NOT TESTED");
});
