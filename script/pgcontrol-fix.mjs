// Find and patch the `state` field of PGlite's pg_control so Postgres skips
// WAL replay (equivalent of what pg_resetwal does to pg_control.state).
//
// ControlFileData (PG19 layout, verified against the live file):
//   @0  uint64 system_identifier
//   @8  uint32 pg_control_version
//   @12 uint32 catalog_version_no
//   @16 DBState state          ← patch target (DB_SHUTDOWNED = 1)
//   @24 pg_time_t time
//   @32 XLogRecPtr checkPoint
//   @40 CheckPoint checkPointCopy
//   ... pg_crc32c crc (LAST field, CRC32C over all preceding bytes)
//
// The CRC offset/variant is discovered empirically: only the correct
// (length, variant) reproduces the stored value on the unmodified file.
//
// Usage: node script/pgcontrol-fix.mjs <pg_control_file> [--apply]

import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2];
const apply = process.argv.includes("--apply");
if (!file) {
  console.error("usage: node script/pgcontrol-fix.mjs <pg_control_file> [--apply]");
  process.exit(1);
}

// CRC32C (Castagnoli), reflected polynomial 0x82F63B78.
const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32c(buf, len, init, xorOut) {
  let crc = init >>> 0;
  for (let i = 0; i < len; i++) crc = (crc >>> 8) ^ TABLE[(crc ^ buf[i]) & 0xff];
  return (crc ^ xorOut) >>> 0;
}

const VARIANTS = [
  { name: "init=~0 fin=~0", init: 0xffffffff, xorOut: 0xffffffff },
  { name: "init=0 fin=0", init: 0, xorOut: 0 },
  { name: "init=~0 fin=0", init: 0xffffffff, xorOut: 0 },
  { name: "init=0 fin=~0", init: 0, xorOut: 0xffffffff },
];

const buf = readFileSync(file);
console.log(`file: ${file} (${buf.length} bytes)`);
console.log(`state@16 = ${buf.readUInt32LE(16)} (6=DB_IN_PRODUCTION, 1=DB_SHUTDOWNED)`);
console.log(`time@24  = ${new Date(Number(buf.readBigInt64LE(24)) * 1000).toISOString()}`);
console.log(`checkPoint@32 = 0x${buf.readBigUInt64LE(32).toString(16)}`);

// --- discover CRC offset + variant on the pristine bytes ---
let found = null;
for (let len = 200; len <= 512; len++) {
  const stored = buf.readUInt32LE(len);
  for (const v of VARIANTS) {
    if (crc32c(buf, len, v.init, v.xorOut) === stored) {
      found = { len, ...v };
      break;
    }
  }
  if (found) break;
}

if (!found) {
  console.error("ERROR: could not identify pg_control CRC (no length/variant matched)");
  process.exit(2);
}
console.log(`CRC identified: offset=${found.len} variant=${found.name}`);

if (!apply) {
  console.log("(dry run — pass --apply to patch state → DB_SHUTDOWNED and rewrite CRC)");
  process.exit(0);
}

buf.writeUInt32LE(1, 16); // DB_SHUTDOWNED
const newCrc = crc32c(buf, found.len, found.init, found.xorOut);
buf.writeUInt32LE(newCrc, found.len);
writeFileSync(file, buf);

// verify
const check = readFileSync(file);
const verify = crc32c(check, found.len, found.init, found.xorOut) === check.readUInt32LE(found.len);
console.log(`patched: state=${check.readUInt32LE(16)} crc=0x${newCrc.toString(16)} verify=${verify}`);
if (!verify) process.exit(3);
