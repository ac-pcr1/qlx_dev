---
cursor:
  subagentId: "bc-83373ff8-f8a3-5eab-968c-80a21cc4334d"
---

# Luminex RDM over Ethernet research

**Status:** Research only (no QLX code).  
**Question (AC):** Do Luminex nodes (LumiNode / GigaCore / other Luminex network products) support RDM over Ethernet, specifically **ACN E1.17** RDM passthrough? Compare to ETC Net3 RDM gateway (blog-sourced: Ethernet RDM uses **ACN E1.17**, not **sACN E1.31**; console → Net3 gateway → E1.20 on copper).  
**Add-on (AC):** Can Luminex run **RDM over Art-Net** while the same node also carries **sACN**, concurrently?  
**Date researched:** 2026-12-13 (UTC) / evening of 2026-12-12 America/Los_Angeles.  
**Method:** WebSearch + WebFetch of primary Luminex manuals, product pages, KB; ETC primary + community sources for Net3 comparison.

Related QLX design context (rulings unchanged by this note): [`qlx-multi-adapter-output-panel.md`](./qlx-multi-adapter-output-panel.md) §8 / §8.3b (ETC ACN ≠ sACN) / §8.3c (Howden: sACN levels + Art-Net RDM together; **RDMnet E1.33** better but poorly supported — blog, currency unverified).

---

## Verdict (short)

| Claim | Finding | Confidence |
| --- | --- | --- |
| Luminex **ACN E1.17** RDM passthrough | **No evidence** in primary specs/manuals. Ethernet protocol lists never include ANSI E1.17 / Net3 / ACN suite RDM. | **High** (absence across product sheets + manuals) |
| Luminex **RDM over sACN (E1.31)** | **No.** sACN listed for DMX levels only; RDM network path documented as **ArtRDM / ArtTOD**. | **High** |
| Luminex **RDM over Art-Net** | **Yes** on **LumiNode** family: Art-Net ArtRDM/ArtTOD ↔ E1.20 on DMX ports. Marketing explicitly: consoles / software **“supporting ArtNet RDM”**. | **High** |
| **GigaCore** as RDM gateway | **No.** GigaCore is an AV Ethernet **switch** (carries Art-Net/sACN/etc. as traffic). RDM gateway function is on **LumiNode**, not the switch. | **High** |
| **LumiCore** RDM | **No DMX/RDM ports.** Network protocol router/merger only (Art-Net, sACN, …). | **High** |
| **Concurrent** Art-Net RDM + sACN on same LumiNode | **Yes, by design docs:** process engines may use Art-Net and sACN **at the same time**; RDM network path remains ArtRDM (independent of whether show levels are sACN). | **Medium–High** (manual wording strong; not lab-verified here) |
| QLX station Ethernet RDM via Luminex plant | **Partial** — viable only as **Art-Net ArtRdm** to LumiNode DMX/RDM ports; **not** Net3/E1.17-compatible; does **not** unlock sACN RDM. | Recommendation below |

---

## What each Luminex product does for RDM

### LumiNode (1 / 2 / 4 / 8-IP / 12 / 12 RJ45, …)

**Role:** Ethernet ↔ DMX/RDM processing node (process engines: convert, merge, route).

**On copper (DMX ports):**

- DMX512 / DMX512-A  
- **RDM ANSI E1.20-2010** per port (enable RDM; adaptive discovery; interweaving; force discovery)  
- Ports configurable in/out; optical + galvanic isolation  

**On Ethernet (documented protocols):**

- **Art-Net™ (1–4)** including **ArtRDM / ArtTOD** for RDM over the network  
- **sACN ANSI E1.31** (levels / streaming DMX)  
- RTTrPL (BlackTraX), KiNET v1/v2  
- **Not listed:** ANSI E1.17 ACN, Net3, RDMnet (E1.33)

**RDM-over-network mechanism (primary manuals):**

- Port setting **Enable RDM** — “allows RDM traffic to be transported to or from an outlet over the network and back.”  
- **ArtRDM universe** — “universe which is used for **ArtTOD** and **ArtRDM** packets,” defaulting to the Art-Net universe of the first Art-Net input of the process engine.  
- **RDM Controller IP** — optional lock so only one IP may make RDM changes (`0.0.0.0` = any).  
- Product page: *“LumiNet Monitor and other third party RDM software or lighting consoles (**supporting ArtNet RDM**) can make use of the full RDM functionality.”*

**Implication:** Network RDM on Luminex gateways is an **Art-Net RDM** path, not ACN E1.17 and not sACN.

