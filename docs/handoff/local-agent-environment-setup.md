# Local / self-hosted agent setup vs Cursor cloud (QLX + kgo-3d)

**As of:** 2026-12-12 (America/Los_Angeles)  
**Trigger:** Cloud agent quota exceeded; AC asks whether a local environment can run agents for kgo-3d and QLX.

## Short answer

**Yes — and you already have self-hosted workers online** for both:

| Machine | Worker examples | Repo |
| --- | --- | --- |
| **TEdev0** | `C:\repos\QLX @ TEdev0` | `ac-pcr1/QLX` |
| **OW-CASF-HAYA1** | `…\kgo-3d-studios` / `kgo-3d-repo` | `gitlab.disney.com/Alan.C.Hay/kgo-3d` |

Self-hosted moves **tool execution** (shell, edits, builds) onto your PC. **Inference and planning stay in Cursor cloud**, so raising cloud agent quota still matters; local workers do not replace the model quota with offline LLMs.

A separate path is **Cursor desktop Agent/Composer** on an opened folder (no cloud VM). That uses the IDE session, not a Cloud Agent environment build.

---

## What “local environment” means (two paths)

### A. Self-hosted Cloud Agents (“My Machines” / pools) — recommended for QLX/kgo-3d cloud-style work

1. Install Cursor Agent CLI on the machine (Windows / Mac / Linux per Cursor install docs):  
   `curl https://cursor.com/install -fsS | bash` (Unix) or current Windows install path from [cursor.com/docs](https://cursor.com/docs) / blog *Self-Hosted Machines*.
2. Sign in: `agent login` (browser once).
3. `cd` into the repo checkout (must match git remote you want).
4. Start worker: `agent worker start --name "TEdev0-QLX"` (name optional; keep process alive — tmux/service on always-on boxes).
5. In [cursor.com/agents](https://cursor.com/agents) or Grok Build, pick that machine in the environment dropdown when starting a cloud agent / worker.
6. For this **Project**, coordinators can also target an approved self-hosted worker id (already `approved: true` for your listed machines).

**Repos:** Cursor Enterprise / plan with Self-Hosted Machines enabled (confirm in dashboard if worker start fails).

### B. Desktop Agent on local workspace

1. Open the QLX or kgo-3d folder in Cursor desktop.
2. Use Agent / Composer in that chat — edits and commands run on that machine with that checkout.
3. No cloud VM boot; no `environment.json` cloud build required for that chat.
4. Does **not** automatically become this Project’s cloud coordinator or inherit its full multi-agent orchestration unless you use Project/Agents UI that routes to local workers.

---

## Chat history and project context

| Piece | Carries over? |
| --- | --- |
| **This Project chat + Library** (`/cursor/stores/…`) | Stays in the Project. Self-hosted workers can still be dispatched from this Project; store paths remain the same. |
| **Cloud agent VM checkout / branch state** | Does **not** move to your PC. Local worker uses **its** checkout (your `C:\repos\QLX`, etc.). |
| **Past cloud agent transcripts** | Remain on those agent ids; they are not copied onto the worker. New work on a local worker is a new execution context. |
| **Tracker / preferences / docs in Library** | Same Project store — available to workers that you give those paths. |
| **Secrets / MCP / GitLab creds** | Local machine must already have git remotes, tokens, VPN as needed (advantage of HAYA1 / TEdev0 for Disney GitLab). |

You do **not** “migrate” a cloud VM environment.json onto the laptop as a drop-in clone. You point a worker at an existing local clone (or clone fresh) and keep using the Project for context.

---

## Concrete setup checklist (QLX + kgo-3d)

1. Confirm workers still connected (dashboard or ask coordinator to list self-hosted workers).
2. On **TEdev0**: keep `agent worker start` running from `C:\repos\QLX` (already registered).
3. On **OW-CASF-HAYA1** (or laptop with kgo-3d): keep worker running from the kgo-3d checkout.
4. When starting new cloud agents for code work: choose the **self-hosted machine** instead of a Cursor-hosted environment.
5. For dual-repo work: either one machine with both checkouts + two workers, or two machines (current pattern: QLX on TEdev0, kgo-3d on HAYA1).
6. Quota: if “cloud agent quota exceeded” persists after a small buffer, check whether the limit is **sessions / agent-hours** (still used by self-hosted for inference) vs **hosted VM seats**. Self-hosted avoids hosted VM boot cost but not model usage.

---

## Tradeoffs vs Cursor-hosted cloud

| | Cursor-hosted cloud VM | Self-hosted (your PC / TEdev0) |
| --- | --- | --- |
| Tool execution | Isolated VM | Your checkout, GPU, studio NICs, COM ports |
| Network | Cursor egress policy | Your LAN / ETC / PCR / GitLab |
| Setup | environment.json builds | CLI + worker + local deps |
| Parallelism | Many VMs (quota) | Limited by your machine / worker count |
| Isolation | Strong per-agent | Shares your machine state — be careful overlapping edits |
| Quota | Hosted VM + inference | Inference still cloud; no hosted VM |
| Studio Outputs / USB / multi-NIC | Hard on cloud VMs | Natural on studio machines |

---

## Recommendation for AC right now

- Prefer **routing new QLX / kgo-3d agent work to existing self-hosted workers** rather than inventing a new cloud environment.
- Keep using this **Project** for tracker + Library context (Outputs panel design, etc.).
- Use desktop Agent only for quick local edits when you are already in the folder.
- Do not expect full chat transcript relocation; continue the Project and point workers at local checkouts.

## Sources
- [Run cloud agents on machines you manage](https://cursor.com/blog/self-hosted-machines) (Cursor, 2026-09)
- [Self-hosted cloud agents](https://cursor.com/blog/self-hosted-cloud-agents)
- Live `list-self-hosted-workers` for this Project (14 workers; QLX + kgo-3d present, approved)
