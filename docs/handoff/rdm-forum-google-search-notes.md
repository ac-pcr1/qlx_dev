# RDM forum — Google-indexed notes (2026-12-12)

**Source approach:** Google / web search for `rdmprotocol.org` forum content after direct fetch returned HTTP 429.  
**Forum link AC sent:** https://www.rdmprotocol.org/forums/forumdisplay.php?f=3 → **RDM General Implementation Discussion** (product implementation Q&A).

## What search surfaces

### Board identity
- `f=3` is the developer **RDM General Implementation Discussion** board (implementing RDM in a product).
- Sibling boards indexed: RDM Interpretation, Physical Layer, Timing, **RDMnet (E1.33)**, **E1.31/sACN**, User/Marketplace.

### Art-Net RDM (indexed threads)
- [RDM over Art-Net archive t-1166](https://www.rdmprotocol.org/forums/archive/index.php/t-1166.html): Art-Net RDM is used (Artistic Licence and others) mainly in **single-controller** setups. Known **packet-interleaving** limits (OLA wiki cited). Operators discuss leaving RDM off on standby consoles.
- [OLA Art-Net RDM test failures t-1184](https://www.rdmprotocol.org/forums/showthread.php?t=1184): RDM responder tests **do not work** over Art-Net plugin because of protocol limits; use supported USB/serial devices instead.
- [ArtRDM emulation t-1304](https://www.rdmprotocol.org/forums/showthread.php?t=1304): ArtRDM used for lab/emulation; authors also moving toward E1.33.

### RDMnet E1.33
- Forum archive f-22 lists gateway difficulties, TCP requirement, node issues, development cost — ecosystem still thin relative to classic RDM.
- ESTA/ETC materials (also indexed): RDMnet = standard RDM-over-IP with **broker**, DNS-SD/mDNS discovery, multi-controller; ETC ships test apps / C++ library; Wireshark dissection landed ~2020.
- Site copy historically: “coming soon” from majors — aligns with “better but not well supported.”

### sACN / E1.31
- Indexed deck *What Comes After Streaming DMX over ACN*: E1.31 is **unidirectional** DMX over IP; **no** remote discovery / patching / RDM. Explicit: *“E1.33 is to E1.31 as RDM is to DMX512.”*

## Stance check (QLX Outputs)

| Ruling | Forum / indexed material |
| --- | --- |
| sACN never RDM | **Reinforced** — E1.31 has no RDM; RDMnet is the separate standard |
| Art-Net capable, low priority | **Reinforced** — usable, especially single-controller / gateways like LumiNode; interleaving + weak test tooling |
| USB Pro planned primary | **Reinforced** — classic E1.20 on copper remains the reliable implement/test path |
| LumiNode Art-Net RDM path | **Compatible** — matches Art-Net RDM-to-gateway pattern; not RDMnet/Net3 |
| RDMnet informational | **Reinforced** — preferred long-term Ethernet RDM, broker complexity, limited support |

**Verdict:** Indexed forum material **does not change** current Outputs RDM rulings; it **reinforces** them.

## Browser / Wayback follow-up
Live `forumdisplay.php?f=3` hits **HTTP 429 → hCaptcha** (bot challenge, not login). Wayback 2012 snapshot of f=3: mostly **responder firmware** (ACK_TIMER, discovery mute, UART break timing, DMX/RDM interleave ~26 Hz with 1:1). Art-Net RDM present as tooling; RDMnet only as **draft**. Same stance outcome: reinforces; no change.

## Caveat
Search-index + 2012 Wayback coverage, not a live full scrape of every current `f=3` thread.
