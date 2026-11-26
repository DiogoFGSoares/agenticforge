// The only strings carried into a publication are individually reviewed, bounded data.
const kinds = new Set(["text", "select", "checkbox", "radio", "textarea", "output", "semantic"]);
export const MAX_PUBLIC_FIELDS = 32;
export const MAX_VALUES = 24;
export const editableKind = kind => ["text", "select", "checkbox", "radio", "textarea"].includes(kind);
const sensitiveTerms = [
  /\b(?:pass(?:word|code)?|passwd|pwd|senha|pin\d*|otp|secret|secreto|segredo|token|bearer|jwt|api\s*key|privatekey|accesskey|key|chave|credential\w*|credencia\w*|auth\w*|oauth|session|sessao|cookie|csrf)\b/i,
  /\b(?:private|privad\w*|confiden\w*|sensitive|sensivel|hidden|oculto|restricted|restrit\w*|pii|internal|interno|protegido|protected)\b/i,
  /\b(?:payment|pagamento|card|cartao|credit|credito|debit|iban\w*|bic|bank|banc\w*|account|acct|conta|balance|saldo|cv[vc]2?|pan|routing|salary|salario|tax|fiscal)\b/i,
  /\b(?:ssn|nif|niss|cpf|cpfcnpj|rg|passport|passaporte|national|identidade|documento|license|licenca|insurance|birth\w*|dob|nascimento|age|idade|patient|paciente|medic\w*|saude|health)\b/i,
  /\b(?:email|e\s*mail|mail|phone|tel|telephone|telefone\w*|telemovel|celular|mobile|address|morada|postal|zip|street|rua|name|firstname|lastname|surname|nome|apelido|personal|pessoal|user(?:name)?|utilizador|customer|cliente)\b/i
];
export function sensitiveText(value) {
  const normalized = String(value).normalize("NFKD").replace(/\p{M}/gu, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z])(\d)/gi, "$1 $2").replace(/(\d)([a-z])/gi, "$1 $2").replace(/[^a-zA-Z0-9]+/g, " ");
  const joinedIdentifier = /\b(?:access|refresh|session|auth)token\b|\b(?:creditcard|cardnumber|bankaccount|secretkey|emailaddress|phonenumber|dateofbirth|fullname|passwordfield|privatefield)\b/i;
  return joinedIdentifier.test(normalized) || sensitiveTerms.some(pattern => pattern.test(normalized));
}
export function publicText(value) {
  return typeof value === "string" && value.length <= 96 && value.trim() === value &&
    /^[\p{L}\p{M}\p{N} .,'’():/+_-]*$/u.test(value) && !sensitiveText(value) &&
    !/(?:\d[\s.-]*){6}|[A-Za-z0-9_-]{24,}|:\/\//.test(value);
}
function invalid() { throw new Error("Invalid public field projection or unreviewed value."); }
export function validatePublicFields(fields) {
  if (!Array.isArray(fields) || fields.length > MAX_PUBLIC_FIELDS) invalid();
  const ids = new Set();
  for (const field of fields) {
    if (!field || Object.keys(field).filter(k => k !== "permission").sort().join(",") !== "allowed,id,initial,kind,label,source" ||
        Object.hasOwn(field, "permission") && !(field.permission === "read_only" || field.permission === "reversible_write" && editableKind(field.kind)) ||
        typeof field.id !== "string" || !/^field_[1-9]\d{0,3}$/.test(field.id) || ids.has(field.id) ||
        field.source !== "element_" + field.id.slice(6) || !kinds.has(field.kind) ||
        !publicText(field.label) || !field.label || !Array.isArray(field.allowed) ||
        !field.allowed.length || field.allowed.length > MAX_VALUES || new Set(field.allowed).size !== field.allowed.length) invalid();
    ids.add(field.id);
    if (field.kind === "checkbox") {
      if (field.allowed.length !== 2 || field.allowed[0] !== false || field.allowed[1] !== true) invalid();
    } else if (!field.allowed.every(publicText)) invalid();
    if (!field.allowed.includes(field.initial) && !(field.kind === "radio" && field.initial === null)) invalid();
  }
  return fields;
}
export function fieldSchema(fields) {
  return { type: "object", properties: { field: { type: "string", maxLength: 10,
    description: fields.map(f => f.id + " = " + f.label + " (" + f.kind + ")").join(", "),
    enum: fields.map(f => f.id) } }, required: ["field"] };
}

export function writeFieldSchema(fields) {
  const schema = fieldSchema(fields);
  const text = fields.some(f => f.kind !== "checkbox");
  const checkbox = fields.some(f => f.kind === "checkbox");
  if (text) schema.properties.value = { type: "string", maxLength: 96, description: "Reviewed text or option for this field." };
  if (checkbox) schema.properties.checked = { type: "boolean", description: "Requested checkbox state." };
  if (!text || !checkbox) schema.required.push(checkbox ? "checked" : "value");
  return schema;
}

