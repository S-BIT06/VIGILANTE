# Running SHARIK-LAYLA under systemd (Ubuntu)

Two machines share one PostgreSQL database:

| Machine | Units |
|---|---|
| VPS 1 (control) | PostgreSQL, `sharik-control.service`, `sharik-worker.service` (worker B) |
| VPS 2 | `sharik-worker.service` (worker A) |

The units assume the repository lives in `/opt/sharik-layla` and a system user `sharik` runs it. If
yours differ, change `User=`, `Group=`, `WorkingDirectory=`, `EnvironmentFile=`, `ExecStart=` and
the log paths in the unit files before you copy them.

| Unit | What it runs |
|---|---|
| `sharik-control.service` | `npm run control`: Planner, window and budget checks, the morning report |
| `sharik-worker.service` | `npm run worker`: Executor and Verifier, one task at a time |
| `sharik-chaos.service` + `sharik-chaos.timer` | One SIGKILL of the worker's whole cgroup at a random time in the night. **Off by default** |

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
   sudo useradd --system --create-home --shell /bin/bash sharik
   sudo mkdir -p /opt/sharik-layla && sudo chown sharik:sharik /opt/sharik-layla
   sudo -u sharik git clone <this repository's URL> /opt/sharik-layla
   cd /opt/sharik-layla
   ```

3. **Dependencies.** `sudo -u sharik npm ci`

4. **Configuration.** Copy `.env.example` to `.env`, fill it in, and restrict it:
   `chown sharik:sharik .env && chmod 600 .env`. Besides the shared settings, each machine needs its own
   `WORKER_ID` (for example `worker-a` and `worker-b`) and the same `JOB_ID` (the job `npm run submit`
   printed). `TIRION_MODELS` is optional: a comma-separated `<provider_profile>:<model>` list, tried in order
   when a model runs out of quota. systemd reads `.env` as plain `KEY=value` lines, so do not put `export` in front of them.
   Also check the target checkout (`TARGET_REPO_DIR`) exists and is a clone of the fork.

5. **Database.** On the control machine, with PostgreSQL 16 running and `DATABASE_URL` set:
   `sudo -u sharik npm run migrate`. Then run `sudo -u sharik npm run doctor` on every machine and fix what it reports.

6. **Create the log folder and copy the units.**

   ```bash
   sudo -u sharik mkdir -p /opt/sharik-layla/runs
   sudo cp deploy/systemd/sharik-*.service deploy/systemd/sharik-chaos.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   ```

7. **Enable.** On VPS 1: `sudo systemctl enable --now sharik-control sharik-worker`. On VPS 2:
   `sudo systemctl enable --now sharik-worker`. (Only one control process is needed; a second one is harmless,
   because Planner runs and reports are keyed in PostgreSQL.)

8. **Start the night** from your laptop or the control machine: `npm run submit -- <repo>`, then `npm run start -- <job>`.

## Chaos kill (optional)

`sharik-chaos.timer` fires once per night at 23:00 IST plus a random delay of up to 7 hours, and runs
`scripts/chaos-kill.js`. The script runs `systemctl kill -s KILL sharik-worker` (every process in the worker's cgroup),
then writes `chaos kill at <UTC>` to `runs/chaos.log` and a `chaos_kill` event to the database. The morning report counts
the events. The unit runs as root because `systemctl kill` needs it; use it on one worker machine only.
The timer is **not** enabled by the steps above. To turn it on for a night:

```bash
sudo systemctl enable --now sharik-chaos.timer
systemctl list-timers sharik-chaos.timer   # shows when it fires next
```

To turn it off: `sudo systemctl disable --now sharik-chaos.timer`.

## Watching it

```bash
systemctl status sharik-control sharik-worker
journalctl -u sharik-worker -f                       # live log of the worker
tail -f /opt/sharik-layla/runs/systemd-sharik-worker.log
tail -f /opt/sharik-layla/runs/systemd-sharik-control.log
npm run status -- <job>                              # tasks and recent events from the database
```

Every line in the logs is one JSON object with a timestamp, the worker id and the ticket and task where there is one.

## Stopping

- **Stop one process:** `sudo systemctl stop sharik-worker`. The worker finishes its current step (up to 60 seconds); if the step takes longer
  the worker exits and its lease runs out after 45 seconds, so the other worker takes the task over.
- **End the night early:** `npm run stop -- <job>`. Workers finish the current step and exit their loop; the control process then writes the report.
- **Stop everything:** `sudo systemctl disable --now sharik-chaos.timer sharik-control sharik-worker`.
- **Report by hand:** `npm run report -- <job>` writes `runs/<date>-job<id>/report.md`, `timeline.md` and `events.jsonl` again from the database.
