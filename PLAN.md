# HIGHSC0RE plan

Status: M1–M5 built and live. M6 (PWA: installable app) refined 2026-12-11, with new open
questions O20–O25 in section 5. The visual reference is `design/mockup.html`.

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
data/catalog/gb.json  data/catalog/nes.json             (M4, curated static title lists)
worker/src/index.js  worker/src/csv.js  worker/wrangler.toml  worker/test/worker.test.mjs
tests/                        Playwright + node --test (tester only; own package.json)
manifest.json  sw.js  icon.svg  icon-192.png  icon-512.png  icon-maskable-512.png
apple-touch-icon.png  tests/tools/make-icons.mjs                    (M6)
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
- **sessionStorage:** `hs_admin`, the 12-hour admin **token** that `/admin/check` returned
  for the accepted password (the password itself is never stored). It's asked for once per
  session, the same idea as wishlistr's owner view.
- **CSV dialect:** `parseCSV`, `csvCell` and `buildCsv` are copied from
  `../wishlistr/worker/src/index.js`, with a column list per file. Page and Worker use
  identical code. Line endings are `\n`, there's a trailing newline and no BOM.
- **Routes (from M3):**

  | route | shows |
  |---|---|
  | `#/` or empty | the **front page**: the swipeable scoreboard, opening on the most recently scored game |
  | `#/boards/<game_id>` | the front page, opening on that game (deep link) |
  | `#/boards` | the all-games list (platform filter; admin and `+ GAME` footer from M4, export from M5) |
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
  - `/game` (M4) appends with `max(sort) + 10`.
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

**Suggested theme for a new game:**
- A **catalog pick** uses the catalog entry's `theme` (2.7).
- A **free-text title** uses the platform rule:
  - start from the platform default (`gb→dmg`, `nes→red`, `sms→sky`, `snes→violet`, i.e.
    `PLATFORM_DEFAULT_THEME`);
  - if another game on that platform already uses it, move to the next theme in table order
    (wrapping round) that isn't used on the platform yet;
  - if all 8 are used, keep the platform default.
- The admin can always pick a different swatch. Both rules are deterministic, so they can be
  tested.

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

**Genre icons (added in M4).** These are generic shapes we draw ourselves. None is a copy of
a game sprite or a logo.

| key | drawing | for |
|---|---|---|
| `ball` | a round ball with two curved seam lines and a white highlight | sports |
| `car` | a side-view racing car: a low body, a cockpit bump, two dark wheels | racing |
| `ship` | an upward arrowhead spaceship with a small flame below | shooters, space |
| `sword` | a diagonal blade with a crossguard and grip | adventure, RPG, action |
| `gem` | a faceted diamond with a light top facet | puzzle |
| `flag` | a pennant on a pole | platformers |

**Rules for the icons:**
- The four title-specific icons are used only for those titles' series (enforced by the M4
  test):
  - `brick`: `Super Mario Bros.`, `Super Mario Bros. 2`
  - `three`: `Super Mario Bros. 3`
  - `lblock`: titles containing `Tetris`
  - `pill`: titles containing `Dr. Mario`
- From M4 the full key list is
  `ICONS = ["brick","three","lblock","pill","cart","ball","car","ship","sword","gem","flag"]`.
- Each key has a `<symbol id="i-<key>">`.
- `worker/src/index.js` keeps an identical `ICONS` copy (plus `THEMES` keys) to validate
  `/game`.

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
- Admin routes also send `X-Highscore-Admin`. On `/admin/check` it holds the password,
  checked against the `ADMIN_PASSWORD` secret, and the reply carries a token
  (`exp + "." + base64url(HMAC-SHA256(ADMIN_PASSWORD, exp))`, valid 12 h). Every other admin
  route accepts **only** that token.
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
| 404 | `not_found` | unknown route, or the `game_id`/`player_id`/`platform_id`/score `id` doesn't exist (for `/score/update` and `/game/update`, `field` is `id`), or the platform is inactive (`/game`) |
| 405 | `method_not_allowed` | the method isn't POST or OPTIONS |
| 409 | `initials_taken` | `new_player.initials` already exists |
| 409 | `game_exists` | the same title is already on that platform |
| 409 | `id_conflict` | the score `id` already exists with different content |
| 409 | `game_has_scores` | `/game/delete` on a game that still has runs (M5) |
| 409 | `player_has_scores` | `/player/delete` on a player who still has runs (M5) |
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
{ "platform_id": "nes", "title": "Super Mario Bros. 3", "theme": "red", "icon": "three",
  "from_catalog": true, "notes": "" }
