export function confirmVoltEdgeAction(request, signal, { trustedClicks = false } = {}) {
  const dialog = document.getElementById("quoteConsent");
  if (signal.aborted || dialog.open) return null;
  const details = dialog.querySelector("pre");
  const critical = request.effect === "irreversible_write";
  const ack = dialog.querySelector("[name=acknowledgeDemo]");
  ack.checked = false;
  ack.parentElement.hidden = !critical;
  dialog.querySelector("strong").textContent = critical ? "Review irreversible demo checkout" : "Approve this VoltEdge action?";
  details.textContent = [request.action, request.destination, JSON.stringify(request.arguments),
    request.expected_effect, request.request_id].join("\n");
  if (request.action === "setPublicField" || request.snapshot?.sources) {
    const s = request.snapshot;
    dialog.querySelector("strong").textContent = "Review a Live public fields change";
    details.textContent = [request.destination, s.label + " (" + s.field + ", " + s.kind + ")",
      "Current: " + JSON.stringify(s.current), "Proposed: " + JSON.stringify(s.proposed),
      request.expected_effect, "Request: " + request.request_id].join("\n");
    if (s.sources) details.textContent += "\nReviewed inputs: " + JSON.stringify(s.sources) + "\nArguments: " + JSON.stringify(request.arguments);
  }
  if (critical) {
    const s = request.snapshot;
    details.textContent += `\nProduct: ${s.product}\nQuantity: ${s.quantity}\nPromo: ${s.promo || "(none)"}\nObserved total: ${s.currency} ${s.total}`
      + `\nExecution: ${request.execution_id}\nApproval expires: ${request.expires_at}`;
  }
  const approve = dialog.querySelector('[value="approve"]');
  let acknowledgedByUser = false;
  function acknowledge(event) {
    if (!event.isTrusted) { event.preventDefault(); return; }
    acknowledgedByUser = ack.checked;
  }
  const update = () => { approve.disabled = critical && !(ack.checked && acknowledgedByUser); };
  update();
  ack.addEventListener("click", acknowledge);
  ack.addEventListener("change", update);
  return new Promise(resolve => {
    const expiry = critical ? setTimeout(() => finish(false), Math.max(0, Date.parse(request.expires_at) - Date.now())) : null;
    function finish(approved) {
      clearTimeout(expiry);
      signal.removeEventListener("abort", cancel);
      dialog.removeEventListener("cancel", cancel);
      dialog.removeEventListener("submit", submit);
      approve.removeEventListener("click", approveCritical);
      ack.removeEventListener("click", acknowledge);
      ack.removeEventListener("change", update);
      ack.checked = false;
      approve.disabled = false;
      dialog.close();
      details.textContent = "";
      resolve(approved && !signal.aborted ? request.approve() : null);
    }
    function cancel(event) { event.preventDefault(); finish(false); }
    function approveCritical(event) {
      if (!critical && !trustedClicks) return;
      event.preventDefault();
      if (event.isTrusted && (!critical || (acknowledgedByUser && ack.checked))) finish(true);
    }
    function submit(event) {
      event.preventDefault();
      if (event.submitter?.value === "approve" && (critical || trustedClicks)) return;
      finish(event.submitter?.value === "approve");
    }
    dialog.addEventListener("submit", submit);
    approve.addEventListener("click", approveCritical);
    dialog.addEventListener("cancel", cancel);
    signal.addEventListener("abort", cancel, { once: true });
    dialog.showModal();
  });
}
