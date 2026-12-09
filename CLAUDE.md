# HIGHSC0RE

A score tracker for vintage consoles that can't save: Game Boy and NES now, with Sega Master
System II and SNES to come. Family and friends key in scores on their phones from the couch.
There are no accounts: players are just names.

Sister projects (in `../`): **wishlistr** (same stack, see its `worker/`) and **bekindrewind**
(PWA setup in `manifest.json` / `sw.js`; retro CRT styling in `retro.html`). Reuse their
patterns; don't invent new ones without a reason.

## Stack (match wishlistr, no exceptions without asking)

- **Page:** a single `index.html` with inline CSS and JS. No framework, no build step,
  no npm for the page. One Google Font is fine.
- **Data:** CSV files in this repo (schemas below). The page reads them through the
  unauthenticated GitHub Contents API, so it is always current, and falls back to the
  relative file if rate-limited. Re-fetch when the tab regains focus.
- **Writes:** a Cloudflare Worker in `worker/` (`worker/src/index.js`, `wrangler.toml`).
  It holds `GITHUB_TOKEN` as a secret, checks a shared key header, edits the CSV and commits.
  On a 409 (stale sha) it refetches and retries. Copy the shape of
  `../wishlistr/worker/src/index.js`, including its CSV parser/serializer, so the page and
  the Worker share one CSV dialect.
- **Hosting:** GitHub Pages at `https://wonderdk.github.io/highsc0re/`. The Worker's CORS
  allows that origin only.
- **PWA:** `manifest.json`, `sw.js`, icons, like bekindrewind. The service worker must never
  cache the CSV data.

## Data model (proposal; the planner may refine it)

`platforms.csv`: `id,name,short,color,sort`
`games.csv`: `id,platform_id,title,score_type,notes,created_at`
- `score_type`: `points` (higher wins) | `time` (lower wins, stored in milliseconds) |
  `progress` (furthest wins, e.g. "6-2"; needs an ordering rule) | `versus` (win/loss
  between named players)

`players.csv`: `id,name,created_at` (name matching ignores case and extra spaces; no duplicates)
`scores.csv`: `id,game_id,player_id,value,display,played_at,note,device,created_at`
- `device` is a random per-browser id kept in localStorage, the same as wishlistr. Never a name.

IDs are short, stable slugs or random ids and are never reused. Commit messages from the
Worker read like `Score: kim tetris-gb 123456`.

## UX rules

- Mobile first. Adding a score takes no more than 3 taps plus typing the number: pick the game
  (recent ones first), pick the player (name chips), type the value, save.
- A new game or player can be added inline in that flow, without leaving it.
- Show "NEW HIGH SCORE!" when a record is beaten.
- Filters: platform, game, player. Leaderboard per game (1ST/2ND/3RD...). A player page.
- Editing and deleting a score sit behind a soft password, like wishlistr's owner view.
  It's honour-system only: the CSV is public.
- JSON or CSV export for backup.

## Design rules

- 80s arcade look: black background, neon accents, a subtle CRT scanline overlay, the Press
  Start 2P font for headings and scores (with a readable font for small body text).
- Accent colour per platform: Game Boy pea-green, NES red/grey, SMS blue, SNES purple.
- **No trademarked logos, box art or game sprites.** Draw your own pixel icons in CSS/SVG.
- Touch targets ≥ 44px. Contrast that is readable on a phone in a dim living room.
- UI language: English, unless the owner says otherwise (open question).

## Security

- Never commit `GITHUB_TOKEN` or any secret. Secrets live only in the Cloudflare dashboard.
- The shared write key in `index.html` is public by design (it just keeps bots off the
  Worker). The Worker must validate every field: length limits, allowed `score_type`
  values, numeric `value`, and ids that already exist.

## Agent workflow

Subagents are in `.claude/agents/`:
1. **planner** (Opus): writes and updates `PLAN.md`, with milestones, acceptance criteria and
   open questions. It writes no code.
2. **builder** (Sonnet): builds one milestone at a time, exactly as `PLAN.md` describes.
3. **tester** (Sonnet): writes and runs Playwright tests in a mobile viewport against a local
   static server, with the Worker mocked. It reports failures and doesn't fix them.
4. **reviewer** (Opus): checks the diff against `PLAN.md` and this file.

Loop per milestone: builder → tester → reviewer → the owner approves → commit. Stop and ask
the owner between milestones. Commit only when the owner says so; never push without asking.

## Open questions (resolve during planning)

- Which score types are needed at launch (points only, or time/progress/versus too)?
- Photo proof of a score (images stored in the repo)?
- UI language: English or Danish?