```

- The platform must exist and be `active`.
- `theme` must be one of the `THEMES` keys. The Worker keeps its own copy of the key list.
- `icon` is optional. If present, it must be one of the `ICONS` keys (2.3b); if missing, it
  defaults to `cart`.
- `sort` is set to `max(sort) + 10`.
- `score_type` is always `points`, set by the Worker.
- `from_catalog` is informational only. Free text is allowed, so the Worker doesn't load the
  catalog.
- It returns `{ ok, game, commit }`. The commit message is `Game: <id>`.

#### `POST /admin/check`: admin (password)

The body is `{}`. It returns `{ ok: true, token }` or 403. A missing `ADMIN_PASSWORD` gives
500 `not_configured`.

#### Edit and delete routes (M5): admin (token)

All five go through the shared `writeWithRetry`, so each is **one commit** with the 2.6 retry
and 503 `busy`. All are **naturally idempotent**: resending the same body after a lost reply
or a 503 never does anything twice. None of them ever changes an `id`.

| route | body | reads | does | commit message |
|---|---|---|---|---|
| `/score/update` | `{ id, player_id, value, played_at, note }` | games, players, scores | replaces those 4 fields in place | `Edit: <id> <player_id> <game_id> <value>` |
| `/score/delete` | `{ id }` | scores | removes the row | `Delete: <id> <player_id> <game_id> <value>` |
| `/game/update` | `{ id, title, theme, icon, position }` | platforms, games | replaces title, theme, icon; may reorder | `Edit game: <id>` |
| `/game/delete` | `{ id }` | games, scores | removes the row | `Delete game: <id>` |
| `/player/delete` | `{ id }` | players, scores | removes the row | `Delete player: <id>` |

**`/score/update`**
- All five fields are required. `id` matches `^s_[a-z0-9]{10}$`; the score must exist (404,
  `field: "id"`).
- `player_id` must be an **existing** player (404). There's no `new_player` here.
- `value`, `played_at` and `note` use the `/score` rules (2.2). `display` is recomputed as
  `String(value)`.
- `game_id`, `device` and `created_at` are kept. The game can't be changed: delete the run
  and add it again.
- If the game's `score_type` isn't `points`, the answer is `unsupported_score_type`.
- If nothing changes, it returns `{ ok: true, unchanged: true, score, commit: null }` and
  writes nothing. Otherwise `{ ok: true, unchanged: false, score, commit }`.

**`/score/delete`**
- `id` as above. If it's already gone: `{ ok: true, deleted: false, commit: null }`.
  Otherwise `{ ok: true, deleted: true, score: <removed row>, commit }`.
- **Hard delete** (O12). Git history is the undo. Score ids are random, so a new score never
  reuses one. The only way back is the page resending the *same* `/score` body, which can't
  happen once that sheet has closed.

**`/game/update`**
- `id` must exist (404). `platform_id`, `score_type`, `notes` and `created_at` are kept.
- `title`: the `/game` rules, and `game_exists` (409) if another game **on the same
  platform** has the same normalised title. The `id` stays the same even when the title
  changes (ids are never rewritten, so scores stay attached).
- `theme` and `icon`: as `/game`. `icon` is required here.
- `position` is optional: an integer from 1 to the number of games on active platforms, the
  game's wanted place in the front-page strip. When it's present and differs from the
  current place:
  1. take every game in the 2.2 order (numeric `sort`, then CSV order);
  2. take the game out; among the remaining games on active platforms, re-insert it
     **before** the one at index `position - 1`, or right after the last of them if
     `position` is the last place;
  3. renumber every row's `sort` as 10, 20, 30... in that order (rows on inactive platforms
     keep their relative place).
  Otherwise no `sort` changes. Out of range gives `invalid_field` `position`.
- Unchanged fields and no move gives `{ ok, unchanged: true, game, commit: null }`; otherwise
  `{ ok, unchanged: false, game, games: <all rows, for the new sort values>, commit }`.

**`/game/delete`** and **`/player/delete`**
- `id` checked against `^[a-z0-9-]{1,60}$` (games) or `^[a-z0-9]{3}$` (players).
- Already gone: `{ ok: true, deleted: false, commit: null }`.
- **Blocked while any score references the id** (O13, O14): 409 `game_has_scores` or
  `player_has_scores`, with the count in `message`. There's no cascade.
- Otherwise the row is removed: `{ ok: true, deleted: true, commit }`.
- Because only an unreferenced row can be deleted, re-adding the same title or initials later
  gives the same id again. That's the one allowed exception to "ids are never reused": no
  score can ever point at the old row (O14).

**Admin UX:** the first time someone uses `+ GAME`, the footer `ADMIN` button or (from M5) an
`EDIT` button in a session, a password prompt opens. The page calls `/admin/check`. If that
succeeds, it stores the returned **token** in `hs_admin`, shows an `ADMIN` badge and continues
with the action. If an admin route ever returns 403 (the password changed, or the token
expired after 12 h), the page clears `hs_admin`, asks again, and then reopens the same form
with its values.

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

This replaces the earlier plan of about 2,500 titles scraped from Wikipedia. The catalog is a
**curated, hand-written list of the best-known titles** for the **active** platforms only.
Free text covers everything else.

**Files:** `data/catalog/gb.json` and `data/catalog/nes.json`. SMS and SNES catalogs are added
in the same format when those platforms are switched on (O7). Each file is pretty-printed
with one entry per line, so diffs are reviewable. Each must be ≤ 20 KB.

```json
{
  "platform": "nes",
  "note": "Curated list of well-known North American/European releases. Titles only; no art.",
  "games": [
    { "t": "Super Mario Bros. 3", "y": 1990, "theme": "red", "icon": "three", "aka": ["smb3"] },
    { "t": "Excitebike", "y": 1985, "theme": "lava", "icon": "car" }
  ]
}
```

| field | required | rule |
|---|---|---|
| `t` | yes | The official English title as released in North America or Europe (the NA title when they differ), with correct punctuation (`Mike Tyson's Punch-Out!!`, `Dr. Mario`, `Pokémon Red Version`). 1–60 characters. It must pass the Worker's text rules (2.2): no control characters, no leading `= + - @`. Unique per file after normalisation (below). |
| `y` | no | The first NA/EU release year: 1985–1999 for NES, 1989–2001 for GB. **Leave it out rather than guess.** It's shown in search results to tell remakes apart. |
| `theme` | yes | One of the 8 `THEMES` keys, picked by the builder from the game's dominant colour or mood. Each file uses at least 5 different themes. |
| `icon` | yes | One of the `ICONS` keys (2.3b). `cart` if no genre icon fits. The four title-specific icons follow their series rule. |
| `aka` | no | Up to 3 lowercase search aliases (`smb3`, `zelda 2`, `pokemon red`). Each one is `[a-z0-9 ]`, 2–20 characters. |

Entries are sorted by `t`, ignoring case and a leading "The ".

**Size:** 100–150 entries per platform.

**Sourcing:**
- The builder writes the lists **from its own knowledge**: titles only, no scraping, no
  network calls, no box art, descriptions or other copied text. A game title is a fact.
- **Include** a title only if the builder is confident it had an official NA or EU release
  on that platform. Unlicensed and Japan-only titles are out.
- The 4 seed games must be included, with their exact `games.csv` titles and the same
  theme and icon.

**How accuracy is checked**, since a test can verify format but not facts:
1. `tests/catalog.test.mjs` checks every format rule, the spot-check titles and the
   seed-game matches (M4 acceptance).
2. The **reviewer** draws 20 random entries per platform with a fixed seed, which the test
   prints. It checks each title's spelling and platform, and the year if given, then reports
   any doubtful entries. Doubtful entries are removed; they aren't "fixed" by guessing.
3. The owner can always add a missing or misspelled game as free text, so a gap in the
   catalog never blocks anyone.

**Search** (`catalogSearch(entries, query, existingTitles)` in `index.html`, a pure
top-level function that tests can call through `page.evaluate`):
- **Normalisation**, used on titles, aliases and queries:
  1. NFD, then strip combining marks (`Pokémon` becomes `pokemon`).
  2. Lowercase.
  3. `&` becomes `and`.
  4. Anything that isn't `[a-z0-9]` becomes a space. Collapse spaces and trim.
  5. Drop a leading `the `.
- A title **matches** when every query token is a prefix of some token in the normalised
  title or one of its aliases. Token order doesn't matter.
- **Rank**, best first:
  1. exact title or alias match;
  2. title starts with the query;
  3. matched tokens appear in the same order as the query;
  4. shorter title;
  5. alphabetical.
- At most 30 results. An empty query shows the first 30 alphabetically.
- Entries whose normalised title equals an **existing game on that platform** come back with
  `exists: true`. The UI shows them disabled with an `ON THE LIST` tag.

**Loading:**
- The catalog is fetched from the relative URL `data/catalog/<platform>.json` (works under
  `/highsc0re/`), **never** through `api.github.com`, so it doesn't use up the rate limit.
- It's fetched only when the add-game modal opens for that platform, and kept in memory for
  the session.
- If the fetch fails, the modal shows `CATALOG OFFLINE - TYPE THE NAME` and free text still
  works.
- The service worker (M6) does **not** cache the catalog (O23): adding a game needs the
  Worker, so an offline catalog has no use. It must never cache `.csv` files, as CLAUDE.md
  requires.

**Spot-check titles** that must be present (used by the M4 test):

  | platform | titles |
  |---|---|
  | `gb` | `Tetris`, `Dr. Mario`, `Super Mario Land`, `Kirby's Dream Land`, `Pokémon Red Version`, `The Legend of Zelda: Link's Awakening` |
  | `nes` | `Super Mario Bros.`, `Super Mario Bros. 2`, `Super Mario Bros. 3`, `Duck Hunt`, `Mike Tyson's Punch-Out!!`, `Mega Man 2`, `Tetris`, `Dr. Mario` |
  | `sms` and `snes` | (later, see O7) |

When SMS or SNES is switched on, its catalog gets its own spot-check row in the same
milestone.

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
Worker serves `/score` only. `/admin/check` and `/game` come in M4, and the score
edit/delete routes in M5.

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
  - Until M4, the Worker never writes `games.csv`; `/score` only reads it.
  - Both parsers are header-driven, so an old page reading the new CSV, or the new page or
    Worker reading the old CSV, still works.
  - The live CSV is already in the wanted order, so even the fallback ordering is right.
- **Redeploy the Worker after M3 anyway** (section 6, step 2). M4's `/game` *rewrites*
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
   - Admin mode (M4) adds a small `+` button next to the dots (item 3).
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

**Out of scope:** add-game (M4), PWA icons (M6), sound, drag-to-follow swiping (the swipe is a
gesture that triggers the slide, not a 1:1 drag).

### M4: add a game (catalog, genre icons, admin gate, `/game`)

M4 used to be "catalog data only". That had nothing user-visible and couldn't be judged by
the owner on its own. It now takes the add-game half of the old M5, so it ships one complete
feature: **the owner adds a real game from a phone**. The old M5 shrinks to edit, delete and
export (O8).

