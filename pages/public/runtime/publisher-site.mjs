// Publisher extension point. Deploy this trusted module with the Studio before importing HTML.
// The exporter includes the same module in the static site. Implementations receive only
// authorized primitive values (in binding order) and the executor's validated arguments.
import { VoltEdgeActionError } from "./voltedge-actions.mjs";

function calculate(values, args) {
  if (!values.every(v => typeof v === "string" && /^-?\d{1,5}(?:\.\d{1,2})?$/.test(v)))
    throw new VoltEdgeActionError("INVALID_PUBLIC_OPERANDS");
  const [a,b] = values.map(v => Math.round(Number(v) * 100));
  return String((args.operation === "sum" ? a + b : a - b) / 100);
}

export function registerPublisherHandlers(register) {
  const operation = { type:"object", properties:{ operation:{type:"string",enum:["sum","difference"]} }, required:["operation"] };
  register({ name:"copyPublicOutput", title:"Copy a public value to an output", effect:"reversible_write", reads:1,
    schema:{type:"object",properties:{}}, run:([value]) => String(value) });
  register({ name:"calculatePublicOutput", title:"Calculate and update an output", effect:"reversible_write", reads:2, schema:operation, run:calculate });
  register({ name:"calculatePublicResult", title:"Calculate a public result", effect:"read_only", reads:2, schema:operation, run:calculate });
}
