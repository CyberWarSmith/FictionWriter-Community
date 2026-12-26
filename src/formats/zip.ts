/** A small ZIP reader and writer, so that Word files and exports need no extra library. Limits are deliberate: no encryption, no ZIP64. */
import * as zlib from "node:zlib";

export interface ZipFile { readonly name: string; readonly data: Uint8Array }
const MAX_TOTAL = 256 * 1024 * 1024;

const dosTime = (d: Date) => ({ time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() });

export function writeZip(files: readonly ZipFile[], at: Date): Buffer {
  const { time, date } = dosTime(at);
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8"), raw = Buffer.from(f.data), crc = zlib.crc32(raw);
    const small = zlib.deflateRawSync(raw, { level: 9 });
    const store = small.length >= raw.length;
    const body = store ? raw : small;
    const h = Buffer.alloc(26);
    h.writeUInt16LE(20, 0); h.writeUInt16LE(0x0800, 2); h.writeUInt16LE(store ? 0 : 8, 4); h.writeUInt16LE(time, 6); h.writeUInt16LE(date, 8);
    h.writeUInt32LE(crc, 10); h.writeUInt32LE(body.length, 14); h.writeUInt32LE(raw.length, 18); h.writeUInt16LE(name.length, 22); h.writeUInt16LE(0, 24);
    local.push(Buffer.from("PK\x03\x04", "latin1"), h, name, body);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), h, tail, name);
    offset += 30 + name.length + body.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(files.length, 4); end.writeUInt16LE(files.length, 6); end.writeUInt32LE(dir.length, 8); end.writeUInt32LE(offset, 12);
  return Buffer.concat([...local, dir, Buffer.from("PK\x05\x06", "latin1"), end]);
}

export function readZip(bytes: Uint8Array): ZipFile[] {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const e = b.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (e < 0 || e + 22 > b.length) throw new Error("ZIP_UNREADABLE: this is not a complete zip-based file");
  let at = b.readUInt32LE(e + 16);
  const n = b.readUInt16LE(e + 10), out: ZipFile[] = [];
  let total = 0;
  for (let i = 0; i < n; i++) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) throw new Error("ZIP_UNREADABLE: its list of contents is damaged");
    const flags = b.readUInt16LE(at + 8), method = b.readUInt16LE(at + 10), crc = b.readUInt32LE(at + 16), size = b.readUInt32LE(at + 20), full = b.readUInt32LE(at + 24);
    const nl = b.readUInt16LE(at + 28), xl = b.readUInt16LE(at + 30), cl = b.readUInt16LE(at + 32), from = b.readUInt32LE(at + 42);
    const name = b.toString("utf8", at + 46, at + 46 + nl);
    at += 46 + nl + xl + cl;
    if (name.endsWith("/")) continue;
    if (flags & 1) throw new Error("ZIP_LOCKED: the file is protected by a password");
    if (method !== 0 && method !== 8) throw new Error("ZIP_UNREADABLE: it uses a kind of compression this program does not read");
    total += full;
    if (total > MAX_TOTAL) throw new Error("ZIP_TOO_LARGE: its contents are larger than this program will open");
    if (from + 30 > b.length) throw new Error("ZIP_UNREADABLE: damaged");
    const start = from + 30 + b.readUInt16LE(from + 26) + b.readUInt16LE(from + 28);
    const raw = b.subarray(start, start + size);
    const data = method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, full) });
    if (data.length !== full || zlib.crc32(data) !== crc) throw new Error(`ZIP_DAMAGED: ${name} is not intact`);
    out.push({ name, data });
  }
  return out;
}
