# HIGHSC0RE plan

Status: revised with the owner's final decisions (section 5). The visual reference is
`design/mockup.html`.

## 1. Goal

HIGHSC0RE is a phone-first page at `https://wonderdk.github.io/highsc0re/` that works like the
high-score screen of an 80s arcade cabinet, for consoles that can't save. Family and friends
log **points** for Game Boy and NES games (SMS II and SNES are seeded but switched off) in
three taps plus typing the number. They identify themselves with three-letter initials, see a
glowing `RANK SCORE NAME` board per game, and get a "NEW HIGH SCORE!" moment. There are no
accounts. Data is CSV in the public repo. Reads go straight to GitHub. Writes go through a
Cloudflare Worker that holds the token and makes one atomic commit per request. Two phones
saving at the same second must both land. Games are added by the owner behind a soft
password, picked from a built-in title catalog so they're spelled right, and each one gets a
retro colour theme instead of cover art.

## 2. Decisions

### 2.1 Stack and files

```
index.html                    single page, inline CSS + JS, no framework, no build
data/platforms.csv  data/games.csv  data/players.csv  data/scores.csv
data/catalog/gb.json  nes.json  sms.json  snes.json      (M4, static title lists)
worker/src/index.js  worker/wrangler.toml  worker/test/worker.test.mjs
tools/catalog/build-catalog.mjs                          (M4, one-off dev script, no deps)
tests/                        Playwright + node --test (tester only; own package.json)
manifest.json  sw.js  icon.svg  icon-192.png  icon-512.png  (M6)
```

- **Font:** Press Start 2P (the one Google Font) for **all** text, uppercase, per CLAUDE.md
  and the mockup. Smallest size is 10px, except the tab-strip labels (7px and 9px per mockup v3, see O4); body text is 11px, as in the mockup.
- **Config block** at the top of the `<script>`, as in wishlistr: `REPO = "wonderdk/highsc0re"`,
  `BRANCH = "main"`, `DATA_DIR = "data"`, `WORKER_URL = "https://highsc0re.wonderdk.workers.dev"`,
  `WRITE_KEY = "<random 40 chars>"`, `THEMES` (2.3), `STRINGS` (all UI text in one object;
  English only, read through `t(key)`).
- **localStorage**, prefixed `hs_`:
  - `hs_device`
  - `hs_cache`: CSV text and sha per file
  - `hs_pending`: rows the Worker confirmed but a read hasn't returned yet
  - `hs_recent_games`: max 6 game ids. Used by the M2 PLAY screen and **obsolete from M3**,
    when the builder removes it.
  - `hs_last_player`
  - `hs_ratelimit_until`
- **sessionStorage:** `hs_admin`, the admin password that was accepted. It's asked for once
  and remembered for the session, the same as wishlistr's `wl_mode`.
- **CSV dialect:** `parseCSV`, `csvCell` and `buildCsv` are copied from
  `../wishlistr/worker/src/index.js`, with a column list per file. Page and Worker use
  identical code. Line endings are `\n`, there's a trailing newline and no BOM.
- **Routes (from M3):**

  | route | shows |
  |---|---|
  | `#/` or empty | the **front page**: the swipeable scoreboard, opening on the most recently scored game |
  | `#/boards/<game_id>` | the front page, opening on that game (deep link) |
  | `#/boards` | the all-games list (platform filter; admin and export footer from M5) |
  | `#/player/<player_id>` | the player page |
  | `#/play` | legacy: `replaceState` to `#/` |

  Swiping between boards does **not** change the hash. The current game is held in memory,
  so returning to `#/` from a player page restores it, while a fresh load opens on the most
  recent game. Up to M2 the default route was `#/play`.

### 2.2 CSV schemas (all in `data/`)

| file | columns |
|---|---|
| `platforms.csv` | `id,name,short,color,sort,active` |
| `games.csv` | `id,platform_id,title,score_type,theme,icon,sort,notes,created_at` (the `icon` and `sort` columns are added in M3) |
| `players.csv` | `id,name,created_at` |
| `scores.csv` | `id,game_id,player_id,value,display,played_at,note,device,created_at` |

**Platforms**
- `active` is `1` or `0`. A `0` platform's games are hidden from the front-page strip, the
  filters and the add-game modal.
- Platform ids are fixed: `gb`, `nes`, `sms`, `snes`.

**Games**
- `id` is `slug(title) + "-" + platform_id`, e.g. `super-mario-bros-3-nes`.
- `slug()`: lowercase, then `æ→ae ø→oe å→aa`, then strip accents with NFD, then turn each run
  of non-`[a-z0-9]` into `-`, trim the dashes and cap at 40 characters.
- If two **different** titles produce the same slug, add `-2`. A title that matches an
  existing game on the same platform (case- and space-insensitive) is rejected with
  `game_exists`.
- `title`: 1–80 characters.
- `notes`: 0–140 characters.
- `score_type`: **only `points` at launch**. Higher wins, `value` is `0..9999999999`, and
  `display` is the same digits.
  - *Later (not built):* `time` (lower wins, ms), `progress` (stored as `A*1000+B`), `versus`
    (needs a `matches.csv`). The Worker rejects anything except `points` with
    `unsupported_score_type`.
- `theme`: one of the `THEMES` keys in 2.3.
- `icon` (from M3): one of the `ICONS` keys in 2.3b. An empty or unknown value renders the
  generic `cart` icon.
- `sort` (from M3): an integer. The front-page strip orders games by `sort` ascending.
  - Rows with an empty or non-numeric `sort` come after all the numbered ones, in CSV row
    order.
  - Use steps of 10 so a game can be slotted in between.
  - `/game` (M5) appends with `max(sort) + 10`.
- **Old rows still work.** Both parsers are header-driven and fill missing columns with `""`,
  so a `games.csv` without `icon`/`sort` parses fine in the page and the Worker, and comes out
  in CSV row order with the `cart` icon.

**Players** are arcade initials.
- `name` is 3 characters `[A-Z0-9]`, stored uppercase.
- `id` is the lowercase form of `name`.
- Initials are unique. A set that's already taken is rejected with `initials_taken` and is
  **never** given a suffix.
- There's no name matching or slug logic for players.

**Scores**
- `id` is `s_` plus 10 characters `[a-z0-9]`, **generated by the page**, so retries are
  idempotent.
- `played_at` is `YYYY-MM-DD`: the phone's local date, defaulting to today. It must be no
  later than tomorrow and no earlier than 1985-01-01.
- `created_at` is ISO-8601 UTC, set by the Worker.
- `device` is `d_` plus `crypto.randomUUID()`. Regex: `^d_[A-Za-z0-9-]{6,64}$`.
- `note` is 0–140 characters.

**All text fields**
- Values are trimmed. Control characters are rejected.
- A leading `= + - @` is rejected, so the CSV export is safe to open in Excel.

**Boards** follow the mockup, which shows JAM at both 1ST and 3RD:
- A game board lists **every run**, best first (duplicate initials allowed), like a cabinet
  that never runs out of rows.
  - The rows scroll inside the bezel (see M3).
  - The tab strip, the `SCORE NAME` header and the `+ ADD SCORE` button stay put.
