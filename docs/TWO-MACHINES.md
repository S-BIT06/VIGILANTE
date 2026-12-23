# Run Vigilante on two machines (AWS or any provider)

You don't need this to use Vigilante: [one PC is enough](QUICKSTART.md). With two machines, a night
keeps going when the worker's machine dies, because worker-b takes over on the other one.

You use **your own** servers, tokens and fork. Vigilante doesn't create servers and never asks for
your cloud credentials.

| Machine | Runs |
|---|---|
| **Main** | PostgreSQL, control, worker-b (standby), the dashboard |
| **Worker** | worker-a, which does the work |

## 1. Get two Linux machines

- Our run used 2 vCPU, 8 GB of memory, a 30 GB disk and Ubuntu on each. We haven't tested smaller ones.
- Put both on the same **private network**: the provider's own, or a VPN such as Tailscale.
- Install Git and Docker with the Compose plugin (2.24 or newer) on both. Your user must be able to
  run `docker`.

Firewall:

| Port | On | Allow from |
|---|---|---|
| 22 (SSH) | both | only you |
| 5432 (PostgreSQL) | main | **only the worker machine** |
| 3001 (dashboard) | main | nobody: you reach it through an SSH tunnel |

Never open 5432 to the internet. The database connection isn't encrypted, so keep it on the private network.

### On AWS

1. In EC2, launch two Ubuntu instances in the same Region and VPC. We used `m7i-flex.large`, 30 GB
   each. Check the current price first.
2. Give each its own security group:
   - **worker:** SSH from your IP address only.
   - **main:** SSH from your IP address only, and port 5432 with the **worker's security group** as the source.
3. Note the main instance's **private** IPv4 address.

EC2 Instance Connect Endpoint can replace the SSH rule for your IP address. Our run used it.

## 2. Start the main machine

```bash
git clone https://github.com/S-BIT06/VIGILANTE.git
cd VIGILANTE
bash scripts/two-machines.sh main <main private IP>
```

This creates `.env` with a random database password and the key that encrypts your saved settings.

## 3. Start the worker machine

Clone the repository there too, then copy `.env` from the main machine into the `VIGILANTE` folder.
For example, from your PC:

```bash
scp <user>@<main>:VIGILANTE/.env vigilante.env
scp vigilante.env <user>@<worker>:VIGILANTE/.env
rm vigilante.env
```

Treat this file like a password: don't commit it or send it in a chat. Then, on the worker machine:

```bash
bash scripts/two-machines.sh worker <main private IP>
```

## 4. Open the dashboard

On your PC, keep this running while you want to watch:

```bash
ssh -N -L 3001:127.0.0.1:3001 <user>@<main>
```

Open **http://localhost:3001**. If Vigilante also runs on your PC, stop it first or use another local
port, because both use 3001.

From here it is the same as on one PC: follow the [setup checklist](QUICKSTART.md#setup-checklist)
from the GitHub part on, then Setup, Pre-scan and Start shift. Closing the tunnel doesn't stop the night.

## 5. Test the failover

During a night, stop the worker machine while it has a task. After about a minute without a sign of
life from worker-a, the Workflow page shows worker-b taking over. Start the machine again: worker-a
comes back by itself, and worker-b returns to standby after its current task.

If the **main** machine dies, the night pauses until it is back, because the database is there.

## Stop

```bash
docker stop worker-a                       # on the worker machine
docker compose --profile night down        # on the main machine; your data stays
```

Servers cost money while they run, so stop them at your provider after the night. Disks, and some IP
addresses, can still cost money while a server is stopped. Delete what you no longer need.
