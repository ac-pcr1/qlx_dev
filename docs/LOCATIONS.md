# Remote locations

Where SAVE AS and OPEN can put show files besides the station's own folder. Code: `src/look/locations.js`.
Config lives on the machine (`<data folder>/locations.json`, `QLX_LOCATIONS_FILE` or `QLX_LOCATIONS`), never in
this repo. Client IDs, secrets, bucket names and internal hostnames go there or in a private deploy copy.

## Two ways to reach a cloud drive

| | Sync folder (`kind: folder`) | API (`gdrive`, `onedrive`, `dropbox`) |
|---|---|---|
| Needs | the provider's desktop client signed in | an OAuth app registered by you, one sign-in in SETUP |
| Works on | Windows / macOS desktop installs | anything with internet: desktop, Docker, hosted |
| Offline | yes (client uploads later) | no (save fails, retry) |
| Sees | `<sync folder>/QLX` | Google: files QLX made, in `My Drive/QLX`; OneDrive / Dropbox: `Apps/<app name>` |
| Company accounts | whatever the client allows | may need tenant admin consent |

Desktop installs: use the sync folder. It is found automatically (`"detect": true`, the default) and needs no app
registration. Headless or hosted installs (Docker, a cloud host): use the API kinds.

## In the panel

- **OPEN SHOW…** (TOOLS > SHOW FILE): the shows folder, then one list per location. Pick a show: preview, then OPEN, as
  for the shows folder (the current show goes to HISTORY). A location that needs a sign-in shows CONNECT…; one missing
  its client ID or app key shows SETUP….
- **SAVE AS…**: each location is a WHERE choice beside SHOWS FOLDER and THIS COMPUTER. It writes a copy; SAVE keeps
  writing the shows folder. An existing name asks REPLACE.
- Both offer **ADD LOCATION…**: type, fields, TEST, SAVE, then sign-in for the API kinds (device code for Google
  Drive and OneDrive, a pasted code for Dropbox). Sync folders found on this computer are one click on FOLDER.
- **SETUP > LOCATIONS**: every location with its status (OK, NOT CONNECTED, NO CLIENT ID…): TEST, EDIT,
  CONNECT / DISCONNECT, REMOVE, and the switch for sync folders found here. Rows from `QLX_LOCATIONS` are read only.
- Adding, editing, testing and sign-in need the Setup PIN (asked in place when Setup is locked). Secrets typed there
  are written to `locations.json` only and never sent back to a panel; a blank secret on EDIT keeps the saved one.
- A location whose probe isn't answering is absent everywhere: OPEN SHOW, SAVE AS, SETUP > LOCATIONS and the API.
  Nothing in the app names it, says why it is missing or hints at what the probe is for.

## Config

```json
{
  "detect": true,
  "syncFolder": "QLX",
  "localFolder": "D:\\Shows\\QLX",
  "autosave": "share",
  "locations": [
    { "id": "share", "kind": "folder", "label": "SHOW SHARE", "path": "\\\\fileserver\\lighting\\qlx" },
    { "id": "minio", "kind": "s3", "label": "BACKUP", "bucket": "qlx", "prefix": "shows", "endpoint": "http://nas:9000",
      "accessKeyId": "env:QLX_MINIO_KEY", "secretAccessKey": "env:QLX_MINIO_SECRET" },
    { "id": "gdrive", "kind": "gdrive", "clientId": "….apps.googleusercontent.com", "clientSecret": "env:QLX_GDRIVE_SECRET" },
    { "id": "team-drive", "kind": "gdrive", "label": "TEAM DRIVE", "keyFile": "C:\\QLX-keys\\qlx-drive.json", "folderId": "<folder id>" },
    { "id": "onedrive", "kind": "onedrive", "clientId": "<application id>", "tenant": "common" },
    { "id": "dropbox", "kind": "dropbox", "appKey": "<app key>" }
  ]
}
```

- `id`: a-z 0-9 _ -, kept stable (sign-in tokens are stored by id). `label`: shown in SAVE AS / OPEN.
- `"env:NAME"`: any value can be read from an environment variable.
- `probe`: `tcp://host:port`, `dns:host` or an `http(s)://` URL. The location exists only while it answers (checked at
  most once a minute); otherwise it is left out of every list, panel and API answer. The entry stays in `locations.json`.