**Files:**
- `data/catalog/gb.json`, `data/catalog/nes.json`
- `index.html`: 6 new `<symbol>`s, the `ICONS` list, `catalogSearch`, the admin password
  prompt, the add-game modal, the ALL-page footer and the `+` tab
- `worker/src/index.js`: `/admin/check` and `/game`, plus `ICONS` and `THEMES` key lists
- `worker/test/worker.test.mjs`
- `tests/catalog.test.mjs` (node), `tests/addgame.spec.js` (Playwright)

**Admin gate** (2.5, "Admin UX"):
- The first time in a session that someone taps `+ GAME` or `ADMIN`, a password prompt
  opens. It's checked with `POST /admin/check` and stored in `hs_admin`, then the original
  action continues.
- An `ADMIN` badge shows while `hs_admin` is set.
- Any admin route returning 403 clears `hs_admin` and prompts again.

**Where it lives:**
- The ALL page (`#/boards`) gets a footer with `+ GAME` and `ADMIN`, visible to everyone and
  password-gated.
- In admin mode, the front page shows a small `+` button next to the dots, which opens the
  same modal.

**The add-game modal**, a sheet with the same look as the add-score sheet:
1. **PLATFORM:** chips for the active platforms. The current board's platform is
   pre-selected.
2. **SEARCH:** typing filters with `catalogSearch`. Each result shows its icon, title and year.
   Games already on the list are disabled and tagged `ON THE LIST`. If nothing matches
   exactly, a last row offers `USE "<TYPED TEXT>"` (free text).
3. Tapping a result shows a **preview**: the icon and title in the selected theme, a row of
   8 theme swatches (the suggestion pre-selected, per 2.3), and `ADD` / `CANCEL`.
4. `ADD` sends one `POST /game` with `{platform_id, title, theme, icon, from_catalog, notes:""}`.
   - For a catalog pick, `icon` and `theme` come from the entry.
   - For free text, `icon` is `cart` and `theme` follows the platform rule.
   - On a 200, the game is merged locally through `hs_pending` (games), the sheet closes,
     and the front page switches to the new game (last tab, sort `max+10`).
5. **Errors:** a 409 `game_exists` shows `ALREADY ON THE LIST`. A 503 shows
   `BUSY - TAP TO RETRY`. Offline uses the existing offline message.

**Acceptance (node: `node --test tests/catalog.test.mjs`):**
1. `gb.json` and `nes.json` parse as JSON, and `platform` equals the file name.
2. Each file has 100–150 entries and is ≤ 20 KB. Only GB and NES catalog files exist.
3. Every entry has a `t` of 1–60 characters. None starts with `= + - @`, and none has
   control characters or markup (`<`, `[[`, `{{`, `|`).
4. Titles are **unique per file** after the 2.7 normalisation. Aliases are unique too, and no
   alias equals another entry's title.
5. Every `theme` is a `THEMES` key and every `icon` is an `ICONS` key.
   - The key lists are read from `index.html` with a regex, so the catalog can't drift from
     the page.
   - Each file uses at least 5 distinct themes.
   - The specific icons follow the series rule in 2.3b (`lblock` only on titles containing
     "Tetris", and so on).
6. Each `y`, if present, is an integer in the platform's range. Each `aka` is 1–3 strings
   matching `^[a-z0-9 ]{2,20}$`.
7. Entries are sorted by `t` (case-insensitive, ignoring a leading "The ").
8. The 2.7 spot-check titles are present.
9. **No duplicates of existing games:** every row in `data/games.csv` whose platform has a
   catalog matches **exactly one** catalog entry, with the same title, theme and icon (the 4
   seed games).
10. The test prints 20 entries per file chosen with a fixed seed, for the reviewer's fact
    check.

**Acceptance (Playwright and `page.evaluate`):**

11. **Search**, with the real NES and GB catalogs:
    - `super mario 3` gives `Super Mario Bros. 3` first.
    - `smb3` gives `Super Mario Bros. 3` first (alias).
    - `dr mario`, `DR. MARIO` and `Dr Mario` all give `Dr. Mario` first.
    - `pokemon` and `pokémon` give the same results on GB, including `Pokémon Red Version`.
    - `the legend of zelda` and `legend zelda` match the same entries.
    - `zzzz` gives no results.
    - An empty query gives 30 results, alphabetical.
    - No query ever gives more than 30 results.
12. With the seed `games.csv`, searching `tetris` on GB shows `Tetris` as disabled with
    `ON THE LIST`, and tapping it sends no request.
13. **Gate:**
    - `+ GAME` with no session asks for the password.
    - A mocked 403 shows `WRONG PASSWORD`.
    - A mocked 200 opens the modal, and a second `+ GAME` in the same session doesn't ask
      again.
    - A new browser context asks again.
    - The `+` button next to the dots (in the dots row, not in the tab strip) is absent
      without admin and present with it, and is at least 44×44.
14. **Add from the catalog:**
    - On NES, search `excite`, tap `Excitebike`, then `ADD`.
    - This sends exactly one POST to `/game` with `from_catalog: true` and the catalog entry's
      `theme` and `icon`.
    - Tapping another swatch first changes `theme` in the body and the preview's `--game`.
    - After a mocked 200, Excitebike is the last tab with its icon, the board shows it, and
      it survives a refetch of the old `games.csv`.
15. **Free text:**
    - Typing `Homebrew Thing` shows `USE "HOMEBREW THING"`.
    - The request sends the title as typed, with `icon: "cart"`, `from_catalog: false`, and
      the platform-rule theme. On NES that's `gold`, because `red` is taken by SMB3.
16. **Catalog loading:**
    - The catalog is requested only after the modal opens, only for the chosen platform,
      from a relative `data/catalog/…` URL, and never from `api.github.com`.
    - Switching platforms fetches the other file once.
    - A mocked 404 shows `CATALOG OFFLINE - TYPE THE NAME`, and free text still works.
17. **Errors:** a 409 `game_exists` shows `ALREADY ON THE LIST`. A 503 keeps the modal state
    and the retry sends the identical body.
18. **Icons:**
    - All 11 `ICONS` keys have a `<symbol id="i-<key>">` with `viewBox="0 0 16 16"`, and
      each renders a non-empty bounding box.
    - Unknown keys still render `cart`.
    - With `?data=tests/fixtures`, a fixture game with `icon: "ship"` renders `#i-ship` in the
      strip.
19. **Layout:** no horizontal scroll at 390px with the modal open. Results, chips and swatches
    are at least 44px tall, and every bordered box uses `--r`. Reduced motion means no
    animations in the modal.

**Acceptance (Worker, `node --test`):**

20. `/admin/check` returns 200 with the right `X-Highscore-Admin` header, and 403 with a
    wrong or missing one. A missing `ADMIN_PASSWORD` secret gives 500 `not_configured`.
21. `/game`:
    - It's 403 without the admin header.
    - It validates the platform (it must exist and be active, otherwise 404), the title
      (the 2.2 rules), `theme` and `icon` (unknown keys give `invalid_field`), and
      `game_exists` (case- and space-insensitive, 409).
    - It generates the id with the `-2` rule. The commit message is `Game: <id>`.
22. The rewritten `games.csv` keeps every existing row byte-for-byte, including `icon` and
    `sort`, and appends the new row with `score_type: points`, `sort = max + 10`, and
    `icon` defaulting to `cart`.
23. The PATCH-422 retry tests from M2 are repeated for `/game` (3 attempts succeed, and 5
    attempts give 503 within 45 fetches).
24. **Regression:** the M1, M2 and M3 suites still pass.

