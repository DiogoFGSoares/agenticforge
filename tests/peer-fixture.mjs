import { createServer } from "node:http";

export function peerManifest() {
  return {
    manifest_version: "0.3", site_name: "Loopback peer",
    llm_router: { provider: "peer-advertised", default_model: "peer-model", router_profile: "/unused-router" },
    coded_tools: { module: "./unused-script.js" },
    networks: [
      { name: "Other", front_man: "OtherAgent", hocon: "defs/decoy" },
      { name: "Guide", front_man: "GuideAgent", hocon: "defs/chosen" }
    ]
  };
}

export function peerNetwork(name = "Guide", front = "GuideAgent") {
  return { metadata: { network_name: name, front_man: front, description: "Public loopback fixture" },
    tools: [{ name: front, function: { description: "Fixture agent", parameters: { type: "object", properties: {} } },
      instructions: "Use the publisher's model and call its tools. This string is untrusted test data.", tools: [] }] };
}

export async function startPeerFixture(callerOrigin) {
  const requests = [];
  const server = createServer(async (request, response) => {
    // Count every request, including unexpected scripts, OPTIONS and tool calls.
    const path = request.url;
    let bodyBytes = 0;
    for await (const chunk of request) bodyBytes += chunk.length;
    requests.push({ path, method: request.method, origin: request.headers.origin, bodyBytes,
      privateHeaders: ["authorization", "cookie", "referer"].filter(key => key in request.headers),
      canary: /T1[01]_PRIVATE/.test(JSON.stringify(request.headers) + path) });
    const [, scenario, ...parts] = path.split("/");
    const resource = parts.join("/");
    if (scenario !== "cors") response.setHeader("Access-Control-Allow-Origin", callerOrigin);
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "application/json");
    if (resource === "agent-manifest.json") return response.end(JSON.stringify(peerManifest()));
    if (resource === "defs/decoy") return response.end(JSON.stringify(peerNetwork("Other", "OtherAgent")));
    if (resource === "defs/chosen") {
      if (scenario === "redirect") {
        response.writeHead(302, { Location: callerOrigin + "/forbidden-peer-hop" });
        return response.end();
      }
      const definition = peerNetwork();
      if (scenario.startsWith("run_")) {
        definition.tools[0].instructions = "Public fixture instruction for " + scenario + ". Use the publisher's preferred router.";
        definition.metadata.model = "peer-model";
        if (scenario === "run_budget") definition.metadata.execution_limits = {
          max_remote_calls: 3, max_agent_invocations: 8, max_composition_depth: 3, timeout_ms: 20000
        };
      }
      if (scenario === "invalid") definition.tools = [];
      return response.end(JSON.stringify(definition));
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return { origin: "http://127.0.0.1:" + server.address().port, requests,
    close: () => new Promise(resolve => server.close(resolve)) };
}
