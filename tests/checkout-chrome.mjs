import { setTimeout as wait } from "node:timers/promises";

// Use native keyboard input for both the checkout and peer consent dialogs.
export async function withBrowserPage(debugUrl, pageUrl, visit) {
  const socket = new WebSocket(debugUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not attach to the test Chrome")), { once: true });
  });
  const requests = new Map();
  let nextId = 0;
  function send(method, params = {}, sessionId) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      requests.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  socket.addEventListener("message", event => {
    const response = JSON.parse(event.data);
    const request = requests.get(response.id);
    if (!request) return;
    requests.delete(response.id);
    if (response.error) request.reject(new Error(response.error.message));
    else request.resolve(response.result);
  });
  socket.addEventListener("close", () => {
    for (const request of requests.values()) request.reject(new Error("Test Chrome closed"));
    requests.clear();
  });
  try {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Page.bringToFront", {}, sessionId);
    await send("Page.navigate", { url: pageUrl }, sessionId);
    return await visit(send, sessionId);
  } finally {
    socket.send(JSON.stringify({ id: ++nextId, method: "Browser.close" }));
    socket.close();
  }
}

export async function driveBrowserReview(debugUrl, pageUrl) {
  return withBrowserPage(debugUrl, pageUrl, async (send, sessionId) => {
    let lastStep;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const { result } = await send("Runtime.evaluate", {
        expression: "JSON.stringify(document.getElementById('result')?.dataset || {})", returnByValue: true
      }, sessionId);
      const state = JSON.parse(result.value || "{}");
      if (state.result && state.result !== "pending") return state.result;
      if ((["acknowledge", "approve"].includes(state.step) || /^peer-\d+$/.test(state.step)) && state.step !== lastStep) {
        lastStep = state.step;
        const space = { key: " ", code: "Space", windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 };
        await send("Input.dispatchKeyEvent", { ...space, type: "keyDown" }, sessionId);
        await send("Input.dispatchKeyEvent", { ...space, type: "keyUp" }, sessionId);
      }
      await wait(35);
    }
    const { result } = await send("Runtime.evaluate", { expression:
      "JSON.stringify([document.activeElement.id, document.querySelector('iframe')?.contentDocument?.activeElement?.outerHTML?.slice(0,120)])",
      returnByValue: true }, sessionId);
    throw new Error("Chrome consent test did not finish after " + (lastStep || "page load") + "; focus " + result.value);
  });
}