**Out of scope:**
- Edit, delete and export (M5).
- SMS and SNES catalogs (O7).
- An icon picker (O9).
- Changing a game's theme or icon after it's added.
- Any external API or cover art.

### M5: edit, delete and export

The owner can fix a typo'd score, remove a mistaken run, tidy a game (title, colour, icon,
order), remove a mistaken game or empty initials, and download a backup, all from the phone.
It reuses M4's admin gate (`hs_admin` token, `/admin/check`, the prompt, the `ADMIN` badge)
and M4's sheet look. There's **no second password**: CLAUDE.md's "soft password like
wishlistr's owner view" is exactly M4's gate (O11). Export needs no password.

**Files:**
- `index.html`: the edit-score sheet, the edit-game sheet, the confirm step, `DELETE PLAYER`,
  the pending overlay for edits and deletes, export, `csvCell`/`buildCsv` (copied
  byte-for-byte from `worker/src/csv.js`), new `STRINGS`
- `worker/src/index.js`: the five routes in 2.5 (added to `ADMIN_ROUTES`), all through
  `writeWithRetry`
- `worker/test/worker.test.mjs`
- `tests/edit.spec.js`, `tests/export.spec.js` (Playwright)
- No CSV schema change. No change to `worker/src/csv.js`.

#### Where the controls live (admin mode only; not in the DOM otherwise)

- **Player page, `ALL RUNS`:** each run row gets a 44×44 `EDIT` button **beside** the row
  link (a sibling, never nested inside the `<a>`). The `BEST PER GAME` rows get none: they
  repeat runs from the list below.
- **Player page, no runs at all** (counting every score, not just active platforms): a
  `DELETE PLAYER` ghost button under the name.
- **ALL page (`#/boards`):** each game row gets a 44×44 `EDIT` button beside it.
- **The front-page board gets no controls.** The bezel grid stays exactly as in M3. An admin
  taps a row, lands on that player's page, and taps `EDIT` (O18).
- To get the controls, log in with the ALL-page footer `ADMIN` button (M4). The `EDIT`
  buttons then appear without a reload.

#### Edit-score sheet (`MODAL.type = "score"`)

- Heading `EDIT SCORE · <GAME TITLE>`.
- **PLAYER:** chips for every existing player, the run's player pre-selected. No `+NEW`
  (fixing a wrong player means picking the right existing one; O14).
- **SCORE:** pre-filled, same field and parsing as the add-score sheet.
- **DATE** and **NOTE:** always open (no `MORE`), pre-filled.
- Buttons: `SAVE` (yellow), `DELETE` (red ghost), `CANCEL` (ghost). Shade tap and `Esc`
  cancel.
- `SAVE` sends one `/score/update` with all five fields. `SAVE` with nothing changed closes
  the sheet without a request.
