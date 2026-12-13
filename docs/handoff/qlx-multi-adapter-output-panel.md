# QLX Outputs panel — multi-adapter network + serial

**Status:** Design + implementation proposal (store deliverable). Not implemented.  
**Scope:** One in-app **SETUP → OUTPUTS** panel that steers **named** network and serial output targets. **Default target names and which rows appear come from a show-type profile** (`showKind`: tv-studio / corporate / film / remote / other — same ids as SETUP → SHOW), not hard-coded product strings. Example: TV studio → control-room row labeled **PCR**; corporate → a different control-LAN label; optional third NET only when that profile needs it.  
**Non-goals for this doc:** Inventing a separate FX engine; shipping product code in this pass. **RDM:** toggle only on capable targets (USB Pro primary; Art-Net deprioritized); **sACN RDM permanently out** (no control) — see §8.

Related in-repo facts (read-only survey, main checkout):

- Station multi-NIC sACN: `src/sacn.js`, `rust/src/sacn.rs`, `GET|POST /api/sacn/out`, `sacn-out.json`
- Station UI precedent: `public/v2/core.js` `drawSacnOut`
- Look engine sACN (single iface): `src/look/output.js` `SacnOutput`
- Look CONFIG “sACN OUTPUT” (show fields only): `public/look/setup.js`
- Art-Net (Rust CLI): `rust/src/artnet.rs`, `--artnet*`
- USB DMX (Rust CLI): `rust/src/usb_dmx.rs`, `--usb-dmx*`
- Spec seeds: `docs/design/2026-12-05-control-model.md` (SETUP > OUTPUTS), `docs/design/2026-12-05-local-rdm.md`, `docs/design/2026-12-11-rdm-usb-session-plan.md`

Evidence notes (same store): [`internal/multi-adapter-network-output-binding-facts.md`](../internal/multi-adapter-network-output-binding-facts.md), [`internal/serial-usb-dmx-facts.md`](../internal/serial-usb-dmx-facts.md), [`internal/look-ui-network-output-patterns.md`](../internal/look-ui-network-output-patterns.md).

Preferences applied: steady controls when live values change (reserve status columns); Node/Rust parity for look/FX bus remains a separate rule — this panel is **show output** from the look/shell engine, not a new FX path; SEA vs Tauri noted for OS listing.

---

## 1. Current binding facts (from code)

### 1.0 Two runtimes (do not conflate)

| Runtime | Entry | Role today |
| --- | --- | --- |
| **Look** (production path) | `src/look/server.js` (`npm run look`) | Primary product. sACN via `SacnOutput`. **No** Art-Net, USB DMX, or multi-NIC API. |
| **Station / Dec-5 controller** | `src/server.js` + Rust `studio-lx` | Multi-NIC sACN (`sacn-out.json` + `/api/sacn/out`). Rust adds Art-Net + USB DMX CLI. Docs/TODO treat Look as production; station stack is the older path (UI pattern still useful). |

Rust look slice `rust/src/look/output.rs` ports **frame building only** — no sACN/Art-Net/USB send loop there. Multi-adapter work for the Look UI therefore lands on **Node look first**, with Rust look/engine senders brought to parity (not “flip a station flag”).

### 1.1 sACN — station controller (Node + Rust, multi-homed)

**Exists today.** Both Node (`src/sacn.js` + `src/server.js`) and Rust (`rust/src/sacn.rs` + `rust/src/server.rs`) keep per-machine output NIC config in the data folder:

```json
{ "mode": "on" | "backup" | "off", "nics": ["10.101.1.5", ...] | null }
```

| Piece | Behavior |
| --- | --- |
| `nics: null` | One socket on the **OS route** (`OS ROUTE` in UI) |
| `nics: [ip, …]` | **One UDP socket per chosen IPv4**, bound to that address, `IP_MULTICAST_IF` / `set_multicast_if_v4` set; each packet sent once per socket |
| Missing NIC | Chosen IP not currently up → listed **DOWN**; poll every ~5 s rebinds when it appears |
| Mode `backup` | Send at backup priority even when leading |
| Mode `off` | Send nothing; stream-terminated once so receivers drop |
| Unicast | `--unicast=<ip>` collapses to a single unbound socket; NIC checkboxes disabled in UI |

**CLI:** `--iface=<ip>` seeds `nics` on first start only (when `sacn-out.json` is missing). `--no-sacn`, `--unicast=…`.

**API (programmer PIN):** `GET|POST /api/sacn/out` with `{ mode }`, `{ nics: […] \| null }`, or `{ nic, on }`. Command line in station v2: `SACN`, `SACN ON|BACKUP|OFF`, `SACN <ip> ON|OFF`, `SACN ROUTE`.

**Listing:** Node `os.networkInterfaces()` → `{ name, ip }`; Rust `if_addrs::get_if_addrs()` → same shape. IPv4 only, no loopback, sorted by IP. **No MAC, no CIDR label, no “role” name.**

**Multi-homed bind:** **Yes** for station sACN. Same packet fan-out on every enabled NIC.

**UI today:** Station Setup panel `drawSacnOut` (`public/v2/core.js`) — mode segment + table OUT / NIC / IP / PKTS. Look About shows only sACN ON/OFF, not NIC list.

### 1.2 sACN — look engine (Node; Rust look slice incomplete for output sockets)

**Look `SacnOutput`** (`src/look/output.js`): **one** `udp4` socket. Bind address is OS default; optional single `--iface=` only calls `setMulticastInterface(iface)` after bind (and the same iface is passed to `SacnMonitor` membership). **No** bind-to-NIC-IP, **no** `sacn-out.json`, **no** multi-NIC fan-out, **no** `/api/sacn/out`, **no** NIC listing in the look server. Unicast (`--unicast=ip[,ip@U…]`) can target multiple receivers / universe subsets, but egress still follows the OS route per dest IP.

