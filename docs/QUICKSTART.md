# Run Vigilante on your own machine

Clone, start, and do everything else in the dashboard. No `.env` file, no terminal steps for tokens,
no servers or cloud account: one PC is enough.

## Setup checklist

About 30 to 45 minutes the first time. Tick these off in order; the dashboard's **Pre-scan** checks
most of them for you and says what is missing.

**On your PC (about 10 minutes)**

- [ ] Install **Docker Desktop** and start it.
- [ ] Clone and start Vigilante (section 1 below).
- [ ] For a night: keep the PC plugged in and **turn sleep off**. If the PC is off or asleep, the
      night pauses and carries on when it is back.

**On GitHub (about 10 minutes)**

- [ ] **Fork** the repository you want fixed.
- [ ] **Turn on Actions in the fork.** Forks have them off: open the fork's Actions tab and enable them.
- [ ] **Add the scan workflow:** copy [`deploy/target-ci/sonar.yml`](../deploy/target-ci/sonar.yml)
      to `.github/workflows/sonar.yml` in the fork, and add a `sonar-project.properties` at the
      fork's root (organization, project key, source and test folders). The steps are in
      [`deploy/target-ci/README.md`](../deploy/target-ci/README.md).
- [ ] **Add an Actions secret** in the fork named `SONAR_TOKEN` (the SonarQube token below).
- [ ] **Create a fine-grained token:** repository access only the fork; permissions **Contents**,
      **Pull requests** and **Issues**, all read and write (Issues is for the label on each pull request).

**On SonarQube Cloud (about 10 minutes)**

- [ ] Sign up (free for public repositories) and **import the fork** as a project. Note the
      organization key and the project key.
- [ ] **Create a token** (My Account → Security).
- [ ] In the project's Administration: turn **Automatic Analysis off**, and set
      **New Code → Reference branch → `main`**.
- [ ] Check that the rules you want fixed count as safe: maintainability impact LOW or MEDIUM, and
      allowed in [`config/rules.json`](../config/rules.json) (by default only S3504, `var` →
      `let`/`const`). If SonarQube rates the rule higher, set its impact to MEDIUM in a quality
      profile of your own and use that profile for the project, as we did for S3504.

**Model key (2 minutes)**

- [ ] An API key for Tirion's model, for example Gemini at aistudio.google.com/apikey.

**In the dashboard (5 minutes)**

- [ ] **Setup:** paste the tokens, keys and the fork (section 2).
- [ ] **Pre-scan,** then **Start shift** (section 3).

**Good to know before you pick a repository**

- Tested on JavaScript repositories. The scan workflow was written for `caolan/async`: it runs
  `npx mocha` and scans `lib/` and `test/`. For another repository, change the test command and the
  folders in `sonar.yml` and `sonar-project.properties`.
- Vigilante opens pull requests; it never merges. You review them in the morning.

## 1. Start it

You need Docker (Docker Desktop on Windows or macOS).

```bash
git clone https://github.com/S-BIT06/VIGILANTE.git
cd VIGILANTE
docker compose --profile night up -d --build
```

The first build takes a few minutes. It starts PostgreSQL, the control process, two workers (each
with Omega and Tirion) and the web app. Everything restarts by itself after a crash or a reboot.

Open **http://localhost:3001**. The dashboard opens straight away: there is no sign-in, and the
app only listens on `127.0.0.1`, so only this computer can reach it.

## 2. Setup (in the dashboard)

| Step | What you give | Where to get it |
| --- | --- | --- |
| GitHub | A fine-grained token: only your fork, **Contents**, **Pull requests** and **Issues** read and write (Issues is for the PR label) | github.com → Settings → Developer settings → Fine-grained tokens |
| SonarQube Cloud | A token, the project key and the organization key | SonarQube Cloud → My Account → Security; the project's Information page |
| Repository | Owner, name and branch of **your fork** (base branch `main`) | |
| Model | Provider, model and API key for Tirion (Gemini 3.5 Flash Lite is the cheapest) | aistudio.google.com/apikey for Gemini |

The one-time steps in the fork and in SonarQube Cloud are in the [setup checklist](#setup-checklist)
above. The pre-scan tells you when one of them is missing.

## 3. Pre-scan, then start a night

**Pre-scan** runs the servers' own checks: the fork, push access, Actions, the SonarQube
workflow, the planner dry run, and the workers with Tirion ready.

**Start shift** asks for the window and the budget. Then you can close the tab, or the browser. The night runs on
the server, not in the page; open the dashboard again any time and it reconnects to the live
feed and shows everything that happened meanwhile. The live view shows tasks, takeovers and pull requests as they happen. **Stop safely** lets
the workers finish their current step. In the morning, read the report and review the pull
requests. Nothing is ever merged for you.

## Where your tokens go

The web app stores them encrypted (AES-256-GCM). For the workers they go into PostgreSQL encrypted
under a key generated on the first start, which is kept in the `app_secrets` Docker volume. The
control process and the workers read them through `scripts/supervise.js` and restart by themselves
when you change them. Tokens never appear in a log, a URL or a command line.

## Stop or remove

```bash
docker compose --profile night down        # stop; your data stays
docker compose --profile night down -v     # stop and delete all data, including saved tokens
```

## Running it on a server instead

For two servers with failover, on AWS or anywhere else, follow [TWO-MACHINES.md](TWO-MACHINES.md).

The same command works on one Linux server. Put HTTPS in front of port 3001 and set
`WEB_BASE_URL=https://your-host` (secure cookies switch on with https) and `AUTH_MODE=accounts`,
so people sign in. To configure a server by
hand instead of from the dashboard, set `SETTINGS_FROM_DB=0` and fill `.env` from `.env.example`.