- Columns are `RANK SCORE NAME`. Ranks continue past 10 (`11TH`, `12TH`, `21ST`, `22ND`,
  `23RD`, `100TH`...).
- Every row uses the **same font size**. Colour does the work: 1st is yellow, 2nd–10th cyan,
  and 11th onwards `--label`, the dimmer colour.
- Tapping a row opens that player's page.
- The board renders all rows at once, which is fine for a family's volume. If one game ever
  passes about 500 runs, render in chunks of 100 as you scroll.
- Ties go to the earlier `played_at`, then the earlier `created_at`. Ranks aren't shared.
- On the board, scores are zero-padded to the width of the longest score shown (at least 6
  digits).
- The player page shows each game's **personal best** and where that run sits on the board,
  plus all of the player's runs, newest first.

### 2.3 Colour themes

`THEMES` lives in `index.html`. Each theme sets `--game` and `--game-glow`, which drive the
`.g-game` text bloom and the game boxes.

| key | label | `--game` | `--game-glow` |
|---|---|---|---|
| `dmg` | DMG GREEN | `#9bdc3a` | `#3f8f10` |
| `red` | ARCADE RED | `#ff3b5c` | `#ff0040` |
| `gold` | COIN GOLD | `#ffd84a` | `#ff9d00` |
| `sky` | SKY BLUE | `#6ad0ff` | `#1a8cff` |
| `pink` | NEON PINK | `#ff5fd2` | `#ff00a8` |
| `violet` | ULTRA VIOLET | `#b58cff` | `#7a3cff` |
| `lava` | LAVA ORANGE | `#ff8a3d` | `#ff4b00` |
| `mint` | ICE MINT | `#5fffd0` | `#00d8a0` |

**Suggested theme for a new game:** start from the platform default (`gb→dmg`, `nes→red`,
`sms→sky`, `snes→violet`). If another game on that platform already uses it, move to the next
theme in table order (wrapping round) that isn't used on the platform yet. If all 8 are used,
keep the platform default. The rule is deterministic, so it can be tested.

### 2.3b Game icons (from M3)

`ICONS` lives in `index.html`: inline SVG `<symbol>`s, 16×16, `shape-rendering: crispEdges`,
drawn by us, in the style of the mockup. Fill with `currentColor` = `--game`.

