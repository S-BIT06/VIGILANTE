# Run SHARIK-LAYLA on your own machine

Clone, start, and do everything else in the dashboard. No `.env` file, no terminal steps for tokens.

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

Once, in SonarQube Cloud: turn **Automatic Analysis off** for the project. In the fork: add
`.github/workflows/sonar.yml` (copy it from `deploy/target-ci/sonar.yml`) and a `SONAR_TOKEN`
Actions secret. The pre-scan tells you when one of these is missing.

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

The same command works on a Linux server. Put HTTPS in front of port 3001 and set
`WEB_BASE_URL=https://your-host` (secure cookies switch on with https) and `AUTH_MODE=accounts`,
so people sign in. To configure a server by
hand instead of from the dashboard, set `SETTINGS_FROM_DB=0` and fill `.env` from `.env.example`.
