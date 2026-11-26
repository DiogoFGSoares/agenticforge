export function publicControlName(cap) {
  return (cap.tag === "button" ? "exec_" : "set_") + cap.tag + "_" + cap.index;
}

export function discoverControls(doc, tauHitl) {
  const interactiveNodes = doc.querySelectorAll('input, select, textarea, button, form');
  const capabilities = [];
  const labels = new Map();
  for (const label of doc.querySelectorAll('label[for]')) {
    if (!labels.has(label.htmlFor)) labels.set(label.htmlFor, label);
  }

  const criticalKeywords = ['submit', 'pay', 'confirm', 'buy', 'checkout', 'delete', 'cancel', 'ban', 'remove', 'takedown', 'authorize'];

  interactiveNodes.forEach((node, idx) => {
    const tag = node.tagName.toLowerCase();
    if (tag === 'form') return;

    const id = node.getAttribute('id') || `${tag}_${idx + 1}`;
    const nameAttr = node.getAttribute('name') || '';
    const labelEl = node.id ? labels.get(node.id) : null;
    const labelText = (labelEl ? labelEl.textContent : (node.textContent || node.getAttribute('placeholder') || id)).trim();
    const typeAttr = (node.getAttribute('type') || '').toLowerCase();
    const dataBind = node.getAttribute('data-state-bind') || '';
    const dataCritical = node.getAttribute('data-critical') || '';
    const classListStr = node.className || '';

    const wTag = 0.45;
    const wSem = 0.35;
    const wBind = 0.20;

    const iScore = ['button', 'input', 'select', 'textarea'].includes(tag) ? 1.0 : 0.4;
    let semScore = 0.25;
    if (node.getAttribute('id')) semScore += 0.35;
    if (nameAttr || labelEl) semScore += 0.25;
    if (node.getAttribute('data-action') || dataCritical) semScore += 0.15;
    semScore = Math.min(1.0, semScore);

    const bindScore = (dataBind || dataCritical || node.closest('form')) ? 1.0 : 0.3;
    const actionability = Number((wTag * iScore + wSem * semScore + wBind * bindScore).toFixed(2));

    const isSubmitOrButton = (tag === 'button' || typeAttr === 'submit');
    const mSubmit = (typeAttr === 'submit' || dataCritical !== '' || classListStr.includes('danger')) ? 1.0 : (isSubmitOrButton ? 0.2 : -0.9);

    const combinedText = `${id} ${nameAttr} ${labelText} ${dataCritical} ${classListStr}`.toLowerCase();
    let keywordMatches = 0;
    const matchedWords = [];
    criticalKeywords.forEach(kw => {
      if (combinedText.includes(kw)) {
        keywordMatches += 1;
        matchedWords.push(kw);
      }
    });

    const rawLogit = -1.25 + (1.65 * mSubmit) + (0.85 * keywordMatches);
    const riskScore = Number((1 / (1 + Math.exp(-rawLogit))).toFixed(2));
    const requiresHitl = riskScore >= tauHitl;

    let opType = 'WRITE';
    if (tag === 'button' && !requiresHitl) opType = 'READ/QUERY';
    if (requiresHitl) opType = 'CRITICAL_MUTATION';

    const cleanSlug = (dataCritical || node.getAttribute('data-action') || id)
      .replace(/[^a-zA-Z0-9_]/g, '_')
      .replace(/([a-z])([A-Z])/g, '$1_$2')
      .toLowerCase();

    const toolName = tag === 'button' ? `exec_${cleanSlug}` : `set_${cleanSlug}`;

    capabilities.push({
      index: capabilities.length + 1,
      toolName,
      tag,
      typeAttr: typeAttr || tag,
      selector: node.id ? '#' + CSS.escape(node.id) : tag + ' (no id, control ' + (capabilities.length + 1) + ')',
      label: labelText.slice(0, 38),
      opType,
      actionability,
      riskScore,
      requiresHitl,
      iScore: iScore.toFixed(2),
      semScore: semScore.toFixed(2),
      bindScore: bindScore.toFixed(2),
      mSubmit: mSubmit.toFixed(2),
      keywordMatches,
      matchedWords
    });
  });

  return capabilities;
}