| key | drawing | used by |
|---|---|---|
| `brick` | a brick wall block | Super Mario Bros. |
| `three` | a block with a white "3" | Super Mario Bros. 3 |
| `lblock` | a solid L tetromino (the mockup's `i-blocks`) | Tetris |
| `pill` | a horizontal two-colour capsule | Dr. Mario |
| `cart` | a generic game cartridge (fallback for any other game) | new games |

`worker/src/index.js` keeps a copy of the key list, used to validate `/game` in M5.

### 2.4 Reading data (page)

GitHub allows 60 unauthenticated requests per hour per IP, and every phone on the home wifi
shares one IP, so the page reads sparingly:

1. On boot, render straight from `hs_cache`.
2. Make one `GET https://api.github.com/repos/wonderdk/highsc0re/contents/data?ref=main` to get
   each file's sha.
3. For each CSV whose sha has changed, `GET .../contents/data/<file>?ref=main` with
   `Accept: application/vnd.github.raw`, then update `hs_cache`. A normal refresh costs 1–2
   requests.
4. If a request fails, or GitHub answers 403/429 with `X-RateLimit-Remaining: 0`:
   - fetch the relative `data/<file>.csv?t=<now>` with `cache: "no-store"` instead;
   - set `hs_ratelimit_until` from `X-RateLimit-Reset`;
   - skip the API until that time.
5. Merge `hs_pending` into what was read. A pending row is dropped once a fetched CSV contains
   its id, or after 15 minutes.
6. Refetch on `visibilitychange` and `focus`, debounced to 15 seconds.
7. The catalog JSON is a static file, so it's fetched from the relative
   `data/catalog/<platform>.json`, never through the API, and only when the add-game modal
   needs it.

### 2.5 Worker API contract

**Basics**
- Base URL: `WORKER_URL`.
- Every route is `POST` with a JSON object body of at most 4 KB, and every response is JSON.
- Every request sends `X-Highscore-Key: <WRITE_KEY>`.
- Admin routes also send `X-Highscore-Admin: <password>`, which is checked against the
  `ADMIN_PASSWORD` secret.
- Secrets: `GITHUB_TOKEN`, `HIGHSCORE_KEY` and `ADMIN_PASSWORD`. Compare them after `.trim()`,
  as wishlistr does.
- CORS:
  - `Access-Control-Allow-Origin: https://wonderdk.github.io` only;
  - methods `POST, OPTIONS`;
  - headers `Content-Type, X-Highscore-Key, X-Highscore-Admin`;
  - `Vary: Origin`;
  - `OPTIONS` returns 204.

**Error shape:**
`{ "ok": false, "error": "<code>", "field": "<if relevant>", "message": "<English>" }`

| HTTP | `error` | when |
|---|---|---|
| 400 | `bad_json` | the body isn't a JSON object |
| 400 | `invalid_field` | a 2.2 rule fails; `field` names the field |
| 400 | `unsupported_score_type` | anything except `points` |
| 401 | `unauthorized` | the write key is wrong or missing |
| 403 | `forbidden` | the admin password is wrong (admin routes) |
| 404 | `not_found` | unknown route, or the `game_id`/`player_id`/`platform_id`/score `id` doesn't exist, or the platform is inactive (`/game`) |
| 405 | `method_not_allowed` | the method isn't POST or OPTIONS |
| 409 | `initials_taken` | `new_player.initials` already exists |
| 409 | `game_exists` | the same title is already on that platform |
| 409 | `id_conflict` | the score `id` already exists with different content |
| 413 | `too_large` | the body is over 4 KB |
| 500 | `not_configured` | a secret is missing |
| 502 | `github_error` | GitHub returned something unexpected; its status goes in `message` |
| 503 | `busy` | still conflicting after 5 attempts (2.6); the page resends the **same** body |

#### `POST /score`: no password

```json
{ "id": "s_k3j9x0a1bq", "game_id": "tetris-gb",
  "player_id": null, "new_player": { "initials": "SKC" },
  "value": 254300, "played_at": "2026-12-09", "note": "", "device": "d_6f1c..." }
```

- Exactly one of `player_id` or `new_player` must be set.
- `value` is an integer.
- The Worker checks the fields in this order:
  1. **Idempotency first.** If the same `id` exists with the same game, player and value,
     return 200 with `duplicate: true` and write nothing. If the `id` exists with different
     content, return 409 `id_conflict`.
  2. Then everything else, including `initials_taken`.
- If `new_player` is set, the new player row and the score go into **one commit**, so either
  both land or neither does.

The success response:

```json
{ "ok": true, "duplicate": false,
  "score": { "...row..." }, "player": { "...row..." }, "player_created": true,
  "rank": 1, "is_record": true, "is_personal_best": true,
  "previous_record": { "player_id": "jam", "name": "JAM", "value": 242200 },
  "margin": 12100, "commit": "<sha>" }
```

- `rank` is this run's position on the all-runs board after the write.
- `is_record` means the score is strictly higher than every other score for the game. The
  first score for a game is a record, with `previous_record: null`.
- The commit message is `Score: <player_id> <game_id> <value>`, with ` (+player <id>)` added
  when a player was created.

#### `POST /game`: admin

```json
{ "platform_id": "nes", "title": "Super Mario Bros. 3", "theme": "red",
  "from_catalog": true, "notes": "" }
```

- The platform must exist and be `active`.
- `theme` must be one of the `THEMES` keys. The Worker keeps its own copy of the key list.
- `score_type` is always `points`, set by the Worker.
- `from_catalog` is informational only. Free text is allowed, so the Worker doesn't load the
  catalog.
- It returns `{ ok, game, commit }`. The commit message is `Game: <id>`.

#### Other admin routes

- **`POST /score/update`:** the body is `{ id, player_id, value, played_at, note }`. The game
  can't be changed: delete the score and add it again. It returns `{ ok, score, commit }`, and
  the commit message is `Edit: <id>`.
- **`POST /score/delete`:** the body is `{ id }`. If the id is already gone, it returns
  `{ ok: true, deleted: false }`. The commit message is `Delete: <id>`.
- **`POST /admin/check`:** the body is `{}`. It returns `{ ok: true }` or 403.

**Admin UX:** the first time someone uses `+ GAME`, EDIT, DELETE or the footer ADMIN link in a
session, a password prompt opens. The page calls `/admin/check`. If that succeeds, it stores
the password in `hs_admin`, shows an `ADMIN` badge and continues with the action. If an admin
route ever returns 403, the page clears `hs_admin` and asks again.

### 2.6 Concurrent writes: atomic commits with retry

The owner approved this approach. It replaces wishlistr's Contents-API PUT, and the Stack
section of CLAUDE.md has been updated to match. Each request becomes one commit through the
Git Data API:

1. `GET /git/ref/heads/main` returns `headSha`.
2. `GET /git/commits/{headSha}` returns `treeSha`.
3. `GET /contents/data/<file>?ref={headSha}` with `Accept: application/vnd.github.raw`, for
   each file the route needs: scores, players, games and platforms, at most 4 files. Because
   they're all read at **one commit**, the snapshot is consistent.
4. Validate, run the idempotency check, and apply the change in memory. New rows are
   **appended**, and existing rows are re-serialised byte-for-byte.
5. `POST /git/trees` with `base_tree: treeSha` and one entry per changed file
   (`{ path, mode: "100644", type: "blob", content }`).
6. `POST /git/commits` with `{ message, tree, parents: [headSha] }`.
7. `PATCH /git/refs/heads/main` with `{ sha, force: false }`.

If step 7 returns **422 (not a fast-forward)** or 409, another write landed first:
- Wait `attempt * (100 + random 0..200)` ms and start again **from step 1**, re-reading and
  re-validating.
- Make **at most 5 attempts**. One attempt is at most 9 subrequests, so the worst case is 45,
  under Cloudflare's free-plan limit of 50.
- After the fifth failure, return 503 `busy`. The page keeps the form filled in and offers
  "BUSY - TAP TO RETRY", which resends the same `id`. The idempotency check makes a double
  save impossible.

Splitting the data into more files would not reduce conflicts. The race is on the `main` ref,
so any two commits conflict whichever files they touch. Retrying with jitter is the fix.

### 2.7 Title catalog (`data/catalog/<platform>.json`)

**Format**, one file per platform, minified, about 15–40 KB each:

```json
{ "platform": "nes", "source": ["https://en.wikipedia.org/wiki/List_of_Nintendo_Entertainment_System_games"],
  "license": "Titles compiled from Wikipedia (CC BY-SA 4.0)", "retrieved": "2026-12-09",
  "games": [ { "t": "Super Mario Bros. 3", "y": 1990 }, ... ] }
```

- `t` is the English title as released in North America or Europe.
- `y` is the year of the first North American or European release, or `null` if the source
  doesn't give it clearly.
- Entries are sorted by `t`, ignoring a leading "The".

**Scope:** every licensed title released in North America and/or Europe, plus unlicensed
Western NES releases. That comes to roughly 2,500 in total. Japan-only titles are excluded at
launch (see open question O1).

**Sourcing:** `tools/catalog/build-catalog.mjs` is a dev-only Node script with no
dependencies, run by hand and never loaded by the page.
- It fetches the wikitext of these pages through the MediaWiki API
  (`https://en.wikipedia.org/w/api.php?action=parse&prop=wikitext&format=json&page=...`):
  - `List of Game Boy games`
  - `List of Nintendo Entertainment System games`
  - `List of unlicensed Nintendo Entertainment System games`
  - `List of Master System games`
  - `List of Super Nintendo Entertainment System games`
- It parses the tables, keeps rows that have a North American or European release, strips
  wiki markup, picks the English title, and writes the four JSON files.
- It sends a generic `User-Agent: highsc0re-catalog-builder`.
- The script is committed, so the catalog can be rebuilt. Titles are facts. The credit line
  goes in each file's `license` field and in the README.
- If the builder's environment has no network access, the owner runs
  `node tools/catalog/build-catalog.mjs` once (section 6).

**Validation** (`tests/catalog.test.mjs`, run with `node --test`):
- Each file parses, `platform` matches the file name, and every `t` is 1–80 characters with no
  `[[`, `]]`, `{{`, `}}`, `<`, `|`, `''` or trailing footnote marks such as `[a]`.
- `y` is `null` or between 1983 and 2000.
- There are no duplicates after normalising case and spaces.
- The count per platform is within range:

  | platform | range |
  |---|---|
  | `gb` | 450–800 |
  | `nes` | 650–950 |
  | `sms` | 250–400 |
  | `snes` | 650–950 |
  | total | 2,100–3,000 |

- These spot-check titles must be present:

  | platform | titles |
  |---|---|
  | `gb` | `Tetris`, `Dr. Mario`, `Super Mario Land`, `Kirby's Dream Land`, `Pokémon Red` / `Pokémon Red Version`, `The Legend of Zelda: Link's Awakening` |
  | `nes` | `Super Mario Bros.`, `Super Mario Bros. 3`, `Duck Hunt`, `Mike Tyson's Punch-Out!!`, `Mega Man 2`, `Tetris` |
  | `sms` | `Alex Kidd in Miracle World`, `Sonic the Hedgehog`, `Wonder Boy III: The Dragon's Trap`, `Phantasy Star` |
  | `snes` | `Super Mario World`, `Super Mario Kart`, `F-Zero`, `Super Metroid`, `Donkey Kong Country` |

  The test accepts either listed variant where the page's wording differs.
- The four seed games must match a catalog title exactly.

## 3. Milestones

The tester setup is the same for all milestones:
- Playwright with a 390x844 viewport.
- A static server at the repo root, with the site served under `/highsc0re/`.
- `page.route` mocks `api.github.com` (fixtures in `tests/fixtures/`) and `WORKER_URL`.
- Worker and catalog tests use `node --test` with a fake `fetch`.

### M1: read-only page

**Files:**
- `index.html`
- `data/*.csv` (the seed from section 4)
- `tests/` scaffolding
- `tests/fixtures/` with 4 players and about 40 scores across the 4 games, including a tie,
  one player who appears twice, and one game with 25 runs (to test scrolling and ranks past
  10)

**Acceptance:**
1. `#/boards` lists the games of active platforms only, with the platform tag, the title, and
   the #1 score and initials. SMS and SNES don't appear in the platform filter.
2. The platform chips filter that list. Tapping a game opens `#/boards/<id>` with a table whose
   headers are exactly `SCORE` and `NAME` (the rank column has no header). It shows **all** runs,
   labelled `1ST`, `2ND`, `3RD`, `4TH` and so on, sorted by value descending. The 25-run game
   shows 25 rows, including `11TH`, `12TH`, `13TH`, `21ST`, `22ND` and `23RD`. The same
   initials can appear more than once.
2b. On a 390×844 viewport, the 25-run board scrolls vertically. While scrolled to the bottom,
   the game title, the `SCORE`/`NAME` header and the INSERT COIN button stay visible (sticky
   or pinned). There's no horizontal scroll.
3. Tie fixture: the earlier `played_at` ranks higher.
4. Zero-padding works: a board with `460290` and `51440` shows `051440`.
5. The `◀ GAME n/N ▶` control cycles through the filtered games and updates the hash.
6. The player filter highlights that player's rows. `#/player/<id>` shows the player's best per
   game with its board rank, then all of their runs, newest first.
7. The first load makes 1 directory call and 4 file calls. On a reload where only the sha of
   `scores.csv` changed, it makes 1 directory call and 1 file call.
8. If the directory call is mocked to return 403 with `X-RateLimit-Remaining: 0`, the page
   falls back to `data/*.csv` and still renders. The next refresh makes no `api.github.com`
   call.
9. A `visibilitychange` 16 seconds after the last fetch triggers a refetch. One after 5
   seconds doesn't.
10. With every network call failing and no cache, the page shows a readable error, not a blank
    screen.
11. All visible text is uppercase. There's no horizontal scroll at 390 px, and every
    interactive element is at least 44 px tall.
12. No literal UI string appears outside `STRINGS` (a grep check on the `<script>`, with an
    allow-list for CSS and keys).

**Out of scope:** writes, the glow and CRT effects (a plain dark theme is fine), themes, admin,
PWA.

### M2: Worker, add score, initials entry

**Files:** `worker/src/index.js`, `worker/wrangler.toml` (`name = "highsc0re"`,
`main = "src/index.js"`, no secrets), `worker/test/worker.test.mjs`, `index.html`. In M2 the
Worker serves `/score` only. The admin routes come in M5.

> **Superseded by M3.** The PLAY screen and the `#/play` route below shipped in M2 and are
> **replaced** by M3's front-page scoreboard and add-score sheet. Their specs
> (`tests/play.spec.js`, `tests/play2.spec.js`) are rewritten against the sheet in M3.
> Everything about saving carries over unchanged: the `/score` contract, idempotent ids,
> `hs_pending`, the offline/409/503/400 handling, and the initials screen. The Worker
> acceptance criteria (10–18) still apply.

**The PLAY screen (M2 only)**, following mockup screen 2:
- **1 GAME:** a box pre-selected with this device's last game, plus a `RECENT:` row and a
  full list ordered by recent on this device, then recent overall, then A–Z by platform.
  There's a `+ GAME` entry, but in M2 it only shows "COMING SOON".
- **2 PLAYER:** initials chips. `hs_last_player` comes first, then the chips are sorted by
  number of scores. There's a `+NEW` chip at the end.
- **3 SCORE:** a numeric input (`inputmode="numeric"`). Spaces, `.` and `,` are stripped.
- **SAVE:** sends one `/score` call.
- Date and note sit under a collapsed `MORE`.

**`+NEW`** opens "ENTER YOUR INITIALS" (mockup screen 3):
- Three slots, each with ▲▼ buttons that cycle A–Z then 0–9.
- A hidden input receives typed characters and moves to the next slot. Backspace moves back.
- If the initials already exist locally, the screen shows "XXX IS TAKEN / PICK THREE OTHERS"
  and OK is disabled.
- OK returns to PLAY with the new initials shown as a selected chip. Nothing is sent until
  SAVE.

**Acceptance (Playwright):**
1. With the last game pre-selected, saving takes no more than 3 taps plus typing: tap a player,
   type the score, tap SAVE. It also takes no more than 3 taps when a different game has to
   be picked.
2. There's exactly one POST to `/score` with the 2.5 body (`s_` id, device id).
3. With `+NEW`: tapping ▲ on slot 1 three times gives `D`. Typing `skc` gives `SKC`. The
   characters `!` and `æ` are ignored.
4. Typing the initials of an existing player (e.g. `JAM`) shows `JAM IS TAKEN`.
5. SAVE with new initials sends one request containing `new_player` and nothing else to the
   Worker.
6. A mocked 409 `initials_taken` reopens the initials screen with the taken message.
7. After a 200, the score shows on the board straight away. It survives a refetch that
   returns the old CSV, and it's cleared from `hs_pending` once a fetched CSV has its id.
8. A mocked 503 keeps the form filled in, and the retry sends the identical `id`.
9. An empty score or letters in the score field sends no request. A 400 with
   `field: "value"` marks the score input.

**Acceptance (`node --test`, with a fake GitHub):**

10. Without a key, or with a wrong one, the response is 401. A `GET` gets 405. `OPTIONS` gets
    204 with Allow-Origin exactly `https://wonderdk.github.io`.
11. Every 2.2 rule produces `invalid_field` with the right `field`. A game with `score_type`
    `time` in the CSV gives `unsupported_score_type`. An unknown `game_id` gives 404. Initials
    `sk`, `skcx`, `sk!` and `ÆØÅ` are rejected. Initials `skc` are stored as `SKC`, with id
    `skc`.
12. A score with `new_player` is **one** tree containing both `players.csv` and `scores.csv`,
    and **one** commit.
13. If the PATCH returns 422, 422 and then 200, the Worker makes 3 full re-reads and the score
    appears once.
14. If the PATCH returns 422 five times, the response is 503 `busy` after at most 45 fetches.
15. When two requests interleave (B commits between A's read and A's PATCH), both scores end
    up in the final CSV.
16. Sending the same body twice gives `duplicate: true` and no second commit. That holds
    even when the body has `new_player`, because the idempotency check runs before
    `initials_taken`. The same id with a different value gives 409 `id_conflict`.
17. `is_record`, `rank`, `is_personal_best`, `previous_record` and `margin` are correct,
    including for the first score on a game.
18. Serialising the parsed seed CSVs gives back the same bytes.

**Out of scope:** the glow look, the celebration screen, add-game, edit, delete, deploy.

### M3: the front page is the scoreboard (arcade redesign)

The owner redesigned the front end after using M1 and M2. The reference is
`design/mockup.html` **v3**: match its tokens, effects and layout. M3 replaces the PLAY screen
and the M1 single-board layout. Saving and the initials screen carry over unchanged.

**Files:**
- `index.html`
- `data/games.csv` (migration below)
- `tests/fixtures/games.csv` (same migration)
- `worker/src/csv.js` (`COLUMNS.games`)
- `worker/test/worker.test.mjs`
- `tests/*.spec.js`: `play.spec.js` and `play2.spec.js` are replaced by `front.spec.js` and
  `sheet.spec.js`; `boards.spec.js` is updated for the new routes.

#### Data migration (one normal commit by the builder, no Worker involved)

The new `data/games.csv`, in this column order:

```
id,platform_id,title,score_type,theme,icon,sort,notes,created_at
super-mario-bros-nes,nes,Super Mario Bros.,points,sky,brick,10,,2026-12-09T00:00:00Z
super-mario-bros-3-nes,nes,Super Mario Bros. 3,points,red,three,20,,2026-12-09T00:00:00Z
tetris-gb,gb,Tetris,points,dmg,lblock,30,,2026-12-09T00:00:00Z
dr-mario-gb,gb,Dr. Mario,points,pink,pill,40,,2026-12-09T00:00:00Z
```

- **Edit only the header and add the two cells per row.** Keep any game rows that exist live
  but aren't listed here; give them `cart` and the next free sort value.
- Set `COLUMNS.games` to the same list in **both** `index.html` and `worker/src/csv.js`.
- **Safe in any deploy order:**
  - Until M5, the Worker never writes `games.csv`; `/score` only reads it.
  - Both parsers are header-driven, so an old page reading the new CSV, or the new page or
    Worker reading the old CSV, still works.
  - The live CSV is already in the wanted order, so even the fallback ordering is right.
- **Redeploy the Worker after M3 anyway** (section 6, step 2). M5's `/game` *rewrites*
  `games.csv`, and with the old `COLUMNS` it would drop `icon` and `sort`.
- Worker commits land on `main` all the time, so run `git pull --rebase` before pushing. The
  files don't overlap, so there are no conflicts.

#### Layout (top to bottom, fixed to `100dvh`, the page itself never scrolls)

1. **Logo:** `HIGHSC` + coin + `RE`.
   - The coin is the mockup's `.coin` element, a gold pixel coin standing in for the `0` and
     spinning with `steps(6)`.
   - The logo has `aria-label="HIGHSC0RE"`.
   - Tapping it goes to `#/`.
   - A small `ALL` text button (44×44) in the top-right corner goes to `#/boards`.
2. **Tab strip:** `◀` and `▶` buttons (44×44) at the two ends, with the strip between them.
   - The current game is centred and large (icon 46px, the label in `.g-game`). The
     neighbours each side are smaller (icon 30px) and dimmed (opacity .45).
   - Each tab is the game's ICON plus its title, uppercase, sized as in the mockup.
   - Navigation **wraps**: from the last game, `▶` goes to the first. With 2 games, show only
     the next one. With 1 game, the arrows are disabled.
   - The strip **slides** horizontally with the board change, using a ~200 ms
     `transform: translateX` transition.
   - Admin mode (M5) adds a small `+` tab after the last game.
3. **Dots:** one `●` per game, with the current one in `--game` glow and the others
   `--label`.
4. **Bezel:** a neon frame in the game's colour, as in the mockup's `.bezel`.
   - Inside it: a `HIGH SCORES` heading, then the `SCORE NAME` header row, then the scroller.
5. **Footer:** a `+ ADD SCORE` button (yellow `.btn`), padded by
   `env(safe-area-inset-bottom)`.

#### Board table

- Each row is a 3-column grid, `58px var(--score-w) 48px` with `column-gap: 12px` and
  `justify-content: center`, as in the mockup. `--score-w` is `98px`, or
  `(digits × 14px)` if the longest score on the board is more than 7 digits wide, so long
  scores can't overflow.
- The header row uses the same grid, so the columns line up.
- The rank is left-aligned, the score right-aligned, and the name centred.
- The **scroller** has `overflow-y: auto` and `padding: 10px 16px`, with the mockup's top and
  bottom fade (`mask-image`).
- Rows are at least 44px tall (taller than the mockup's 38px, to meet the touch-target rule)
  and tap through to `#/player/<id>`.
- **No element that holds glowing text may have a background**, apart from the filled
  selected chip, whose dark text has no glow.
- The **scrollbar** only shows while you scroll: thin, coloured `--game`, with no arrow
  buttons. JS adds `.scrolling` on each `scroll` event and removes it ~900 ms later.

#### Choosing the board

- **The first board on a fresh load** (route `#/` or empty) is the game with the newest
  `created_at` in scores, counting `hs_pending` rows. If no game has any scores, it's the
  first game by `sort`.
- `#/boards/<id>` opens on that game.
- The strip contains the games on active platforms, ordered as in 2.2.
- **Ways to move between boards:**
  - **Swipe** on the bezel. Use `touchstart`/`touchend` (passive). A swipe counts if
    `|dx| ≥ 50px` and `|dx| > 1.5·|dy|`, so vertical scrolling still works.
  - **Tap** `◀` or `▶`.
  - **Keyboard** `←` and `→`, ignored while focus is in an input or the sheet or an overlay
    is open.
  - Each move updates `--game`, `--game-glow`, the dots and the strip.

#### Add-score sheet (replaces PLAY)

- `+ ADD SCORE` opens a bottom sheet over a shade, as in mockup screen 3. The heading is
  `ADD SCORE · <GAME>`.
- The game is **the current board**. The sheet has no game picker.
- **PLAYER:** initials chips, with `hs_last_player` first and pre-selected, then the others
  ordered by score count, then `+NEW`.
  - `+NEW` opens the existing ENTER YOUR INITIALS screen, unchanged from M2, as an overlay.
    OK returns to the sheet with the new chip selected.
- **SCORE:** a numeric field with the same parsing as M2.
- **MORE:** collapsed by default; opens date and note.
- **SAVE**, then **CANCEL** (a ghost button). Tapping the shade or pressing `Esc` also
  cancels.
- Swiping and the arrow keys are disabled while the sheet is open.
- Saving behaves **exactly as in M2**: one `/score` POST, the `s_` id kept across retries,
  `hs_pending`, `BUSY - TAP TO RETRY` on a 503, the offline message, `initials_taken`
  reopening the initials screen, and a 400 marking its field. The sheet stays open, with its
  values, on any error.
- **After a 200:**
  1. The sheet closes.
  2. If `is_record` is set, the **NEW HIGH SCORE!** overlay appears (mockup screen 4).
     It shows the game icon, the title in `--game`, the score, the initials, and one of:
     - `BEAT JAM BY 12100`;
     - `BEAT YOUR OWN RECORD BY n`;
     - `FIRST ON THE BOARD`.

     It also shows `TAP TO CONTINUE`. It closes on a tap or `Enter`/`Esc`. It does not time
     out.
  3. If there's no record, an `aria-live` toast says `SAVED · 4TH` (the rank from the
     response) for about 2.5 s. `is_personal_best` without a record makes it
     `PERSONAL BEST · 4TH`.
  4. Back on the same board, the new row is scrolled into view and marked `.fresh` (white
     glow) for 4 s.
- Taps for an existing player: `+ ADD SCORE`, the chip (skipped if it's pre-selected), typing,
  `SAVE`. That's 3 taps or fewer.

#### Global look

- The tokens are the mockup v3 `:root` values:
  - `--bg` `#02030a`
  - cyan `#4fd8ff`/`#1aa8ff`, yellow `#fff04a`/`#ffb800`, white `#e8f6ff`
  - `--label` `#6f9fbf` (secondary text), `--dim` `#2a5b7a` (**borders only**)
  - `--coin` `#ffcc33`/`#c98a00`
  - **`--r: 10px`**
- **One corner radius:** every bordered box uses `var(--r)` (the bezel, buttons, chips,
  fields, the toast and the initials OK). The sheet uses `var(--r) var(--r) 0 0`.
- **Glow:** layered `text-shadow` on text (4 layers with a `#fff` core: `.g-cyan`,
  `.g-yellow`, `.g-game`, `.g-white`) and outer plus inset `box-shadow` on the bezel, buttons
  and chips.
- **CRT:** fixed scanlines (`::before`), a vignette (`::after`) and a star-dot layer, all
  `pointer-events: none`, plus the 6 s flicker.
- **Favicon:** the coin, as the mockup's inline SVG data URI in
  `<link rel="icon" type="image/svg+xml">`.
- Everything is uppercase and every string comes from `STRINGS`. Data is escaped with
  `esc()`. All paths are relative, so the site works under `/highsc0re/`.
- **Reduced motion** (`prefers-reduced-motion: reduce`):
  - No coin spin, blink, flicker or cursor blink: `animation: none`.
  - No slide: `transition: none` on the strip and the board.
  - `.fresh` stays a static highlight.
  - The glow stays.

#### Acceptance

Unless a check says otherwise, the setup is Playwright at 390×844 with `hasTouch: true`,
fixtures mocked, and the most recent fixture score on `tetris-gb`.

**Choosing and moving between boards**

1. **Initial board:** `#/` opens on Tetris (the dot and the centred tab agree). Changing the
   fixture so the newest score is on SMB3 opens on SMB3. With no scores at all, it opens on
   SMB (sort 10). `#/boards/dr-mario-gb` opens on Dr. Mario.
2. **Order:** pressing `▶` from SMB visits SMB → SMB3 → Tetris → Dr. Mario → SMB (wrap).
   `◀` goes the reverse way. A fixture `games.csv` **without** `icon`/`sort` columns loads,
   orders games by row order, and renders the `cart` icon.
3. **Swipe** (simulated through CDP `Input.dispatchTouchEvent` on the bezel):
   - dx −120, dy 10 moves to the next game; dx +120 moves to the previous one.
   - dx −30 does nothing (below the threshold).
   - dx −60, dy −100 does nothing (vertical): the scroller scrolls instead.
4. **Keyboard:** `→` and `←` change the board. With focus in the sheet's score field, `→`
   doesn't change it.
5. **Strip:** the centred tab has the current title and is wider than its neighbours.
   - The neighbours' opacity is ≤ 0.5. Each tab has an inline `<svg>` that uses the right
     icon symbol (`brick`, `three`, `lblock`, `pill`).
   - The dot count equals the game count, and exactly one dot is marked current.
   - The `◀` and `▶` buttons are at least 44×44.
   - Switching games updates the computed `--game` on the bezel (Tetris gives `#9bdc3a`).
6. **Navigation:**
   - Tapping a board row opens `#/player/<id>`. Going back returns to the **same** board,
     not the most recent one.
   - `ALL` opens `#/boards`, and tapping a game there opens `#/boards/<id>` on the front
     page.
   - `#/play` ends at `#/`.
   - The logo goes to `#/`.

**Add-score sheet**

7. **Sheet flow:**
   - On Tetris, `+ ADD SCORE` opens the sheet with the heading `ADD SCORE · TETRIS` and the
     last player pre-selected.
   - Typing `254300` and tapping SAVE makes exactly **one** POST to `/score`, with
     `game_id: "tetris-gb"` and an `s_` id. That's at most 3 taps.
   - CANCEL, the shade and `Esc` each close the sheet without a request.
8. **`+NEW` in the sheet:**
   - `+NEW` opens ENTER YOUR INITIALS. Typing `ZZZ` then OK returns to the sheet with a
     selected `ZZZ` chip.
   - SAVE sends one request containing `new_player: {initials:"ZZZ"}`.
   - Typing `JAM` shows `JAM IS TAKEN`.
   - A mocked 409 `initials_taken` reopens the initials screen.
9. **Save semantics carried over:**
   - A mocked 503 keeps the sheet open with its values, and the retry resends the identical
     `id`.
   - A 400 with `field: "value"` marks the field.
   - Offline (`context.setOffline(true)`) shows the offline message and keeps the values.
   - After a 200, the row stays visible through a refetch of the old CSV (`hs_pending`).
10. **Celebration or toast:**
    - With `is_record: true` and `previous_record` `JAM` 242200 (margin 12100), the overlay
      shows the Tetris icon, `TETRIS`, `254300`, the initials and `BEAT JAM BY 12100`.
    - The overlay is still there after 6 s, and closes on a tap.
    - With `is_record: false, rank: 4`, there's no overlay and a toast containing `4TH`
      appears and is gone after 4 s.
    - In both cases the board then shows the new row with `.fresh`, inside the scroller's
      visible area.

**Look and layout**

11. **No clipped glow:**
    - Every board row's box is at least 12px inside the scroller's box on the left and right.
    - No element between a row and the scroller (exclusive) has computed `overflow` other
      than `visible`.
    - The centred tab label is at least 12px inside the strip's box on every side.
    - Every element with a non-transparent `text-shadow` has a transparent
      `background-color`.
    - All rows have the same computed `font-size`. Row 1 is yellow, rows 2–10 cyan, and
      rows 11 and up `--label`, checked on the 25-run fixture.
12. **Scrollbar:**
    - At rest, the scroller's computed `scrollbar-color` is `transparent transparent` and
      `scrollbar-width` is `thin`.
    - After `scrollTop += 100`, it contains the game colour. About 1.2 s later it's
      transparent again.
13. **Radius:** every visible element with a non-zero border width computes
    `border-radius: 10px` on all four corners. The sheet is the one exception, with 10px on
    the top corners and 0 on the bottom.
14. **Favicon and logo:**
    - `link[rel="icon"][type="image/svg+xml"]` exists, and its `href` starts with
      `data:image/svg+xml` and contains `ffcc33`.
    - The logo's accessible name is `HIGHSC0RE`, and it contains a `.coin` element.
15. **Reduced motion:** with `emulateMedia({ reducedMotion: "reduce" })`:
    - Every element reports `animation-name: none` (coin, blink, flicker, cursor).
    - The strip and the board report `transition-duration: 0s`.
    - `text-shadow` on `.g-yellow` is still non-empty.

    Without reduced motion, the coin and the flicker *are* animated.
16. **No horizontal page scroll:** `document.documentElement.scrollWidth ≤ 390` on the front
    page, with the sheet open, with the celebration open, on `#/boards` and on
    `#/player/<id>`. Every button, chip, tab arrow and row is at least 44px tall.
17. **Contrast:** axe-core shows no contrast violations on the front page, the open sheet and
    the initials screen. `--dim` is never used as a text colour.
18. **No audio:** no `<audio>` element and no `AudioContext`.

**Worker and regression**

19. **Worker** (`node --test`):
    - `/score` succeeds against a `games.csv` with the new header **and** against the old
      header.
    - `buildCsv("games", parseCSV(newCsv))` round-trips byte-for-byte, including `icon` and
      `sort`.
20. **Regression:** the M1 read-path checks (7–10, 12) and the M2 Worker suite still pass. The
    old PLAY specs are deleted, not skipped.

**Out of scope:** add-game (M5), PWA icons (M6), sound, drag-to-follow swiping (the swipe is a
gesture that triggers the slide, not a 1:1 drag).

### M4: title catalog (data only)

**Files:** `tools/catalog/build-catalog.mjs`, `data/catalog/{gb,nes,sms,snes}.json`,
`tests/catalog.test.mjs`, and a `README.md` credit line.

**Acceptance:** every validation in 2.7 passes under `node --test tests/catalog.test.mjs`.
Running the script twice in a row with the same source revisions produces identical files.

**Out of scope:** any UI, cover art, external APIs.

### M5: admin (add game, edit, delete) and export

**Files:** `index.html`, `worker/src/index.js`, `worker/test/worker.test.mjs`.

**Where admin lives after M3:**
- The `#/boards` (ALL) page gets a footer with `ADMIN`, `+ GAME`, `EXPORT JSON` and
  `EXPORT CSV`. These are visible to everyone; `+ GAME` and `ADMIN` ask for the password.
- In admin mode, the front page's tab strip gets a small `+` tab after the last game, which
  opens the same modal.

`/game` sets `sort = max(sort) + 10` and `icon` to the optional body field `icon`, validated
against the `ICONS` keys (default `cart`). There's no icon picker in the UI for now:
new games get `cart`.

**The add-game modal**, opened from `+ GAME` after the password check:
1. Choose a platform (active platforms only).
2. A search box filters that platform's catalog as you type. Matching ignores case,
   punctuation and a leading "The", and the first 30 results are shown with their year.
3. Tap a result.
4. The suggested theme is pre-selected in a row of 8 glowing swatches with labels, and the
   title is shown live in that theme.
5. ADD.

If nothing matches, a `USE "<typed text>"` row allows a free-text title.

**Acceptance:**
1. Tapping `+ GAME`, EDIT, DELETE or the footer ADMIN link with no `hs_admin` set opens the
   password prompt. A mocked 403 from `/admin/check` shows `WRONG PASSWORD`. A 200 stores the
   password and continues the original action, and the prompt doesn't appear again during
   that session (checked with a second action in the same test). A new browser context gets
   the prompt again.
2. Add game:
   - Typing `mario 3` on NES lists `Super Mario Bros. 3` first.
   - Picking it and accepting the suggested theme sends one POST to `/game` with
     `from_catalog: true`.
   - The new game then appears as the **last tab** in the strip, with the `cart` icon, and
     in the ALL list. The front page switches to it.
   - The catalog JSON is fetched only after the modal opens, and only for the chosen
     platform.
3. Free text: typing `Homebrew Thing` shows `USE "HOMEBREW THING"`, which sends the title
   exactly as typed, with `from_catalog: false`.
4. Theme suggestion: a new NES game is offered `gold`, because SMB uses `sky` and SMB3 uses
   `red` (`red` is the NES default and is taken, `gold` is next). Tapping another swatch
   changes the preview and the request body.
5. A mocked 409 `game_exists` shows `ALREADY ON THE LIST`.
6. EDIT and DELETE:
   - In admin mode, every row in the player page's run list and in a `RECENT` list (the
     latest 50, on `#/boards`) has EDIT and DELETE buttons. Outside admin mode they aren't in
     the DOM.
   - EDIT changes the player, value, date or note.
   - DELETE asks for confirmation.
   - Both update the view without a reload.
   - A 403 clears `hs_admin` and asks again.
7. Worker:
   - The admin routes return 403 without the right header.
   - `/game` validates the platform (it must exist and be active), the title, the theme key,
     the icon key and `game_exists`, and generates the id with the `-2` rule.
   - The rewritten `games.csv` keeps `icon` and `sort` on every existing row, and the new
     row gets `max(sort) + 10`.
   - Deleting an id that's already gone returns `{ ok: true, deleted: false }`.
   - Update re-validates the value.
   - The PATCH-422 retry tests from M2 are repeated for `/game`, update and delete.
8. Export, which works for everyone (the data is public):
   - `EXPORT JSON` downloads `highsc0re-YYYY-MM-DD.json` containing
     `{platforms, games, players, scores}`.
   - `EXPORT CSV` downloads `highsc0re-scores-YYYY-MM-DD.csv` with the columns
     `played_at,platform,game,initials,score,note`.
   - No exported field starts with `= + - @`.

**Out of scope:** editing or deleting games and players (edit the CSV on GitHub), changing a
game's theme after it's created (Later), bulk operations.

### M6: PWA and deploy

**Files:** `manifest.json`, `sw.js`, `icon.svg`, `icon-192.png`, `icon-512.png`, `index.html`
(manifest link, SW registration, `apple-touch-icon`, `theme-color: #02030a`), `README.md`.

- `sw.js` copies the structure of bekindrewind's (a `VERSION` constant, network-first shell,
  cache as fallback), with one critical difference.
  - bekindrewind's SW caches every same-origin GET, which would include `data/*.csv`.
  - Here, a request whose path ends in `.csv`, or that goes to `api.github.com` or
    `WORKER_URL`, must **return early with no `respondWith`**.
  - `data/catalog/*.json` may be cached: it's static and isn't score data.
