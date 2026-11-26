# 🔨 AgenticForge — Meta-IDE & Scaffolder for the Open Agentic Web (MVP Profile 0.2)

AgenticForge is a browser-based studio for inspecting HTML, reviewing actionability and mutation risk, and exporting standalone agent websites for the Open Agentic Web Challenge. It targets MVP Profile 0.2. Conformance depends on the published site's capabilities and deployment.

## Generate and test a site

1. Choose VoltEdge, import an HTML file, or paste markup in **Raw Target HTML Source**. Review the detected controls and risk threshold in the inspector.
2. Inspect the generated manifest, network, links, action catalog and bootstrap. **Validated** means the loader and the tool binding checks accepted that target.
3. **CONFIGURATION REQUIRED** applies to inference. You can import HTML, review permissions, invoke registered tools and export before choosing a router. To use **Run**, select **Configure router**, enter your provider's OpenAI-compatible Chat Completions URL and model, and add a key if required. **Check router capabilities** asks permission to test browser access, JSON, tool calling and SSE. **Run** asks separately before sharing the request with the router.
4. Choose **Export target website**, review the package and download the ZIP. Extract it and serve the directory over HTTPS or HTTP loopback. Configure the standalone site on its own origin. Saved endpoint, model and preferences survive reload. Endpoints with a query string and API keys stay in memory.

VoltEdge supplies publisher-owned handlers for its form, quote and local demonstration checkout. Static imports expose structural counts by default. Open **Review public fields** to approve individual labels and their finite public vocabularies. Select **Read only · authorize writes** for each editable generated control that agents may propose changing. Each `setPublicField` proposal shows the current and requested values for human approval. The receipt records the value observed after the change. The agent can call `readPublicField` to check the current value. This applies to **Live public fields** in the Studio and standalone site. The source preview stays in an opaque iframe. Source edits clear field approvals. Discovered business controls require publisher-authorized handlers. The diagnostics panel identifies its HTTP and in-memory mocks. Browser tests use synthetic router credentials and responses.


### Export peers and MCP

In **Configure exported peers and MCP**, enter one HTTPS URL per line. A peer URL ends in its exact published network name. To give it a distinct local name, prefix the URL with an alias and a space. An MCP endpoint must offer `getStoreInformation` as read-only with empty arguments, using the selected protocol version. Both hosts must allow browser requests from the Studio and from the origin serving the extracted ZIP. Use a separate origin for inference.

Export asks permission to inspect remote declarations. The standalone **Run with** selector offers the configured modes and requests fresh consent for each contact. Peer execution uses the visitor's router and reads public JSON. MCP uses the fixed public store inquiry and reviews each protocol operation. The local DOM and write approvals stay with the site.

### Bind a discovered button

After approving the input fields and the output's permitted values, open **Bind publisher actions**. Select a discovered button, a registered handler, its input fields in order, and the output for a write. Click **Authorize binding** and inspect the generated action catalog. **Unavailable → Remove binding** revokes the association. Editing the source clears its bindings.

The site owner registers trusted, synchronous computations in `runtime/publisher-site.mjs` before serving the Studio. Each registration declares a name, title, argument schema, effect and number of input fields. The function receives the reviewed values and validated arguments and returns a bounded public string. The supplied registrations copy a value, calculate a sum or difference, or preview the calculation. For writes the runtime shows the inputs and proposed output, obtains consent, applies the change to **Live public fields** and reads it back. The exporter includes the same module. Imported markup and peer declarations cannot register implementations. See the [tested examples and receipts](TAREFA-22.md).

## 🚀 Quick Local Run

```bash
python3 -m http.server 8080
# Open http://localhost:8080 in your browser
```
