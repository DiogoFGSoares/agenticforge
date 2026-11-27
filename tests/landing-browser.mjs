import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function checkLanding({ js, wait, nav, cdp, nested, root, studio }) {
  const landing = nested + "/welcome.html";
  const editor = nested + "/index.html";
  const validated = "document.querySelector('#p1ScanStatusBadge')?.textContent.includes('Validated · voltedge')";
  const graph = JSON.parse(await readFile(join(root, "voltedge_hardware_store.network.json"), "utf8"));
  const directory = process.env.FORGE_SCREENSHOTS;
  if (directory) await mkdir(directory, { recursive: true });

  async function key(key, code) {
    for (const type of ["keyDown", "keyUp"]) {
      await cdp("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code });
    }
  }
  async function activate(selector) {
    await js("document.querySelector(" + JSON.stringify(selector) + ").focus()");
    await key("Enter", 13);
  }
  async function capture(name, width, fullPage) {
    if (!directory) return;
    await js("window.scrollTo(0,0)");
    const { cssContentSize } = await cdp("Page.getLayoutMetrics");
    const options = fullPage ? { captureBeyondViewport: true, clip: { ...cssContentSize, width, scale: 1 } } : {};
    const { data } = await cdp("Page.captureScreenshot", { format: "png", ...options });
    const png = Buffer.from(data, "base64");
    assert.equal(png.readUInt32BE(16), width, "PNG width");
    await writeFile(join(directory, name + ".png"), png);
  }
  await nav(studio + "/");
  await wait(validated);
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const pages = [];
  for (const [width, height] of [[360, 800], [768, 1024], [1440, 900]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await nav(landing);
    assert.equal(await js("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true);
    assert.equal(await js("getComputedStyle(document.body).backgroundColor"), "rgb(11, 18, 16)");
    assert.equal(await js("getComputedStyle(document.querySelector('.primary')).backgroundColor"), "rgb(66, 217, 154)");
    assert.equal(await js("document.querySelector('[data-node]').dataset.node"), graph.metadata.front_man);
    const routes = await js("Array.from(document.querySelectorAll('[data-from]'), e => [e.dataset.from, e.dataset.to])");
    assert.equal(routes.length, 4);
    for (const [from, to] of routes) assert.ok(graph.tools.find(agent => agent.name === from)?.tools.includes(to), from + " → " + to);
    await capture("landing-" + width, width, true);
    await key("Tab", 9);
    assert.equal(await js("document.activeElement.className"), "skip");
    assert.equal(await js("getComputedStyle(document.activeElement).outlineStyle"), "solid");
    await key("Enter", 13);
    await wait("document.activeElement.id === 'main'");
    await activate('.masthead a[href="#workflow"]');
    await wait("document.activeElement.id === 'workflow'");
    await activate('.masthead a[href="#voltedge"]');
    await wait("document.activeElement.id === 'voltedge'");
    await activate(".secondary");
    await wait("location.href === " + JSON.stringify(editor + "#topologySvg"));
    await wait(validated);
    const studioRoutes = await js("Array.from(document.querySelectorAll('#topologySvg [data-from]'), e => [e.dataset.from, e.dataset.to])");
    for (const route of routes) assert.ok(studioRoutes.some(edge => edge[0] === route[0] && edge[1] === route[1]));
    await activate('.brand-title a');
    await wait("location.href === " + JSON.stringify(landing));
    await activate(".primary");
    await wait(validated);
    assert.equal(await js("location.href"), editor);
    assert.equal(await js("getComputedStyle(document.querySelector('.step-pill')).transitionDuration"), "0s");
    const items = await js("Array.from(document.querySelectorAll('.pipeline-steps a'), a => [a.textContent,a.hash])");
    assert.deepEqual(items.map(([label]) => label), ["Import", "Discover", "Configure", "Test", "Your Website", "Advanced"]);
    assert.ok(await js("Array.from(document.querySelectorAll('.pipeline-steps a')).every(a => a.offsetHeight >= 24 && a.getBoundingClientRect().right <= innerWidth)"));
    await capture("studio-" + width, width, false);
    // A visible fragment can receive native focus before the wizard handles
    // hashchange. Finish that navigation before sending the next keyboard input.
    await js("window.completedStageHash = ''; addEventListener('hashchange', () => { window.completedStageHash = location.hash; })");
    for (const [, hash] of items) {
      await activate('.pipeline-steps a[href="' + hash + '"]');
      await wait("window.completedStageHash === " + JSON.stringify(hash));
      await wait("document.activeElement.id === " + JSON.stringify(hash.slice(1)));
      assert.equal(await js("document.querySelector('.pipeline-steps [aria-current]').hash"),hash);
    }
    assert.ok(await js("!document.querySelector('.modal-backdrop.open, dialog[open]')"));
    assert.equal(await js("document.querySelector('#llmModeBadge').textContent"), "CONFIGURATION REQUIRED");
    pages.push({ width, height, routes: routes.length, links: items.length });
  }
  return pages;
}