### GigaCore (10 / 12 / 14R / 16t / 16RFO / …)

**Role:** Managed AV Ethernet **switch** (Groups/VLANs, PoE options, RLinkX on some models).

**Supported “protocols” in switch marketing/specs:** Dante, sACN, Art-Net, MA-Net2, Q-LAN, etc. as **traffic classes** the switch is tuned to carry — **not** DMX/RDM endpoint conversion.

**RDM:** No DMX ports, no ArtRDM gateway, no E1.17 RDM gateway in primary GigaCore materials reviewed. A Luminex plant that does Ethernet↔E1.20 RDM uses **LumiNode** (on GigaCore fabric), not GigaCore itself.

### LumiCore

**Role:** Network-only processor (no XLR/RJ45-DMX). Specs: **DMX/RDM connectivity: None.** Ethernet: Art-Net, sACN, RTTrPL, KiNET. Not an RDM copper gateway.

### Other

No primary Luminex source found advertising **ANSI E1.17** or **RDMnet (E1.33)** on these families (as of this research pass). Flag: firmware/roadmap could change — re-check Luminex release notes if a later SKU claims E1.17/E1.33.

**Community / blog context (not Luminex primary; currency unverified):** Michael Howden notes that **sACN show levels + Art-Net RDM** can run together (may need node **merge**/multi-protocol setup), and that **RDMnet (E1.33)** is the standards-track RDM-over-IP path — more flexible than Art-Net RDM but **poorly supported**. Captured for QLX Outputs background in [`qlx-multi-adapter-output-panel.md`](./qlx-multi-adapter-output-panel.md) §8.3c. Does **not** change QLX rulings (sACN never RDM; Art-Net capable/deprioritized; USB Pro planned; LumiNode = Art-Net RDM Ethernet path).

---

## Concurrent Art-Net RDM + sACN (AC add)

### What the manuals say

1. **Same process engine, multiple protocols at once (levels):**  
   LumiNode user manuals (e.g. LumiNode 2/4 rev 2.4.1): when configuring engine **output**, choose “DMX, Art-Net, sACN, KiNET **or any combination** of the four … **The four types of output can be used at the same time**.” Inputs similarly allow Art-Net and/or sACN (and others) depending on mode.

2. **RDM network path is Art-Net-specific:**  
   Per-port **ArtRDM universe** drives ArtTOD/ArtRDM. Marketing ties third-party control to **ArtNet RDM**, not sACN RDM.

3. **Practical plant pattern (Luminex KB — RoboSpot):**  
   Levels may be Art-Net **or** sACN between nodes; operators are told to note / match the **artRDM universe** and enable RDM on both ends. That separates **level transport** from **RDM transport** and still uses ArtRDM for RDM even in mixed Art-Net/sACN setups.

4. **GigaCore:** As a switch, concurrent Art-Net + sACN (+ ArtRDM UDP) on the same VLAN/Group is normal IP multicast/unicast coexistence — subject to usual AV network hygiene (IGMP, Groups). The switch does not “do RDM”; it forwards frames.

### Working model (research inference)

| Traffic | Typical protocol on Luminex node | Concurrent with the other? |
| --- | --- | --- |
| Show DMX levels Ethernet → node → fixtures | **sACN E1.31** *and/or* Art-Net ArtDmx | Yes (manual: multi-protocol I/O) |
| RDM controller ↔ node ↔ E1.20 on DMX | **Art-Net ArtRDM / ArtTOD** | Yes alongside sACN levels (docs-based) |
| RDM inside sACN | — | **No** (not a Luminex feature; aligns with QLX “no sACN RDM”) |

### Caveats / uncertainty (concurrency)

- **Not lab-tested** in this pass (no packet capture / LumiNode on the bench).  
- Default ArtRDM universe tracks the **first Art-Net input** of the process engine. If a port’s show path is **sACN-only** with **no** Art-Net input configured, operators must **explicitly set ArtRDM universe** so a controller can address ArtRDM — exact UI behavior when zero Art-Net inputs exist is **not fully spelled out** in the excerpted manuals (**Medium** confidence on edge case).  
- RoboSpot KB notes Art-Net universe **0** conflicts in some co-located setups (firmware-dependent) — operational footgun, not a protocol ban.  
- RDM Controller IP, interweaving off for some devices, FPS ≤ 34 for interweaving, redundant-slave disables RDM — all still apply when sACN is also live.

---

## vs ETC Net3 RDM gateway

