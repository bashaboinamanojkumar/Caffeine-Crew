# Run the agent inside a smol machine

[smol machines](https://smolmachines.com/docs) boots a microVM in under a second. Running the agent there gives you two things judges care about:

- **Isolation.** The agent's code runs in its own VM with an egress allowlist. It can reach the APIs it needs and nothing else.
- **Keys never enter the VM.** `smolvm --credential` gives the guest a placeholder; the host swaps in the real key only on HTTPS requests to the matching host. A prompt-injected agent can't leak what it never had.

## Setup (once)

```bash
curl -sSL https://smolmachines.com/install.sh | bash   # macOS (Apple Silicon) or Linux with /dev/kvm
smolvm --version
```

No Apple Silicon or KVM? smol also runs machines in its cloud; see the [docs](https://smolmachines.com/docs). (`run.sh` is only tested locally.)

## Run a chore

Connect the site first on your laptop (`npm run dev`, then "Open the site and log in"), then:

```bash
./smol/run.sh pay-electric-bill
```

What [`run.sh`](run.sh) does:

1. Reads `.env` on the host.
2. Starts an ephemeral `node:24-alpine` VM with:
   - `--allow-host` for npm, Notte, your LLM, and whichever sponsors you configured. Everything else is blocked.
   - `--credential` for every key: `NOTTE_API_KEY`, the LLM key, traceroot, Photon, Primitive.
   - The repo mounted **read-only** at `/src`, copied to `/app` without `.env`, `node_modules` or `.data`.
   - `.data` mounted read-write, so the run shows up in the web app and you can **approve the payment from your phone/laptop** while the agent waits inside the VM. In a terminal you can also answer `y/N` right there.
3. `npm ci`, then `tsx scripts/chore.ts <chore>`.
4. The VM is discarded on exit.

Check what the guest sees:

```bash
smolvm machine run --image node:24-alpine --allow-host api.notte.cc \
  --credential "NOTTE=NOTTE_API_KEY@api.notte.cc" -- sh -c 'echo $NOTTE_API_KEY'
# -> SMOL_PLACEHOLDER_...  (the real key stays on the host)
```

## Deploy to smol cloud with a public URL

`run.sh` runs one chore and throws the VM away, and a local machine's ports only listen on your own
`127.0.0.1`. To give the web app and agent a public HTTPS address, for webhooks, your phone or the
judges, deploy them to [smol cloud](https://smolmachines.com/docs/cloud):

```bash
# once: create an API key at https://smolmachines.com/console -> API Keys, then in .env:
#   SMOL_CLOUD_TOKEN=smk_...
./smol/cloud.sh plan    # what will be sent, secrets hidden; calls nothing
./smol/cloud.sh         # deploy; prints the URL
./smol/cloud.sh open    # open it in your browser, logged in
```

What a deploy does:

1. Stores every key from `.env` as a smol credential bound to its API host, for example
   `NOTTE_API_KEY` to `api.notte.cc` only. The machine sees only a placeholder.
2. Creates a `node:24-alpine` machine named `personal-agent` the first time, with port 3000
   published and public ingress turned on. Its workload waits for a build, then runs `next start` and
   restarts it whenever it exits.
3. Uploads the repo as git sees it, so `.env`, `node_modules` and `.data` stay home. Then it runs
   `npm ci && npm run build` inside the machine as a job and streams the output.
4. Restarts the server, waits until the public URL answers, and sets `APP_URL` to it.

Run it again to redeploy: same machine, and the data in `/workspace/data` is kept.

Anyone with the URL reaches the app, so it is gated by `APP_TOKEN`. If `.env` has neither
`APP_TOKEN` nor `SMOL_APP_TOKEN`, the first deploy generates `SMOL_APP_TOKEN` and saves it to
`.env`. Your local app is not affected. `./smol/cloud.sh open` logs you in without showing the token on
screen, so it is safe in a recording. Photon and Primitive webhooks stay open at
`<url>/api/photon/webhook` and `<url>/api/primitive/webhook`, and they check their signatures.

### Deploy on every push to main

[`.github/workflows/deploy-smol.yml`](../.github/workflows/deploy-smol.yml) runs `./smol/cloud.sh` on
every push to `main`, and from the Actions tab with "Run workflow". One deploy runs at a time.

Setup, once. Deploy from your laptop first, so `.env` holds `SMOL_APP_TOKEN`, then store the whole
`.env` as one repository secret:

```bash
gh secret set DOT_ENV < .env
```

Update the secret the same way whenever `.env` changes. The workflow masks every `*KEY*`, `*TOKEN*`,
`*SECRET*` and `*PASSWORD*` value in its log. CI never generates a login token: without one in
`DOT_ENV` the deploy stops, so the URL's token can't change behind your back. Pushing a workflow file
needs the `workflow` scope on your GitHub login: `gh auth refresh -h github.com -s workflow`.

Other commands:

```bash
./smol/cloud.sh status          # state, ready, url
./smol/cloud.sh logs 200        # server log
./smol/cloud.sh exec 'ls /workspace'
./smol/cloud.sh stop            # compute billing stops; the disk is kept
./smol/cloud.sh start
./smol/cloud.sh destroy         # delete the machine, its disk and its stored credentials
```

Things to know:

- A credential is bound when the machine is created. If you add a key to `.env` later, run
  `./smol/cloud.sh destroy` and deploy again.
- Outbound network is open in the cloud machine. `run.sh` keeps the local egress allowlist.
- On plans without always-on machines, smol stops an idle machine. The next request to the URL wakes
  it, and the server starts again on its own. A run that waits for an approval with no traffic
  can be cut off this way. Set `SMOL_AUTO_STOP_SECONDS` in `.env` to change the idle timeout.

## From a coding agent

The smol MCP server lets Claude Code, Cursor and friends create and drive machines:

```bash
claude mcp add smol -- npx -y smolmachines-mcp
```

Tools include `smol_create`, `smol_exec`, `smol_checkpoint`, `smol_restore` and `smol_delete`. Checkpoint a machine right before the payment step and restore it to replay the end of a run on stage.
