# dsh-superagent-plus

> **Enhanced fork of [`deepseek-ai/dsh-superagent-prototype`](https://github.com/deepseek-ai/dsh-superagent-prototype)** (MIT, see [LICENSE](LICENSE) for the original copyright line). The upstream is a **research prototype for reference only, not an official DeepSeek product** — treat it as research code, review and adapt it before using it in your own environment. This fork keeps that disclaimer: see the upstream README for the full text.

dsh-superagent-plus is a proactive coding agent for one GitHub repository, packaged as a bundle for [DeepSeek Harness](https://www.deepseek.com/en/harness/). It listens to GitHub and, optionally, Feishu. When someone allowed asks the agent for work, it opens a work item, works on it in its own agent session and directory, and answers in the original conversation, for example with a pull request. A web panel shows what needs a person.

It is also a way of working with an agent: **take as little human attention as possible, and give as much value as possible.** [Upstream docs/000-philosophy.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/000-philosophy.md) explains the principle and what it asks of the operator.

## What this fork adds

Two features differentiate this fork from the upstream prototype; both land in later development phases:

- **Native Windows support** — *in progress*. The upstream assumes a POSIX host (a Python `scripts/` service runner built on `fcntl` + `tmux`, POSIX shell worker shims, `sh`-based setup probes). This fork targets running the bundle natively on Windows 11: a cross-platform Node service runner (start/stop/status/restart, logs, stop marker, API health check), `.cmd`/`.ps1` command shims, `win32` setup probes, and platform-gated tests. See [docs/PORTING-Windows.md](docs/PORTING-Windows.md) for the file-by-file design.
- **Optional DingTalk source** — *roadmap*. Alongside the existing GitHub and Feishu sources, an optional DingTalk source would let the team request work from DingTalk chats, following the same Source plugin architecture documented in [docs/008-cookbook.md](docs/008-cookbook.md).

## Setup

Setup has many steps, so an agent does it with you. Ask your coding agent:

> Read SETUP.md in this repository and set up dsh-superagent-plus with me.

It asks one short question at a time, shows the full plan once, and then installs and configures everything. [SETUP.md](SETUP.md) is what it follows.

## Documentation

The numbered documents come from the upstream prototype and still describe the shared domain model; where this fork has renamed user-visible identifiers (plugin entry ids, agent preset ids, the service script), this repository's copies are the authoritative ones.

- [000 Philosophy](docs/000-philosophy.md)
- [001 Domain model](docs/001-domain.md)
- [002 Authorization](docs/002-authorization.md)
- [003 Execution](docs/003-execution.md)
- [004 Prompts](docs/004-prompts.md)
- [005 Panel](docs/005-panel.md)
- [006 Deployment](docs/006-deployment.md): manual setup, configuration, upgrades and troubleshooting
- [007 Architecture](docs/007-architecture.md)
- [008 Cookbook](docs/008-cookbook.md): adding a Source
- [PORTING-Windows.md](docs/PORTING-Windows.md): Windows porting design (this fork)

## Development

`pnpm check` runs the typecheck, the tests and the build.

On Windows, see [docs/PORTING-Windows.md](docs/PORTING-Windows.md) for the environment workarounds currently required to run the toolchain inside the DeepSeek Harness workspace sandbox.

## License

[MIT](LICENSE) — copyright remains with the original authors of `deepseek-ai/dsh-superagent-prototype`, as recorded in LICENSE.