Show file `output` fields (`src/look/show.js`): `rateHz`, `sourceName`, `priority`, `strobe` — **protocol content**, not adapter binding. Look SETUP → CONFIG → “SACN OUTPUT” edits those fields + links to sACN monitor / trigger log.

**Implication for this panel:** AC’s multi-NIC control today is on the **station** stack (and v2 UI). Production Look must gain the multi-homed sender + `/api/outputs*` (port station semantics into look output). Design below assumes the **look/shell engine** owns show output targets so one panel works wherever Look is served; station `/api/sacn/out` is a compatibility bridge, not the long-term home.

### 1.3 Art-Net

**Rust only** (`rust/src/artnet.rs`), optional CLI:

- `--artnet` / `--artnet-unicast=<ip>` / `--artnet-broadcast=<ip>`
- Single `UdpSocket` bound `0.0.0.0:0`, dest fixed at construction; broadcast enabled
- Universe map: E1.31 `u` → Port-Address `(u - 1) & 0x7FFF`
- **No** per-NIC bind, **no** runtime API, **no** Node Art-Net sender, **no** Look UI

### 1.4 USB / serial DMX

**Rust only** (`rust/src/usb_dmx.rs`), optional CLI:

| Flag | Meaning |
| --- | --- |
| `--usb-dmx=<path>` | Open COM/tty path (e.g. `COM3`, `/dev/ttyUSB0`) |
| `--usb-dmx-universe=N` | Single E1.31 universe (default 1) |
| `--usb-dmx-protocol=pro\|open` | Default `pro` (Enttec Pro / ultraDMX @ 57600 8N1, label 6); `open` = OS BREAK + 250 kbaud 8N2 |

Engine holds `Mutex<Option<UsbDmxSender>>` — **one** device, start-time only. Stats JSON exists on the sender; **no** list-ports API, **no** hot-plug reopen loop, **no** enable/disable without restart, **no** Node `serialport` path.

Design docs: Pro-class for show + future RDM; Open DMX show-only / no RDM (`docs/design/2026-12-05-local-rdm.md`, `2026-12-10-rdm-in-patch-wizard.md`, `2026-12-11-rdm-usb-session-plan.md` proposes multi-path `UsbProPort` later). **Doc vs code:** `2026-12-05-control-model.md` says Open-DMX/FTDI sticks are not supported; Rust nevertheless implements `Open` — panel should default **Pro**, warn on Open, and treat Open as show-output-only (never RDM).

**Enumeration gap:** `serialport` is pulled with `default-features = false`; `available_ports` is **not** called anywhere. Enabling list/hot-plug needs features/OS deps (e.g. libudev on Linux) explicitly in the serial slice — not a free side effect of the current crate line.

### 1.5 Node vs Rust ownership today

| Capability | Node station | Rust station | Node look | Rust look |
| --- | --- | --- | --- | --- |
| Multi-NIC sACN + `/api/sacn/out` | Yes | Yes (parity) | No (single iface) | Look HTTP slice; not full multi-NIC out |
| Art-Net out | No | CLI only | No | No (outside look module) |
| USB DMX out | No | CLI only | No | No |
| NIC list in engine | Yes | Yes | Partial (iface flag) | Partial |
| Serial port list | No | No (`serialport` crate present for open only) | No | No |

**Parity meaning for this panel:** Any API the Look UI calls for outputs must behave the same on Node look-server and Rust look/engine builds. Station Node/Rust already parity on sACN NIC API; Art-Net + USB DMX are Rust-ahead and must be brought to both engines (or explicitly documented as Rust-only until Node catches up — **prefer both** per project preference for look/FX; for network/serial **show output**, same rule: **Node + Rust both**).

### 1.6 Platform notes present in tree

- Windows: COM paths (`COM3`); adapter **names** from OS can churn; IP is the stable key used today
- macOS/Linux: `/dev/tty.*` / `ttyUSB*`; `if_addrs` / `networkInterfaces` names differ by OS
- Open DMX: comments warn FTDI bitbang / drivers; Pro preferred for timing and future RDM
- Multicast: comments in `sacn.js` explicitly call out multi-network PCs (lighting 10.x, LAN, control-room VLAN) and why per-NIC sockets exist
- SEA vs Tauri: Tauri shell spawns SEA engine and loads the panel (`desktop/src-tauri`); **OS NIC/serial listing belongs in the engine HTTP API**, not a Tauri-only IPC — so SEA-alone and Tauri+SEA both work. No shell-only listing API required for v1 if the engine exposes `/api/outputs/*`.

---

## 2. Proposed panel structure (one OUTPUTS page)

**Placement:** Look `SETUP` → new page **OUTPUTS** (alongside CONFIG / PATCH / …). Programmer PIN required (same as other Setup). Station v2’s existing sACN OUT block becomes a **compat surface** that can proxy the same API later; do not ship two competing editors long-term.

**Primary job:** Steer which **protocol + universe set** goes out which **named target** (network adapter or serial port). Dynamic add/remove of targets; enable/disable per target; live status without shifting layout.

### 2.1 Layout (top → bottom)

Mirror Look patterns: charcoal `panel` + `hd` + compact table/`form`, mode `seg` buttons, reserved status columns (preference: steady layout when live values change). Primary Look references: CONFIG stack in `public/look/setup.js` (`panel` → `hd` → `.form` / table → sticky `.actbar` + `watchForm`); Settings `.seg` / setrows for density; Redundancy fixed-height status cards for live fields that must not reflow. Borrow the **actual** NIC checkbox + ON/BACKUP/OFF table from station `drawSacnOut` (`public/v2/core.js`), restyled into Look chrome — do not leave operators on the Dec-5 page long-term.

