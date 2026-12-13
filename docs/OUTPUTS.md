# SETUP > OUTPUTS

Where the look engine's DMX goes, per machine. Design and later steps: [handoff/qlx-multi-adapter-output-panel.md](handoff/qlx-multi-adapter-output-panel.md).

## Built (v1)

| Item | Detail |
| --- | --- |
| Bind store | `outputs.json` in the data folder (`--data`), else beside the show; `--outputs=<file>` names it. Not in the show file, not sent to a pair peer. |
| First start | No `outputs.json`: made from `sacn-out.json` in the same folder (station NIC list) if there is one, else OS ROUTE (as before), or one target on `--iface`. While `sacn-out.json` exists it is kept in step. |
| Targets | Named rows: OS ROUTE, or one IPv4 adapter. Protocol sACN or Art-Net. Universes ALL or a list (`1-4,9`). |
| Show-type names | TV studio: ETC, PCR, optional third network (named when added). Corporate: ETC, LOBBY. Film: ETC, VIDEO VILLAGE. Remote: ETC. Other: PLANT, CONTROL, optional third. Unset: TV studio names. ADD PROFILE ROWS adds missing rows by role, unbound. |
| Bind | By address. Optional subnet (one adapter in it binds; two = AMBIGUOUS). REMAP changes the address, keeps the name. Missing adapter = DOWN; never another adapter. Adapters re-read every 5 s. |
| Sender | One UDP socket per target, bound to its address, multicast interface set; sends only its universes. Removed or OFF target: stream terminated (x3). `--unicast` still applies (per socket). |
| Mode | ON; BACKUP (sACN at 10 below show priority, Art-Net held); OFF (nothing sent). |
| Conflicts | Two enabled targets on one adapter with one protocol and a shared universe: refused. |
| RDM | Per target, OFF by default. Only on RDM-capable protocols: Art-Net. sACN: no switch, ever. No RDM engine yet: ON shows ARMED. |
| LIVE | Per row: last frame sent to that target, 512 slots per universe, 2 Hz. |
| API | `GET /api/outputs` (view), `GET /api/outputs/devices`, `GET /api/outputs/live?id=`, `POST /api/outputs` `{ set: op }` (Setup PIN). Ops: `{mode}`, `{applyProfile: true}`, `{add: {name, protocol, ipv4, universes, role, dest, route}}`, `{id, set: {name, enabled, protocol, universes, subnet, dest, rdm}}`, `{id, remap: {ipv4}}`, `{id, remove: true}`. |

## Not built yet

- Serial targets (USB Pro / Open DMX): port list, multi-open, hot-plug.
- Rust engine multi-homing (`rust/src/look`): Node only in v1.
- RDM runtime (USB Pro session first), Art-Net RDM.
- `OUTPUT …` command-line verbs; station `/api/sacn/out` bridged to this API.