| Dimension | ETC Net3 DMX/RDM gateway | Luminex LumiNode |
| --- | --- | --- |
| Show levels over Ethernet | **sACN (E1.31)** (and Net3 ecosystem) | **sACN and/or Art-Net** |
| RDM over Ethernet | **ACN E1.17** (Eos/Concert ↔ gateway); **not** “RDM inside sACN” | **Art-Net ArtRDM/ArtTOD**; **not** E1.17 |
| Copper RDM | E1.20 on gateway DMX ports (RDM enable per port; model caveats on old one-ports) | E1.20 on LumiNode DMX ports (RDM enable per port) |
| Typical path | Console → **ACN** → Net3 gateway → DMX/RDM | Console/tool → **ArtRDM** → LumiNode → DMX/RDM |
| Third-party / open stack | E1.17 stack historically hard; ETC commercial ecosystem | Art-Net RDM more widely documented among third-party tools; still Art-Net-specific |
| Switch fabric | Separate (e.g. ETC/other switches) | Often **GigaCore** + LumiNode |

**Blog / community source for the ETC side (currency unverified; matches ETC product language):** ETC community answer (Marcus Birkin): *“RDM over Ethernet on ETC equipment uses ACN (E1.17 not to be confused with sACN E1.31)… To output real RDM (E1.20) via Ethernet with an ETC Console, you would require a NET3 RDM Gateway (with RDM turned on).”*  
ETC gateway materials separately list **ANSI E1.17** compatibility and **RDM (E1.20)** on copper; release notes: Eos/Ion support “RDM transport over ACN.”

**Cross-ecosystem implication:** A Luminex LumiNode is **not** a drop-in Net3/E1.17 RDM peer. An Eos desk talking Net3 RDM expects a **Net3** gateway; ArtRDM to LumiNode is a **different** Ethernet RDM dialect. Conversely, QLX (or any ArtRdm controller) talking to LumiNode does **not** require implementing E1.17.

---

## Viability for QLX station Ethernet RDM

**Recommendation: Partial — yes for Art-Net ArtRdm + LumiNode; no for E1.17/Net3 or sACN RDM.**

| Approach | Viable with Luminex plant? | Notes for QLX |
| --- | --- | --- |
| Station **sACN** show → LumiNode → DMX | **Yes** | Already QLX primary show path; **no RDM on this path** (permanent Outputs ruling unchanged). |
| Station **Art-Net ArtRdm** → LumiNode → E1.20 | **Yes (docs)** | Matches Luminex’s documented Ethernet RDM; can run **alongside** sACN show traffic on same node/network (**docs-based**). Aligns with Outputs panel: Art-Net `rdmCapable`, deprioritized vs USB Pro. |
| Station **ACN E1.17** RDM like Eos→Net3 | **No** on Luminex gear found | Would need Net3 (or other E1.17) gateways, not LumiNode/GigaCore. |
| Rely on **GigaCore alone** for RDM | **No** | Switch only. |
| Treat Luminex as reason to add **sACN RDM** | **No** | Neither Luminex nor ETC use sACN as the RDM transport in the sources above. |

**Practical QLX takeaway:** Luminex in the plant does **not** create a Net3-style Ethernet RDM requirement. If Ethernet RDM to fixture copper is needed through Luminex nodes, the matching protocol is **Art-Net RDM (ArtRdm/TOD)**, optionally concurrent with **sACN** for levels. USB Pro remains the cleaner primary QLX RDM path; Art-Net RDM stays secondary/deprioritized as already designed.

---

## Source links (prefer primary)

### Luminex