#### A. Global strip (one row, fixed height)

| Control | Notes |
| --- | --- |
| Show type | Caption or compact selector: `SHOW TYPE · TV STUDIO` (reads `showKind`; change lives in SETUP → SHOW). Seeds default **names** and **which rows** exist when first opening Outputs / applying profile. |
| Master mode | `ON` / `BACKUP` / `OFF` (maps to today’s sACN mode for network backends; serial respects OFF = close/idle) |
| Summary | Fixed-width slot: `SENDING 2 NET · 1 SERIAL` or `NONE` |
| Unicast badge | If global unicast override active, warn tag (disables multicast NIC fan-out as today) |
| Refresh devices | Button: re-scan NICs + serial list now |

#### A2. Show-type → default targets (profile map)

Target names are **profile defaults**, always renameable after. Align `showKind` with existing SETUP → SHOW / wizard ids (`src/look/show.js`, `public/look/setup.js` `SHOW_KINDS`).

| Show type (`showKind`) | Plant / console NET | Control / house NET | Optional 3rd NET | SERIAL | Notes |
| --- | --- | --- | --- | --- | --- |
| **tv-studio** | `ETC` (10.x hint) | `PCR` | Slot offered (empty until named) | `USB PRO` | Broadcast plant + production control room. Third NET only if VLAN/studio needs it. |
| **corporate** | `ETC` (or house console) | `LOBBY` | **Not offered** by default | `USB PRO` | Lobby / boardroom: control row is not PCR. Operator may still + NETWORK. |
| **film** | `ETC` | `VIDEO VILLAGE` | Not offered by default | `USB PRO` | Stage + video village / DIT LAN. |
| **remote** | `ETC` | — (omit row) | Not offered | `USB PRO` | Kit show: one plant NIC + USB often enough. |
| **other** | `PLANT` | `CONTROL` | Slot offered | `USB PRO` | Generic labels; operator renames immediately. |

**Rules:**

- Changing show type **does not** wipe existing `outputs.json` binds. First-run / “Apply profile defaults” creates missing role rows by **role id** (`plant`, `control`, `optionalNet`, `serial`) and sets default **labels** from the table; Remap still owns IPs/COM.
- Optional 3rd NET appears as an empty addable slot **only when the profile sets `optionalNet: true`** (tv-studio, other). Corporate / film / remote omit the slot until the operator uses + NETWORK.
- PCR is the TV-studio control-row default — not a global product string for every show.

#### B. Named targets table (main body)

One table for **all** targets (network + serial). Rows are **named**, not raw OS indices. Names and presence follow §A2 for the active show type.

Columns (fixed widths / min-heights so packets/errors never reflow the row):

| Column | Content |
| --- | --- |
| ON | Checkbox enable (show DMX out) |
| NAME | Editable label from show-type profile (e.g. TV studio: `ETC`, `PCR`, `USB PRO`). Optional NET = empty “name later” slot when profile offers it. |
| KIND | `NET` \| `SERIAL` tag |
| BIND | Resolved live identity: IP + OS ifname, or `COMx` / tty path; `DOWN` / `MISSING` in warn class |
| PROTOCOL | `sACN` / `Art-Net` / `USB PRO` / `OPEN DMX` (serial kinds only Pro/Open) |
| RDM | **Only on RDM-capable targets.** Per-target `ON`/`OFF` (default **OFF**). Reserved column width always (steady layout). **sACN: no control at all** (empty/`—` — RDM over sACN is **permanently out**, not “later”). **Open DMX: no control.** **USB Pro:** primary SPEC path — show toggle. **Art-Net:** capable (ArtRdm/TOD) but **deprioritized** — show toggle when ArtRdm lands; not v1 wire. |
| UNIVERSES | `ALL` or range list (`1-4`, `9`) |
| PKTS / ERR | Monospace counters; reserved width; tooltip = last error |
| VIEW | Per-row **jump to live output** for **this target only** (button `VIEW` / meter glyph). Opens without leaving SETUP Outputs context (drawer, embed, or diagnostics tab scoped to target id). Disabled when unbound / optional empty slot. |
| ⋯ | Row menu: Remap…, Duplicate, Remove |

**Empty state:** “NO OUTPUT TARGETS — ADD NETWORK OR SERIAL” + two primary buttons.

#### B2. Per-target live output view

AC: from each named row, jump to a **real-time DMX/data view for that port / virtual port** (NET or SERIAL) without hunting a global monitor.

| Kind | Live view source | v1 approach |
| --- | --- | --- |
| **NET · sACN** | Reuse existing sACN monitor surface (`/sacn?embed=1`, Look diagnostics sACN tab, `Q.openStatus('sacn')` / `Q.openDiagnostics('sacn')`) | Open monitor **pre-filtered** to this target’s universe set + caption `ETC · 10.101.1.5`. Prefer embed/drawer over full navigation away from Outputs. Engine should expose per-target packet tap when multi-homed (today monitor is global / own-stream). |
| **NET · Art-Net** | No dedicated monitor today | Same UI chrome as sACN grid; feed from that target’s ArtDmx stats + last frame buffer when Art-Net target exists. |
| **SERIAL · Pro/Open** | No serial meter today | New **per-target stream view**: 512-slot levels for the bound universe, refreshed from the USB sender’s last frame (and PKTS/ERR). Not the Enttec widget UI — QLX’s copy of what we last wrote. |

