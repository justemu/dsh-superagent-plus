# dsh-superagent-plus

[![CI](https://github.com/justemu/dsh-superagent-plus/actions/workflows/ci.yml/badge.svg)](https://github.com/justemu/dsh-superagent-plus/actions/workflows/ci.yml)

[简体中文](README.zh.md)

> **Enhanced fork of [`deepseek-ai/dsh-superagent-prototype`](https://github.com/deepseek-ai/dsh-superagent-prototype)** (MIT, see [LICENSE](LICENSE) for the original copyright line). The upstream is a **research prototype for reference only, not an official DeepSeek product** — treat it as research code, review and adapt it before using it in your own environment. This fork keeps that disclaimer: see the upstream README for the full text.

dsh-superagent-plus is a proactive coding agent for one GitHub repository, packaged as a bundle for [DeepSeek Harness](https://www.deepseek.com/en/harness/). It listens to GitHub and, optionally, Feishu. When someone allowed asks the agent for work, it opens a work item, works on it in its own agent session and directory, and answers in the original conversation, for example with a pull request. A web panel shows what needs a person.

It is also a way of working with an agent: **take as little human attention as possible, and give as much value as possible.** [Upstream docs/000-philosophy.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/000-philosophy.md) explains the principle and what it asks of the operator.

![Superagent Plus overview panel](https://raw.githubusercontent.com/justemu/dsh-superagent-plus/main/assets/panel-overview.png)

## Status

| Phase | Scope | State |
| --- | --- | --- |
| 1 | Baseline, rename to `dsh-superagent-plus`, DSH 0.3.0-rc.1 compatibility smoke, Windows porting design | ✅ [PHASE1-REPORT.md](PHASE1-REPORT.md), [docs/PORTING-Windows.md](docs/PORTING-Windows.md) |
| 2A | Native Windows runtime: platform-aware path schemas, `.cmd` worker shims, the Node service script replacing the Python one, `pwsh`/`powershell` prepare commands, platform-gated tests | ✅ [PHASE2A-REPORT.md](PHASE2A-REPORT.md); typecheck 0 errors, **1169 tests pass / 31 skipped with reasons / 0 fail**, build OK |
| 2B | DingTalk source: capability spike and implementation design | ✅ [docs/DINGTALK-SPIKE.md](docs/DINGTALK-SPIKE.md); product code landed in the dingtalk phase below |
| 3 (dingtalk) | DingTalk source MVP: event-stream consumption with payload enrichment, backfill + thread-poll loops, allow-list membership sync, idempotent threaded replies, worker skill, 26 tests | ✅ [PHASE3-DINGTALK-REPORT.md](PHASE3-DINGTALK-REPORT.md); ships `disabled: true`, tests make zero real `dws` calls; real-login integration pending |
| 3 (docs) | Windows operations manual, store-listing prerequisites, DSH 0.3.0 panel verification | ✅ [docs/009-windows.md](docs/009-windows.md), [docs/DETAIL.md](docs/DETAIL.md), [COMPATIBILITY.md](COMPATIBILITY.md) |
| 4 | Integration: DingTalk wiring (resources/locales/skill chain), npm publish fields, store prerequisites; panel browser render verified with screenshot | ✅ [PHASE4-INTEGRATION-REPORT.md](PHASE4-INTEGRATION-REPORT.md); full suite **1195 pass / 31 skipped / 0 fail** |

Verified on **Windows 11 with Node 22.16 and DeepSeek Harness 0.3.0-rc.1**; the compatibility evidence, test matrix and known limits live in [COMPATIBILITY.md](COMPATIBILITY.md).

## What this fork adds

Two features differentiate this fork from the upstream prototype:

- **Native Windows support** — *usable since Phase 2A*. The upstream assumes a POSIX host; this fork runs natively on Windows 11: a cross-platform Node service runner (`scripts/dsh-superagent-plus.mjs`: start/stop/status/restart, logs, stop marker, API health check, the same four exit codes), `.cmd` command shims, platform-aware setup probes and path schemas, `pwsh`/`powershell` prepare commands, and platform-gated tests. Requires Node 22.16+/24+ and git 2.32+ (Git for Windows); tmux and Python are no longer required on either platform. Day-to-day Windows operation — service script, shims, setup/prepare, Task Scheduler hourly check, sandbox limits and troubleshooting — is in [docs/009-windows.md](docs/009-windows.md); the porting design and the environment workarounds for the toolchain are in [docs/PORTING-Windows.md](docs/PORTING-Windows.md).
- **Optional DingTalk source** — *implemented in phase 3, disabled by default*. Alongside the existing GitHub and Feishu sources, the DingTalk source lets the team request work from DingTalk chats, following the same Source plugin architecture documented in [docs/008-cookbook.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/008-cookbook.md). The spike in [docs/DINGTALK-SPIKE.md](docs/DINGTALK-SPIKE.md) probed the `dws` CLI read-only (11 cookbook steps: 8 ready, 3 partial, 0 missing) and chose **Plan A — a dedicated DingTalk user account in its own `DWS_CONFIG_DIR`, with an event stream as the primary trigger and polling as the fallback**, keeping the bot identity only as a future switch once `dws` provides bot events, idempotent sends and thread writes. The implementation ([PHASE3-DINGTALK-REPORT.md](PHASE3-DINGTALK-REPORT.md)) delivers event consumption with payload enrichment, backfill and thread-poll loops, allow-list membership sync, idempotent threaded replies and a worker skill, covered by 26 tests that make **zero real `dws` calls**; the source ships disabled and awaits a real `dws` login integration (deployment-time). To show its settings card (and Feishu's), enable the entry in the profile's `cordis.patch.yml` — `- id: dsh-superagent-plus-dingtalk` with `disabled: false` (same for `dsh-superagent-plus-feishu`) — and restart; a disabled source registers nothing, so the panel renders no card for it.

## Install

### From this repository (what we test)

```sh
pnpm install && pnpm build
dsh superagent --from-default-profile web --dump-config   # creates the profile; skip if it exists
dsh plugin --profile superagent add "link:$PWD"
node scripts/dsh-superagent-plus.mjs start
```

On Windows the same commands run in PowerShell (`link:$PWD` is the checkout path; `cmd.exe` uses `link:%CD%`), with no tmux or Python involved — see [docs/006-deployment.md](docs/006-deployment.md) §Windows and [docs/009-windows.md](docs/009-windows.md).

### Test profile (verification only)

To try the bundle without touching the profile you work in, redirect `DSH_HOME` into the checkout and use a throwaway profile — this is how the compatibility smoke in [COMPATIBILITY.md](COMPATIBILITY.md) was run:

```powershell
# PowerShell; on POSIX: export DSH_HOME=<checkout>/.cache/dsh-home
$env:DSH_HOME = "$PWD\.cache\dsh-home"
dsh sa-plus-test --from-default-profile web --dump-config
dsh plugin --profile sa-plus-test add "link:$PWD"
dsh sa-plus-test --no-open          # panel on 127.0.0.1:3099
```

Delete `.cache\dsh-home` afterwards to remove every trace.

### From the store

- **Prebuilt tarball — available now** (v0.1.0 release asset, no build step):

  ```sh
  dsh plugin add https://github.com/justemu/dsh-superagent-plus/releases/download/v0.1.0/dsh-superagent-plus-0.1.0.tgz
  ```

- **npm (preferred)**: `dsh plugin add dsh-superagent-plus` — takes effect once the package is published (publish in progress). Note pnpm resolves to versions at least 24h old, so right after the first publish name the version explicitly: `dsh plugin add dsh-superagent-plus@0.1.0`.
- Until either is used, install from this checkout with `link:` as above. Store prerequisites are tracked in [PHASE3-DOCS-REPORT.md](PHASE3-DOCS-REPORT.md).

### Set it up with an agent

Setup has many steps, so an agent does it with you. Ask your coding agent:

> Read SETUP.md in this repository and set up dsh-superagent-plus with me.

It asks one short question at a time, shows the full plan once, and then installs and configures everything. [SETUP.md](SETUP.md) is what it follows (its probe has a Windows branch).

After setup, walk [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) — the deployment acceptance checklist whose minimum sufficient evidence is one real issue → PR round trip.

## What it reads and writes, and what it connects to

**Files it reads**

- Its own installed package (`package.json`, `cordis.patch.yml`, `locale/*.json`, `prompts/`, `skills/`, `docs/`) and the profile's `cordis.patch.yml`, where the bundle patch and the agent presets live.
- The one GitHub repository it watches, through the `gh` CLI and `git`.
- IM content only through the configured CLI — `lark-cli` for Feishu, `dws` for DingTalk — of the conversations that Source receives; nothing is read from those platforms beyond messages, threads and chat membership.

**Files it writes** (only inside the profile's `stateDir`, the execution directory and each ticket's worktree)

- `orchestrator.sqlite` — triggers, tickets, decisions, prompt revisions and KV — plus the `stateDir` directory lock.
- `worker-bin` / `worker-gitconfig`: the command shim and the dedicated git credential helper worker shells run under, so a worker never uses your own credentials.
- Each ticket's worktree under the execution directory (`stateDir/work` by default), created by `git`.
- The service runner's log files and manual-stop marker (`scripts/dsh-superagent-plus.mjs`).

No credentials, tokens or keys are written into prompts, tickets or logs.

**External services it connects to**

- `github.com` — issues, pull requests, checks and comments of the watched repository, over HTTPS via `gh` and `git`.
- The IM platform behind the optional Source you enable: **Feishu** (`lark-cli`) and/or **DingTalk** (`dws`, disabled by default); with a Source off, no connection to that platform is made.
- The model provider configured in DeepSeek Harness — prompts and tool calls reach it through DSH; this bundle ships no model access of its own.

## Documentation

The numbered documents come from the upstream prototype and still describe the shared domain model; where this fork has renamed user-visible identifiers (plugin entry ids, agent preset ids, the service script), this repository's copies are the authoritative ones.

- [000 Philosophy](docs/000-philosophy.md)
- [001 Domain model](docs/001-domain.md)
- [002 Authorization](docs/002-authorization.md)
- [003 Execution](docs/003-execution.md)
- [004 Prompts](docs/004-prompts.md)
- [005 Panel](docs/005-panel.md)
- [006 Deployment](docs/006-deployment.md): manual setup, configuration, upgrades and troubleshooting (with Windows sections)
- [007 Architecture](docs/007-architecture.md)
- [008 Cookbook](docs/008-cookbook.md): adding a Source
- [009 Windows](docs/009-windows.md): Windows operations manual (this fork)
- [PORTING-Windows.md](docs/PORTING-Windows.md): Windows porting design (this fork)
- [DINGTALK-SPIKE.md](docs/DINGTALK-SPIKE.md): DingTalk source capability spike and design (this fork)
- [COMPATIBILITY.md](COMPATIBILITY.md): DSH versions, test matrix and panel verification evidence (this fork)
- [DETAIL.md](docs/DETAIL.md): plugin detail page content (this fork)

## Development

`pnpm check` runs the typecheck, the tests and the build.

On Windows, see [docs/PORTING-Windows.md](docs/PORTING-Windows.md) for the environment workarounds currently required to run the toolchain inside the DeepSeek Harness workspace sandbox; the short version is in [docs/009-windows.md](docs/009-windows.md) §9. Tests must run with `--pool=threads` there.

## License

[MIT](LICENSE) — copyright remains with the original authors of `deepseek-ai/dsh-superagent-prototype`, as recorded in LICENSE.
