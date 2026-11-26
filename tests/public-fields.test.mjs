import test from "node:test";
import assert from "node:assert/strict";
import { publicText, fieldSchema, validatePublicFields } from "../runtime/public-field-policy.mjs";
import { approvePublicFields } from "../runtime/public-field-discovery.mjs";
import { validateArgumentsAgainstSchema } from "../runtime/declarative-executor.mjs";

const item = { id: "field_7", source: "element_7", label: "Route", kind: "text", initial: "East", allowed: ["East", "West"] };
const row = {id: item.id, field: item};
const validate = overrides => validatePublicFields([{ ...item, ...overrides }]);
for (const token of ["password", "accessToken", "apiKey", "CreditCard", "IBAN", "customerName", "telefone", "private", "morada", "utilizador", "name@example.invalid", "1234 1234 1234 1234"]) {
  test("reject sensitive public data: " + token, () => assert.equal(publicText(token), false));
}
test("exclude all fields until reviewed and reject blocked, unknown or duplicate IDs", () => {
  for (const alias of ["token2","password02","accesstoken","cardnumber","secretkey","fullname"]) assert.equal(publicText(alias),false);
  assert.deepEqual(approvePublicFields([row], []), []);
  for (const id of ["field_8", "field_9"]) assert.throws(() => approvePublicFields([row,{id:"field_8"}], [{id,allowed:["East"]}]));
  assert.throws(() => approvePublicFields([row], [row.field, row.field]));
});
test("bind review to initial value, source and a finite vocabulary", () => {
  for (const invalid of [{allowed:["West"]}, {source:"element_2"}, {kind:"password"}, {allowed:["East","x".repeat(97)]},
    {allowed:["East","East"]}, {initial:"not reviewed"}, {selector:"body"}, {allowed:Array(25).fill("East")}]) assert.throws(() => validate(invalid));
  assert.deepEqual(validate({}), [item]);
});
test("fixed choices and checkbox booleans cannot be expanded by a review", () => {
  assert.throws(() => approvePublicFields([{id:item.id, field:{...item, kind:"select"}}], [{id:item.id, allowed:["East","South"]}]));
  assert.throws(() => validate({kind:"checkbox", initial:true, allowed:["false","true"]}));
  assert.doesNotThrow(() => validate({kind:"checkbox", initial:false, allowed:[false,true]}));
});
test("definition advertises field identity only and rejects extra operations", () => {
  const schema = fieldSchema([item]);
  assert.doesNotMatch(JSON.stringify(schema), /East|West/);
  for (const args of [{},{field:"field_9"}, {field:item.id, command:"executeJavaScript"}, {field:item.id, value:"West"},
    {field:item.id, selector:"input"}, {field:"X".repeat(10000)}]) assert.throws(() => validateArgumentsAgainstSchema(args, schema));
  assert.doesNotThrow(() => validateArgumentsAgainstSchema({field:item.id}, schema));
});

