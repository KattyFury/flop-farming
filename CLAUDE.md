# CLAUDE.md: flop-farming

Project notes: `AGENTS.md` (top half = app, bottom = agent rules) and `docs/PROJECT-GUIDE.md`. State: `HANDOFF.md`.

## Rules

- Brain = FLOP compute only. No other AI provider, not even as backup. FLOP unusable → wait and say why.
- Changing LLM, tool-calling style, tool list, loop limits or pay mode → ask Hiếu first. (Approved in the 2026-12-02 brief:
  a per-player price limit per call, default 0.2 FLOP; miners asking more are skipped.)
- Two modes in one codebase: app (a player's private install) and `ARENA_MODE=landing` (the public hub on the VPS, no wallets).
- UI follows the nguyen0xhieu design system (Bento): `src/ds/web.css`, check with `0xhieu/design/ds-check.mjs`. Every visible
  English text needs a Vietnamese entry in `src/lib/vi.ts` (`node scripts/i18n-check.mjs`).
- A paid FLOP call is never retried silently (a timed-out call is still charged).
- One FLOP wallet = one session at a time: never run two things on the same FLOP wallet together.
- Keys: `<code root>\.secrets\keys.env` only.
- `farm/` = voucher farming runner (testnet, one wallet); how it works: `HANDOFF.md`.
- FLOP facts: `technocore/CLAUDE.md`. Check endpoints live. `technocore/` = the former floplabs_guide repo (guide + Kibble installer, merged 2026-12-12); its install links are public.