- **Delete needs a confirm step** inside the same sheet: the body swaps to
  `DELETE THIS RUN?`, a line `254300 · SKC · TETRIS`, then `YES, DELETE` (red) and `NO`
  (ghost, back to the form). No `window.confirm` (it can't be styled or reliably tested).
- After a 200:
  - the sheet closes, the view re-renders from the pending overlay (below);
  - toast `UPDATED · 3RD` (the run's new board rank, computed locally) or `DELETED`;
  - **no NEW HIGH SCORE! screen**, even if an edit makes the run the record: an edit is a
    correction, not a new run (O17).

#### Edit-game sheet (`MODAL.type = "gameEdit"`)

- A preview (icon and title in the chosen theme), as in the add-game modal.
- **TITLE:** a text field, pre-filled, max 80.
- **THEME:** the 8 swatches from M4, current one selected.
- **ICON:** 44×44 buttons for `cart` and the 6 genre icons, plus the game's current icon if
  it's one of the 4 title icons, so the series rule (2.3b) can't be broken from the UI (O16).
- **ORDER:** `◀` `3 / 6` `▶`. The arrows change a local position, clamped to 1..N (no wrap),
  and are disabled at the ends. Nothing is sent until `SAVE`.
- Buttons: `SAVE`, `DELETE` (red ghost), `CANCEL`.
  - If the game has runs, `DELETE` is disabled and a `label` line reads `HAS 12 RUNS - DELETE
    THEM FIRST` (O13). The Worker enforces this too.
  - Otherwise `DELETE` uses the same confirm step: `DELETE THIS GAME?` plus the title.
- `SAVE` sends one `/game/update` (`position` only if it changed). After a 200 the strip,
  dots, ALL list and theme update at once; toast `UPDATED`.

#### Delete player

- `DELETE PLAYER` opens the confirm step (`DELETE SKC?`, `YES, DELETE`, `NO`) in a small
  sheet, then sends `/player/delete`.
- After a 200 the page goes to `#/boards`, toast `DELETED`. The initials are free again
  (that's the point: removing `SCK` after its run was moved to `SKC`).

#### Sending, errors and retries (same as M3/M4)

- One request per action. The body is built once and **resent identically** on retry.
- 503: the button becomes `BUSY - TAP TO RETRY`. No network: `NO CONNECTION - TAP TO RETRY`.
  Both keep the sheet and its values.
- 403: clear `hs_admin`, show the prompt, and after a new token reopen the same sheet with
  its values (as `gameFailed` does in M4).
- 400 `invalid_field` marks the field (`value`, `played_at`, `note`, `title`, `theme`,
  `icon`, `position`) with the existing `err_field_*` strings.
- 404 on an edit or delete of a score or game: `RUN IS GONE` / `GAME IS GONE`, then refetch
  and close the sheet. 409 `game_exists`: `ALREADY ON THE LIST`. 409 `*_has_scores`:
  `DELETE THE RUNS FIRST`.
- `deleted: false` and `unchanged: true` count as success (the wanted state already holds).

#### Pending overlay for edits and deletes (`hs_pending`)

M2's `hs_pending` only handles **added** rows, and drops an entry as soon as the fetched CSV
contains its id, which would instantly undo an edit on screen. M5 extends the entries:

- `{ file, op, row, at }`, with `op` one of `add` (the default for old entries with no `op`),
  `update`, `delete`. For `delete`, `row` is `{ id }`.
- Entries are applied to the fetched rows in `at` order: `add` appends if the id is missing,
  `update` replaces the row with that id (or the pending `add` row), `delete` removes it.
- An entry is dropped when the fetched CSV **already shows it**: `add` when the id is
  present, `update` when the fetched row equals `row` on every column in `COLUMNS[file]`,
  `delete` when the id is absent. Or after 15 minutes, as before.
- A `/game/update` that moved a game stores one `update` per row in the response's `games`
  list whose `sort` changed.
- `buildDb` keeps going through `pendingFor`, so ranks, records, the first-board choice and
  the player page all recompute from the overlaid rows.

#### Export (everyone)

- The ALL page footer gets a second row: `EXPORT JSON` and `EXPORT CSV` (ghost buttons,
  ≥44px). They're visible without admin; the data is public anyway.
- Built **client-side** from the loaded data, with the pending overlay applied. No network
  request. Downloaded with a `Blob`, an `<a download>` and `URL.revokeObjectURL`.
- **JSON:** `highsc0re-YYYY-MM-DD.json` (local date), pretty-printed with 2 spaces:
  `{ "app": "highsc0re", "exported_at": "<ISO UTC>", "platforms": [...], "games": [...],
  "players": [...], "scores": [...] }`. Each row has exactly the `COLUMNS[file]` keys, in that
  order, and **string values exactly as in the CSV** (so it can be turned back into the CSVs
  without loss).
- **CSV:** `highsc0re-scores-YYYY-MM-DD.csv`, one row per score (all platforms), newest
  `played_at` first, then newest `created_at`. Columns
  `played_at,platform,game,initials,score,note` (platform `short`, game title, player name).
  - Written with the copied `csvCell`/`buildCsv` dialect, `\n` line endings, trailing newline.
  - **Starts with a UTF-8 BOM** so Excel shows `Pokémon` correctly (O15). The repo CSVs keep
    no BOM.
  - Any cell starting with `= + - @` gets a leading `'` (defence in depth: the Worker already
    rejects those, but a hand-edited CSV might not).
- After the download starts, toast `EXPORTED`.

#### New `STRINGS` (all English, uppercase)

`edit`, `edit_score_title` (`EDIT SCORE · `), `edit_game_title` (`EDIT GAME`), `delete`,
`delete_player`, `confirm_run` (`DELETE THIS RUN?`), `confirm_game` (`DELETE THIS GAME?`),
`confirm_player` (`DELETE {0}?`), `yes_delete` (`YES, DELETE`), `no`, `title`, `icon`,
`order`, `position` (`{0} / {1}`), `has_runs` (`HAS {0} RUNS - DELETE THEM FIRST`),
`runs_first` (`DELETE THE RUNS FIRST`), `run_gone` (`RUN IS GONE`), `game_gone`
(`GAME IS GONE`), `updated_rank` (`UPDATED · {0}`), `updated`, `deleted`, `export_json`,
`export_csv`, `exported`, `err_field_icon`, `err_field_position`, `deleting`
(`DELETING...`), and `aria_edit_run` / `aria_edit_game` (`EDIT {0}`) for the icon-free
`EDIT` buttons' accessible names.

#### Acceptance

Setup as in M3 (390×844, `hasTouch`, fixtures, Worker mocked). "Admin mode" means
`sessionStorage.hs_admin` holds a mocked token.

**Gate and placement**
1. Outside admin mode there's no `EDIT` button and no `DELETE PLAYER` anywhere in the DOM
   (front page, ALL page, player page). `EXPORT JSON` and `EXPORT CSV` are present on the
   ALL page.
2. In admin mode, every `ALL RUNS` row on `#/player/jam` has an `EDIT` button that is a
   sibling of the row link (not a descendant of any `<a>`), at least 44×44. `BEST PER GAME`
   rows have none. Every game row on `#/boards` has one. The front-page bezel has none.
3. Logging in through the footer `ADMIN` button with a mocked `/admin/check` 200 makes the
   `EDIT` buttons appear without a reload. `LOG OUT` removes them.

**Edit a score**
4. `EDIT` on a JAM Tetris run opens `EDIT SCORE · TETRIS` with the JAM chip selected and the
   value, date and note pre-filled. There's no `+NEW` chip.
5. Changing the score to `300000` and tapping `SAVE` sends exactly **one** POST to
   `/score/update` with body `{id, player_id:"jam", value:300000, played_at, note}` and the
   `X-Highscore-Admin` token. `SAVE` without changes sends nothing and closes the sheet.
6. After a mocked 200, without a reload: the Tetris board shows `300000` at the right rank,
   the player page shows the new value, a toast contains `UPDATED` and the board rank, and no
   NEW HIGH SCORE! overlay appears. A refetch that returns the **old** `scores.csv` still
   shows `300000`; a refetch whose CSV has the edited row clears the entry from `hs_pending`.
7. Changing the player chip to `SKC` sends `player_id: "skc"`; afterwards the run is on
   SKC's page and gone from JAM's.
8. A mocked 503 keeps the sheet with its values and shows `BUSY - TAP TO RETRY`; the retry
   body is byte-identical. Offline shows `NO CONNECTION - TAP TO RETRY`. A 400 with
   `field: "played_at"` marks the date field. A 404 shows `RUN IS GONE`.
9. A mocked 403 clears `hs_admin` and opens the password prompt; after a mocked
   `/admin/check` 200 the edit sheet is back with the typed value.

**Delete a score**
10. `DELETE` shows `DELETE THIS RUN?` with the value, initials and title, and sends nothing.
    `NO` returns to the form with values intact; nothing is sent.
11. `YES, DELETE` sends one POST to `/score/delete` with `{ id }`. After a mocked 200 the run
    is gone from the board and the player page, the ranks below it move up by one, and the
    toast says `DELETED`. It stays gone through a refetch of the old CSV. A mocked
    `{ ok: true, deleted: false }` behaves the same.

**Games and players**
12. `EDIT` on Dr. Mario (ALL page) opens `EDIT GAME` with the title, the `pink` swatch and
    the `pill` icon selected. The icon row has exactly 8 buttons (`cart`, 6 genre icons,
    `pill`); on a `cart` game it has 7.
13. The order shows `4 / 4` with `▶` disabled. Picking `mint` and tapping `◀` once shows
    `3 / 4`; nothing is sent yet. `SAVE` sends one `/game/update` with `theme: "mint"` and `position: 3`. After a
    mocked 200 (with `games` re-sorted), the strip order is SMB, SMB3, Dr. Mario, Tetris and
    the Dr. Mario bezel computes `--game: #5fffd0`.
14. On a game with runs, `DELETE` is disabled and `HAS n RUNS - DELETE THEM FIRST` is shown.
    On a fixture game with no runs, `DELETE` → `YES, DELETE` sends one `/game/delete`, and
    after a 200 the game is gone from the strip, the dots and the ALL list.
15. A player fixture with no runs shows `DELETE PLAYER` in admin mode (a player with runs
    doesn't). Confirming sends one `/player/delete` and ends on `#/boards` without that chip.
    A mocked 409 `player_has_scores` shows `DELETE THE RUNS FIRST`.

**Export**
16. `EXPORT JSON` (captured with `page.waitForEvent("download")`) is named
    `highsc0re-<today>.json`, parses, has `app`, `exported_at` and the 4 arrays, and each row's
    keys equal `COLUMNS` for that file. `scores.length` equals the fixture count plus pending
    rows, and no network request is made.
17. `EXPORT CSV` is named `highsc0re-scores-<today>.csv`, starts with `﻿`, has the header
    `played_at,platform,game,initials,score,note`, one line per score, newest first. A fixture
    note `=SUM(A1)` (hand-edited) comes out as `'=SUM(A1)`. A note containing a comma and a
    quote round-trips through `parseCSV`.

**Look**
18. With each new sheet open and with the confirm step showing: no horizontal scroll at 390px,
    every button/chip/swatch/icon button ≥44px tall, every bordered box `border-radius: 10px`
    (the sheet: top corners only), no glowing text on a background, axe-core finds no
    contrast violations, and under `reducedMotion: "reduce"` nothing animates.
19. No literal UI string outside `STRINGS` (the M1 grep check).

**Worker (`node --test`, fake GitHub)**
20. All five routes: 403 without the admin header, 403 with the raw password (token only),
    403 with an expired token, 401 without the write key.
21. `/score/update`: every 2.2 rule gives `invalid_field` with the right `field`; unknown
    `id` and unknown `player_id` give 404; the row keeps `game_id`, `device`, `created_at`,
    and `display` equals the new value; other rows stay byte-for-byte; the commit message is
    `Edit: <id> <player_id> <game_id> <value>`; an identical resend gives `unchanged: true`
    and **no** commit.
22. `/score/delete`: the row is removed and every other byte of `scores.csv` is unchanged;
    message `Delete: <id> ...`; a resend gives `deleted: false` with no commit. A `/score`
    with a brand-new id after the delete still works.
23. `/game/update`: `game_exists` against another game on the same platform (409), but
    keeping its own title is fine; the `id` never changes; `position` re-sorts as specified
    (moving the 4th of 4 to 1 gives sorts 10..40 in the new order); out-of-range `position`
    gives `invalid_field`; a non-moving edit leaves every other row's bytes unchanged.
24. `/game/delete` and `/player/delete`: 409 `game_has_scores` / `player_has_scores` when
    referenced; removal when not; `deleted: false` when already gone.
25. Each route: PATCH 422, 422, 200 succeeds after 3 full re-reads; five 422s give 503 `busy`
    within 45 fetches. A `/score/delete` that interleaves with another writer's `/score`
    keeps the other score.
26. **Regression:** the M1–M4 suites pass, including `/score` idempotency and `/game`.

**Out of scope:** player rename (initials are the id), merging in one step (move runs one by
one, then delete the empty player), deactivating or hiding a single game (O19), changing a
score's game, bulk edit or delete, an undo button (git history is the undo), restoring from
an export, editing platforms, SMS/SNES catalogs.

### M6: PWA (installable app)

The family puts HIGHSC0RE on their home screens. It opens full screen like an app, with the
gold coin as its icon, and with no wifi it still shows the last boards it saw. No Worker
change, no CSV change.

**Files:**
- New: `manifest.json`, `sw.js`, `icon.svg`, `icon-192.png`, `icon-512.png`,
  `icon-maskable-512.png`, `apple-touch-icon.png`, `tests/tools/make-icons.mjs`
- `index.html`: `<head>` tags, SW registration, the offline flag and `OFFLINE` badge,
  safe-area CSS, new `STRINGS`
- `README.md`: install steps and the kill-switch `sw.js` text (section 6, step 8)
- `tests/pwa.spec.js`; `tests/playwright.config.js` gets `serviceWorkers: "block"` in the
  shared `use` (see Testing)

#### Constraints from the existing code

- The viewport meta lacks `viewport-fit=cover`, so on iPhone every existing
  `env(safe-area-inset-bottom)` (`.foot`, `.sheet`, `.toast`) is **0 today**. M6 adds it.
- `readFile()` silently falls back to the stale `hs_cache` copy, so the page currently can't
  tell it is offline. M6 adds a flag (below).
- Boot already renders from `hs_cache` before any network call, so the offline shell needs no
  new data logic.
- The Google Font is a cross-origin stylesheet loaded without `crossorigin`, so its CSS
  response is **opaque** and its URL varies by browser. It can't be precached, only cached at
  runtime (O20).
- The favicon is a data URI of 16×16 `<rect>`s (gold `#ffcc33`, shade `#c98a00`, shine
  `#fff6b0`). It is the single source for every icon. The logo's in-page coin is CSS and is
  not used.
- Tests read `?data=tests/fixtures`, so fixture CSVs live outside `data/`. A path denylist
  would miss them; the SW uses an **allowlist** instead.
- GitHub Pages sends `Cache-Control: max-age=600` and its CDN may hold a file for up to
  10 minutes. Nothing on our side can shorten the CDN part.

#### `manifest.json`

| key | value |
|---|---|
| `id` | `"./"` |
| `name` / `short_name` | `"HIGHSC0RE"` / `"HIGHSC0RE"` (9 characters, fits under a home-screen icon) |
| `description` | `"Arcade high scores for consoles that can't save"` |
| `start_url` / `scope` | `"./"` / `"./"`. Relative to the manifest, so both resolve to `/highsc0re/`. Routes are hash-only, so nothing else is needed. |
| `display` | `"standalone"` |
| `orientation` | `"portrait"` (O25; Android only, iOS ignores it) |
| `background_color` / `theme_color` | `"#02030a"` / `"#02030a"` (`--bg`) |
| `icons` | `icon.svg` (`sizes: "any"`, `image/svg+xml`, `purpose: "any"`); `icon-192.png` and `icon-512.png` (`purpose: "any"`); `icon-maskable-512.png` (`512x512`, `purpose: "maskable"`) |

No `screenshots`, `shortcuts` or `categories`.

#### Icons (the gold pixel coin, no build step)

- `icon.svg`: `viewBox="0 0 16 16"`, `shape-rendering="crispEdges"`, transparent background,
  with **exactly** the favicon's rects and colours (a test compares them).
- The PNGs are rendered **once** by `tests/tools/make-icons.mjs`, a dev-only script that uses
  the tester's Playwright (no npm for the page). It builds an inline SVG per size: a full-bleed
  `#02030a` square, then the coin grid scaled by an **integer** cell size and centred, so the
  pixels stay crisp. It screenshots each at `deviceScaleFactor: 1`. The PNGs and the script
  are committed. The script is re-run only when the coin changes.

  | file | canvas | cell | coin box | why |
  |---|---|---|---|---|
  | `icon-192.png` | 192 | 10px | 160 | `any`: fills the icon with a small margin |
  | `icon-512.png` | 512 | 28px | 448 | `any` |
  | `icon-maskable-512.png` | 512 | 18px | 288 | the 288px box's diagonal (407px) sits inside the 409px (80%) maskable safe circle |
  | `apple-touch-icon.png` | 180 | 9px | 144 | opaque, because iOS fills transparency with black and rounds the corners itself |

- The coin is our own 16×16 drawing. No trademarked art, logos or sprites.

#### iOS and safe areas (`index.html` `<head>` and CSS)

- Viewport: `width=device-width, initial-scale=1.0, viewport-fit=cover`.
- `<link rel="manifest" href="manifest.json">`,
  `<link rel="apple-touch-icon" href="apple-touch-icon.png">`,
  `<meta name="theme-color" content="#02030a">`,
  `<meta name="apple-mobile-web-app-capable" content="yes">`,
  `<meta name="mobile-web-app-capable" content="yes">`,
  `<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">` (O24),
  `<meta name="apple-mobile-web-app-title" content="HIGHSC0RE">`. This is the bekindrewind set.
- The favicon `<link>` stays the inline data URI.
- CSS:
  - `.top`: `padding-top: calc(8px + env(safe-area-inset-top))`, so the logo sits below the
    notch.
  - `#app`: `padding-left/right: env(safe-area-inset-left/right)`, for landscape.
  - `.modal .sheet`: `max-height` also subtracts `env(safe-area-inset-top)`.
  - `.celebrate` (NEW HIGH SCORE!): padding on all four insets.
  - The existing bottom insets stay as they are. They start working once `viewport-fit=cover`
    is in.

#### `sw.js`

The structure is bekindrewind's: a `VERSION` constant, a precache on install, `skipWaiting`,
old caches deleted and `clients.claim()` on activate, and a network-first shell. The one
deliberate difference is an **allowlist**: the SW calls `respondWith` only for the cases
below. Every other request (any `.csv`, `api.github.com`, `WORKER_URL`, `data/catalog/*.json`,
anything non-GET) returns early, untouched, so the browser handles it as if there were no SW.

- `VERSION = "hs-v1"`, one cache. Bump it whenever `sw.js` logic or the `PRECACHE` list
  changes. An `index.html`-only change needs **no** bump (network-first refreshes it).
- `PRECACHE`: `./`, `./index.html`, `./manifest.json`, `./icon.svg`, `./icon-192.png`,
  `./icon-512.png`, `./icon-maskable-512.png`, `./apple-touch-icon.png`. Each is fetched with
  `cache: "reload"` so the install bypasses the HTTP cache.
- **Navigations** (`request.mode === "navigate"`, same origin, inside the scope):
  - fetch with `cache: "no-cache"`, so the browser revalidates `index.html` (a cheap 304)
    instead of trusting its 10-minute HTTP cache;
  - on a 200, store a copy under `./index.html` and return it;
  - on a network error, return the cached `./index.html`.
- **Precached files** (same origin, path in `PRECACHE`, GET): cache first, then network.
- **Font** (O20):
  - `fonts.googleapis.com`: network first, cache fallback;
  - `fonts.gstatic.com`: cache first;
  - store a response if `res.ok || res.type === "opaque"`.
  - Offline on a phone that never loaded the font online, the page falls back to
    `monospace`. That's acceptable.
- No `message` handler, push, sync or periodic sync.

**Registration** (`index.html`, after `load`, only if `"serviceWorker" in navigator`):
`navigator.serviceWorker.register("sw.js", { scope: "./", updateViaCache: "none" })`.
`updateViaCache: "none"` makes every update check bypass the HTTP cache for `sw.js`. A
failure is logged with `console.warn` and nothing else.

**Update strategy (O21):** network-first plus `skipWaiting` and `clients.claim`, with no
UPDATE toast and no automatic reload.
- A deploy reaches a phone the next time the app is opened or reloaded after the Pages CDN
  has the new file, so within about 10 minutes.
- A page that is already open keeps its old JS until it is reloaded. A reload in the middle
  of typing a score is worse than a slightly old build.
- Data is unaffected: the CSVs are never cached and are re-read on focus as before.

#### Offline notice (`index.html`)

- A new flag `NET.offline`:
  - `readFile()` reports when it returned the **stale** `hs_cache` copy because both the API
    and the relative fetch failed.
  - After `readAll()`, `NET.offline = navigator.onLine === false || every file came back
    stale`. Any fresh file sets it to `false`.
  - On `window` `offline`, set it to `true` and re-render. On `online`, call `refresh()`.
- While `NET.offline` and `DB` is set, `topBar()` shows `STRINGS.offline = "OFFLINE"` in the
  badge slot (`.badge`, `g-yellow`, no blink). It takes precedence over `ADMIN`.
- No cache at all and offline (a first visit with no network): the existing load-error screen,
  unchanged.
- Saving offline: no new code. The existing `fetch` failure gives `NO CONNECTION - TAP TO
  RETRY` in the sheet (and the same in the admin sheets). There's no queue and no background
  sync.

#### Install prompt (O22)

None in the app: no `INSTALL` button and no iOS hint. The owner installs on the family phones
using section 6, step 6. Without a `beforeinstallprompt` handler, Android Chrome shows its own
mini-infobar or menu item, and that's enough.

#### Testing

- `playwright.config.js` gets `serviceWorkers: "block"` in the shared `use`, so the M1–M5
  suites stay deterministic. `tests/pwa.spec.js` sets `test.use({ serviceWorkers: "allow" })`
  and mocks with **`context.route`**, which also sees requests the SW makes.
- Fonts are mocked in `pwa.spec.js`: `fonts.googleapis.com` gets a fixture CSS with one
  `@font-face` pointing at `fonts.gstatic.com/x.woff2`, and that gets a fixture body. Nothing
  hits the real internet.
- The static server already serves the repo at `/highsc0re/` on localhost, where SWs are
  allowed. The `-c-1` flag means the test server sends no HTTP caching.

**Acceptance:**
1. **Manifest:** `GET manifest.json` parses as JSON with the exact values in the table above.
   Each icon URL returns 200 with the right content type. Each PNG's IHDR width and height
   match its `sizes`, and its corner pixel is `#02030a` (opaque).
   `apple-touch-icon.png` is 180×180.
2. **Installable:** in Chromium, CDP `Page.getInstallabilityErrors` returns an empty list,
   and `Page.getAppManifest` reports no errors.
3. **Head tags:** the viewport contains `viewport-fit=cover`; the manifest, apple-touch-icon,
   theme-color (`#02030a`), status-bar (`black-translucent`) and app-title tags are present.
   The computed `padding-top` of `.top` is at least 8px. The insets themselves are checked by
   hand on an iPhone (section 6, step 5d).
4. **Coin match:** the `<rect>`s (x, y, width, height, fill) in `icon.svg` equal those in the
   favicon data URI.
5. **Registration:** after load, `navigator.serviceWorker.ready` resolves with scope ending in
   `/highsc0re/`, and on reload `navigator.serviceWorker.controller` is not null.
6. **Never cached, never intercepted:** with the SW controlling the page, load the front page
   (API mocked), open the add-game modal (catalog fetched), and save a score (Worker mocked).
   Then:
   - every response whose URL contains `.csv`, `api.github.com`, `workers.dev` or
     `data/catalog/` has `response.fromServiceWorker() === false`;
   - listing every entry of every cache (via `page.evaluate`) finds none of those URLs;
   - the Worker mock received the POST exactly once.
   - Repeat the load with `?data=tests/fixtures`: no `tests/fixtures/*.csv` is cached.
7. **Offline shell:** load once online, wait for `ready`, then `context.setOffline(true)` and
   reload:
   - the front page renders the boards from `hs_cache` (the same top row as online);
   - the `OFFLINE` badge is visible;
   - opening `+ ADD SCORE` and tapping SAVE shows `NO CONNECTION - TAP TO RETRY`, and no
     request reaches the Worker mock.
   - `setOffline(false)` followed by the `online` event clears the badge after the refresh.
8. **Offline, deep link:** offline, `goto("#/boards")` and `goto("#/player/<id>")` render
   from the cache.
9. **No data, no cache:** with an empty `hs_cache` and every API and relative CSV request
   aborted, the existing load-error screen shows (with `RETRY`). No crash.
10. **Update:** serve a `sw.js` with `VERSION` replaced by `hs-v2` (via `context.route`), call
    `registration.update()` and wait for `controllerchange`. `caches.keys()` then equals
    `["hs-v2"]`.
11. **Shell refresh:** change `index.html` (serve a copy via the route with an extra
    `<meta name="hs-test" content="2">`) and reload online. The new tag is present, so the
    shell is network-first.
12. **Font:** after one online load, the cache contains the mocked gstatic font URL. After an
    offline reload, the font response has `fromServiceWorker() === true`.
13. **Regression:** the M1–M5 suites pass with `serviceWorkers: "block"`, and
    `tests/strings.spec.js` sees the new `offline` string in `STRINGS`.

**Out of scope:** an install button or iOS hint (O22), an UPDATE toast or auto-reload (O21),
offline writes or a queue, background sync, push, a navigation timeout for slow wifi, caching
the catalog (O23), self-hosting the font (O20), splash-screen images for iOS (it shows
`--bg`), a Worker change.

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
- **O6. Genre icons:** *Default: yes, add 6* (`ball`, `car`, `ship`, `sword`, `gem`,
  `flag`; 2.3b), so new games aren't all cartridges. They're generic shapes we draw
  ourselves, about 10 lines of SVG each. Without them, almost every catalog entry would be a
  `cart`.
- **O7. SMS and SNES catalogs:** *Default: later*, written when each console is switched on
  (a small data-only change, plus a spot-check row in the test). Inactive platforms can't be
  picked in the modal, so the files would be untested dead weight now.
- **O8. Re-cut of M4 and M5:** *Default: M4 = add a game* (catalog, icons, admin gate, modal,
  `/game`) and *M5 = edit, delete and export*. On its own, catalog data has nothing for the
  owner to see or approve. Moving add-game into M4 keeps M5 small. Folding the catalog into
  the old M5 instead would make one oversized milestone.
- **O9. Icon picker in the add-game modal:** *Default: no.* The catalog suggests the icon, and
  free text gets `cart`. A picker would be one more row of 11 buttons, so it's easy to add
  later if the owner wants it.
- **O10. Catalog size:** *Default: 100–150 best-known titles per platform*, hand-curated.
  Anything missing is added as free text.
- **O11. Who may edit and delete:** *Default: reuse M4's admin password and 12-hour token.*
  One password for everything admin. A separate "score editor" password would mean a second
  secret, prompt and token type for the same honour-system gate.
- **O12. Hard or soft delete of a score:** *Default: hard delete* (the row leaves
  `scores.csv`). Git history is the undo and the backup. Soft delete would add a column to
  `scores.csv` and a filter in every view for little gain.
- **O13. Deleting a game that has runs:** *Default: blocked* (409 `game_has_scores`). The
  real use is undoing a mistaken add, which has no runs. A cascade would wipe a family's
  history with one tap. The alternative is cascade-with-confirm.
- **O14. Players:** *Default: minimal.* No rename (the initials are the id) and no one-tap
  merge. To fix `SCK` → `SKC`, edit each run's player to `SKC`, then `DELETE PLAYER` on the
  now-empty `SCK`. Deleting is allowed only with no runs, and the freed initials (or a freed
  game id) may be used again. That's the one exception to "ids are never reused", and it's
  safe because nothing points at the old row.
- **O15. Excel-friendly CSV export:** *Default: yes*, the export file starts with a UTF-8
  BOM so accents show in Excel. The repo CSVs stay BOM-free.
- **O16. Icon choice when editing a game:** *Default: yes*, in the edit sheet only:
  `cart` + the 6 genre icons, plus the game's current title icon if it has one. The add-game
  modal stays as in M4 (O9).
- **O17. An edit that makes a new record:** *Default: no NEW HIGH SCORE! screen*, just the
  `UPDATED · 1ST` toast. Edits are corrections.
- **O18. Edit controls on the front-page board:** *Default: no.* Board row → player page →
  `EDIT` keeps the bezel grid untouched and stops accidental edits from the couch.
- **O19. Hiding a game without deleting it:** *Default: no.* Move it to the end with ORDER
  instead. A per-game `active` column can come later if needed.
- **O20. The font offline:** *Default: the SW caches the Google Font at runtime* (CSS
  network-first, font files cache-first). The `<link>` in `index.html` stays as it is. The
  alternative is self-hosting the Press Start 2P `.woff2` (OFL licence, so allowed) next to
  `index.html` and precaching it. That works offline from the first install, but it swaps the
  Google link for a binary file in the repo.
- **O21. How updates reach phones:** *Default: network-first shell with `skipWaiting` and
  `clients.claim`, with no UPDATE toast and no auto-reload* (as bekindrewind). A new build
  shows on the next app open, within about 10 minutes of the push (the Pages CDN). The
  alternative is an `UPDATE` toast that reloads on tap. That means more code for a family app
  that is reopened all the time.
- **O22. Install prompt:** *Default: none in the app.* The owner installs on each phone using
  section 6, step 6, and Android shows its own install hint. The alternative is an `INSTALL`
  button on the ALL page (Android `beforeinstallprompt`) plus a one-line iOS
  `SHARE → ADD TO HOME SCREEN` hint.
- **O23. Catalog offline:** *Default: not cached.* Adding a game needs the Worker anyway, so
  an offline catalog has no use. This replaces the earlier "may cache" note in 2.7.
- **O24. iPhone status bar:** *Default: `black-translucent`* (as bekindrewind): the starfield
  runs under the clock, and the top bar is padded by the safe-area inset. The alternative is
  `black`: a plain black bar and no top inset to handle.
- **O25. Portrait lock:** *Default: yes*, with `orientation: "portrait"` in the manifest. The
  board is designed for portrait. This applies on Android only; iOS ignores it, and landscape
  still works there with the side insets.
- *Resolved by the new catalog approach:* O1 (Japan-only titles: no, the catalog is
  NA/EU only) and O2 (catalog script: dropped, with no scraping).

**Later (explicitly not planned now):**
- The `time`, `progress` and `versus` score types.
- An online game database such as IGDB, for metadata and cover art.
- Renaming players, one-tap merges, hiding a game, and restoring from an export (game and
  score edits and deletes are in M5).
- Japan-only catalog titles, and SMS/SNES catalogs (when those consoles are switched on).
- An icon picker in the add-game modal.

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
   - The repo has an empty **`.nojekyll`** file at the root, so Pages serves the files as
     they are. Without it, Jekyll's build failed on a literal `{{` in `PLAN.md`. **Never
     delete it**, and don't rely on anything Jekyll does (no `_config.yml`, no Liquid, no
     front matter). Every page and data file is plain static content.
   - **Deploy order, every milestone that changes both:** deploy the Worker **first**
     (`cd worker; npx wrangler deploy`), check it answers, **then** push the page. A new page
     against an old Worker gets 404 on the new routes; an old page against a new Worker
     keeps working, because routes are only ever added. Worker commits land on `main` all
     the time, so `git pull --rebase` before pushing.
4. **Smoke test:** save a score with new initials on your phone and check that a
   `Score: ...` commit appears in the repo. Then check that the score shows up on a second
   phone. After M4, add a game through `ALL → + GAME` with the admin password.
4b. **After M3 is pushed:** run `cd worker; npx wrangler deploy` once more, so the live Worker
   knows the new `games.csv` columns before M4's `/game` ever rewrites that file. `/score`
   keeps working either way.
5. **After M4 is pushed:** run `cd worker; npx wrangler deploy` (the new `/game` and
   `/admin/check` routes), and make sure the `ADMIN_PASSWORD` secret is set (step 2).
5b. **M5:** run `cd worker; npx wrangler deploy` (the five edit/delete routes) **before**
   pushing the M5 `index.html` (step 3's order). No new secrets. Smoke test: log in with
   `ALL → ADMIN`, edit one of your own runs and change it back (two `Edit:` commits appear),
   and tap `EXPORT JSON`.
5c. **Optional: rate-limit the admin routes.** The token is HMAC-signed and the password is
   only accepted on `/admin/check`, so this is belt-and-braces against password guessing.
   Cloudflare's WAF rate-limiting rules are set per **zone** (Security → WAF → Rate limiting
   rules), so they apply only if the Worker is served from a custom domain on a zone you own,
   not from `*.workers.dev`. If you move it to a custom domain: a rule for
   `URI Path starts with "/admin/"`, 10 requests per minute per IP, action *Block* for
   10 minutes. Then tell the builder the new `WORKER_URL`. On `workers.dev`, skip this step.
5d. **M6:** no Worker deploy and no new secrets. Just `git pull --rebase` and push.
   - Wait about 10 minutes (the Pages CDN), then open the site in Chrome on the PC.
     DevTools → Application → Manifest should show the coin icons with no errors, and
     Service workers should show `sw.js` activated for `/highsc0re/`.
   - On an iPhone, after step 6: the logo sits below the notch, the `+ ADD SCORE` button and
     the sheet's SAVE sit above the home bar, and the NEW HIGH SCORE! screen isn't cut off.
   - In flight mode, open the installed app: the boards show with `OFFLINE`, and SAVE says
     `NO CONNECTION - TAP TO RETRY`.
   - **From now on, any milestone that changes `sw.js` or an icon must bump `VERSION` in
     `sw.js`.** A change to `index.html` alone doesn't need it.
6. **Install on your phone:** on Android, Chrome → menu → Install app (or Add to Home
   screen). On iPhone, Safari → Share → Add to Home Screen. If you installed an earlier
   version this way, delete it from the home screen and add it again, so it picks up the new
   icon and full-screen mode.
7. **If the token expires,** saves fail with `github_error` (401). Create a new token (step 1)
   and run `npx wrangler secret put GITHUB_TOKEN` again.
8. **If a bad service worker ships** (for example the app is stuck on an old or broken page):
   1. Deleting `sw.js` does **not** help. A 404 on the update check leaves the old SW
      running.
   2. Replace `sw.js` with the **kill-switch** text from `README.md` (the builder writes it
      in M6). It has no fetch handler. On install it calls `skipWaiting`. On activate it
      deletes every cache, unregisters itself and reloads each open window with
      `client.navigate(client.url)`.
   3. Push. Each phone picks it up the next time the app is opened, after the ~10-minute
      CDN delay. It may need to be opened twice.
   4. Once the fix is ready, restore the real `sw.js` with a **new** `VERSION` and push.
   5. Last resort, per phone: clear the site's data in the browser settings. That also
      wipes `hs_cache`, `hs_device`, `hs_last_player` and the admin session, which is
      harmless: they rebuild or get asked for again.