- `detect`: `false` hides the sync folders found on this computer. `QLX_LOCATIONS_DETECT=0` does the same.
- `syncFolder`: the folder QLX uses inside each sync folder found (default `QLX`). One to four names separated by `\`
  or `/` (`Apps\QLX`), never a drive or `..`: it is always inside the sync client's own folder, because only that
  folder is uploaded. `QLX_SYNC_FOLDER` sets it too; `locations.json` wins. SETUP > LOCATIONS > CHANGE… edits it.
- `localFolder`: where SAVE AS > THIS COMPUTER > FOLDER starts on this machine (a full path; default the user's
  Documents). A company folder such as `C:\<company>\QLX` goes here (or `QLX_LOCAL_FOLDER`), not in the repo.
  STORAGE > ON THIS MACHINE > LOCAL FOLDER > CHANGE… edits it. A sync client's own folder keeps its own name
  (`OneDrive - <organization>`); QLX only picks the folder inside it (`syncFolder`).
- `autosave`: a location id. Every change is also written there, a few seconds after the last one, as
  `<show> (autosave).qlx.json` (replaced each time). Any kind: a sync folder, a network folder, S3, Google Drive,
  OneDrive, Dropbox. STORAGE > AUTOSAVE ALSO TO picks it; TOOLS > SHOW FILE shows the last write or the error.
  `QLX_AUTOSAVE_LOCATION` sets it too.
- `POST /api/locations/reload` (Setup PIN) reads the config again without a restart.

Sync folders found: Google Drive for desktop (`G:\My Drive`, macOS `~/Library/CloudStorage/GoogleDrive-*/My Drive`),
OneDrive (`%OneDrive%`, `%OneDriveCommercial%`, macOS `~/Library/CloudStorage/OneDrive-*`), Dropbox
(`info.json`: personal and business). QLX writes to the `syncFolder` subfolder (`QLX` unless set), made on first
save. The sync client decides where its own folder is: OneDrive and SharePoint libraries sit under the user's folder
(`C:\Users\<name>\…`), Google Drive for desktop on a drive letter. A folder outside it, such as `C:\QLX`, is not
uploaded; for a plain local or network folder add a `folder` location instead.

## S3

Any S3 or S3-compatible bucket (`endpoint` for MinIO, Wasabi, a NAS). Keys: `<prefix>/<name>.qlx.json`.
Credentials: `accessKeyId`/`secretAccessKey` in the config, else `"profile": "<name>"` from `~/.aws` (static keys or
`credential_process`), else the default chain (environment, `~/.aws` default profile, web identity, container, EC2).

With `QLX_STORE` set (a hosted install), the shows folder in TOOLS > SHOW FILE already lives in the store (the data folder is
mirrored), so the store is not listed again as a location. For another bucket, add an `s3` location with its own prefix.

## Google Drive (API)

### Built-in sign-in (one CONNECT)

A QLX build can carry its own Google OAuth client, so ADD LOCATION > GOOGLE DRIVE is one button: CONNECT, enter the
code on any phone or computer, allow. No Cloud console for the person signing in. The client is never in this repo.
QLX reads it from, first found:

- `QLX_GDRIVE_CLIENT_ID` and `QLX_GDRIVE_CLIENT_SECRET` (environment, at run time; Docker or a hosted deploy sets these);
- the file named by `QLX_OAUTH_CLIENTS`;
- `config/oauth-clients.json` in the app folder (git ignores it):

```json
{ "gdrive": { "clientId": "….apps.googleusercontent.com", "clientSecret": "…" } }
```

Builds: `tools/sea/build.mjs` puts it in the single-file build (and so the desktop app) from `QLX_GDRIVE_CLIENT_ID`
and `QLX_GDRIVE_CLIENT_SECRET` set while it runs (a CI secret or variable), or from the checkout's
`config/oauth-clients.json`. It prints `built-in Google Drive sign-in: yes` or `no`, never the values. The GitHub
release workflow passes repository secrets of those names when they exist. A private build (another remote's CI)
sets its own; an organization's client set to Internal lets only that organization's accounts sign in.

The client is the kind below (TVs and Limited Input devices, scope `drive.file`). For an installed app Google does not
treat its secret as secret. Without one, or to use another, fill CLIENT ID and CLIENT SECRET under ADVANCED: a
location's own client wins. The panel is only told that a built-in client exists, never its values.

### Own OAuth client

1. Google Cloud console: a project, enable **Google Drive API**.
2. OAuth consent screen: External (or Internal for a Workspace org). Scope `…/auth/drive.file` only. In
   **Testing**, refresh tokens expire after 7 days: publish the app (drive.file needs no Google review) or sign in again weekly.
3. Credentials > Create OAuth client ID > **TVs and Limited Input devices**. Copy the client ID and secret into the config
   (secret by `env:`).
4. SETUP > CONNECT: QLX shows a code; enter it at the URL shown, on any phone or computer.

QLX sees only the files it made (drive.file), in a `QLX` folder in My Drive. A show copied into that folder by hand
is not visible to QLX; save it from QLX instead.

### Google Drive with a service account

No sign-in: QLX signs a token request with the service account's key.

1. Same project, Drive API enabled. IAM > Service accounts > create one, then Keys > Add key > JSON.
2. Put the key file on the QLX machine, outside the repo and outside a data folder that `QLX_STORE` mirrors
   (for example `C:\QLX-keys\`). Only its path goes in `locations.json` (`keyFile`); QLX reads the file and never
   copies, logs or sends it.
3. A service account has no Drive storage of its own. Use a **Shared Drive**: add the account's email as a member
   (Content manager), make a folder there and copy its id from the folder's URL (`…/folders/<id>`) into `folderId`.
   A folder in someone's My Drive shared with the account can be listed and read, but Google refuses new files there.
4. TEST in SETUP > LOCATIONS lists the folder. The row shows the account's email; there is no CONNECT.

Scope: `drive` (the account sees only what is shared with it). `"scope"` in the entry overrides it.

## OneDrive (API)

1. Microsoft Entra admin center > App registrations > New. Account types: personal + any org (`tenant: common`), or
   one org (`tenant: <tenant id>`).
2. Authentication > **Allow public client flows: Yes** (device code; no secret).
3. API permissions (Microsoft Graph, delegated): `Files.ReadWrite.AppFolder`, `offline_access`.
   With `"folder": "QLX"` in the config, QLX asks for `Files.ReadWrite` and uses that folder instead of `Apps/<app>`.
4. SETUP > CONNECT: code + URL as for Google.

A company tenant usually requires an administrator to consent to a new app. Until then the sign-in stops with an
approval message; the OneDrive sync folder works without it.

## Dropbox (API)

1. Dropbox App Console > Create app > Scoped access > **App folder**.
2. Permissions: `files.content.read`, `files.content.write`, `account_info.read`. Copy the **app key** (no secret:
   PKCE). Development status allows up to 500 users.
3. SETUP > CONNECT opens a Dropbox page; it shows a code; paste it into SETUP (`/api/locations/finish`).

Files are in `Apps/<app name>/`.

## Tokens

`<data folder>/.locations/<id>.json` (mode 600): refresh token, folder id, account name; never an access token.
`QLX_LOCATION_<ID>_REFRESH_TOKEN` supplies one instead (headless deploys). DISCONNECT deletes the file. The S3 data-folder
mirror (QLX_STORE) skips `locations.json` and `.locations/`, so a redeploy needs a new sign-in or the env variable.

## A store that only exists on one network

A local QLX can offer an S3 store that only one network reaches: give the location a `probe` that only answers on
that network (a host:port or `dns:` name there). Off that network the location does not appear at all. The probe only
hides or shows the location; access still needs AWS credentials that the bucket accepts:

- The bucket's policy must allow a principal the local machine can use. A bucket that belongs to a hosted deployment is
  normally open only to that deployment's role; ask whoever runs it for an IAM role or user for local use.
- On the machine: `~/.aws` profile (`"profile": "…"`), ideally `credential_process` with a short-lived
  credential tool, not long-lived keys.
- Keep the bucket, prefix, region and probe host in the machine's `locations.json` or a private deploy copy, never in this repo.
- Use a prefix apart from the deployed server's station folder, so its mirror never overwrites the files.
