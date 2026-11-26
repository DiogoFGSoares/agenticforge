import { createLlmAdapter } from "./llm-adapter.mjs";
import { runAgentLoop } from "./agent-loop.mjs";
import { CHECKOUT } from "./voltedge-actions.mjs";

// This address identifies the grant. The injected transport handles every request in memory.
const endpoint = "https://agenticforge-mock.invalid/v1/chat/completions";

const quoteInquiry = "Set quantity to 2 and apply promo code OPENWEB26, then recalculate the quote.";
const checkoutInquiry = "Review the currently recalculated quote for one local demo checkout.";

function quoteReply(messages, isFront, checkout, critical) {
  const last = messages.at(-1);
  const call = (id, name, args) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const ask = (...tool_calls) => ({ role: "assistant", content: null, tool_calls });
  const answer = content => ({ role: "assistant", content });
  if (critical) {
    if (last.role !== "tool") return ask(call("checkout", CHECKOUT, {}));
    const { evidence } = JSON.parse(last.content);
    return answer(`Local demo checkout recorded: ${evidence.local_record_id}, ${evidence.currency} ${evidence.total}. No payment or order.`);
  }
  if (isFront) {
    if (checkout && last.role !== "tool") return ask(call("review", "Critical_Action_Specialist", { inquiry: checkoutInquiry }));
    if (last.role !== "tool") return ask(call("inspect", "getPageState", {}));
    if (last.tool_call_id === "inspect") return ask(call("specialist", "State_Form_Specialist", { inquiry: quoteInquiry }));
    return answer(JSON.parse(last.content));
  }
  if (last.role !== "tool") {
    return ask(call("quantity", "set_quantity_input", { value: "2" }), call("promo", "set_promo_code_input", { value: "OPENWEB26" }),
      call("calculate", "exec_recalculate_quote", {}));
  }

  const { evidence } = JSON.parse(last.content);
  return answer(`Verified quote: ${evidence.quantity} units, promo ${evidence.promoApplied ? "applied" : "absent"}, ${evidence.currency} ${evidence.total}.`);
}

export function prepareMockLoop({ validatedNetwork, toolRegistry, scenario, confirmAction }) {
  if (!["direct", "delegation", "quote", "checkout"].includes(scenario)) throw new Error("Unknown mock scenario.");
  const quote = scenario === "quote";
  const checkout = scenario === "checkout";
  const checkoutRequestId = checkout ? crypto.randomUUID() : undefined;
  const inquiry = checkout ? checkoutInquiry : quote ? quoteInquiry : undefined;
  const maxRequests = { direct: 2, delegation: 4, quote: 5, checkout: 4 }[scenario];
  const adapter = createLlmAdapter({
    fetchImpl: async (_url, { body }) => {
      const { messages, tools = [] } = JSON.parse(body);
      const isFront = tools.some(tool => tool.function.name === "State_Form_Specialist");
      const delegate = isFront && scenario === "delegation";
      const last = messages.at(-1);
      let message = { role: "assistant", content: null };
      if (quote || checkout) {
        message = quoteReply(messages, isFront, checkout, checkout && tools.some(t => t.function.name === CHECKOUT));
      } else if (last.role === "tool") {
        const result = JSON.parse(last.content);
        message.content = delegate ? `Specialist reported: ${result}` : `Observed quantity: ${result.quantity ?? "unknown"}.`;
      } else {
        message.tool_calls = [{
          id: delegate ? "call_delegate" : "call_state", type: "function",
          function: {
            name: delegate ? "State_Form_Specialist" : "getPageState",
            arguments: delegate ? JSON.stringify({ inquiry: "Read the authorized form state." }) : "{}"
          }
        }];
      }
      return new Response(JSON.stringify({ choices: [{
        message, finish_reason: message.tool_calls ? "tool_calls" : "stop"
      }] }));
    }
  });
  return Object.freeze({
    endpoint, maxRequests, inquiry, checkoutRequestId,
    authorizeDestination: adapter.authorizeDestination,
    run(authorization, signal) {
      return runAgentLoop({
        validatedNetwork, toolRegistry, adapter, authorization, signal, maxIterations: maxRequests,
        inquiry, checkoutRequestId, quoteScenario: quote, confirmAction: inquiry ? confirmAction : undefined,
        config: { endpoint, provider: "in-memory", model: "voltedge-diagnostic" }
      });
    }
  });
}
