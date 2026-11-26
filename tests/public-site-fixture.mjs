import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadAndValidateLocalNetwork } from "../runtime/declarative-loader.mjs";

// Chrome creates and independently serves these STORE-format archives. Use their actual contracts here.
export async function artifacts(file, task = "tarefa-21") {
  const bytes = await readFile(new URL("../exports/" + task + "/" + file + ".zip", import.meta.url));
  const result = new Map();
  for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50;) {
    assert.equal(bytes.readUInt16LE(offset + 8), 0);
    const nameEnd = offset + 30 + bytes.readUInt16LE(offset + 26);
    const name = bytes.toString("utf8",offset+30,nameEnd);
    const start = nameEnd + bytes.readUInt16LE(offset + 28);
    offset = start + bytes.readUInt32LE(offset + 18);
    if (name.endsWith(".json")) result.set(name, JSON.parse(bytes.toString("utf8",start,offset)));
  }
  return result;
}

// A DOM double allows precise faults between the native-property assignment and verification.
class Element extends EventTarget {
  constructor(doc, tag) {
    super(); this.ownerDocument = doc; this.localName = tag; this.childNodes = [];
    this.dataset = {}; this.attributes = new Map(); this.checkedState = false;
  }
  append(...nodes) {
    for (const node of nodes) { node.parentNode = this; this.childNodes.push(node); }
  }
  replaceChildren(fragment) { this.childNodes = []; this.append(...fragment.childNodes); }
  setAttribute(key,value) { this.attributes.set(key,value); }
  hasAttribute(key) { return this.attributes.has(key); }
  matches(list) { return list.split(",").includes(this.localName); }
  closest() { return null; }
  get firstChild() { return this.childNodes[0]; }
  get options() { return this.childNodes; }
  get value() { return this.localName === "output" ? this.firstChild?.data : this.controlValue; }
  set value(next) {
    if (this.localName === "output") {
      this.childNodes = [];
      this.append(this.ownerDocument.createTextNode(next));
    } else this.controlValue = next;
  }
  get checked() { return this.checkedState; }
  set checked(value) {
    if (value && this.type === "radio") {
      for (const other of this.ownerDocument.getElementsByName(this.name)) other.checkedState = false;
    }
    this.checkedState = value;
  }
}
export function documentFixture() {
  const nodes = [];
  const doc = {
    location:{origin:"https://local.example"},
    createElement(tag) { const node = new Element(doc,tag); nodes.push(node); return node; },
    createDocumentFragment: () => new Element(doc,"fragment"),
    createTextNode: text => ({nodeType:3,data:text}),
    getElementsByName: name => nodes.filter(el => el.name === name),
    querySelector: selector => nodes.find(el => "#"+el.id === selector),
    querySelectorAll: selector => nodes.filter(el => "#"+el.id === selector)
  };
  const host = doc.createElement("section"); host.id = "publicFields"; host.isConnected = true;
  return doc;
}
export async function network(files, edit) {
  return loadAndValidateLocalNetwork({networkName:"imported_page",baseUrl:"https://local.example/",
    async fetchImpl(url) {
      const name = new URL(url).pathname.slice(1), data = structuredClone(files.get(name));
      edit?.(name,data);
      return Response.json(data);
    }});
}
