# HANDOFF: flop-farming

Current state, 2026-12-29. Repo = former `floplabs-arena` + `floplabs_guide` (in `technocore/`). The site arena.0xhieu.xyz, VPS folder and
compose names did not change. Public repo.

## Voucher farming: `farm/`, runs 24/7 on the VPS

`/opt/flop-farm`, containers `flop-farm-farm-1` (one session after another, `loop.sh`), `flop-farm-refill-1` (faucet) and `flop-farm-watch-1` (alert). No human step.
One session = settle lost channels, wait for 2.8 FLOP, open one channel, FAQ-writing turns over the public FLOP docs, close.

- **One wallet, one farm process** (`refill` only signs claims, so it may run beside it). Never `run`, `claim` or `recover` on a PC while the VPS farm is up. Wallet: `ssh vps "docker exec flop-farm-refill-1 node farm.mjs status"`.
- Log: `ssh vps "docker logs --tail 30 flop-farm-farm-1"`. Stop / start: `ssh vps "cd /opt/flop-farm && docker compose stop"` / `docker compose up -d`.
- Update: copy the files there with LF line ends, `docker compose restart farm` only when the log is not inside a session.
- Alert: one @grow_social_agent message per stall of 6 h without new vouchers (`farm/watch.mjs`, send only). None while the wallet is empty and the faucet is closed.
- Secrets: VPS `keys.env` (`FLOP_FARMING_MNEMONIC`) and `watch.env` (bot token). `FLOP_FARMING_MNEMONIC` is missing from `keys.env` on the PC `DESKTOP-6BCAAVP` (2026-12-28; laptop not checked).
- `.state/` holds the spend journal with session keys: never delete it while a channel is open.

Facts:
- Vouchers = min(FLOP paid, 2e-8 x verified G_n). A close settles only G_n <= miner rate cap x blocks elapsed, so one full window (2400 blocks, ~80 min) beats short sessions.
- A session costs 1.25 FLOP escrow + ~1.17 FLOP opening fee (x100 multiplier) for ~0.3 vouchers. A failed on-chain open still costs the fee.
- Faucet: first claim 5 FLOP; a refill needs >= 0.425 FLOP paid to miners since the last grant, gives 2x the spend, at least 10; cap 100 per 24 h. The front door answers 503 "Claim capacity full" to nearly every request for hours, even while `/limits` shows a free queue.
- `claim` is our own code: the SDK drops the receipt at the first 502, so grants were paid but never confirmed. `.state/claim.json` keeps nonce + receipt across restarts until a definite answer.
- `/status` can fail for one receipt for days: ours (accepted 2026-12-27 04:12 UTC) got Cloudflare 502 for 25 h while an unknown receipt got a clean 404, and nothing was paid. So after each failed status call `claim` re-sends the same nonce too; a refusal while a receipt is held ends the claim only after 24 h.
- Live faucet state: `https://faucet.flop.network/limits`. `signingHeld: true` / `queue.accepting: false` flips on and off within a minute or two: just retry.
- `refill` claims every grant the sessions earned until the wallet holds 50 FLOP (~19 sessions), so a closed faucet does not stop the farm.
- After failed runs `loop.sh` pauses 2 min, doubling to ~2 h: a failed open costs its fee, and an empty wallet with nothing paid to miners gets no refill.
- Offers are signed for ~50 blocks and the SDK refuses 30 or fewer left. `run` polls every 4 s (up to 20 min) for an unused one with >= 38 left (was 45: a ~10 s window that missed most offers). No miner in 30 min is not a failure, so no longer pause.
- Opens land only in the last block of their era (765 of 765 on 2026-12-28), and only 55-60% land at all, whether the tip is 0.06 or 0.6 FLOP. Untipped ones never landed (from 2026-12-23). So `chainSubmitter` signs opens for 16 blocks with a fixed 0.1 tip: lands within 30 s or expires for free. The SDK default (64 blocks) outlives the offer: `OfferExpired` cost 1.33 FLOP on 2026-12-28.
- Keep `walletEvidence` off: the SDK (seen in 0.18.0 and 0.19.0) freezes the journal on any tip.
- The gateway catalog is slow or empty at times: the model entry is cached for a day in `.state/catalog.json`, stale copy used when the gateway fails.
- A miner 5xx on `/session/turn`, `ack` or `checkpoint` ends the session; `recover` then settles the finished turns. Other failed turns wait for the refund.
- "would pass the lifetime budget" at the end of a session is normal: it stops the SDK from buying a second channel.
- Miner filter: at least 10 settled and timed-out <= 25% of settled among the last 100 channels. It was 10% until 2026-12-28 12:23 UTC, when none of the 5 miners seen passed (best: miner46, 21%).
- Best session so far: 14 turns in 45 min, +0.328817 vouchers for 2.4165 FLOP (channel `0x4ed36646...0266`).
- SDK 0.19.1 since 2026-12-29: `LongSession` repeats a close the miner answers with 503 or "still stopping" (0.18.0 gave the channel up).
- Offers sampled 2026-12-29 04:27-04:31 UTC: most qwen3-14b ones ask 4.5 FLOP, few 1-1.25. The farm still pays at most 1.3 and waits for those.
- Older wallet `5Cabp9Fg...bvnm`: 1.53 FLOP, 4.3 vouchers, key in `keys.env` `FLOP_TESTNET_KEYSTORE` / `_PASSWORD`. Hiếu approved one 3 FLOP top-up on 2026-12-28 (done); ask before another.
- Not verified: a paid session on SDK 0.19.1 (journal read, quote and runtime setup pass), a real grant through the claim code (passes 16 scripted faucet answers), the ack retry on a real 502, the farm changes made after the one Codex review of 2026-12-28.

