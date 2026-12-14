# Look server pair: two-machine test

Two copies of the look server, A (primary) and B (backup). The leader sends sACN at the show priority; the follower
copies show and state every poll, sends 10 below, and takes over 1.5 s after the leader stops answering.
Setup reference: README, "Look server pair (SETUP > PAIR)".

## What is built

| Item | Detail |
| --- | --- |
| Pair | SETUP > PAIR: NODE, PEER, pair key, TEST LINK, TIMING, APPLY, HAND OVER, UNPAIR. Per machine in `<show>.pair.json`. |
| Restart | State saved every 500 ms to `<show>.state.json` and resumed at start. A copy restarted with no peer leads with its last state after a 3 s start grace. |
| Status page | `/status`: PAIR panel (role, leader, term, takeovers, peer URL, RTT or last OK, failover time, errors). |
| Companion vars | `GET /api/companion` adds `pair_n` (counts up each poll), `pair_on`, `pair_node`, `pair_role` (`leader`/`follower`/`syncing`/`single`), `pair_lead`, `pair_leader`, `pair_peer_ok`, `pair_term`, `pair_armed`, `pair_text` (`A LEAD · B OK`). |
| Deck keys | PAIR STATUS (text `pair_text`; green paired + peer OK, red peer down; press refreshes). HAND OVER (press twice within 3 s; first press arms it, amber). Add in SETUP > DECKS. |
| Companion routing | On a paired copy, EXPORT COMPANION · ALL PAGES and COMPANION TALLY TRIGGER write both copies' addresses. Every key URL is `$(custom:qlx_url)/api/…`. The tally trigger polls A and B once a second and points `qlx_url` at the leader that answers, else at any copy that answers (a follower forwards presses to the leader). |
| Single copy | `&pair=0` (More menu: `… · THIS COPY ONLY`) writes the old one-host export. |

Companion side (5.1.4, Generic HTTP 3.2.0): no internet access needed. Custom variables `qlx_a_url` and `qlx_b_url`
hold the two addresses; edit them in Companion if an address changes, a later poll keeps them.

## Before the test

1. Two machines on the lighting network, same show, clocks in step (NTP).
2. An sACN monitor on the lighting network (sACNView, or the ETC console's network view), set to universe 1.
3. Companion PC on the same network as both copies.

## 1. Pair

1. On A: SETUP > PAIR (Setup PIN). NODE A. NEW KEY. Copy the key.
2. On B: SETUP > PAIR. NODE B. PEER = A's address and port. Paste the key.
3. On A: PEER = B's address and port.
4. TEST LINK on both. Both show OK.
5. APPLY on A, then on B.
6. Check: top bar on A `A LEAD · B OK`, on B `B FOLLOW · A OK`. `/status` on each shows the PAIR panel.
7. sACN monitor: two sources on universe 1, A at the show priority (150 on the KGO show), B at 140.

## 2. Companion

1. On A: SETUP > DECKS. Add a PAIR STATUS key and a HAND OVER key to the deck. SAVE.
2. EXPORT COMPANION · ALL PAGES. The file name ends `.companionconfig`.
3. Companion: Import / Export > Import > the file > Full Import, Buttons and Triggers ticked.
4. Companion: Variables > Custom: `qlx_a_url` = A's address, `qlx_b_url` = B's. `qlx_url` follows A within 2 s.
5. Check: PAIR key reads `A LEAD · B OK`, green. A look key fires on A; the look shows LIVE on both panels.

If the deck uses the Companion key header (OPA on Launch), set the header value on the Generic HTTP connection.

## 3. Leader loss: pull A's network cable (or quit A)

1. Pull A's lighting network cable, or quit QLX on A.
2. Within 1.5 s: B's top bar `B LEAD · A DOWN`. sACN monitor: B's priority goes from 140 to 150, A's stream stops. Levels on stage do not change.
3. Within about 3 s: PAIR key on the Stream Deck reads `B LEAD · A DOWN`, red. `qlx_url` = B's address.
4. Fire a look from the deck. It runs on B.
5. `/status` on B: takeovers 1, term up by 1.

Keys pressed in the 2–3 s before Companion switches go to A and are lost. Generic HTTP has no request timeout: with
a pulled cable those requests hang until the OS gives up.

## 4. A back

1. Plug A back in (or start QLX on A).
2. A comes up as follower of B: top bar `A FOLLOW · B OK`, A sends at 140. A does not take the lead back by itself.
3. PAIR key: `B LEAD · A OK`, green. Keys still go to B.

## 5. HAND OVER back to A

1. On the Stream Deck: press HAND OVER. It goes amber, `HAND OVER ARMED · PRESS AGAIN`.
2. Press again within 3 s. A leads: `A LEAD · B OK`. sACN: A at 150, B at 140. Logged in the trigger log as
   `HAND OVER · …`.
3. Within about 3 s, keys go to A again.

From the panel: SETUP > PAIR > HAND OVER (Setup PIN) does the same.

## 6. Restart with no peer

1. Fire a look on A. Quit B. Quit A.
2. Start A only. After 3 s A leads with the same look live (from `<show>.state.json`).

## Not covered

- Dial positions are kept per copy.
- RossTalk, closures and OSC: both copies receive them; only the leader acts.
- Not yet tried on two real machines or a real Companion.
