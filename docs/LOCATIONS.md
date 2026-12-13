# Remote locations

Where SAVE AS and OPEN can put show files besides the station's own folder. Code: `src/look/locations.js`.
Config lives on the machine (`<data folder>/locations.json`, `QLX_LOCATIONS_FILE` or `QLX_LOCATIONS`), never in
this repo. Client IDs, secrets, bucket names and internal hostnames go there or in a private deploy copy.

## Two ways to reach a cloud drive

| | Sync folder (`kind: folder`) | API (`gdrive`, `onedrive`, `dropbox`) |
|---|---|---|
| Needs | the provider's desktop client signed in | an OAuth app registered by you, one sign-in in SETUP |
| Works on | Windows / macOS desktop installs | anything with internet: desktop, Docker, Launch |
| Offline | yes (client uploads later) | no (save fails, retry) |
| Sees | `<sync folder>/QLX` | Google: files QLX made, in `My Drive/QLX`; OneDrive / Dropbox: `Apps/<app name>` |
| Company accounts | whatever the client allows | may need tenant admin consent |

Desktop installs: use the sync folder. It is found automatically (`"detect": true`, the default) and needs no app
registration. Headless or cloud installs (Docker, Launch): use the API kinds.

## In the panel

- **OPEN SHOW…** (TOOLS > SHOW FILE): the shows folder, then one list per location. Pick a show: preview, then OPEN, as
  for the shows folder (the current show goes to HISTORY). A location that needs a sign-in shows CONNECT…; one missing
  its client ID or app key shows SETUP….
- **SAVE AS…**: each location is a WHERE choice beside SHOWS FOLDER and THIS COMPUTER. It writes a copy; SAVE keeps
  writing the shows folder. An existing name asks REPLACE.
- Both offer **ADD LOCATION…**: type, fields, TEST, SAVE, then sign-in for the API kinds (device code for Google
  Drive and OneDrive, a pasted code for Dropbox). Sync folders found on this computer are one click on FOLDER.
- **SETUP > LOCATIONS**: every location with its status (OK, NOT CONNECTED, NO CLIENT ID, UNREACHABLE…): TEST, EDIT,
  CONNECT / DISCONNECT, REMOVE, and the switch for sync folders found here. Rows from `QLX_LOCATIONS` are read only.
- Adding, editing, testing and sign-in need the Setup PIN (asked in place when Setup is locked). Secrets typed there
  are written to `locations.json` only and never sent back to a panel; a blank secret on EDIT keeps the saved one.
- Locations whose probe isn't answering are left out of OPEN SHOW and SAVE AS.

## Config

```json
{
  "detect": true,
  "locations": [
    { "id": "share", "kind": "folder", "label": "SHOW SHARE", "path": "\\\\fileserver\\lighting\\qlx" },
    { "id": "minio", "kind": "s3", "label": "BACKUP", "bucket": "qlx", "prefix": "shows", "endpoint": "http://nas:9000",
      "accessKeyId": "env:QLX_MINIO_KEY", "secretAccessKey": "env:QLX_MINIO_SECRET" },
    { "id": "gdrive", "kind": "gdrive", "clientId": "….apps.googleusercontent.com", "clientSecret": "env:QLX_GDRIVE_SECRET" },
    { "id": "onedrive", "kind": "onedrive", "clientId": "<application id>", "tenant": "common" },
    { "id": "dropbox", "kind": "dropbox", "appKey": "<app key>" }
  ]
}
```

- `id`: a-z 0-9 _ -, kept stable (sign-in tokens are stored by id). `label`: shown in SAVE AS / OPEN.
- `"env:NAME"`: any value can be read from an environment variable.
- `probe`: `tcp://host:port`, `dns:host` or an `http(s)://` URL. The location is listed as unavailable
  (`UNREACHABLE`) unless it answers (checked at most once a minute). For a location that only exists on one network.
- `detect`: `false` hides the sync folders found on this computer. `QLX_LOCATIONS_DETECT=0` does the same.
- `POST /api/locations/reload` (Setup PIN) reads the config again without a restart.

Sync folders found: Google Drive for desktop (`G:\My Drive`, macOS `~/Library/CloudStorage/GoogleDrive-*/My Drive`),
OneDrive (`%OneDrive%`, `%OneDriveCommercial%`, macOS `~/Library/CloudStorage/OneDrive-*`), Dropbox
(`info.json`: personal and business). QLX writes to a `QLX` subfolder, made on first save.

## S3

Any S3 or S3-compatible bucket (`endpoint` for MinIO, Wasabi, a NAS). Keys: `<prefix>/<name>.qlx.json`.
Credentials: `accessKeyId`/`secretAccessKey` in the config, else `"profile": "<name>"` from `~/.aws` (static keys or
`credential_process`), else the default chain (environment, `~/.aws` default profile, web identity, container, EC2).

With `QLX_STORE` set (Launch), the shows folder in TOOLS > SHOW FILE already lives in the store (the data folder is
mirrored), so the store is not listed again as a location. For another bucket, add an `s3` location with its own prefix.

## Google Drive (API)

1. Google Cloud console: a project, enable **Google Drive API**.
2. OAuth consent screen: External (or Internal for a Workspace org). Scope `…/auth/drive.file` only. In
   **Testing**, refresh tokens expire after 7 days: publish the app (drive.file needs no Google review) or sign in again weekly.
3. Credentials > Create OAuth client ID > **TVs and Limited Input devices**. Copy the client ID and secret into the config
   (secret by `env:`).
4. SETUP > CONNECT: QLX shows a code; enter it at the URL shown, on any phone or computer.

QLX sees only the files it made (drive.file), in a `QLX` folder in My Drive. A show copied into that folder by hand
is not visible to QLX; save it from QLX instead.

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
`QLX_LOCATION_<ID>_REFRESH_TOKEN` supplies one instead (headless deploys). DISCONNECT deletes the file. The Launch S3
mirror skips `locations.json` and `.locations/`, so a redeploy needs a new sign-in or the env variable.

## A company network store from a local install

A local QLX can offer a company S3 store (for example the bucket behind a Launch deployment) only when it is on that
network: give the location a `probe` that only answers there (an internal host:port, `dns:` name). The probe only
hides or shows the location; access still needs AWS credentials that the bucket accepts:

- The bucket's policy must allow a principal the local machine can use. A platform store bucket is normally open
  only to the deployment's own role; ask the platform team for an IAM role or user for local use.
- On the machine: `~/.aws` profile (`"profile": "…"`), ideally `credential_process` with the company's
  short-lived credential tool, not long-lived keys.
- Keep the bucket, prefix, region and probe host in the machine's `locations.json` or the private deploy copy.
- Use a prefix apart from the deployed server's station folder, so its mirror never overwrites the files.