**Rules:** VIEW is scoped by **target id** (role/name + bind), not “all sACN on the box.” Optional empty NET slot: VIEW disabled until named and bound. Keep Outputs page underneath (return / close). Steady layout: VIEW column fixed width like PKTS.

**Add controls** (below table, actbar):

- **+ NETWORK TARGET** → dialog: Name, Protocol (sACN default; Art-Net optional), Bind picker, Universes, Enable; **RDM control only if protocol is Art-Net** (default OFF; never offer for sACN)
- **+ SERIAL TARGET** → dialog: Name, Protocol (`pro` default), Port picker, Universe, Enable; **RDM only if Pro** (default OFF; omit for Open)

#### C. Live OS inventory (secondary panel, same page)

Not a second “page”: a collapsible **DEVICES ON THIS MACHINE** panel.

- **Network:** every IPv4 NIC with name, IP, and whether a named target currently binds it
- **Serial:** every detected port with path, optional USB vendor/product if available, “in use by TARGET X” or free

Used for remap and to show hot-plug arrivals without forcing the operator to rebuild names.

#### D. Profile apply + add flows (same page, compact)

Not hard-coded product names — buttons reflect the **active show-type profile**:

| Control | Creates / ensures |
| --- | --- |
| APPLY PROFILE DEFAULTS | Ensure role rows from §A2 for current `showKind` (labels + optional-slot presence). Idempotent by **role id**. |
| Plant preset (label from profile) | e.g. TV → `ETC`; bind hint `10.0.0.0/8` |
| Control preset (label from profile) | e.g. TV → `PCR`; corporate → `LOBBY` |
| USB PRO SHOW | Role `serial`, protocol pro, universe 1 |
| + OPTIONAL NET… | Only shown when profile `optionalNet: true` (or always available via + NETWORK). Opens name+bind flow — no fixed “VLAN 3” string. |

Do **not** invent a third-network row for profiles that omit it.

#### E. Show-level output fields (link, not duplicate)

Keep rate / source name / priority / strobe on CONFIG (existing). OUTPUTS page shows a one-line read-only echo + “EDIT IN CONFIG” to avoid two sources of truth.

### 2.2 Interaction rules

- Enable/disable (show OUT) is immediate (POST), same as today’s NIC checkbox → `SACN <ip> ON|OFF`
- **RDM ON/OFF is immediate per target** (POST `{ id, rdm: true|false }`) — no restart; flipping OFF must abort any in-flight RDM session on that target and resume show DMX policy for that bind
- Rename is local draft until SAVE TARGET / blur-save via `watchForm` pattern
- Removing a target sends stream-terminated on that bind (network) or stops serial write / optional close
- Status poll ~1–3 s; **do not** rebuild the whole DOM if only counters change (v2 `dataset.k` pattern or patch text nodes)
- Remote iPad / kiosk: read-only or hidden (engine-machine only) — adaptor and NICs are local to the box

### 2.3 Command-line companions (optional v1.1)

Extend station-style verbs for Look:

- `OUTPUT` / `OUTPUT LIST`
- `OUTPUT ETC ON|OFF`
- `OUTPUT ETC RDM ON|OFF`
- `OUTPUT ADD NET …` / `OUTPUT ADD SERIAL …`

Not required for panel v1 if REST is complete.

---

## 3. Data model for named targets

Three layers. Labels like ETC / PCR / optional third net live on **targets**, never as hard-coded NIC indices.

### 3.1 Show file (portable intent — optional thin)

Show declares `showKind` (existing field) and may optionally override role labels. Engine expands the profile (§A2) into role hints:

```json
"showKind": "tv-studio",
"output": {
  "rateHz": 40,
  "sourceName": "QLX",
  "priority": 150,
  "strobe": "lock",
  "roles": [
    { "id": "plant", "label": "ETC", "kind": "net", "protocol": "sacn", "universes": null },
    { "id": "control", "label": "PCR", "kind": "net", "protocol": "sacn", "universes": null },
    { "id": "serial", "label": "USB PRO", "kind": "serial", "protocol": "pro", "universes": [1] }
  ]
}
```

Corporate example would use `"showKind": "corporate"` and control label `LOBBY` (no optionalNet role until added). Roles do not open sockets; machine `outputs.json` owns binds. Existing shows without `roles` remain valid — first Outputs open seeds from `showKind`.

### 3.2 Runtime / machine config (authoritative bind — per PC)

Beside or replacing flat `sacn-out.json`, introduce **`outputs.json`** in the engine data dir (not synced to peer — same rule as today’s sACN out):

```json
{
  "mode": "on",
  "targets": [
    {
      "id": "t_plant",
      "role": "plant",
      "name": "ETC",
      "enabled": true,
      "rdm": false,
      "kind": "net",
      "protocol": "sacn",
      "universes": null,
      "bind": {
        "strategy": "ipv4",
        "ipv4": "10.101.1.5",
        "subnet": "10.0.0.0/8",
        "ifname": null
      }
    },
    {
      "id": "t_control",
      "role": "control",
      "name": "PCR",
      "enabled": true,
      "rdm": false,
      "kind": "net",
      "protocol": "sacn",
      "universes": null,
      "bind": { "strategy": "ipv4", "ipv4": "172.16.4.166", "subnet": null, "ifname": null }
    },
    {
      "id": "t_serial",
      "role": "serial",
      "name": "USB PRO",
      "enabled": true,
      "rdm": false,
      "kind": "serial",
      "protocol": "pro",
      "universes": [1],
      "bind": {
        "strategy": "path",
        "path": "COM3",
        "usbSerial": null
      }
    }
  ]
}
```

