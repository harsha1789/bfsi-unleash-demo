# ConfigZERO – Silent Architect: BFSI demo

**Meridian Bank** is a made-up bank with **6 regional mobile apps side by side** (UK, US, South
Africa, India, UAE, Singapore). Every flag change shows up in the apps within about a second, with no
deployment, and lands in the audit trail. Flags are served by [Unleash](https://github.com/Unleash/unleash),
shown as "ConfigZERO" in the demo.

Some files are deliberately not in this repo. **You only need to create one of them, `.demo-token`,
and the seed script does it for you.** See [Files that are not in this repo](#files-that-are-not-in-this-repo).

## Setup after cloning

You need Node.js 20 or later, Python 3, and Docker (or another way to run Unleash). There are no npm packages to install.

**1. Start Unleash** on port 4242. Skip this if you already have it running.

```bash
git clone https://github.com/Unleash/unleash.git
cd unleash
docker compose up -d
```

**2. Seed the flags and create the token.** From the root of this repo:

```bash
python3 seed.py
```

This creates the demo flags and writes `.demo-token`. It is safe to run again: existing flags are left
alone. If your Unleash has a different address or login, pass `--url`, `--user` and `--password`.

**3. Start the demo:**

```bash
node server.mjs
```

| Page | URL |
|---|---|
| 6 banking apps (big screen) | http://localhost:4330 |
| Remote control + audit trail | http://localhost:4330/control |
| Unleash dashboard (search `bank.`) | http://localhost:4242 |
| API spec for agents | http://localhost:4330/openapi.json |

Bank flags are kept apart by the `bank.` prefix, the tag `domain:bfsi` and their own frontend token
(`meridian-bank-demo-app`).

## Files that are not in this repo

| Missing file | What it is | Needed to run? | How to get it |
|---|---|---|---|
| `.demo-token` | Unleash frontend token | **Yes** | Created by `python3 seed.py`, or set `UNLEASH_TOKEN` |
| `jury/.env` | API key for the public-tunnel setup | Only for `jury/start.sh` | Created by `jury/start.sh` |
| `agentmesh/CLAUDE_CHROME_PROMPT.md` | Internal setup prompt | Only for `jury/copy-agentmesh-prompt.sh` | Ask the repo owner |
| `agentmesh/knowledge.md` | Knowledge text for the agent | Only to set up the agent | Ask the repo owner, or write your own |
| `agentmesh/README.md` | Internal setup notes | No (only the `/agentmesh` page needs it) | Ask the repo owner |
| `agentmesh/AZURE_CLAUDE_CHROME_PROMPT.md` | Internal hosting notes | No | Ask the repo owner |

If you are given any of these, put them at the exact paths above. `.gitignore` already covers them.
Never commit them or force-add them.

Before using the agent files, replace the `base_url` in `agentmesh/agent.yaml` and
`agentmesh/connector.yaml` with your own address. The one there is an expired tunnel.

`jury/start.sh` is written for the author's Mac. It expects a separate Unleash build in
`~/unleash-hackathon`, a local PostgreSQL database and `cloudflared`. You don't need it to run the demo.

## Optional settings

Set these as environment variables. The server does not read a `.env` file.

| Variable | Default |
|---|---|
| `UNLEASH_URL` | `http://localhost:4242` |
| `UNLEASH_TOKEN` | Contents of `.demo-token` |
| `UNLEASH_ADMIN_USER` | `admin` |
| `UNLEASH_ADMIN_PASSWORD` | Unleash's local default |
| `PORT` | `4330` |
| `DEMO_API_KEY` | Not set: changes need no key |
| `PUBLIC_URL` | `http://localhost:<PORT>` |

## Troubleshooting

- **`ENOENT ... .demo-token`**: the token has not been created. Run step 2.
- **`Login failed` from `seed.py`**: pass your Unleash login with `--user` and `--password`. The server needs the same login in `UNLEASH_ADMIN_USER` and `UNLEASH_ADMIN_PASSWORD` for the remote control.
- **Port 4330 already in use**: start with another port, for example `PORT=4331 node server.mjs`.

## What was seeded
| Flag | Team | Production | Demo moment |
|---|---|---|---|
| `bank.payments.instant-pay` | payments | ON everywhere | **Kill switch**: "the UPI gateway is failing" |
| `bank.lending.preapproved-loan` | lending | ON for `country IN [GB, IN]` | **Release by region** |
| `bank.risk.ai-fraud-model-v2` | risk | 10% of customers, sticky | **Gradual AI rollout**, instant rollback |
| `bank.risk.transfer-limits` | risk | JSON payload, limit per region | **Regulator changes a limit**, no release |
| `bank.onboarding.video-kyc` | onboarding | ON for `country IN [IN]` | Pilot in one market |
| `bank.insurance.travel-cover` | insurance | Segment `bank-premium-customers` | Insurance cross-sell, reusable segment |
| `bank.cards.virtual-card-design` | cards | A/B: Classic vs Metal | Experiment |
| `bank.ops.maintenance-banner` | platform | OFF | Ops notice |
| `bank.ai.wealth-copilot` | wealth | Development only | Environments |
| `bank.legacy.netbanking-v1` | platform | ON, marked **stale** | Tech-debt clean-up |

Also seeded:
- context field `tier` (standard, premium);
- the codes GB, US, IN, AE and SG, added to the existing `country` field;
- segment `bank-premium-customers`.

## Run of show (8 minutes)
1. **Setting (30s).** "Six regional apps of one bank. Today every change here is a release: change ticket, CAB, deploy window."
2. **Kill switch (1 min).** "UPI gateway is failing." Remote: Instant payments **OFF**. All 6 apps show "temporarily unavailable" in about 1s. Back **ON**.
3. **Release by region (1 min).** Loans are live in UK and India. Click **ZA**: South Africa gets the offer. Show the `country IN` rule in Unleash.
4. **AI rollout (1.5 min).** AI fraud model v2 at 10% (6 of 60 sample customers, purple dots). Slide to **50%**: the same customers stay on (sticky). "False positives spike?" Slide to **0**: instant rollback.
5. **Regulator (1 min).** Set South Africa's limit to **15000** and press Enter. The ZA card updates. No code, no release.
6. **Insurance and A/B (1 min).** Travel cover only for premium customers (segment). The card design is an A/B test.
7. **Audit and compliance (1.5 min).**
   - The audit trail on the remote shows who, what and when.
   - In Unleash, the event log and the Playground (`country=ZA, tier=premium`) explain why a customer sees what they see.
   - Environments: the wealth copilot runs only in development.
   - The stale flag is a clean-up candidate.
8. **Resilience (30s, optional).** Stop Unleash. The header turns red, and the apps keep serving the last known flags.
9. **AgentMesh (1 min, if connected).** Ask the agent: "The UPI gateway is failing, stop instant payments." Watch the cards flash.

Close with: "Six regions, nine bank features, zero deploys, full audit trail."

**Reset between rehearsals:** **Reset demo** button on the remote (or `POST /api/reset`).

## API (used by the pages and by agents)
| Method | Path | Does |
|---|---|---|
| GET | `/api/regions` | What each app shows now (plain features per region) |
| GET | `/api/flags`, `/api/flags/{flag}` | Flag state in production |
| POST | `/api/flags/{flag}/switch` `{"on": false}` | On/off everywhere |
| POST | `/api/flags/{flag}/access` `{"country":"ZA","access":"give"}` | give / block / normal per region |
| POST | `/api/flags/{flag}/rollout` `{"percent": 50}` | Gradual rollout |
| GET / PUT | `/api/limits`, `/api/limits/{country}` `{"dailyLimit": 15000}` | Transfer limits |
| GET | `/api/audit?limit=20` | Recent changes to bank flags |
| POST | `/api/reset` | Back to the starting point |
| GET | `/openapi.json`, `/healthz` | Spec, health |

Set `DEMO_API_KEY` before exposing the demo outside your Mac: every change then needs header
`x-api-key` (or `Authorization: Bearer`). `PUBLIC_URL` sets the server URL in `/openapi.json`.

## Notes
- Balances, offers and the bank are made up. The payment rails (Faster Payments, RTP, PayShap, UPI, Aani, PayNow) are the real instant-payment schemes in each country.
- Change approvals, SSO, and projects per business unit need the paid Unleash tier. This demo uses tags instead.
