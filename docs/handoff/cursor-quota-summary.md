# Cursor Cloud Agent quota — summary for AC

**Date:** 2026-12-12 (America/Los_Angeles)

## Allowed paths when quota is exceeded

1. **Raise on-demand spend** — enable on-demand billing and lift the spend cap (leave ~\$2 headroom under the hard limit so new runs can start).
2. **Upgrade the plan tier** — more included usage (Premium → Super → Ultra; Teams/Enterprise for pooled/custom).
3. **Use cheaper included models** — pick Cursor/Composer (or other included-pool) models and smaller context windows for Cloud Agent runs.
4. **Local desktop Agent + BYOK** — Bring Your Own Key (e.g. OpenAI) for **desktop Chat/Agent only**, billed by that provider. Does **not** apply to Cloud Agents, Automations, or the Cursor CLI.

## What does not help

- **Self-hosted workers** move tool execution only. Inference stays in Cursor cloud, so **quota/billing is unchanged**.
- **No supported local-model Cloud Agent path** — Cloud Agents cannot run on a local LLM backend.

## Self-hosted setup already in place

| Machine | Role |
| --- | --- |
| **TEdev0** | QLX worker (`C:\repos\QLX`) |
| **OW-CASF-HAYA1** (office) | kgo-3d workers |

Use these for studio network, GitLab, USB/serial access — not to bypass quota.

## Project context

**Library and this Project chat stay in the cloud Project.** They do not move onto the local machine. Self-hosted workers can still read Library paths you pass them; past cloud agent VMs and transcripts are not copied to the PC.

## Longer notes

- [Quota options (detail)](./cursor-cloud-agent-quota-options.md)
- [Local / self-hosted setup](./local-agent-environment-setup.md)
