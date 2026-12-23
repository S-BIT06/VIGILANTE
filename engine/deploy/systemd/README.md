# Running Vigilante Engine under systemd (Ubuntu)

Two machines share one PostgreSQL database:

| Machine | Units |
|---|---|
| VPS 1 (control) | PostgreSQL, `vigilante-control.service`, `vigilante-worker.service` (worker B) |
| VPS 2 | `vigilante-worker.service` (worker A) |

The units assume the repository lives in `/opt/vigilante` and a system user `vigilante` runs it. If
yours differ, change `User=`, `Group=`, `WorkingDirectory=`, `EnvironmentFile=`, `ExecStart=` and
the log paths in the unit files before you copy them.

| Unit | What it runs |
|---|---|
| `vigilante-control.service` | `npm run control`: Planner, window and budget checks, the morning report |
| `vigilante-worker.service` | `npm run worker`: Executor and Verifier, one task at a time |
| `vigilante-chaos.service` + `vigilante-chaos.timer` | One SIGKILL of the worker's whole cgroup at a random time in the night. **Off by default** |

All three service units log to `runs/systemd-<unit>.log` (appended) and to the journal. The worker and
control services restart 5 seconds after a crash or kill (`Restart=always`, `RestartSec=5`); the worker's clean exit (code 0, after its job stopped) is not restarted (`RestartPreventExitStatus=0`). `KillMode=control-group`
means a stop or a crash also ends Tirion, git and the test runs the worker started, and
`TimeoutStopSec=70` gives the worker its 60 second grace period to finish the step it is in.

## Install

1. **Node.js 22.** Any 22.18 or newer works. With NodeSource:

   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt-get install -y nodejs git
   node --version   # v22.18 or newer
   ```

   Install the `tirion` CLI and `gh` on every worker machine and run `tirion vortex setup` once as the
   service user (a headless run silently skips Vortex without it).

2. **User and clone.**

   ```bash
   sudo useradd --system --create-home --shell /bin/bash vigilante
   sudo mkdir -p /opt/vigilante && sudo chown vigilante:vigilante /opt/vigilante
   sudo -u vigilante git clone <this repository's URL> /opt/vigilante
   cd /opt/vigilante
   ```

3. **Dependencies.** `sudo -u vigilante npm ci`

4. **Configuration.** Copy `.env.example` to `.env`, fill it in, and restrict it:
   `chown vigilante:vigilante .env && chmod 600 .env`. Besides the shared settings, each machine needs its own
   `WORKER_ID` (for example `worker-a` and `worker-b`) and the same `JOB_ID` (the job `npm run submit`
   printed). `TIRION_MODELS` is optional: a comma-separated `<provider_profile>:<model>` list, tried in order
   when a model runs out of quota. systemd reads `.env` as plain `KEY=value` lines, so do not put `export` in front of them.
   Also check the target checkout (`TARGET_REPO_DIR`) exists and is a clone of the fork.

5. **Database.** On the control machine, with PostgreSQL 16 running and `DATABASE_URL` set:
   `sudo -u vigilante npm run migrate`. Then run `sudo -u vigilante npm run doctor` on every machine and fix what it reports.

6. **Create the log folder and copy the units.**

   ```bash
   sudo -u vigilante mkdir -p /opt/vigilante/runs
   sudo cp deploy/systemd/vigilante-*.service deploy/systemd/vigilante-chaos.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   ```

7. **Enable.** On VPS 1: `sudo systemctl enable --now vigilante-control vigilante-worker`. On VPS 2:
   `sudo systemctl enable --now vigilante-worker`. (Only one control process is needed; a second one is harmless,
   because Planner runs and reports are keyed in PostgreSQL.)

8. **Start the night** from your laptop or the control machine: `npm run submit -- <repo>`, then `npm run start -- <job>`.

## Chaos kill (optional)

`vigilante-chaos.timer` fires once per night at 23:00 IST plus a random delay of up to 7 hours, and runs
`scripts/chaos-kill.js`. The script runs `systemctl kill -s KILL vigilante-worker` (every process in the worker's cgroup),
then writes `chaos kill at <UTC>` to `runs/chaos.log` and a `chaos_kill` event to the database. The morning report counts
the events. The unit runs as root because `systemctl kill` needs it; use it on one worker machine only.
The timer is **not** enabled by the steps above. To turn it on for a night:

```bash
sudo systemctl enable --now vigilante-chaos.timer
systemctl list-timers vigilante-chaos.timer   # shows when it fires next
```

To turn it off: `sudo systemctl disable --now vigilante-chaos.timer`.

## Watching it

```bash
systemctl status vigilante-control vigilante-worker
journalctl -u vigilante-worker -f                       # live log of the worker
tail -f /opt/vigilante/runs/systemd-vigilante-worker.log
tail -f /opt/vigilante/runs/systemd-vigilante-control.log
npm run status -- <job>                              # tasks and recent events from the database
```

Every line in the logs is one JSON object with a timestamp, the worker id and the ticket and task where there is one.

## Stopping

- **Stop one process:** `sudo systemctl stop vigilante-worker`. The worker finishes its current step (up to 60 seconds); if the step takes longer, systemd ends it cleanly. The next start picks up the remaining tasks.
- **Stop everything:** `sudo systemctl disable --now vigilante-chaos.timer vigilante-control vigilante-worker`.
