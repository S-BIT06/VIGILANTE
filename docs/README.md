# Docs

| File | What it is |
|---|---|
| [QUICKSTART.md](QUICKSTART.md) | Run Vigilante on your own machine: one command, then everything in the dashboard |
| [TWO-MACHINES.md](TWO-MACHINES.md) | Run it on two servers (AWS or any other provider), so a night survives one machine dying |
| [ARCHITECTURE.md](ARCHITECTURE.md) | The full design: the Omega crew, the task table, claims, fencing, failure handling, the verifier |
| [build-log.md](build-log.md) | How the project was built, session by session (written by the team) |
| [tirion-build-prompts.md](tirion-build-prompts.md) and [prompts/](prompts/) | The prompts given to Tirion, Sonar's coding CLI, which built the backend in the sessions of the build log |
| [tirion-help/](tirion-help/) | Tirion's own help text, which the worker's Tirion integration is built against |
| [evidence/](evidence/) | The recorded pull-the-plug test: video, write-up and event log. [night-2026-12-23/](evidence/night-2026-12-23/) has the morning report, timeline and full event log of the night |

Related folders outside `docs/`:

- [`deploy/target-ci/`](../deploy/target-ci/): the SonarQube workflow to copy into the fork you want fixed, with its one-time setup.
- [`deploy/systemd/`](../deploy/systemd/): systemd units, for running without Docker.
- [`config/`](../config/): the rule allowlist and Tirion's sandbox settings for the workers.
