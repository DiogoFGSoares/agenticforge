# AgenticForge on GitHub Pages

`public/` contains the 51 reviewed assets for the static site. The distribution builds on `studio-redesign-rc.1` and includes the guided wizard and the OpenRouter streaming and receipt-completion fixes. The publication copy omits the development MCP declarations. An unconfigured project shows **MCP · NOT CONFIGURED**.

## Local release evidence

In Task 55 the local VoltEdge Studio used `openrouter/free` with SSE. The coordinator read the page and delegated to the form specialist. The authorized quantity write changed the observed value from 1 to 2. The single receipt recorded `verified_success`. The trace ended with `loop.receipt_finalized` and `loop.completed`, and the Studio displayed **Runtime receipt** as the sender. The router counter showed 3 of 5 calls. The trace accounts for all 8 execution steps. The 20-second limit was configured, but elapsed time was not recorded. The real run covered the local origin.

## Verify and publish

1. Run `node pages/verify.mjs` from the repository root. The workflow checks the exact file list, SHA-256 digests and MCP declarations before uploading `pages/public`. Review intentional distribution changes and their checksums together. Keep the development contracts in the repository root.
2. For GitHub Free, use a public repository named `agenticforge`. Once the reviewed files and workflow are available on the default branch, open **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
3. When ready to publish, open **Actions → Publish reviewed Studio to Pages → Run workflow**, select `main` and run it. The deployment job uses the `github-pages` environment and the verified artifact from that run.
4. Open the URL shown by the deployment. In a private window, check the landing at `/agenticforge/`, the Studio at `/agenticforge/index.html`, one import, a declined and an approved write, and a ZIP opened on a separate origin. Confirm real HTTP status, module MIME and response headers in the browser.

## Routing and security

Pages serves the same directory index for the directory URL and the explicit filename. At the directory URL a small script opens the existing landing document, which restores the directory address with the History API. The explicit index opens the Studio directly. Both use relative links.

The landing and Studio apply a CSP via an early meta element. Inline JavaScript is authorized by content hash. The Studio permits the inline styles used by the existing UI, same-origin frames, and HTTPS connections for configured routers and integrations. The imported preview retains its opaque sandbox and restrictive policy. A referrer meta element requests `no-referrer` for both documents.

Pages does not offer per-project custom HTTP response headers. This package cannot enforce `frame-ancestors`, `X-Frame-Options`, `X-Content-Type-Options`, a response-wide referrer policy or `Content-Security-Policy-Report-Only`. In particular, framing of the Studio by another site remains a risk during consent or BYOK entry. The router, MCP server or external peer must supply its own CORS permissions for the actual origin. Public HTTPS, provider compatibility and external CORS require separate verification after publication.

See [GitHub Pages workflows](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) and [CSP delivery through HTML meta elements](https://www.w3.org/TR/CSP3/#meta-element).
