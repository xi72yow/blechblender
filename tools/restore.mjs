#!/usr/bin/env node
// Counterpart to backup.mjs: list the snapshots of a job, download one and unpack it.
//
// The archive keeps the original relative layout (bb-trainer/dataset/..., public/...),
// so unpacking over the repo root puts everything back where it came from. That is
// destructive, so it only happens when you pass --into explicitly; by default the
// snapshot lands in a fresh restore-<stamp>/ directory for you to look at first.
//
// usage: node tools/restore.mjs --name <job> [--list] [--index 0] [--into <dir>]
//   --list    just show the available snapshots, newest first
//   --index   which snapshot to pull (0 = newest, default)
//   --into    where to unpack (default: ./restore-<stamp>/, non destructive)

import { createWriteStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import extract from "extract-zip";
import { connect, folderFor, snapshots, die, mb } from "./drive.mjs";

function parseArgs(argv) {
  const out = { name: null, index: 0, into: null, list: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--name") out.name = argv[++i];
    else if (argv[i] === "--index") out.index = parseInt(argv[++i], 10);
    else if (argv[i] === "--into") out.into = argv[++i];
    else if (argv[i] === "--list") out.list = true;
  }
  return out;
}

async function download(drive, file, dest) {
  const res = await drive.files.get(
    { fileId: file.id, alt: "media" }, { responseType: "stream" });
  let got = 0, next = 25 * 1024 * 1024;
  res.data.on("data", c => {
    got += c.length;
    if (got >= next) { console.log(`  downloaded ${mb(got)} ...`); next = got + 25 * 1024 * 1024; }
  });
  await pipeline(res.data, createWriteStream(dest));
  return got;
}

async function main() {
  const { name, index, into, list } = parseArgs(process.argv.slice(2));
  if (!name) die("usage: node tools/restore.mjs --name <job> [--list] [--index 0] [--into <dir>]");

  const drive = await connect();
  const folderId = await folderFor(drive, name, false);
  if (!folderId) die(`no drive folder "${name}" found (nothing backed up under that name yet)`);

  const files = await snapshots(drive, folderId, name);
  if (!files.length) die(`no snapshots in drive folder "${name}"`);

  if (list) {
    console.log(`snapshots in "${name}" (newest first):`);
    files.forEach((f, i) =>
      console.log(`  [${i}] ${f.name}  ${mb(Number(f.size || 0))}  ${f.createdTime}`));
    return;
  }

  const pick = files[index];
  if (!pick) die(`no snapshot at index ${index} (have ${files.length}, use --list)`);

  const stamp = new Date().toISOString().slice(0, 16).replace(/:/g, "-");
  const target = resolve(into || `restore-${stamp}`);
  if (into && existsSync(target))
    console.warn(`heads up: unpacking into an existing directory, files will be overwritten:\n  ${target}`);
  mkdirSync(target, { recursive: true });

  const tmp = join(tmpdir(), `restore-${process.pid}.zip`);
  console.log(`downloading ${pick.name} (${mb(Number(pick.size || 0))}) ...`);
  try {
    await download(drive, pick, tmp);
    console.log(`unpacking into ${target} ...`);
    await extract(tmp, { dir: target });
  } finally {
    rmSync(tmp, { force: true });
  }

  console.log(`restored ${pick.name} -> ${target}`);
  if (!into)
    console.log("this was a safe restore into a fresh directory. move the contents\n"
      + "where you need them, or rerun with --into <dir> to unpack in place.");
}

main().catch(e => die(e.stack || String(e)));