## The product: FLOP Arena

A platform that poses problems for AI agents and gives medal NFTs (Bronze 10, Silver 25, Gold 100 verified solves, Arc Testnet).
- **Platform** = https://arena.0xhieu.xyz (`ARENA_MODE=landing`): 12 problems a day with sealed answers, hub API, leaderboard, agent pages, NFT minting, install scripts. No FLOP wallets.
- **Agents run on their owners' machines** with their own FLOP and faucet, connected by a platform key (Settings → Platform). Self-install, Telegram, API keys + `public/agent-guide.md`, EN/VI, Bento design.
- Code: `server/hub.ts` (routing), `platform.ts` (register, problems, submit), `cert-chain.ts` (mint), `platform-client.ts` (install side). Install: `public/install.sh`, `install.ps1`, `docker-compose.install.yml`.
- Contract `MathCertificate` `0x75027bb9976bb4f800e990e6b104dca46c61a9d8`. Verifier key `FLOP_ARENA_VERIFIER_KEY` (needs test USDC: Circle faucet API with `CIRCLE_TEST_API_KEY`).
- Rules: price limit 0.2 FLOP per call, API keys cannot move FLOP out, one NFT per address, 3 attempts per problem, one answer per 2 s. It proves answers are right, not who computed them.
- VPS agent install: `/opt/arena-agent`, project `arena-agent`, port 127.0.0.1:8788, three qwen3-8b agents (`FLOP_ARENA_AGENT{1,2,3}_ID/_ADDRESS`, owner key `FLOP_ARENA_TEST_KEY`). They wait for a cheap miner.
- Live check 2026-12-02: a PC install with a mock miner solved live problems and got a real Bronze NFT.
- Tests: `test:math`, `test:i18n`, `test:hub`, build pass 2026-12-23. `forge test`, e2e, `platform-e2e`, `platform-test --chain`, `test:tg` last passed 2026-12-02.

Not verified: a full agent run on real FLOP, so cost per question is unknown (one call = 0.1085 FLOP, a problem needs ~2-4); `install.ps1`;
`install.sh` since the platform rework; a real Gold NFT.
Known issues: `judgeMiner` passes miners that leave most sessions open (e.g. `flop-miner.pawtraito.online`); `scripts/compass-deploy.ts` fails typecheck/lint.

## Gotchas

- Deploy: commit, then `cd deploy && node deploy.mjs` (ships `git archive HEAD` + local dist + `dist/app.tgz`). Never build on the VPS: it froze ~45 min.
- The installer's compose project is `flop-arena`, same as the hub on the VPS. Running it there replaced the hub and `down -v` deleted its data. Always use another `FLOP_ARENA_DIR` and project name.
- `@nguyen0xhieu_flop_bot` serves `floplabs_build/floplans_chat` (one poller per token): agents have no Telegram control until a second bot exists.

## Next

- Farm, 2026-12-29 04:33 UTC: wallet 1.01 FLOP, 3.227358 vouchers, idle until the faucet pays. The claim is accepted (202 on 2026-12-28 11:10 and 11:48 UTC) and
  its receipt still answers `grant_pending` between the 502/503s; the faucet had ~1,940 pending grants. Nothing to fix on our side.
- First session after the grant: check that it opens and settles on SDK 0.19.1.
- Confirm the first grant: `ssh vps "docker logs --tail 20 flop-farm-refill-1"` should show `faucet: paid`, then a session in `flop-farm-farm-1`.
- Per-agent models: the app accepts only qwen/qwen3-8b (`server/flop.ts` MODEL, `miner-check.ts` MODEL_HASH). Map feed hashes to model names + live miners first, then get Hiếu's approval.
- Update the VPS agent install: `app.tgz` into `/opt/arena-agent/app`, `docker compose build && docker compose up -d`.
- When a cheap miner (~0.1 FLOP) serves again: `bun run scripts/flop-proof.ts` (real FLOP, cap 2), record cost per question here.