- **The PNG icons are flagged.** With no build step, the builder takes `icon.svg` from the M3
  coin favicon (the same pixel coin, centred on `#02030a` with padding for maskable
  icons) and renders the PNGs once with a throwaway Playwright script in
  `tests/`. The PNGs are committed. They're the only generated binary files.

**Acceptance:**
1. `manifest.json` has `start_url: "./"`, `scope: "./"`, `display: "standalone"` and
   `background_color: "#02030a"`, plus icons at 192, 512 and SVG.
2. The SW registers. An offline reload shows the shell with data from `hs_cache` and an
   `OFFLINE` badge. Tapping SAVE while offline shows `OFFLINE - CAN'T SAVE` and sends nothing.
3. After `data/scores.csv` and `api.github.com` are fetched, `caches` contains no `.csv` and
   no `api.github.com` entry.
4. Bumping `VERSION` deletes the old caches.
5. Chrome reports the page as installable (a Lighthouse PWA check, or a manual check on
   Android).

**Out of scope:** push notifications, background sync, offline writes.

## 4. Seed data

`data/platforms.csv`

```
id,name,short,color,sort,active
gb,Game Boy,GB,#9bbc0f,1,1
nes,Nintendo Entertainment System,NES,#e4002b,2,1
sms,Sega Master System II,SMS,#2f6bff,3,0
snes,Super Nintendo,SNES,#8b5cf6,4,0
```

