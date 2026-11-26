import assert from "node:assert/strict";
import test from "node:test";
import { configurationIssue, defaultProfile, inferenceStatus, publicProfile, restoreProfile } from "../runtime/studio-llm-profile.mjs";

const profile = { ...defaultProfile, provider:"custom", endpoint:"https://router.example/v1/chat/completions", model:"test-model", stream:false };
test("configuration readiness is local and only a diagnostic supplies HTTP evidence", () => {
  const observed = { endpoint:"HTTP OBSERVED" };
  for (const config of [defaultProfile, {...profile,model:" "}, {...profile,requiresApiKey:true},
    {...profile,endpoint:"https://person:secret@router.example/v1"}, {...profile,apiKey:"test-model"}]) {
    assert.ok(configurationIssue(config));
    assert.equal(inferenceStatus(config,observed),"CONFIGURATION REQUIRED");
  }
  for (const config of [profile,{...profile,requiresApiKey:true,apiKey:"synthetic"}]) {
    assert.equal(configurationIssue(config),"");
    assert.equal(inferenceStatus(config),"CONFIGURED · Capability check: NOT TESTED");
    assert.equal(inferenceStatus(config,observed),"CONFIGURED · Capability check: HTTP OBSERVED");
  }
});
test("saving and restoring only round trips public options", () => {
  const saved = publicProfile({...profile,apiKey:"test-only-credential",grant:{},project:"other"});
  assert.deepEqual(saved,{...profile,requiresApiKey:true});
  assert.deepEqual(restoreProfile(JSON.stringify(saved)),saved);
});
test("legacy hasKey restores the need for a fresh key, never the credential", () => {
  const raw = JSON.stringify({provider:"custom",endpoint:profile.endpoint,model:profile.model,hasKey:true,apiKey:"discard",grant:"discard"});
  assert.deepEqual(restoreProfile(raw),{...profile,stream:true,requiresApiKey:true});
});
test("keyless and required-key routers retain distinct settings", () => {
  assert.equal(publicProfile(profile).requiresApiKey,false);
  assert.equal(publicProfile({...profile,provider:"openrouter"}).requiresApiKey,true);
  assert.equal(publicProfile({...profile,requiresApiKey:true}).requiresApiKey,true);
});
test("query URLs stay in memory and unsafe URLs cannot enter a saved profile", () => {
  const queried={...profile,endpoint:profile.endpoint+"?route=temporary"};
  assert.equal(publicProfile(queried).endpoint,"");
  assert.equal(restoreProfile(JSON.stringify(queried)).endpoint,"");
  for (const endpoint of ["http://remote.example/v1","https://person:pass@router.example/v1",profile.endpoint+"?api_key=test"])
    assert.throws(()=>publicProfile({...profile,endpoint}));
  for (const data of [{endpoint:profile.endpoint+"/secret-test"},{model:"model-secret-test"}])
    assert.throws(()=>publicProfile({...profile,...data,apiKey:"secret-test"}));
});
test("missing, malformed or unrecognized profiles safely use the initial settings", () => {
  for (const raw of [null,"null","{","42",JSON.stringify({...profile,stream:[]}),JSON.stringify({...profile,provider:"bogus"})])
    assert.deepEqual(restoreProfile(raw),defaultProfile);
});
