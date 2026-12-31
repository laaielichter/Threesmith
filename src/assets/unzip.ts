import { crc32, inflateRawSync } from "node:zlib";

/**
 * The files of a zip archive, read from its central directory: stored and deflated entries, no encryption and no
 * zip64 (both are refused). `want` picks entries by name, so the rest is never unpacked. Pure.
 */
export function unzip(zip: Buffer, want: (name: string) => boolean): { name: string; data: Buffer }[] {
  // the end record is the last thing in the file, before a comment of at most 65,535 bytes
  const from = Math.max(0, zip.length - 22 - 0xffff);
  let end = zip.length - 22;
  while (end >= from && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < from) throw new Error("not a zip file (no end record)");
  const out: { name: string; data: Buffer }[] = [];
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw new Error("the zip file is damaged (its list of files is cut off)");
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const packed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (name.endsWith("/") || !want(name)) continue;
    if (flags & 1 || packed === 0xffffffff || local === 0xffffffff || (method !== 0 && method !== 8)) throw new Error(`cannot unpack ${name}: encrypted, zip64 or an unknown compression`);
    if (local + 30 > zip.length) throw new Error(`the zip file is damaged (${name} is not in it)`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + packed);
    let data: Buffer;
    try {
      data = method === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }) : raw;
    } catch {
      throw new Error(`the zip file is damaged (${name} does not unpack)`);
    }
    if (data.length !== size || crc32(data) !== crc) throw new Error(`the zip file is damaged (${name} does not match its checksum)`);
    out.push({ name, data });
  }
  return out;
}