`rdm` is **per target**, default `false`, only meaningful when `rdmCapable`. Independent of `enabled`. Engine: **sACN** and **Open DMX** → `rdmCapable: false`, omit/strip `rdm`, **never show a toggle** (permanent — sACN will not get RDM). **Art-Net** → `rdmCapable: true`, deprioritized; **USB Pro** → `rdmCapable: true`, primary SPEC path.

**Migration:** On first load, if only `sacn-out.json` exists, synthesize targets: one per enabled IP named `NIC <ip>`, plus preserve `mode`. Keep writing a compatibility projection to `sacn-out.json` (`nics` = enabled net sACN IPv4s) until station UI is retired.

### 3.3 OS device list (ephemeral)

Returned by API, never persisted as the sole key:

```json
{
  "nics": [{ "name": "eth0", "ip": "10.101.1.5", "up": true }],
  "serial": [{ "path": "COM3", "manufacturer": "FTDI", "serialNumber": "…", "busy": false }]
}
```

Node: `os.networkInterfaces()` + serial list via `serialport` (add dep) or Rust helper.  
Rust: `if_addrs` + `serialport::available_ports()`.

### 3.4 Resolution result (runtime view)

Each target expands to:

```json
{
  "id": "t_etc",
  "name": "ETC",
  "rdmCapable": false,
  "rdm": null,
  "resolved": { "ok": true, "ip": "10.101.1.5", "ifname": "Ethernet 2" },
  "state": "sending",
  "packets": 12044,
  "errors": 0,
  "lastError": null
}
```

or `state: "down" | "unbound" | "error" | "disabled" | "rdm-session"` (serial Pro with RDM ON and an active patch/RDM session holding the port).

---

## 4. Adapter-to-target binding resolution

Build on today’s model: **IPv4 identity** for network (as `outTargets` / `editOutCfg`), extended with named targets and graceful remap.

### 4.1 Network resolution algorithm (per target, each refresh)

1. If `enabled === false` → state `disabled`; no socket.
2. If `bind.ipv4` set and that IP appears in live NIC list → **resolve OK** (today’s path).
3. Else if `bind.subnet` set → pick **exactly one** live NIC whose IP is in subnet; if multiple, state `ambiguous` and do not auto-bind (operator Remap).
4. Else if `bind.ifname` set → match OS name (last resort; warn on Windows that names churn).
5. Else → `unbound` (configured but no live match) — **keep the target**; show DOWN/MISSING like today’s missing IP rows; **do not** steal another NIC.
6. When a previously missing `ipv4` reappears → re-open socket (today’s 5 s poll).

**Art-Net:** v1 resolves bind the same way for **source** interface if/when per-NIC bind is added; until then Art-Net may use OS route but still appears as a named target with dest IP in protocol options (`dest` field). Prefer unicast dest on control-room targets.

**Universe filter:** Sender for that target emits only listed universes (`null` = all show universes). Enables “ETC gets 1–4, control room gets a mirror subset” without a second engine.

### 4.2 Serial resolution

1. If `bind.path` exists in `available_ports` → open/keep.
2. Else if `bind.usbSerial` (from Pro label 0x0A / OS serial) matches a port → update path and open (hot-plug remap).
3. Else → `down`; stop sending; **do not** auto-pick another COM port (wrong universe risk).
4. Hot-plug: poll ports every few seconds; on appear matching path/serial, reopen; on disappear, mark DOWN and clear last frame cache.

### 4.3 Conflict rules

- Two targets must not resolve to the **same NIC IP** with overlapping universes + same protocol (reject save).
- Two serial targets must not share the same path.
- When `rdm === true` on a SERIAL Pro target and a patch-wizard (or Outputs-initiated) RDM session is active, that path is exclusive-locked — **show DMX (label 6) pauses** on that target only; other targets keep sending.
- `rdm: false` must clear any session on that target immediately (AC kill-switch).

### 4.4 Remap UX

“Remap…” opens the live device list filtered by kind; choosing a NIC writes `bind.ipv4` (+ clears stale ifname); choosing a COM writes `bind.path`. Name unchanged — **ETC stays ETC** when the laptop docks and 10.x moves from USB-NIC to PCIe.

---

## 5. Serial output handling (delta on top of network work)

### 5.1 Already in tree

- Enttec Pro frame builder + Open DMX break path (`rust/src/usb_dmx.rs`)
- Single-path CLI wiring in Rust `server.rs`
- Spec for multi-port `UsbProPort` + RDM session lock (not built)

### 5.2 What serial requires beyond network-adapter work

| Work item | Why it is extra |
| --- | --- |
| Port enumeration API | NICs already listed; serial has **no** list API; `available_ports` unused and crate features currently strip OS enum helpers |
| Node serial backend | Network sACN exists in Node; USB DMX does **not** — need Node parity or document Rust-only gap |
| Open/close lifecycle | Network sockets already hot-rebind; serial open is start-once today |
| Protocol picker Pro vs Open | No network analogue; Open unsuitable for future RDM |
| Single-universe (v1) vs multi | Widget may be one universe per path; Pro MK2 dual-port later |
| Hot-plug + path renumbering | Windows COM numbers move; need serialNumber strategy |
| Exclusive lock vs RDM | Per-target `rdm` flag + session pause of label 6; patch-wizard must honor Outputs kill-switch |
| Timing / keepalive | Spec notes keepalive or close-when-disabled (`2026-12-10-hybrid-universe-refresh.md`) |

### 5.3 Panel UI for serial (same OUTPUTS table)

