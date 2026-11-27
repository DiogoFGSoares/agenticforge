# VoltEdge peer access

The store page opens `voltedge_hardware_store`. Its form state, quote actions, checkout approvals and receipts belong to the page's own origin.

## Use the public guide from another site

Use the network URL formed by appending `voltedge_public_guide` to this site's directory URL. A caller resolves that name in `./agent-manifest.json` and reads `./voltedge_public_guide.network.json`. The guide explains the published hardware configuration and demo checkout workflow. For a live quote or a change to the form, visit the store page.

Serve those two JSON files as `application/json` over HTTPS, or HTTP on loopback during development. For a cross-origin caller, configure the static host to allow GET on these files with an appropriate `Access-Control-Allow-Origin` response header. When the response varies by caller origin, send `Vary: Origin`. The caller requests public artifacts without credentials. It runs the published agent using its own router, model and consent. Hosting headers are configured by the server.

## Use a peer from the store

Choose the bundled guide in **Run with**. The store reviews each artifact contact and the router grant. The request entered for a peer run is public input for the selected router. The default `public_guide` binding in `./links.json` addresses the guide in this directory. Moving the ZIP to a subdirectory preserves that binding.

To add an external peer, open **Configure exported peers and MCP** in the Studio. Enter its HTTPS network URL, including the exact network name. Export checks the remote manifest, definition and any declared artifacts with your approval. The peer host must permit the Studio origin for this review and the visitor's site origin for execution.

The bundled guide uses two artifact reads and three model requests. The generated network declares the limits for each run. **Run with** lists the selected publication's peers and MCP endpoints. MCP supports the declared read-only `getStoreInformation` tool with empty arguments. Each operation requires consent. The inference router must use a separate origin from external integrations.
