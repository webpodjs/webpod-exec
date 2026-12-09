// Writes <file>.gz next to <file>: gzip (RFC 1952) with the file's size in its header's extra field, subfield "WP"
// (8 bytes, little-endian), as webpod's SDK (0.5 on) reads such a copy: npm's tree (host-exec/tree.bin, 17 MB, about
// 4 gzipped), which the SDK fetches first and decodes straight into a buffer of that size. CDNs do not compress
// application/octet-stream; the copy is served as it is, without Content-Encoding.
// Usage: node gzip.mjs <file>
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

export function gzipCopy(data) {
  const head = Buffer.from([0x1f, 0x8b, 8, 4, 0, 0, 0, 0, 2, 0xff, 12, 0, 0x57, 0x50, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  head.writeBigUInt64LE(BigInt(data.length), 16);
  const tail = Buffer.alloc(8);
  tail.writeUInt32LE(crc32(data), 0);
  tail.writeUInt32LE(data.length >>> 0, 4);
  return Buffer.concat([head, deflateRawSync(data, { level: 9 }), tail]);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file] = process.argv.slice(2);
  if (!file) {
    console.error("usage: node gzip.mjs <file>");
    process.exit(2);
  }
  writeFileSync(file + ".gz", gzipCopy(readFileSync(file)));
}