Serial rows use the same columns; PROTOCOL shows `USB PRO` / `OPEN DMX`; BIND shows path; UNIVERSES single value in v1. Add-serial dialog as in §2.1. Inventory panel lists free vs busy ports.

### 5.4 Serial v1 API sketch

- `GET /api/outputs/devices` → `{ nics, serial }`
- `GET /api/outputs` → mode + targets + resolution
- `POST /api/outputs` → edit mode / add / patch / remove target (mirrors `editOutCfg` style)
- `POST /api/outputs/:id/remap` → `{ ipv4 }` or `{ path }`
- `GET /api/outputs/:id/live` → `{ universes, frames, packets, errors, protocol, bind }` last frames for VIEW (WS optional later)

Engine applies: for serial targets, map to `UsbDmxSender`-style writers keyed by target id (multi-map, not `Option<one>`).

---

## 6. API / engine changes

### 6.1 Prefer look engine as panel host

Look UI is served by the engine. Implement `/api/outputs*` on **Node `src/look/server.js` and Rust look/server**, with shared semantics. Station `/api/sacn/out` remains until migrated; implement a thin adapter so old clients still work.

### 6.2 Sender stack changes

1. **Generalize multi-homed sACN** from station `SacnSender` into look output (replace single-socket `SacnOutput` or wrap it with per-target sockets).
2. **Art-Net:** optional per named target; start with CLI parity + runtime enable; Node port of `artnet.rs` logic.
3. **USB DMX:** multi-target map; list/open/close; Node port using `serialport`.
4. **Fan-out:** For each tick, for each enabled resolved target, send the universe subset with the right backend.

### 6.3 SEA vs Tauri

No Tauri-only device APIs in v1. Engine process (SEA child or bare SEA) owns listing and I/O. About → PORTS can later summarize output target counts; not required for v1.

---

## 7. Implementation plan

### 7.1 Steps (dependencies → delivery)

| Step | Work | Effort | Depends on |
| --- | --- | --- | --- |
| 0 | Lock model: `outputs.json` schema (`enabled`, **`rdm`**, bind, protocol) + migration from `sacn-out.json` | **S** | — |
| 1 | Engine: resolve + multi-homed sACN for **look** (Node), parity tests vs station behavior | **M** | 0 |
| 2 | Rust look/station: same resolve + look multi-NIC | **M** | 0–1 |
| 3 | REST `GET/POST /api/outputs` + devices list (NICs only first); include `rdm` / `rdmCapable` / `rdmReason` in view | **S** | 1 |
| 4 | Look UI OUTPUTS page: show-type profile caption + network targets + **per-row RDM** + **VIEW** jump + Apply profile defaults | **M** | 3 |
| 4b | Per-target live view: reuse `/sacn?embed=1` / diagnostics for sACN targets (filter by target universes); `GET /api/outputs/:id/live` | **M** | 3–4 |
| 5 | Art-Net as optional net protocol on a target (Rust + Node); RDM toggle capable-but-unwired until ArtRdm; Art-Net VIEW uses live API | **M** | 1–3 |
| 6 | Serial: enumerate ports; multi `UsbDmxSender`; API; UI rows; RDM toggle (Open forced off); serial VIEW from last frame | **M** | 3–4 |
| 7 | Node serial parity | **M** | 6 |
| 8 | Hot-plug polish, usbSerial sticky bind, command-line verbs incl. `OUTPUT … RDM ON\|OFF` | **S–M** | 6 |
| 9 | Retire/bridge station `drawSacnOut` to new API | **S** | 4 |
| 10 | **Wire RDM runtime** to `rdm` flag (USB Pro session first; Art-Net later); kill-switch aborts session | **L** | 6 + RDM session plan |

**Network-only v1 (recommended cut):** steps **0–4** + **4b** (RDM column + VIEW for sACN via existing monitor embed; schema live).  
**Serial delta:** steps **6–8** (+7 if Node parity) including serial live frame view.  
**RDM wire-up:** step **10** — separate from Outputs UI v1; do not block the panel on RDM code.

### 7.2 Recommended v1 vs later

**v1 (ship):**

- One OUTPUTS panel with **named network targets**
- Multi-homed sACN in look engine (Node + Rust)
- Enable/disable, add/remove, remap, show-type profile defaults (+ optional net when profile needs it)
- **Per-target RDM ON/OFF** + **`rdm` in `outputs.json`** (default OFF)
- **Per-row VIEW** → live output for that target (sACN: reuse monitor embed filtered; serial: last-frame grid when serial lands)
- `outputs.json` + migration from `sacn-out.json`
- Live NIC inventory + DOWN/MISSING states
- Steady status columns (including reserved RDM column)

**v1 serial add-on (same panel, second slice):**

- Named serial targets, Pro default, single universe, port list, enable/disable, hot-plug path match
- Same per-target RDM toggle (Open: forced OFF / disabled)
- Rust first acceptable **only** if Node look is not the production wire yet; otherwise include Node in the same slice

**Later:**

- **Wire** USB Pro RDM session to `rdm === true` (patch wizard + Outputs kill-switch)
- Art-Net RDM when `rdm` on Art-Net targets
- Art-Net per-target dest + source bind
- Pro MK2 dual-port as two targets
- Sticky USB serialNumber bind via Pro label 0x0A
- Per-universe different protocols on one NIC
- VLAN tagging from the app (see risks — usually OS/switch, not QLX)

### 7.3 Risks

