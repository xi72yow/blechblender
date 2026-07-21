// Shared Drive plumbing for the backup/restore pair: user OAuth (browser once),
// refresh token in the OS keyring, and the per-job folder this tool owns.
//
// Scope is drive.file: everything here can only ever see files this tool created
// itself, never the rest of the account's Drive.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { google } from "googleapis";
import { authenticate } from "@google-cloud/local-auth";
import { Entry } from "@napi-rs/keyring";

export const SCOPES = ["https://www.googleapis.com/auth/drive.file"];
const KEY_SERVICE = "drive-backup";
const KEY_ACCOUNT = "refresh-token";
const CLIENT = process.env.DRIVE_BACKUP_CLIENT
  || join(homedir(), ".config", "drive-backup", "client_secret.json");

export const die = m => { console.error(`\n${m}\n`); process.exit(1); };
export const mb = b => (b / 1024 / 1024).toFixed(1) + " MB";
export const esc = s => s.replace(/'/g, "\\'");   // drive queries are single quoted

// the refresh token lives in the OS keyring (gnome-keyring via the secret service
// on linux, keychain on macos, credential vault on windows), never in a file
const entry = () => new Entry(KEY_SERVICE, KEY_ACCOUNT);
export const keyring = {
  get() {
    try { return entry().getPassword() || null; }
    catch { return null; }   // nothing stored yet, or the keyring is locked
  },
  set(token) {
    try { entry().setPassword(token); }
    catch (e) {
      die(`could not write to the keyring: ${e.message}\nis the login keyring unlocked?`);
    }
  },
};

// Always build the client from googleapis' OWN OAuth2 class. @google-cloud/local-auth
// depends on google-auth-library ^9 while googleapis pulls ^10, so npm keeps two
// copies; a client returned by local-auth is an instance of the v9 class, fails
// googleapis' instanceof check and makes it send the request unauthenticated
// ("Method doesn't allow unregistered callers"). So local-auth is only ever used to
// obtain the refresh token, never as the client we hand to the Drive API.
function clientFor(cfg, refreshToken) {
  const c = new google.auth.OAuth2(cfg.client_id, cfg.client_secret, cfg.redirect_uris?.[0]);
  c.setCredentials({ refresh_token: refreshToken });
  return c;
}

export async function getAuth() {
  if (!existsSync(CLIENT))
    die(`oauth client json not found: ${CLIENT}\n`
      + "download it in the google cloud console (credentials -> oauth client id,\n"
      + "type 'desktop app') or point DRIVE_BACKUP_CLIENT at it.");
  const raw = JSON.parse(readFileSync(CLIENT, "utf8"));
  const cfg = raw.installed || raw.web || die("unexpected client json shape");

  let rt = keyring.get();
  if (!rt) {
    console.log("no token in the keyring yet, opening the browser for consent ...");
    const tmp = await authenticate({ keyfilePath: CLIENT, scopes: SCOPES });
    rt = tmp.credentials?.refresh_token;
    if (!rt) die("google returned no refresh token. remove this app under\n"
      + "https://myaccount.google.com/permissions and run again.");
    keyring.set(rt);
    console.log("refresh token stored in the keyring");
  }
  return clientFor(cfg, rt);
}

export async function connect() {
  return google.drive({ version: "v3", auth: await getAuth() });
}

// the folder this job backs up into. with drive.file scope the listing only ever
// returns folders this tool created itself.
export async function folderFor(drive, name, create = true) {
  const q = `mimeType='application/vnd.google-apps.folder' and name='${esc(name)}' `
    + "and trashed=false";
  const { data } = await drive.files.list({ q, fields: "files(id)", pageSize: 1 });
  if (data.files?.length) return data.files[0].id;
  if (!create) return null;
  const { data: made } = await drive.files.create({
    requestBody: { name, mimeType: "application/vnd.google-apps.folder" },
    fields: "id",
  });
  console.log(`created drive folder "${name}"`);
  return made.id;
}

// snapshot zips of one job, newest first (never the --latest artifact)
export async function snapshots(drive, folderId, name) {
  const { data } = await drive.files.list({
    q: `'${folderId}' in parents and trashed=false`
      + ` and mimeType='application/zip' and name contains '${esc(name)}-'`,
    orderBy: "createdTime desc",
    fields: "files(id,name,createdTime,size)",
    pageSize: 100,
  });
  return data.files || [];
}
