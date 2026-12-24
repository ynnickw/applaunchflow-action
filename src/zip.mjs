import { inflateRawSync } from "node:zlib";

const END = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const SYMLINK = 0o120000;
const FILE_TYPE = 0o170000;

function damaged(detail) {
  return new Error(`The export package is damaged (${detail}). Run the workflow again.`);
}

export function readZip(buffer, { maxEntries, maxEntryBytes }) {
  let end = buffer.length - 22;
  const lowest = Math.max(0, end - 0xffff);
  while (end >= lowest && buffer.readUInt32LE(end) !== END) end--;
  if (end < lowest || end < 0) throw damaged("no directory");

  const count = buffer.readUInt16LE(end + 10);
  if (count === 0xffff || count > maxEntries) throw damaged("too many files");

  const entries = new Map();
  let offset = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < count; index++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL)
      throw damaged("unreadable directory");
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const mode = buffer.readUInt32LE(offset + 38) >>> 16;
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith("/")) continue;
    if (flags & 1) throw damaged("encrypted file");
    if ((mode & FILE_TYPE) === SYMLINK) throw damaged("link instead of file");
    if (entries.has(name)) throw damaged("duplicate file");
    if (size > maxEntryBytes) throw damaged("file too large");
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL)
      throw damaged("missing file");

    const start =
      localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    const packed = buffer.subarray(start, start + compressedSize);
    if (packed.length !== compressedSize) throw damaged("cut off");

    entries.set(name, () => {
      if (method !== 0 && method !== 8) throw damaged("unknown compression");
      const data = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: maxEntryBytes });
      if (data.length !== size) throw damaged("wrong file size");
      return data;
    });
  }
  return entries;
}
