# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Pixel War: a collaborative on-chain 64×64 pixel canvas on Stellar Soroban. Next.js 15 / React 19 frontend, three Rust Soroban smart contracts (Pixel, Leaderboard, Achievement). No backend server — the frontend talks directly to Soroban RPC and polls contract events.

## Commands

### Frontend (run from repo root)

```bash
npm run dev            # dev server (localhost:3000)
npm run build           # production build
npm run lint             # next lint
npm run format           # prettier --write .
npm run format:check     # prettier --check .
npm test                 # vitest run (all tests)
npx vitest run src/lib/utils.test.ts   # single test file
npx tsc --noEmit          # type-check only
```

### Contracts (run from `contracts/`)

```bash
cd contracts
cargo test                                    # all contract unit tests
cargo test -p pixelwar-pixel-contract          # single contract's tests (see Cargo.toml [package] name per crate)
cargo build --target wasm32v1-none --release   # compile to wasm
stellar contract build --manifest-path Cargo.toml --locked --out-dir ../public/wasm  # build + place wasm for frontend
```

After rebuilding contracts, copy the new `.wasm` files into `public/wasm/` (the frontend loads compiled wasm directly via `Client.fromWasm`, not compiled contract bindings) — see `DEPLOY.md` for the full deploy sequence (`stellar contract deploy` + `init --admin`).

CI (`.github/workflows/ci.yml`) runs four independent jobs on every push/PR: `cargo test` (contracts), `vitest run` (frontend), `tsc --noEmit` + `lint` + `format:check`, and `next build`.

## Architecture

### No backend — client talks to Soroban directly

There is no API layer. The browser holds Soroban `Client` instances (`@stellar/stellar-sdk/contract`) built directly from the compiled `.wasm` blobs in `public/wasm/` (`src/lib/contracts.ts`, `Client.fromWasm`). Paint actions are signed in-wallet and submitted straight to Soroban RPC. State changes propagate to the UI only via event polling, not React Query/SWR-style refetching.

### Event streaming is the sync mechanism

`src/providers/event-provider.tsx` (`EventProvider`) polls `server.getEvents()` against `CONTRACT_PIXEL` and `CONTRACT_ACHIEVEMENT` every 3s, using two independent cursors (one per contract) and ID-based dedup sets. It only polls while a wallet is connected (`state.status === 'connected'`); it tears down its interval on disconnect. Components subscribe via `useEvents()` / `subscribe()` rather than fetching state themselves — new pixels, leaderboard re-ranks, and toasts are all driven off this stream, buffered to `MAX_EVENTS = 200`.

### Soroban storage-budget constraint shapes the contract API

Soroban's persistent-storage read budget is 100 entries per invocation, so contracts can't return the whole canvas or leaderboard in one call:

- Pixel contract's `get_canvas_slice(start_row, end_row)` returns one row (64 cells) at a time; the frontend assembles the full canvas via 64 sequential reads.
- Leaderboard contract can't enumerate storage keys, so it maintains an explicit `PlayerList` (`Vec<Address>`) in instance storage to iterate players for `get_top_players()`.

Keep this budget constraint in mind before adding any "return everything" contract function.

### Contracts are a Rust workspace, independently deployed

`contracts/` is a Cargo workspace with three `#![no_std]` crates (`pixel`, `leaderboard`, `achievement`), each its own Soroban contract deployed and initialized (`init --admin ...`) separately — they do not call each other on-chain. Per README's "Future improvements," `paint_pixel` does **not** currently invoke the leaderboard contract; leaderboard/badge state is driven from the frontend reacting to events, not cross-contract calls. Don't assume score/badge updates happen atomically with a paint tx.

Contract IDs live in `src/lib/constants.ts` and must be updated after every redeploy (see `DEPLOY.md`).

### Wallet state

`src/providers/wallet-provider.tsx` wraps `@creit-tech/stellar-wallets-kit` (Freighter, Albedo, xBull, Lobstr) and is the source of truth for connection status/address, gating `EventProvider`'s polling loop.

### Frontend structure

- `src/app/dashboard/` — canvas, leaderboard, and profile pages
- `src/components/dashboard/` — canvas rendering (`pixel-canvas.tsx`, plain `<canvas>` element, not DOM nodes, for perf), paint flow, leaderboard table, activity sidebar, profile
- `src/lib/contracts.ts` — wasm/client caching factory (`clientCache`/`wasmCache`) for all three contracts
- `src/lib/constants.ts` — network, RPC URLs, contract IDs, canvas size (hardcoded to Stellar Testnet — no network switch yet)

Canvas state also persists to `localStorage` client-side so the grid survives reloads without a full 64-row re-sync (full on-chain resync on connect is not yet implemented — see README's future-improvements list).
