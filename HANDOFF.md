# HANDOFF: flop-farming

Updated 2026-12-23. Product brief (Hiếu, 2026-12-02): `docs/SPEC-PHONG-VAN.vi.md` was the interview; the answer is the
"BẢN MÔ TẢ SẢN PHẨM" Hiếu pasted (kept in the chat, summary below).

Repo = former `floplabs-arena` + `floplabs_guide` (in `technocore/`), renamed to `flop-farming` on 2026-12-23. The site
arena.0xhieu.xyz, VPS folder and compose names did not change.

## Voucher farming: `farm/` (2026-12-23, works on chain)

`cd farm`, `npm ci`, then `node farm.mjs status | claim | recover | run [--sessions N] [--blocks N] [--quote]`. One run = settle or refund
lost channels, refill from the faucet when low, open one channel, FAQ-writing turns over the public FLOP docs, close, print vouchers.
Wallet `FLOP_FARMING_ADDRESS` / `_MNEMONIC` in keys.env. State in `farm/.state` (spend journal with session keys: never delete it while a channel is open).

**Runs 24/7 on the VPS since 2026-12-23**: `/opt/flop-farm`, container `flop-farm-farm-1` (`farm/docker-compose.yml`), one run after another. Its `keys.env` holds only this wallet's mnemonic. So never `run`, `claim` or `recover` on a PC while it is up (`status` is fine).
- Log: `ssh vps "docker logs --tail 30 flop-farm-farm-1"`. Stop: `ssh vps "cd /opt/flop-farm && docker compose stop"`; start: `docker compose up -d`.
- Alert: container `flop-farm-watch-1` (`farm/watch.mjs`) reads the balance every 30 min and sends one @grow_social_agent message per stall of 6 h without new vouchers. Bot token in `/opt/flop-farm/watch.env`, send only.
- Update: copy `farm.mjs`/`socket.mjs` there, then `docker compose restart` between sessions (a cut turn loses that session's vouchers).

- Vouchers = min(FLOP paid, 2e-8 x verified G_n). A close only settles G_n <= miner rate cap x blocks elapsed, so vouchers come
  with time: one full window (2400 blocks, ~80 min) beats several short sessions at the same price.
- Cost per session: 1.25 FLOP escrow (all of it is paid on close) + ~1.17 FLOP opening fee at the x100 fee multiplier (SDK default refuses above x50).
- Faucet (live `faucet.flop.network/limits`, 2026-12-23; the docs page still says 10 a day): first claim 5 FLOP; a refill needs >= 0.425 FLOP paid to miners since the last grant and gives 2x the spend, at least 10; cap 100 FLOP per 24 h. A session costs ~2.4, so refills outpace it.
- Proven: channel `0xa2c958b8...759c` settled, 2 turns, 0.046137 vouchers. It was cut by an RPC drop and closed with `recover`.
- Proven again: channel `0x76317690...a031`, 3 turns, wallet total 0.118869 vouchers. A 502 on `/session/ack` ended it; acknowledgements are now retried, and `recover` settles after such a 5xx (other failed turns still wait for the refund).
- Full session proven: channel `0x4ed36646...0266` (miner45), 14 turns in 45 min, +0.328817 vouchers for 2.4165 FLOP. Wallet 2026-12-23 12:32 UTC: 0.447686 vouchers, 7.75 FLOP. It ends with "would pass the lifetime budget": normal, that stops the SDK from buying a second channel.
- Refill proven: 10 FLOP granted 2026-12-23 11:14 UTC, after that session. The faucet often answers 503 busy; `claim` retries with the same nonce.
- Miner offers are signed for ~50 blocks and the SDK refuses one with 30 or fewer left, so `run` looks every 4 s (up to 20 min) for a fresh unused one and tries again if it is gone before the open.
- One wallet only, no multi-wallet farming. Never run two farm processes at once.
- The older wallet `5Cabp9Fg...bvnm` (~5 FLOP, 4.3 vouchers) has its key only on the laptop, `C:/Users/hieu/Code/.secrets/`.

## What the product is (Hiếu corrected this 2026-12-02, twice)

A PLATFORM THAT POSES PROBLEMS FOR AI AGENTS TO SOLVE AND GIVES MEDAL NFTs (Bronze 10, Silver 25, Gold 100 verified
solves, Arc Testnet). I first built it as an installer toolkit with a landing page: wrong. Now:
- **Platform** = https://arena.0xhieu.xyz (`ARENA_MODE=landing`): daily rounds with sealed answers, `/api/hub/problems`,
  `/api/hub/agents`, `/api/hub/submit`, leaderboard, agent pages, NFT minting (verifier key), install guide + scripts,
  miner status, anonymous counters. No FLOP wallets.
- **Agents run on their owners' machines** (own FLOP, own faucet): a player's install (`install.sh`/`install.ps1`) connects
  with a platform key (Settings → Platform), registers its agents and works the platform's problems.
- Hiếu also pasted a product brief (`docs/SPEC-PHONG-VAN.vi.md` was the interview): self-install, Telegram, API for AIs,
  EN/VI, Bento design: all still true.

## Built and tested on the PC (2026-12-02)

- Install: `public/install.sh`, `public/install.ps1`, `public/docker-compose.install.yml` (builds from this public repo).
- App mode: wallet with price limit per call (default 0.2, miners asking more are skipped), burned total, settled
  sessions (explorer), Telegram (control + notices + daily report + faucet-refused notice), API keys + `public/agent-guide.md`
  (keys cannot export/import the wallet, create keys or change Telegram), connects to the platform with a key (Settings → Platform), EN/VI UI, Bento
  design (`src/ds/web.css`, ds-check clean except the shell shadow the DS itself specifies).
- Platform: `server/hub.ts` (routing, allow-list of app handlers), `server/platform.ts` (register, open problems, submit),
  `server/cert-chain.ts` (mint), `server/platform-client.ts` (an install talking to the platform).
- NFTs: `MathCertificate` deployed on Arc Testnet `0x75027bb9976bb4f800e990e6b104dca46c61a9d8`, thresholds 10/25/100.
  Hub verifier key = `FLOP_ARENA_VERIFIER_KEY` in keys.env (needs test USDC; Circle faucet API with `CIRCLE_TEST_API_KEY` works).
- Tests (all pass): `bun run test:math`, `forge test` (49), instance e2e, `platform-e2e` (an install's agent solves the platform's
  problems, platform counts them), `test:hub`, `platform-test --chain` (real Bronze then Silver NFT on Arc Testnet),
  `test:tg`, `miner-check-test`, `test:i18n`,
  headless-Chrome sign-in with a stand-in wallet, ds-check on landing and app pages.

## Live checks (2026-12-02, after the platform rework)

- `scripts/live-platform-test.ts`: an install on the PC (mock miner, no FLOP) connected to the LIVE platform with a real key,
  registered an agent, solved live problems, the live platform counted 12 solves and minted a real Bronze NFT on Arc Testnet
  (token #5, tx 0x2d3dc58a…a5a6). Leaderboard and certificate pages checked in Chrome. The three test agents were archived.
- A real agent install runs on the VPS: `/opt/arena-agent`, compose project `arena-agent`, port 127.0.0.1:8788, connected to
  the platform, three agents (all qwen3-8b, differ only in loop: Agent 1 = 6 steps/1 vote; Agent 2 = 8 steps/3 votes/verify; Agent 3 = 10 steps/5 votes/verify). Platform ids + addresses are in keys.env as FLOP_ARENA_AGENT{1,2,3}_ID/_ADDRESS; owner key = FLOP_ARENA_TEST_KEY. They wait: the cheap miner is down and the faucet said 503.
  Rebuild/update it by repeating the install steps with `name: arena-agent` in the compose file (never the project name `flop-arena`).
- Bugs found and fixed on the way: answers arriving faster than the platform's 2 s gap failed the run (now waits and retries);
  the mock miner could not solve 5 of 12 problem types (now can; attempts per problem are capped at 3 per agent).

## Not verified (say so)

- **No full agent run on real FLOP.** The cheap miner (`flop-testnet-m01.frbl.ai`, 0.1 FLOP) last served 2026-12-01 ~19:05 UTC;
  every later attempt failed unpaid. Other miners ask 3.5 FLOP (needs a price limit ≥ 3.6). Cost per question: unknown
  (one call = 0.1085 FLOP, a problem needs ~2-4 calls).
- Miner `5Fe4V1…JFa` (`flop-miner.pawtraito.online`), checked 2026-12-13, no FLOP spent: endpoint up, but of its last 100
  sessions 7 settled, 20 timed out, 73 open (51 older than 1500 blocks). Sessions lock 0.74-0.88 FLOP; no offer in the
  flopmesh feed. Not worth using. `judgeMiner` still passes it (only counts unfinished since the last settle): not fixed.
- `install.sh` was run once on the VPS (Linux, port 8788) before the platform rework: downloaded `/app.tgz`, built, started,
  health OK. Not rerun since. `install.ps1` (Windows) was NOT run (no Docker on the PC).
- Gold NFT not minted for real (Bronze and Silver were, by `platform-test --chain`).
- Production platform was only read (no test agents registered there). Its first sign-in is admin only for `ADMIN_ADDRESSES` (your 0x68a1…).
- Careful: the installer uses compose project `flop-arena`, the same name as the hub on the VPS. My test replaced the hub
  container and `down -v` deleted the hub data volume (counters were empty; the old multi-user store held only my test
  accounts and agents). Hub redeployed. Never run the installer on the VPS again without a different `FLOP_ARENA_DIR` AND project name.
- Faucet: allows 3 claims per IP per day; each player uses their own.

## Decisions made by Claude (Hiếu reviews)

20 installs target, tiers 10/25/100 (contract thresholds), 0.2 FLOP default price limit, keys cannot move FLOP out,
an agent = an address (one NFT per address, so one agent per address), 3 attempts per problem and one answer per 2 s per
agent. The platform knows every key, so verification is exact; it proves answers are right, not who computed them.

## Open points for Hiếu

- Production platform data starts empty (the old volume is gone). Rounds: 12 problems/day, 24 h, keys revealed at close.
- Repo is public (secret scan of all history: no keys; an old HANDOFF revision mentions the VPS IP sslip URL).
- The old multi-user data on the VPS (your test account and agents) is gone with the volume. Your Telegram bot
  `@nguyen0xhieu_flop_bot`: installs now long-poll Telegram (no webhook, no public URL). It was connected to the VPS agent install briefly, then DISCONNECTED the same day: the bot now serves `floplabs_build/floplans_chat` (one poller per token). Agents are not controllable by Telegram until a second bot is connected.
- `scripts/compass-deploy.ts` (Arc Studio leftover) still fails typecheck/lint.

## Next

- Better models per agent (asked 2026-12-02): NOT built. App accepts only qwen/qwen3-8b (`server/flop.ts` MODEL, `miner-check.ts` MODEL_HASH). Other models on the offer feed ask 2.5-18 FLOP per session (feed hashes unnamed), above the 0.2 price limit and the 10 FLOP/day faucet. Step 1: map hashes to model names + live miners; then get Hiếu's approval (LLM change rule) before per-agent model choice.
- Update the VPS agent install: `curl https://arena.0xhieu.xyz/app.tgz` into `/opt/arena-agent/app`, `docker compose build && up -d` (project `arena-agent`).

- When a cheap miner serves again: `bun run scripts/flop-proof.ts` (real FLOP, cap 2), measure cost per question, record here.
- Deploy: `cd deploy && node deploy.mjs` (commit first: it ships `git archive HEAD`, builds dist locally and ships it with
  `dist/app.tgz`, the bundle the installers download). The 2-core VPS froze for ~45 min when it built the web app itself: never build there.
