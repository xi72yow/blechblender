#!/usr/bin/env node
// Snapshot backup to Google Drive: zip the given paths into one archive, upload it
// into the job's folder, keep the newest N and drop the rest.
//
// Auth is plain user OAuth (browser once, token in the OS keyring), see drive.mjs.
//
// usage: node tools/backup.mjs --name <job> [--keep 7]
//          [--latest <file>] [--public] [path ...]
//   --latest   also upload this single file on its own, replacing the content of
//              the SAME drive file every run so its id and download url stay
//              stable (for a dockerfile that pulls the newest model)
//   with no path given only --latest is refreshed: no snapshot, no rotation, so a
//   model-only push cannot push dataset snapshots out of the retention window
//   --public   give that latest file "anyone with the link may read" so an
//              unauthenticated build can fetch it

import { existsSync, statSync, createReadStream } from "node:fs";
import { basename, isAbsolute } from "node:path";
import archiver from "archiver";
import { connect, folderFor, snapshots, die, mb, esc } from "./drive.mjs";

function parseArgs(argv) {
  const out = { name: null, keep: 7, latest: null, pub: false, paths: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--name") out.name = argv[++i];
    else if (argv[i] === "--keep") out.keep = parseInt(argv[++i], 10);
    else if (argv[i] === "--latest") out.latest = argv[++i];
    else if (argv[i] === "--public") out.pub = true;
    else out.paths.push(argv[i]);
  }
  return out;
}

// zip straight into the upload stream: no temp file, no 300 MB on disk
function zipStream(paths) {
  const a = archiver("zip", { zlib: { level: 1 } });   // jpgs barely compress, keep it fast
  a.on("warning", e => { if (e.code !== "ENOENT") throw e; });
  a.on("error", e => die(`zip failed: ${e.message}`));
  let next = 25 * 1024 * 1024;
  a.on("progress", p => {
    const done = p.fs.processedBytes;
    if (done >= next) { console.log(`  packed ${mb(done)} ...`); next = done + 25 * 1024 * 1024; }
  });
  for (const p of paths) {
    // keep the relative layout (bb-trainer/dataset/..., public/x.onnx) so a restore
    // can unpack straight over the repo root instead of guessing where things went
    const inZip = isAbsolute(p) ? basename(p) : p;
    if (statSync(p).isDirectory()) a.directory(p, inZip);
    else a.file(p, { name: inZip });
  }
  a.finalize();
  return a;
}

// upload under a fixed name, replacing the content of the SAME drive file each run
// so the id (and download url) stays stable across retrains
async function upsertLatest(drive, folderId, filePath, makePublic) {
  const name = basename(filePath);
  const q = `'${folderId}' in parents and name='${esc(name)}' and trashed=false`;
  const { data } = await drive.files.list({ q, fields: "files(id)", pageSize: 1 });
  const media = { body: createReadStream(filePath) };
  let id;
  if (data.files?.length) {
    id = data.files[0].id;
    await drive.files.update({ fileId: id, media });
    console.log(`updated ${name} in place (id unchanged)`);
  } else {
    const { data: made } = await drive.files.create({
      requestBody: { name, parents: [folderId] }, media, fields: "id",
    });
    id = made.id;
    console.log(`created ${name}`);
  }
  if (makePublic) {
    try {
      await drive.permissions.create({
        fileId: id, requestBody: { role: "reader", type: "anyone" },
      });
      console.log("  link sharing on: anyone with the link can read this file");
    } catch (e) {
      console.warn(`  could not set link sharing (${e.message}).`);
      console.warn("  share it once by hand in the drive ui, the id stays the same.");
    }
  }
  console.log(`  direct download: https://drive.google.com/uc?export=download&id=${id}`);
  return id;
}

// rotates only this job's snapshot zips; the --latest artifact shares the folder
// and must never be caught by the retention sweep
async function prune(drive, folderId, name, keep) {
  const files = await snapshots(drive, folderId, name);
  for (const f of files.slice(keep)) {
    await drive.files.delete({ fileId: f.id });
    console.log(`dropped old snapshot ${f.name}`);
  }
  return { total: files.length, dropped: Math.max(0, files.length - keep) };
}

async function main() {
  const { name, keep, latest, pub, paths } = parseArgs(process.argv.slice(2));
  if (!name || (!paths.length && !latest))
    die("usage: node tools/backup.mjs --name <job> [--keep 7] "
      + "[--latest <file>] [--public] [path ...]");

  const present = paths.filter(p => {
    if (existsSync(p)) return true;
    console.warn(`skipping (does not exist): ${p}`);
    return false;
  });
  if (paths.length && !present.length) die("none of the given paths exist, nothing to back up");

  const drive = await connect();
  const folderId = await folderFor(drive, name);

  if (present.length) {
    const stamp = new Date().toISOString().slice(0, 16).replace(/:/g, "-");
    const fname = `${name}-${stamp}.zip`;
    console.log(`packing ${present.join(", ")} -> ${fname}`);

    const { data: up } = await drive.files.create({
      requestBody: { name: fname, parents: [folderId] },
      media: { mimeType: "application/zip", body: zipStream(present) },
      fields: "id,name,size",
    });
    console.log(`uploaded ${up.name}  (${mb(Number(up.size || 0))})`);
  } else {
    console.log(`latest-only run: no snapshot, retention untouched`);
  }

  if (latest) {
    if (existsSync(latest)) await upsertLatest(drive, folderId, latest, pub);
    else console.warn(`skipping --latest (does not exist): ${latest}`);
  }

  if (!present.length) return console.log(`done: refreshed ${basename(latest)} in drive folder "${name}"`);

  const { total, dropped } = await prune(drive, folderId, name, keep);
  console.log(`done: ${Math.min(total, keep)} snapshot(s) kept`
    + (dropped ? `, ${dropped} dropped` : "") + ` in drive folder "${name}"`);
}

main().catch(e => die(e.stack || String(e)));