| Risk | Mitigation |
| --- | --- |
| **Multicast routing** | Keep per-NIC sockets + `IP_MULTICAST_IF` (proven); never assume one default route reaches ETC and control room |
| **Interface index / IP change** | Resolve by stored IPv4 + optional subnet; never by OS index; Remap UX when DHCP moves off subnet |
| **Windows adapter names** | Display-only; bind key = IPv4 (and serial path/serialNumber) |
| **VLAN tagging vs physical NIC** | App binds L3 IPv4 on interfaces the OS already exposes; 802.1Q tagging stays OS/driver/switch — document that a “third VLAN” may need a third addressable interface (NIC, VLAN virtual adapter, or USB-Ethernet), not a QLX tag field in v1 |
| **Wrong COM auto-pick** | Never auto-bind a new path without name/serial match; DOWN until Remap |
| **Node vs Rust drift** | Shared JSON fixtures + parity tests for `/api/outputs` (extend `tools/parity.js` ideas) |
| **Open DMX timing on Windows** | Default Pro; warn in UI when Open selected |
| **SEA listing** | Implement in engine, not Tauri IPC |
| **RDM plant trouble** | Default `rdm: false` per target; kill-switch without restart; never imply sACN RDM; Art-Net RDM capable but do not prioritize over USB Pro |
| **RDM UI before runtime** | Persist flag + `rdmCapable`; avoid “ON but nothing happens” — status text `RDM OFF` / `RDM ARMED (NO ENGINE YET)` / later `RDM SESSION` |
| **Show vs RDM collision** | SERIAL Pro: pause label 6 only while session active; NET Art-Net: define mute policy before enabling ArtRdm |

### 7.4 Effort in plain language

- **Network-named-targets v1:** about **two medium** engine slices (Node look multi-NIC + Rust parity) and **one medium** UI page — roughly a focused multi-step feature; larger than a single API tweak because look output must catch up to station multi-homing. **Per-target RDM column/schema in this cut is small (S)** — UI + persist only.
- **Serial on top:** about **one additional medium** engine/UI slice (list + multi-open + panel rows), plus **Node parity** if required — roughly **+40–60%** on top of network-only v1.
- **Wiring RDM runtime** (step 10): **large**, dominated by USB Pro session + hardware validation — not part of Outputs UI v1 cost.

---

## 8. RDM / passthrough + per-target toggle

**AC (product):** RDM causes many problems in practice — operators must **toggle RDM freely per named target** (NET and SERIAL), not a global switch, and kill it **without restarting**.

### 8.1 Facts today (code + status)

| Path | Show DMX out | RDM capable? | Today / plan |
| --- | --- | --- | --- |
| **sACN** | Yes | **No — permanently** | No RDM control in UI (not a disabled “later” toggle). Will **never** do RDM over sACN. |
| **Art-Net** | Yes (Rust CLI ArtDmx) | **Yes** | Capable (ArtRdm/TOD) but uncommon. **Deprioritized**; toggle when wired; **not v1**. |
| **USB Pro** | Yes (label 6) | **Yes** | **Primary SPEC path.** Runtime not built; Dec 11 session plan. |
| **USB Open** | Yes | **No** | No RDM control in UI. |
| **Fixture packs** | N/A | Metadata only | Not discovery. |

**RDM runtime is not built.** Show the RDM toggle **only** on capable targets (USB Pro now-as-armed; Art-Net when ArtRdm lands). sACN/Open: column cell empty/`—`.

### 8.2 Product control (this design — panel + schema now)

| Rule | Detail |
| --- | --- |
| **Per-target `rdm`** | Each named target has its own RDM ON/OFF. Not global. Default **OFF**. |
| **Independent of OUT** | `enabled` (show DMX) and `rdm` are separate — keep feeding levels while RDM is killed. |
| **Immediate** | Toggle persists to `outputs.json` and takes effect without process restart. |
| **v1 behavior** | UI + API + disk **ship with the Outputs panel**. Until RDM runtime lands, ON means “armed / allow RDM on this target when engine supports it”; OFF means “deny / abort.” Show clear status so operators know when the engine cannot yet act. |
| **Wire-up later** | Step 10 binds the flag to real sessions (USB Pro first). |

### 8.3 What per-target RDM requires in binding + output layers

| Protocol | `rdmCapable` | UI | Priority | Behavior when wired |
| --- | --- | --- | --- | --- |
| **sACN** | **false** | **No control** (permanent) | — | Never RDM. |
| **Art-Net** | **true** | Toggle (default OFF) when ArtRdm exists | **Low** | ArtRdm/TOD; not v1. |
| **USB Pro** | **true** | Toggle (default OFF) | **Primary** | Session; pause label 6; kill-switch OFF resumes show. |
| **Open DMX** | **false** | **No control** | — | Never RDM. |

**Binding layer:** `rdm` is stored on the target next to `bind` / `protocol`. Resolution does not change IP/path matching; it gates whether the output layer may enter RDM mode on a resolved bind.

**Output layer:**

- Show path unchanged when `rdm === false`.
- SERIAL Pro + active session: exclusive port lock; other targets keep sending.
- Turning RDM OFF mid-session must be safe under PIN (same as other Setup posts).
- No “RDM over sACN” path — **ever** (permanent product ruling).

**Passthrough vs controller:** Outputs toggle is an **allow/deny + kill-switch**, not a foreign-controller bridge. QLX-as-controller stays primarily SETUP→PATCH (USB Pro). True network passthrough (bridge third-party RDM ↔ plant) remains a separate design if AC opens it.

### 8.3b Background — ETC Ethernet RDM ≠ sACN (informational only)

> **Source note:** Blog-sourced; **currency unverified.** Does **not** change Outputs panel RDM rulings. Kept here so operators don’t confuse Eos “RDM over Ethernet” with sACN E1.31.