- [LumiNode 4 product page](https://www.luminex.be/products/luminode/luminode-4/) — ArtNet RDM wording; Ethernet protocol list (Art-Net, sACN, …); no E1.17  
- [LumiNode family hub](https://www.luminex.be/products/luminode/)  
- [LumiNode 1 user manual PDF (rev 2.4.1)](https://www.luminex.be/wp-content/uploads/doccenter/User-Manual_LumiNode-1_rev-2.4.1-1.pdf) — Enable RDM, ArtRDM universe, protocol credits (E1.20, E1.31; no E1.17)  
- [LumiNode 2 user manual PDF (rev 2.4.1)](https://www.luminex.be/wp-content/uploads/doccenter/User-Manual_LumiNode-2_rev-2.4.1-1.pdf) — multi-protocol output “at the same time”  
- [LumiNode 4 user manual PDF (rev 2.4.1)](https://www.luminex.be/wp-content/uploads/doccenter/User-Manual_LumiNode-4_rev-2.4.1.pdf) — same RDM + process-engine model  
- [LumiNode 12 user manual PDF (rev 2.4.1)](https://www.luminex.be/wp-content/uploads/doccenter/User-Manual_LumiNode-12_rev-2.4.1.pdf)  
- Spec sheets (examples): [LumiNode 1](https://www.luminex.be/wp-content/uploads/doccenter/Product-specification-sheet-LumiNode-1-v1.0.3.pdf), [LumiNode 2](https://www.luminex.be/wp-content/uploads/doccenter/Product-specification-sheet-LumiNode-2-v1.0.6.pdf), [LumiNode 4](https://luminex.be/wp-content/uploads/doccenter/Product-specification-sheet-LumiNode-4-v1.0.3.pdf), [LumiNode 12 RJ45](https://www.luminex.be/wp-content/uploads/doccenter/Product-specification-sheet-LumiNode-12-RJ45-v1.0.6.pdf), [LumiNode 8-IP](https://www.luminex.be/wp-content/uploads/2025/02/Product-specification-sheet-LumiNode-8-IP-v1.0.0.pdf)  
- [LumiCore product page](https://www.luminex.be/products/lumicore/) — no DMX/RDM connectivity  
- [GigaCore range product specs PDF](https://www.luminex.be/wp-content/uploads/doccenter/Product-specification-sheet-GigaCore-v4.0.0-1.pdf) — switch; sACN/Art-Net as supported traffic  
- [GigaCore 10 user manual](https://www.luminex.be/wp-content/uploads/doccenter/GigaCore_10_User_Manual-rev-2.8.5.pdf)  
- [KB: LumiNode + Robe RoboSpot](https://support.luminex.be/portal/en/kb/articles/how-to-configure-luminode-to-work-with-robe-robospot-15-3-2024) — Art-Net or sACN for levels; **artRDM universe** for RDM path  

### ETC / comparison

- [ETC community: RDM over network?](https://community.etcconnect.com/networking/f/networking-discussions/17132/rdm-over-network) — E1.17 vs E1.31; Net3 RDM gateway required (blog/community; currency unverified)  
- [DMX/RDM One-Port Gateway features](https://www.etcconnect.com/Products/Legacy/Networking/DMX-RDM-One-Port-Gateway/Features.aspx) — ACN + sACN + RDM  
- [ETC Four-Port Gateway datasheet asset](https://www.etcconnect.com/WorkArea/DownloadAsset.aspx?id=10737478778) — Net3/ACN E1.17 + E1.31 + E1.20  
- [Gateway software 7.1.0 release note](https://www.etcconnect.com/WorkArea/DownloadAsset.aspx?id=10737500881) — RDM over ACN; ACN E1.17 / sACN E1.31 compatibility  
- [RDM settings for Net3 gateways](https://support.etcconnect.com/ETC/Networking/Gateway_Configuration_Editor/RDM_Settings_for_Net3_Gateways)  
- [Eos control protocols overview](https://www.etcconnect.com/webdocs/Controls/EosFamilyOnlineHelp/en/Content/03_Eos_System_Requirements_and_Setup/Eos_Networking_Overview/Network_Protocols/Control_Protocols.htm) — ACN vs sACN vs Art-Net  

---

## Open questions / flags

1. **Lab confirmation** of concurrent sACN ArtDmx-equivalent levels + ArtRDM discover/SET on one LumiNode with a third-party ArtRdm controller (recommended before relying on it in show).  
2. **ArtRDM universe** behavior when the process engine has **only sACN** inputs (manual default text assumes an Art-Net input).  
3. Whether any **newer** Luminex firmware/SKU adds **E1.17** or **E1.33 RDMnet** (none found in this pass).  
4. ETC community post age — Net3 still uses ACN for RDM in current ETC docs, but treat the forum wording as **informational** (already flagged in Outputs §8.3b).

---

## Bottom line for AC

- Luminex **does** Ethernet RDM — as **Art-Net RDM** on **LumiNode**, to **E1.20** on DMX ports.  
- Luminex **does not** (in primary docs) do **ACN E1.17** RDM like Net3, and **does not** do RDM inside **sACN**.  
- **GigaCore** is fabric, not an RDM gateway.  
- **Art-Net RDM + sACN levels concurrently** on the same LumiNode is **supported by manufacturer documentation** (partial confidence pending bench test).  
- For QLX: treat Luminex Ethernet RDM as an **Art-Net ArtRdm** opportunity only; **do not** pivot station RDM to E1.17 or sACN because of Luminex/Net3 lore.
