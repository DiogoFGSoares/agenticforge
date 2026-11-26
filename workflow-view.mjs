const byId = id => document.getElementById(id);

export function presentWorkflow(target) {
  for (const [stage, hash] of [["testStage","#panel3Title"], ["exportStage","#exportTitle"], ["advancedStage","#panel4Title"]]) {
    const link = document.querySelector('.pipeline-steps a[href="' + hash + '"]');
    if (byId(stage).contains(target)) link.setAttribute("aria-current","step");
    else link.removeAttribute("aria-current");
  }
  const preview = byId("targetPreviewWrap"), host = byId("playPreview"), link = byId("playPreviewLink");
  if (!host.moveBefore) {
    link.href = "#tabBtnPreview";
    link.textContent = "Open live controls in Import";
    return;
  }
  if (byId("testStage").contains(target) && preview.parentElement !== host) host.moveBefore(preview,null);
  if ((!target || target.closest(".intake")) && preview.parentElement === host) {
    const editor = byId("rawHtmlInput");
    editor.parentElement.moveBefore(preview,editor);
  }
  link.hidden = preview.parentElement === host;
  byId("returnPreview").hidden = !link.hidden;
}

// The original handlers still decide approval, refusal, cancellation and download.
export function installWorkflowDialogs() {
  for (const [id, cancel] of [["hitlModalBackdrop","hitlRejectBtn"],["bundleModalBackdrop","closeBundleModalBtn"],["settingsModalBackdrop","closeSettingsModalBtn"]]) {
    const dialog = byId(id);
    new MutationObserver(() => {
      if (dialog.classList.contains("open") && !dialog.open) {
        dialog.showModal();
        byId(cancel).focus();
      } else if (!dialog.classList.contains("open") && dialog.open) dialog.close();
    }).observe(dialog,{attributes:true,attributeFilter:["class"]});
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      byId(cancel).click();
    });
  }
}

export async function confirmWithCurrentValue(confirm, request, signal) {
  const note = byId("currentActionValue");
  const root = byId("authorizedVoltEdgeHost");
  const selectors = {set_quantity_input:"#quantityInput",set_product_select:"#productSelect",set_promo_code_input:"#promoCodeInput",exec_recalculate_quote:"#livePreviewStatus"};
  const selector = Object.hasOwn(selectors,request.action) && selectors[request.action];
  const field = selector && root.querySelector(selector);
  if (!field || byId("quoteConsent").open || signal.aborted) return confirm(request,signal);
  const value = request.action === "set_promo_code_input" ? (field.value ? "Code present" : "No code") : field.value ?? field.textContent;
  note.textContent = "Current: " + value;
  note.hidden = false;
  try { return await confirm(request,signal); }
  finally { note.hidden = true; note.textContent = ""; }
}
