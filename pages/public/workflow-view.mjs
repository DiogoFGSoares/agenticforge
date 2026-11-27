const byId = id => document.getElementById(id);

export function presentWorkflow() {
  const nav = document.querySelector(".pipeline-steps");
  const links = [...nav.querySelectorAll("a")];
  const titles = links.map(link => byId(link.hash.slice(1)));
  const panels = titles.map(title => title.closest(".panel"));
  const hints = [
    "Upload HTML, paste a document or start with VoltEdge.",
    "Review the scanned controls, their risks and which actions need approval.",
    "Review the network and grant access to public fields. A router is optional for export.",
    "Try a local tool or configure a router for agent chat. You can continue without one.",
    "Try the live controls, inspect the generated files and download your website.",
    "Inspect router capabilities, integration diagnostics and verification evidence."
  ];
  const preview = byId("targetPreviewWrap");
  const editor = byId("rawHtmlInput");
  let active = 0, lastStep = 0, ready = false;
  function updateButtons() {
    byId("wizardBack").disabled = active === 0;
    byId("wizardNext").hidden = active >= 4;
    byId("wizardNext").disabled = active === 0 && !ready;
    byId("wizardNext").title = active === 0 && !ready ? "Supply a validated HTML document with a preview element." : "";
    byId("wizardHint").textContent = active === 0 && !ready
      ? "Choose a template or supply HTML with a preview element to continue." : hints[active];
  }
  function show(hash) {
    const target = byId(hash.slice(1));
    const inDiscover = target === titles[1] || target === byId("scanDomBtn") || byId("discoverStage").contains(target);
    const index = inDiscover ? 1 : Math.max(0, panels.findIndex(panel => panel.contains(target)));
    active = index;
    if (index < 5) lastStep = index;
    for (const panel of new Set(panels)) panel.hidden = panel !== panels[index];
    // Older browsers cannot reparent an iframe without reloading its document.
    const sharedPreview = !preview.moveBefore && (index === 3 || index === 4);
    panels[0].toggleAttribute("data-live-only", sharedPreview);
    if (sharedPreview) panels[0].hidden = false;
    panels[0].setAttribute("aria-label", sharedPreview ? "Live website controls" : "Document workspace");
    for (const [i, link] of links.entries()) {
      if (i === index) link.setAttribute("aria-current", i === 5 ? "page" : "step");
      else link.removeAttribute("aria-current");
    }
    byId("discoverStage").hidden = titles[1].hidden = index !== 1;
    byId("importStage").hidden = titles[0].hidden = index === 1;
    panels[0].dataset.view = index === 1 ? "discover" : "import";
    for (let parent = target?.parentElement; parent; parent = parent.parentElement) {
      if (parent.tagName === "DETAILS") parent.open = true;
    }
    if (target === byId("tabBtnPreview")) target.click();
    if (target === editor) byId("tabBtnHtml").click();
    const holder = index === 3 ? byId("playPreview") : index === 4 ? byId("websitePreview") : editor.parentElement;
    if (holder.moveBefore && holder !== preview.parentElement) holder.moveBefore(preview, holder === editor.parentElement ? editor : null);
    byId("playPreviewLink").hidden = preview.parentElement === byId("playPreview");
    byId("playPreviewLink").href = "#tabBtnPreview";
    byId("playPreviewLink").textContent = "Live controls follow this step. Open them in Import";
    byId("websitePreviewLink").textContent = "Live controls follow this step. Open them in Import";
    byId("websitePreviewLink").hidden = preview.parentElement === byId("websitePreview");
    byId("returnPreview").hidden = preview.parentElement === editor.parentElement;
    byId("wizardPosition").textContent = index === 5 ? "Advanced" : "Step " + (index + 1) + " of 5";
    byId("wizardProgress").value = lastStep + 1;
    byId("wizardProgress").hidden = index === 5;
    updateButtons();
  }
  function focusRoute() {
    const target = byId(location.hash.slice(1)) || titles[active];
    // Preserve a tool argument focused by the inspector in this same navigation.
    if (document.activeElement === byId("p3DirectArgInput") && target === titles[3]) return;
    target.focus({preventScroll:true});
    if (titles.includes(target)) window.scrollTo(0,0);
    else target.scrollIntoView({block:"nearest"});
  }
  nav.addEventListener("click", event => {
    const link = event.target.closest("a");
    if (link && link.hash === location.hash && !(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)) {
      event.preventDefault();
      show(link.hash);
      focusRoute();
    }
  });
  window.addEventListener("hashchange", () => { show(location.hash); focusRoute(); });
  byId("wizardBack").addEventListener("click", () => { location.hash = links[active === 5 ? lastStep : active - 1].hash; });
  byId("wizardNext").addEventListener("click", () => { if (active < 4 && (active || ready)) location.hash = links[active + 1].hash; });
  return {show, setDocumentReady(value) { ready = value; updateButtons(); }};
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
