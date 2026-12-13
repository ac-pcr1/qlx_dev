# Agent handoff — Outputs panel, RDM, quota, writing rule

**Audience:** next acting agent  
**Project store:** `/cursor/stores/bc-7aa59b10-f1ff-4610-afb8-c80716dc84c1/`  
**Date:** 2026-12-12 (America/Los_Angeles)  
**Status tags:** `designed-not-built` · `researched-not-acted` · `ruling`

---

## Part 1 — SETUP Outputs panel (`designed-not-built`)

One Look panel: **SETUP → OUTPUTS**. Not implemented in product code.

| Item | Fact | Tag |
| --- | --- | --- |
| Named NET targets | ETC (10.x plant), PCR / control-room (name from show-type profile), optional third VLAN as **addable named slot** (not a fixed row) | designed-not-built |
| Named SERIAL targets | USB/serial DMX as named controllable targets | designed-not-built |
| Per-target RDM | Independent ON/OFF; **default OFF**; only on capable protocols | designed-not-built |
| Show-type profiles | TV studio → default **PCR**; corporate → default **Lobby** (or like); third NET slot only when profile needs it | designed-not-built |
| Per-row LIVE | Jump to live output view for that target (NET or SERIAL) | designed-not-built |
| Remap | Keeps the **name** when IP or COM moves | designed-not-built |
| Bind store | Machine **`outputs.json`** holds binds (migrate from `sacn-out.json`) | designed-not-built |
| **v1 cut** | Named **network** targets + Look **multi-homed sACN** (Node+Rust) + OUTPUTS UI | designed-not-built |
| Serial delta | Port list, multi-open, hot-plug (~+40–60% on network-only v1) | designed-not-built |

**Board / design**

- Design: `docs/qlx-multi-adapter-output-panel.md`
- Board: `media/qlx-outputs-panel-board.html` (+ `.png`)
- Tracker: Network and serial output panel (KD-81)

**Code today (do not confuse with v1):** Station already multi-homes sACN by IP. Look engine is still **single-iface**. Art-Net + USB DMX are Rust CLI (one path).

---

## Part 2 — RDM rulings (`ruling` / `researched-not-acted`)

| Item | Stance | Tag |
| --- | --- | --- |
| **sACN** | Permanently **no** RDM. No toggle in UI (not “later”). | ruling |
| **Art-Net** | RDM-**capable**; **low priority** (packet interleaving; thin tooling). | ruling |
| **USB Pro** | Planned **real** RDM path via SPECs; runtime not built. | ruling |
| **Open DMX** | Not capable; never RDM. | ruling |
| **LumiNode** | No ACN E1.17 (Net3 territory). Does **Art-Net RDM**; can carry **sACN** at the same time (merge may be needed). | researched-not-acted |
| **GigaCore** | Switch only — not an RDM gateway. | researched-not-acted |
| **Station Ethernet RDM** | Partial path: **Art-Net → LumiNode** (not Net3-on-Luminex). | researched-not-acted |
| **RDMnet E1.33** | Informational: better RDM-over-IP; thin support. | researched-not-acted |
| **Net3 gateway blog** | ETC Ethernet RDM via ACN E1.17 + Net3 gateway — **blog-sourced, unverified**. Does not change sACN never. | researched-not-acted |
| **Per-target RDM toggles** | Only on capable targets; default OFF. | ruling |

**Research docs:** `docs/luminex-rdm-ethernet-research.md`, `docs/rdm-forum-google-search-notes.md`, RDM §§ in Outputs design.

---

## Part 3 — Local agents and quota (`researched-not-acted`)

| Item | Fact | Tag |
| --- | --- | --- |
| Self-hosted workers | Already exist: **QLX on TEdev0**, **kgo-3d on OW-CASF-HAYA1** | researched-not-acted |
| How to run | `agent login` → `cd` repo → `agent worker start` | researched-not-acted |
| Inference | Tools local; **models stay Cursor cloud** — quota still applies | researched-not-acted |
| Library / chat | Stay in this **cloud Project**; do not move to the PC | researched-not-acted |
| Quota paths | (1) raise on-demand spend (2) upgrade plan (3) cheaper included models (4) desktop Agent + **BYOK** | researched-not-acted |
| Local-model Cloud Agents | **Not supported** | researched-not-acted |

**Library notes:** `docs/cursor-quota-summary.md`, `docs/cursor-cloud-agent-quota-options.md`, `docs/local-agent-environment-setup.md`

---

## Part 4 — Writing rule (`ruling`)

| Item | Fact | Tag |
| --- | --- | --- |
| STE100 | All Project writing: **≥50%** ASD-STE100. When content calls for it (procedures, status, design facts, operator copy): **85–90%**. | ruling |
| History | Not in preferences before 2026-12-12; only used on a few answers. Now in `preferences.md`. | ruling |

---

## Start here

**Acting agent: start with SETUP Outputs panel v1 implementation** (named network targets + Look multi-homed sACN + OUTPUTS UI per design doc).