`data/games.csv` (only these four; SMS and SNES have no games). This is the shape after the
M3 migration. M1 shipped without the `icon` and `sort` columns.

```
id,platform_id,title,score_type,theme,icon,sort,notes,created_at
super-mario-bros-nes,nes,Super Mario Bros.,points,sky,brick,10,,2026-12-09T00:00:00Z
super-mario-bros-3-nes,nes,Super Mario Bros. 3,points,red,three,20,,2026-12-09T00:00:00Z
tetris-gb,gb,Tetris,points,dmg,lblock,30,,2026-12-09T00:00:00Z
dr-mario-gb,gb,Dr. Mario,points,pink,pill,40,,2026-12-09T00:00:00Z
```

The themes were picked by hand:
- Tetris: the DMG greens of the original Game Boy screen.
- SMB3: arcade red, as in the mockup.
- SMB: sky blue, for the overworld sky.
- Dr. Mario: neon pink, for the pill capsules.

`data/players.csv` and `data/scores.csv` contain only their headers. The first save creates
the first initials inline.

## 5. Decisions and open questions

**Decided by the owner (final):**

| # | topic | decision |
|---|---|---|
| D1 | score types | `points` only at launch. `time`, `progress` and `versus` are Later. |
| D2 | photo proof | No. |
| D3 | language | English. All strings are kept in `STRINGS`. There's no Danish milestone. |
| D4 | starting games | SMB, SMB3 (NES) and Tetris, Dr. Mario (GB). SMS II and SNES are inactive with no games. |
| D5 | adding games | A separate admin-only modal with catalog search and a free-text fallback. |
| D6 | look per game | 8 colour themes, with a suggestion and the owner's pick. No cover art. |
| D7 | players | Unique 3-character initials, entered inline in the add-score sheet. A taken set is rejected. |
| D10 | front page (redesign) | The front page is the scoreboard: swipe or ◀ ▶ or ←/→ between games, a centred tab strip with icons and dots, and a `+ ADD SCORE` bottom sheet. There's no PLAY screen. The game order is SMB, SMB3, Tetris, Dr. Mario (`sort`). The look follows mockup v3: bezel, one 10px radius, a scrollbar only while scrolling, the coin logo and favicon. |
| D8 | writes | Git Data API atomic commits with 5 attempts. The admin password is a Worker secret, asked for once per session. |
| D9 | sound | None. |

