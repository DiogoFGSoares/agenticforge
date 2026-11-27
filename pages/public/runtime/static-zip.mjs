// PKZIP STORE. Inputs are a bounded set of publisher-owned UTF-8 text files.
const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});

function header(size, signature) {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, signature, true);
  return { bytes, u16: (at, n) => view.setUint16(at, n, true), u32: (at, n) => view.setUint32(at, n, true) };
}

export function zipTextFiles(files) {
  const local = [], directory = [];
  let offset = 0, directorySize = 0;
  for (const [path, source] of files) {
    if (!/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9]+)+$/.test(path)) throw new Error("Invalid ZIP path");
    const name = encoder.encode(path), data = encoder.encode(source);
    let crc = 0xffffffff;
    for (const byte of data) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    crc = (crc ^ 0xffffffff) >>> 0;
    const entry = header(30, 0x04034b50), central = header(46, 0x02014b50);
    central.u16(4, 20); central.u32(42, offset);
    for (const [record, shift] of [[entry, 0], [central, 2]]) {
      record.u16(4 + shift, 20); record.u16(6 + shift, 0x800);
      record.u16(12 + shift, 33); // 1980-01-01
      record.u32(14 + shift, crc); record.u32(18 + shift, data.length);
      record.u32(22 + shift, data.length); record.u16(26 + shift, name.length);
    }
    local.push(entry.bytes, name, data); directory.push(central.bytes, name);
    offset += 30 + name.length + data.length;
    directorySize += 46 + name.length;
  }
  const end = header(22, 0x06054b50);
  end.u16(8, files.size); end.u16(10, files.size);
  end.u32(12, directorySize); end.u32(16, offset);
  return new Blob([...local, ...directory, end.bytes], { type: "application/zip" });
}
