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
| Priority | sACN only. Show priority per universe (SHOW column, saved in the show, both pair copies). Per-target PRIORITY (this machine, blank = SHOW) overrides it; targets on one universe with different priorities each get their own packet. Standby offset (pair follower, or mode BACKUP) is the larger of the two, never both. |
| Other console | OTHER CONSOLE name + priority (e.g. EOS 90). The PRIORITY table shows LIVE and STANDBY per universe and warns at or below it. |
| KILL | KILL OUTPUT (Setup PIN, confirm): STOP SENDING (default, receivers hold until the sACN timeout) or STREAM TERMINATED (3 packets per universe, receivers drop at once). Nothing sent, Art-Net included, until RELEASE; kept in `outputs.json` over a restart. On a pair: both copies, no takeover (docs/PAIR.md section 7). |
| Conflicts | Two enabled targets on one adapter with one protocol and a shared universe: refused. |
| RDM | Per target, OFF by default. Only on RDM-capable protocols: Art-Net. sACN: no switch, ever. No RDM engine yet: ON shows ARMED. |
| LIVE | Per row: last frame sent to that target, 512 slots per universe, 2 Hz. |
| API | `GET /api/outputs` (view), `GET /api/outputs/devices`, `GET /api/outputs/live?id=`, `POST /api/outputs` `{ set: op }` (Setup PIN). Ops: `{mode}`, `{applyProfile: true}`, `{other: {name, priority} \| null}`, `{add: {name, protocol, ipv4, universes, role, dest, route}}`, `{id, set: {name, enabled, protocol, universes, subnet, dest, rdm, priority}}`, `{id, remap: {ipv4}}`, `{id, remove: true}`. `POST /api/outputs/kill` `{how: stop\|terminate}`, `POST /api/outputs/release` (Setup PIN). The view adds `plan`, `pairOffset`, `backupOffset`, `output`. |

## Not built yet

- Serial targets (USB Pro / Open DMX): port list, multi-open, hot-plug.
- Rust engine multi-homing (`rust/src/look`): Node only in v1.
- RDM runtime (USB Pro session first), Art-Net RDM.
- `OUTPUT …` command-line verbs; station `/api/sacn/out` bridged to this API.