**Board shape (owner decision):** a board shows every run in a scrollable list with a sticky
header, with ranks continuing past 10. The same initials may appear more than once, and
personal bests are on the player page. Default: repeats allowed, unless the owner asks for
one row per player.

**Still open (each has a default that is used if there's no answer):**
- **O3. Swipe at the ends:** *Default: wrap around* (Dr. Mario → SMB), so the strip always
  has neighbours on both sides, like mockup screens 1 and 2. The alternative is to stop at
  the ends and dim the arrow.
- **O4. Tab label size:** the mockup uses 7px (neighbours) and 9px (current), below the 10px
  floor used elsewhere. *Default: follow the mockup.* The owner should check this on the real
  phone; 8px and 10px is the fallback.
- **O5. Row height:** board rows are 44px (for the touch target, since rows open the player
  page) instead of the mockup's ~38px, so you see about 1 fewer row. *Default: 44px.*
- **O1. Japan-only titles in the catalog?** *Default: no, only North American and European
  releases* (about 2,500 titles, which matches the owner's estimate). Including Japan-only
  titles would roughly double the GB and SNES lists and add romanised titles nobody in the
  house will search for.
- **O2. Who runs the catalog script** if the builder's environment can't reach Wikipedia?
  *Default: the owner runs one command* (section 6, step 5).

**Later (explicitly not planned now):**
- The `time`, `progress` and `versus` score types.
- An online game database such as IGDB, for metadata and cover art.
- Changing a game's theme after it's created.
- Editing or deleting games and players in the UI.
- Japan-only catalog titles.

## 6. Manual setup steps (owner only)

The repo `wonderdk/highsc0re` already exists and is public.

1. **Fine-grained token**, before deploying M2:
   1. Go to github.com → Settings → Developer settings → Fine-grained tokens → Generate new.
   2. Name it `highsc0re-worker`, set it to expire in 1 year, and put a renewal reminder in
      your calendar.
   3. Resource owner: `wonderdk`. Choose **Only select repositories → wonderdk/highsc0re**.
   4. Permissions: **Contents: Read and write**. Metadata: Read is added automatically. Don't
      add anything else.
   5. Never save the token in a file in the repo.
2. **Cloudflare Worker**, in PowerShell:
   ```
   cd worker
   npx wrangler login
   npx wrangler deploy
   npx wrangler secret put GITHUB_TOKEN      # the token
   npx wrangler secret put HIGHSCORE_KEY     # paste the WRITE_KEY value from index.html (already filled in)
   npx wrangler secret put ADMIN_PASSWORD    # your choice; share only with admins
   ```
   You can also set these in the Cloudflare dashboard (Workers → highsc0re → Settings →
   Variables and Secrets, type Secret). Check that the URL is
   `https://highsc0re.wonderdk.workers.dev`, and if it isn't, tell the builder so
   `WORKER_URL` gets updated.
3. **GitHub Pages:** go to the repo's Settings → Pages. Set Source to *Deploy from a branch*,
   Branch to `main`, folder `/ (root)`, and Save. After about a minute, open
   `https://wonderdk.github.io/highsc0re/`.
4. **Smoke test:** save a score with new initials on your phone and check that a
   `Score: ...` commit appears in the repo. Then check that the score shows up on a second
   phone. Add a game through `+ GAME` with the admin password.
4b. **After M3 is pushed:** run `cd worker; npx wrangler deploy` once more, so the live Worker
   knows the new `games.csv` columns before M5's `/game` ever rewrites that file. `/score`
   keeps working either way.
5. **Catalog, only if asked (O2):** from the repo root, run
   `node tools/catalog/build-catalog.mjs`, then `node --test tests/catalog.test.mjs`. Tell the
   builder the result.
6. **Install on your phone:** on Android, Chrome → menu → Install app. On iPhone, Safari →
   Share → Add to Home Screen.
7. **If the token expires,** saves fail with `github_error` (401). Create a new token (step 1)
   and run `npx wrangler secret put GITHUB_TOKEN` again.