- ETC’s Ethernet path for RDM is described as using **ACN (ANSI E1.17)**, **not** **sACN (ANSI E1.31)**. Streaming ACN carries DMX levels; it is not the RDM transport in that picture.
- ACN is an open standard, but implementing a full ACN stack is hard; ETC has a commercial implementation (Eos / Net3 ecosystem).
- Getting real **E1.20 RDM** from an ETC console over Ethernet typically still needs a **Net3 RDM gateway** (or equivalent) with **RDM enabled** on that gateway — console ↔ ACN/network ↔ gateway ↔ RS-485 segment — not “turn on RDM on a sACN universe.”

**Cross-link (Luminex plant research, informational only):** Primary Luminex docs show **LumiNode** Ethernet RDM as **Art-Net ArtRDM/ArtTOD** (not ACN E1.17, not sACN RDM); **GigaCore** is a switch, not an RDM gateway; Art-Net RDM can run **concurrently** with sACN levels on the same node (docs-based). See [`luminex-rdm-ethernet-research.md`](./luminex-rdm-ethernet-research.md). Does **not** change the rulings below.

**Also:** forum / Google search scrap notes — [`rdm-forum-google-search-notes.md`](./rdm-forum-google-search-notes.md) (informational; no ruling changes).

**QLX Outputs implication (unchanged):** sACN targets never get an RDM control. USB Pro remains the planned primary QLX RDM path; Art-Net remains capable but deprioritized; Open DMX never. **LumiNode** = Ethernet **Art-Net RDM** path in plant research (not sACN RDM).

### 8.3c Background — sACN levels + Art-Net RDM; RDMnet (informational only)

> **Source note:** Blog — Michael Howden; **currency unverified.** Informational only. Does **not** change Outputs panel RDM rulings or board capability UI.

- Plants can run **sACN** for show levels and **Art-Net RDM** for discovery/addressing **together**. Node/process engines may need explicit **merge** (or multi-protocol) configuration so level and RDM paths do not fight.
- The open standard’s intended RDM-over-IP successor/equivalent is **RDMnet (ANSI E1.33)** — generally described as better / more flexible than Art-Net RDM, but **poorly supported** in the field (currency unverified).
- Aligns with Luminex plant research: LumiNode documents concurrent sACN (levels) + ArtRDM (RDM); see [`luminex-rdm-ethernet-research.md`](./luminex-rdm-ethernet-research.md).

**QLX Outputs implication (unchanged):**

| Ruling | Status |
| --- | --- |
| sACN | **Never** RDM (no control) |
| Art-Net | Capable, **deprioritized** |
| USB Pro | **Planned** primary SPEC path |
| Open DMX | Never |
| LumiNode / Ethernet plant RDM | **Art-Net ArtRdm** path — not sACN RDM; does not unlock sACN RDM on Outputs |

### 8.4 Today vs planned (summary)

| Item | Today | Planned |
| --- | --- | --- |
| Show multi-NIC sACN (station) | Yes | Port into Look + named targets |
| USB Pro / Open show out | Rust CLI one path | Multi named serial targets |
| Art-Net ArtDmx | Rust CLI | Named NET protocol option |
| RDM E1.20 / ArtRdm | **Not built** | USB Pro = primary SPEC path; Art-Net RDM capable but deprioritized |
| Per-target RDM toggle | **Not in UI** | **In Outputs panel + `outputs.json` from v1** (wire later) |
| RDM passthrough bridge | No | Not implied by this toggle |

### 8.5 Out of scope for Outputs v1 (RDM-related)

- Implementing RDM discover / IDENTIFY / SET **inside** the OUTPUTS page (wizard stays elsewhere)
- **Any** RDM over sACN (permanent non-goal — not deferred)
- Enabling RDM on Open DMX
- Full foreign-controller passthrough bridge
- Requiring RDM runtime before shipping the Outputs panel / `rdm` field

---

## 9. Out of scope for v1 (non-RDM)

- ETC Gadget II proprietary protocol (needs separate spike)
- App-driven **802.1Q VLAN create/tag**
- Sidus Bluetooth / CRMX direct (still sACN/Art-Net to a bridge)
- Per-target FX engine or non-show DMX path
- Driving outputs from the remote iPad
- Automatic steal of a free NIC when the named bind is down
- Multi-universe Open DMX bitbang performance tuning

---

## 10. Concrete design summary (checklist)

1. **One SETUP → OUTPUTS panel** — named target rows for NET + SERIAL; not two pages.
2. **Names come from show-type profile** (tv-studio → ETC/PCR/USB PRO; corporate → ETC/LOBBY/…); third NET only if profile needs it — OS IPs/COM paths are bind fields underneath.
3. **Resolution** extends today’s IPv4 `sacn-out` model with subnet/remap and serial path/serialNumber; missing ≠ delete.
4. **Look engine must grow multi-homed sACN** (station already has it); panel talks engine HTTP.
5. **`outputs.json` per machine** includes per-target **`rdm`** (default false) + optional show `output.roles`; migrate `sacn-out.json`.
6. **RDM toggle only on capable targets** (default OFF) — sACN **never** (no control); Open none; Art-Net capable/deprioritized; USB Pro primary.
7. **Per-row VIEW** → live output for that target (sACN: reuse `/sacn` monitor embed filtered; serial/Art-Net: `/api/outputs/:id/live`).
8. **Serial delta:** enumerate ports, multi-open/close, Pro/Open, hot-plug — absent today except Rust CLI one-shot.
9. **RDM runtime not built today** — UI/schema first; wire USB Pro (then Art-Net) later.
10. **v1:** profile-named targets + look multi-NIC + RDM column + VIEW; serial + RDM wire-up follow.
