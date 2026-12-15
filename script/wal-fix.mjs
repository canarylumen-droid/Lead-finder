// Write a synthetic *shutdown checkpoint* record into PGlite's WAL at the
// exact LSN pg_control points at, so crash recovery can complete.
//
// Why this works: with pg_control.state patched to DB_SHUTDOWNED, PG19's
// InitWalRecovery still reads the checkpoint record at ControlFile->checkPoint
// (xlogrecovery.c:726-750) and FATALs if it can't parse one. The on-disk WAL
// at that LSN is stale (lost in the force-kill), so we overwrite it with a
// byte-exact valid record:
//
//   XLogRecord (24B) + XLogRecordDataHeaderShort (2B) + CheckPoint (CS bytes)
//   xl_tot_len = 24 + 2 + CS            (exact check: xlogrecovery.c:4114)
//   xl_info    = 0x00 (XLOG_CHECKPOINT_SHUTDOWN)
//   xl_rmgr    = 0    (RM_XLOG_ID)
//   xl_prev    < RecPtr (random-access prev-link check)
//   xl_crc     = CRC32C(body[24..tot) ++ header[0..20))  (xlogreader.c:1214-1219)
//   payload    = pg_control checkPointCopy (bytes [40, 40+CS)) — the real
//                checkpoint's data, so nextXid/oldestXid stay correct.
//
// Usage: node script/wal-fix.mjs <pgdata-dir> [--cs 136] [--apply]

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const dir = process.argv[2];
const csIdx = process.argv.indexOf("--cs");
const CS = csIdx > 0 ? parseInt(process.argv[csIdx + 1], 10) : 136;
const apply = process.argv.includes("--apply");
if (!dir) {
  console.error("usage: node script/wal-fix.mjs <pgdata-dir> [--cs N] [--apply]");
  process.exit(1);
}

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32c(buf, start, end) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) crc = (crc >>> 8) ^ TABLE[(crc ^ buf[i]) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

// --- read pg_control ---
const ctrl = readFileSync(path.join(dir, "global", "pg_control"));
const state = ctrl.readUInt32LE(16);
if (state !== 1) {
  console.error(`ERROR: pg_control.state=${state} (expected 1=DB_SHUTDOWNED) — run pgcontrol-fix.mjs --apply first`);
  process.exit(2);
}
const lsn = Number(ctrl.readBigUInt64LE(32)); // checkPoint record LSN
const payload = ctrl.subarray(40, 40 + CS);
console.log(`checkPoint LSN = 0x${lsn.toString(16)}  payload=[40,${40 + CS})  state=SHUTDOWNED`);

// --- build record ---
const tot = 24 + 2 + CS;
const rec = Buffer.alloc(tot);
rec.writeUInt32LE(tot, 0); // xl_tot_len
rec.writeUInt32LE(0, 4); // xl_xid = InvalidTransactionId
rec.writeBigUInt64LE(0x5000000n, 8); // xl_prev < RecPtr (random access)
rec.writeUInt8(0x00, 16); // xl_info = XLOG_CHECKPOINT_SHUTDOWN
rec.writeUInt8(0x00, 17); // xl_rmgr = RM_XLOG_ID
rec.writeUInt16LE(0, 18); // pad
rec.writeUInt8(255, 24); // XLR_BLOCK_ID_DATA_SHORT
rec.writeUInt8(CS, 25); // data_length
payload.copy(rec, 26);

// CRC: body first, then header[0..20) — order matters (xlogreader.c:1216-1218)
const crc = (() => {
  let c = 0xffffffff;
  for (let i = 24; i < tot; i++) c = (c >>> 8) ^ TABLE[(c ^ rec[i]) & 0xff];
  for (let i = 0; i < 20; i++) c = (c >>> 8) ^ TABLE[(c ^ rec[i]) & 0xff];
  return (c ^ 0xffffffff) >>> 0;
})();
rec.writeUInt32LE(crc, 20);
console.log(`record: tot_len=${tot} crc=0x${crc.toString(16)} (bytes[24]=${rec[24]}, data_length=${rec[25]})`);

// --- locate WAL segment file ---
const segno = Math.floor(lsn / 0x1000000);
const offset = lsn % 0x1000000;
const tli = 1;
const log = Math.floor(segno / 256);
const seg = segno % 256;
const hex = (n) => n.toString(16).toUpperCase().padStart(8, "0");
const fname = `${hex(tli)}${hex(log)}${hex(seg)}`;
const walPath = path.join(dir, "pg_wal", fname);
console.log(`segment file: ${walPath}  offset=0x${offset.toString(16)} (page off 0x${(offset % 8192).toString(16)})`);

const segBuf = readFileSync(walPath);
if (offset + tot > segBuf.length) {
  console.error(`ERROR: record would exceed segment file (${offset + tot} > ${segBuf.length})`);
  process.exit(3);
}
console.log(`old bytes: ${segBuf.subarray(offset, offset + 32).toString("hex")} …`);
console.log(`new bytes: ${rec.subarray(0, 32).toString("hex")} …`);

// page must fit the record
if (Math.floor(offset / 8192) !== Math.floor((offset + tot - 1) / 8192)) {
  console.error("ERROR: record spans a page boundary");
  process.exit(4);
}

if (!apply) {
  console.log("(dry run — pass --apply to write)");
  process.exit(0);
}

rec.copy(segBuf, offset);
writeFileSync(walPath, segBuf);
const check = readFileSync(walPath);
const ok = check.subarray(offset, offset + tot).equals(rec);
console.log(`written & verified: ${ok}`);
if (!ok) process.exit(5);
