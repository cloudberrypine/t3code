# Local fork: development and installation

This is Anton's fork of T3 Code. These notes apply to the fork only; upstream docs and AGENTS.md
still apply. Check actual Git state rather than trusting the snapshots below.

## Repository and branches

How the fork is kept (the one `polyzonia` branch, task threads and worktrees, upstream merges,
builds and installs) is in [POLYCODE.md](../POLYCODE.md).

- Main checkout: `/Users/antonholmberg/Projects/t3code`, on `polyzonia`. On another machine,
  locate the equivalent checkout first. Use that working directory (or `git -C`), never an
  unrelated project.
- Upstream: `https://github.com/pingdotgg/t3code.git`, remote `origin`.
- Our fork: `https://github.com/cloudberrypine/t3code.git`, remote `cloudberrypine`.
- On 5 October 2026 we merged `v0.0.46-nightly.20261005.2667` (Orchestration V2).
- On 22 November 2026 we merged `v0.1.12-nightly.20261122.5071` (about 8,200 upstream commits).
  Which local commits were kept, superseded or dropped is recorded in that merge commit's message
  (`28e95f8238`). Superseded by upstream then: diff search, diff scroll memory and context
  expansion, terminal Cmd+1–9 and session traversal, diff tree collisions, mobile Cite (upstream's
  own select and cite) and mobile desktop code themes (upstream's native highlighter), relay paging
  for `mcp:` threads, auth filesystem scopes, indexed thread reads and planner statistics, and the
  RpcClient ping patch (Effect 4.1.5 no longer holds the reader on a slow consumer).
- On 30 November 2026 the remaining `local/*` branches were merged or archived as
  `archive/<name>` tags, and the routine in POLYCODE.md replaced them.

## How we develop

- Investigate the cause of an issue, including whether it exists upstream or comes from our
  customizations.
- Make focused changes and preserve existing behavior. Prefer upstream implementations when they
  provide equivalent features.
- Keep custom functionality in separate modules and hooks where practical, so nightly merges stay
  easy. If a local feature creates a hard merge tradeoff, explain the concrete choice and let Anton
  decide.
- Before merging a nightly, inspect dirty files and preserve outstanding work with authorized
  commits and recoverable Git backups. Merge the verified nightly tag while retaining local
  history, resolve conflicts, remove superseded local implementations, then verify the affected
  features.
- We adopted upstream V2's worktree retention: settled threads keep their worktrees. Do not restore
  our old automatic deletion and restoration.

Our custom features: Polyzonia mesh JSON previews (vertices, joints, skinning, IK handles,
animation playback and scrubbing); AngelScript syntax and semantic highlighting with
source/API/C++ navigation; caret-based reference highlighting; automatic file refresh after disk
changes; Alt/Option-click opening a file in a kept tab (a plain click follows upstream's preview tab); comment
buttons overlaying line numbers without shifting code; diff search, navigation, scroll memory,
filtered statistics, and a selected diff mode that survives updates and reopening; Markdown front
matter; usage adjustments; desktop completion and question notifications; generated-image
rendering; and Cmd+1–9 / session traversal while a terminal has focus, without sending those
chords to the shell. The diff reset we fixed originated upstream in #15005. The Polyzonia `/play`
proxy is described below.

Desktop does not turn a horizontal two-finger scroll or tilt-wheel scroll into back/forward (it
fired by accident): `AppSidebarLayout.tsx` does not mount upstream's `HistorySwipeNavigation`.
Keyboard shortcuts, the history buttons, mouse buttons and macOS's three-finger page swipe (both
arrive as the window's `swipe` event) still navigate.

Chat shows a mesh inline when an agent embeds its JSON as an image on its own line,
`![Caption](/abs/path/Name.json)`: any `.json` the environment can read (4 MB cap), decoded by
content with `parsePolyzoniaMesh` like the file preview, which **Open** shows at full size.
Polyzonia's `new-species` skill relies on this form. Web marks such a paragraph in
`ChatMarkdownMesh.tsx` (the viewer is block content, so the paragraph becomes a `div`) and leaves
a `.json` image inside a sentence on the image path. Mobile treats every image as a block
(`ThreadMarkdownMesh.tsx`), and a drag that starts on the viewer's canvas poses or pans the mesh
instead of scrolling the chat (a gesture-handler pan that claims the touch on contact); the chat
scrolls from anywhere outside the canvas. Inline on web, the wheel scrolls the chat and the viewer's zoom
buttons zoom.

Large diffs show one file at a time: more than 20 files, more than 2,000 changed lines, or a diff
the server sends file by file because its patch is over 120 KB. The file tree stays open and picks
the file. Smaller diffs keep upstream's long view. Clicking a file in upstream's long view of a
lazily loaded diff lands on the wrong file, because files load in above it. The whole difference
lives in `apps/web/src/components/diffs/singleFileDiff.ts` plus a few lines in `DiffPanel.tsx`.
The phone's review screen is a separate native view and still scrolls through every file.

Threads can be shown under another thread in the sidebar (`sidebarParentThreadId`, set by
`thread.sidebar-parent.set`, `t3_thread_organize` nest/unnest, or `sidebarParentThreadId` on
`t3_thread_launch`). It is deliberately separate from subagent lineage, which hides threads and
carries delegation, wake, and notification behavior. Its one behavior: a parent's settle and snooze
(and their way back) reach its children through the `thread-group.follow` outbox effect
(`SidebarGroupFollow.ts`), one command per child under that child's own lock, never nested inside
the parent's. A child that follows takes the parent's settle or snooze stamp, which is how the way
back tells it from a child parked on its own (`packages/contracts/src/threadNesting.ts`). Clients
preview the followers in `threadLifecycle.ts`. The grouping rule is
`packages/client-runtime/src/state/threadNesting.ts`, shared by the web sidebar
(`Sidebar.nesting.tsx`) and the mobile list (`threadListV2.ts`). On web, children render inside
their parent's row element rather than as sortable items, so the pinned and active orders stay
top-level lists. The drag preview in `Sidebar.drag.ts` measures card height from the shortest card
for that reason.

Upstream added its own Labs "Thread groups" (#51000, off by default): flat named groups that span
projects and machines, with group-wide actions on a heading but no settle or snooze follow-through.
They are a different model, so both ship. Our menu item to leave a nest is **Move to top level**,
so it never reads like upstream's **Remove from group**. With several computers, upstream's group
headings do not appear inside our computer sections. If upstream's groups mature to cover how
nesting is used, dropping nesting would remove one of the fork's largest merge surfaces.

## Usage limits

Upstream reads Antigravity's limits with `agy usage`. The fork changes three things around it:
every surface hides Antigravity's shared Claude/GPT bucket and Claude's non-weekly windows
(`selectUsageLimitWindows` in `packages/shared/src/usageLimits.ts`), because Claude and GPT run
through their own providers here; Google sign-ins launch with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`
so they land in the instance profile, not the system keychain (`antigravityAuthSupport.ts`); and
readings carry a Google-account fingerprint. When several sources report one account, the
freshest reading wins and older readings only add window kinds it lacks: sources name the same
window differently, such as a hub's `secondary` and Codex's `weekly`.

## Mobile code navigation, line comments and citations

Mobile reuses desktop's logic rather than its own copies: code is coloured by upstream's native
highlighter (`@pierre/highlights`, pierre-light and pierre-dark; AngelScript uses its C++ lexer
plus our semantic colours, as on web, whose highlighter cannot load our TextMate grammar either),
and go-to-definition is `resolveDefinitions` in
`packages/client-runtime/src/definitionNavigation.ts`, which desktop's hook also calls. Where the
logic is upstream web-only code, a shared copy carries a parity test against it
(`fileReviewComment.ts`, `assistantCitationSelector.ts`).

- In the file viewer (`apps/mobile/src/features/code-navigation/`), long-pressing a symbol opens its
  definition as a pushed screen, or a picker for overloads, which desktop leaves unresolved.
  Long-pressing a line number opens the review-comment sheet, and the result is the same file-comment
  record desktop's Files panel sends. With word wrap on, symbols take the long press; the rest of the
  line stays selectable.
- Citing selected assistant text in chat is upstream's now (on its Enriched Markdown), so our
  `features/citations/` and the `modules/t3-markdown-text` Cite item are gone.
- The native code canvas (`modules/t3-review-diff`) reports long-press gutter or column hits and draws
  the symbol tint. It needs a rebuilt app.

## Polyzonia play proxy

`apps/server/src/play/` proxies `/play/*` to Polyzonia's play server on `127.0.0.1:8790`, so the
phone plays any worktree's web build over the same T3 Connect, Tailscale or LAN connection
(Polyzonia's `docs/remote_play.md` has the whole picture). In `server.ts` it is the route
layer and `createPlayHttpServer()`, Node's HTTP server with a 30-minute `requestTimeout` (Node's
default of 5 minutes cuts slow flag uploads from a phone).

- Access is a T3 session (read scope; operate for writes) or the `t3_play` cookie (`Path=/play`,
  HttpOnly, SameSite=Strict, 90 days, renewed on use). A browser gets the cookie from a one-time
  link `https://<host>/play/<worktree>/#ticket=<ticket>` that an agent posts in a thread.
- Links come from `POST /play/__auth/ticket`, with an operate session or the hex of
  `userdata/secrets/play-proxy.bin` as `{"key": "<hex>"}` in the JSON body, or in
  `authorization: T3Play <hex>` (Polyzonia's `scripts/play_web.sh` reads the file). Never in
  another header: the HTTP tracer writes request headers to `userdata/logs/server.trace.ndjson`
  except the redacted names. The play routes add `x-t3-play-key` (the header scripts used before,
  still accepted) to those names. Replacing the secret file and restarting revokes every link and
  cookie.
- Every response is `Cache-Control: private`: Cloudflare caches public responses on the T3 Connect
  hostname. The proxy's own replies (errors included) are `private, no-store`. The client is
  node:http, so precompressed bodies pass through untouched.
- `POST /play/__auth/logout` (same origin only) clears the cookie.
- Optional `userdata/play-proxy.json`: `{"enabled": false}` turns it off; `"upstream"` (loopback
  http only) and `"publicOrigin"` (for minted links) override the defaults.
- A minted link's address (`publicOrigin` in the ticket reply, with `publicOriginSource`):
  play-proxy.json's (`config`), else the https address a signed-in play page was last opened at,
  kept in `userdata/play-proxy-origin.json` across restarts (`learned`; never from a request
  without access), else T3 Connect's address derived from the managed tunnel's name in the
  `cloud-endpoint-runtime-config` secret (`t3-connect`: the relay names the tunnel
  `t3coderelay-managedendpoint-<stage>-<hash>` and the host `<stage>-<hash>.t3coderelay.com`; only
  the name is read, never the connector token).
- Tests: `vp test run src/play/PlayProxy.test.ts` in `apps/server`.

Clients open play links themselves (`packages/client-runtime/src/polyzoniaPlay.ts` is the rule: a
page under `/play/` on one of the thread's environment's addresses; anything else keeps its usual
target):

- Mobile (`apps/mobile/src/features/play/`) shows a full-screen play screen; so does
  `<scheme>://play?url=<encoded play link>` for paired environments only. A link's own ticket is
  redeemed by the page; without one, or once it is spent, the screen mints one with the app's
  session when the page reports it is signed out. A 16 pt strip on the left edge takes the closing
  swipe: WebKit fails native gestures over a page that prevents its touches' default, as the game
  does. The local module `apps/mobile/modules/t3-play-orientation` (iOS) widens the app's
  orientation mask while the screen is open; it answers `supportedInterfaceOrientationsFor`, so it
  must keep returning Info.plist's orientations otherwise. Native changes need a rebuilt app.
- Desktop opens the page in the integrated browser at the address it is connected to, with a
  ticket minted from its own session, so the posted ticket stays unspent; T3 Connect links are
  recognized through the ticket reply's `publicOrigin`.

**Play web build** plays a thread's own worktree without a posted link: ▶ in the mobile thread
header (`useThreadPlayWebBuild`, passed to `ThreadGitControls` as `playWebBuild`), and a row
under the project scripts in the desktop thread details panel (`PlayWebBuildControl`; the
project's own "Play" script is the desktop build). It shows when the environment's play server
(`/play/__health`'s `repo`) serves the thread's project root, and is disabled while that is not
known yet. `createPlayServerAtoms` asks on every connect and reconnect, and every 15 seconds
while the play server does not answer, so an open thread follows the connection. The iOS header
re-applies its native items only when its `optionsVersion` changes (the item factory is
stabilized), so the thread header includes `playWebBuildOptionsVersion`. It opens
`/play/__open?path=<worktree, or the project root>`: the play server owns worktree naming and
redirects to `/play/<name>/`, whose launcher explains or starts a missing, stale or failed
build. On web and desktop, ⌥⇧⌘D (Ctrl+Alt+Shift+D elsewhere) plays it from anywhere in the
thread, the terminal included: the `play.webBuild` keybinding command, rebindable in Settings →
Keybindings and backfilled into existing `keybindings.json` files at startup. The clients never
poll build state. To keep the thread title on an iPhone, the
compact thread header drops upstream's terminal button (`useThreadGitRightHeaderItems`); split
view and Android keep theirs.

## Command watches

`watch_command` (MCP) has the server run a thread's long-lived watch command, such as Polyzonia's
`scripts/orchestrator_watch.sh`, so agents need no harness monitor with a time limit. The code is
`apps/server/src/commandWatch/`; the tools are `apps/server/src/mcp/toolkits/commandWatches/`.

- Watches live in `userdata/command-watches.json`, not in the thread projection, so upstream's
  orchestrator and migration ids stay untouched (a fork migration id would collide with upstream's
  next one). `migrate-dev-db` copies only the database, so a dev server never runs them.
- The command runs in `$SHELL -lc` in its own process group; stopping it, or its exit, kills the
  group (output left open by a background process drains for a second after the exit). Each
  stdout line wakes the thread as `[watch <label>] <line>`, lines within 1.5 s as one message, sent
  like `t3_thread_send` mode `auto` (steers an active run, else starts a turn). Output without line
  breaks is cut into 4096-character lines. More than 60 lines in a minute stops it; an exit reports
  the code and last stderr lines and is not restarted.
- A settled thread's watches pause (the command stops) and resume, with one line, when the thread is
  active again (unsettled or pinned). A watch never wakes, and so never un-settles, a settled thread:
  an exit or flood while it is settled ends the watch, and the thread hears it when active again.
  Archive and delete remove them. On server start each watch restarts and its thread hears once.
- Callers must be full-access/default. The desktop and web thread details panel lists a thread's
  watches (`ThreadCommandWatchesPanel`) with a stop button, through the `commandWatches.subscribe`
  and `commandWatches.stop` RPCs. Mobile shows nothing yet.

## Settle after run

A thread cannot settle itself with `t3_thread_organize` `settle`: its last step runs inside its
own active run, which settle refuses. `t3_thread_organize({action: "settle_after_run"})` (on the
calling thread, or with `threadId` on any thread it may manage) records a request instead, and
the server settles the thread with an ordinary `thread.settle` (watches pause, never archived)
once the run that was active at the request has completed. The code is
`apps/server/src/settleAfterRun/`.

- It waits while anything is pending: a queued run, a pending runtime request or question,
  pending background work (provider tasks, running command, tool or subagent items), a running
  child thread, an unsettled nested thread, or a command watch. It settles once that clears,
  checked on the thread's own events, a child's or nested thread's end, watch changes, and every
  minute.
- It avoids a thread the user is looking at: a visit from a client in the last two minutes
  (before or after the request) postpones it, and every settle waits five seconds for that visit
  to arrive. Clients send visits only as a thread's activity advances, so a user reading an idle
  thread for longer than that is not seen.
- The last check and the settle run under the service's lock, so a cancel cannot slip between
  them. The settle is upstream's `thread.auto-settle` with the thread row read in that check,
  which refuses under the thread lock if the thread changed since (a pin, snooze or message), and
  the next recheck decides again. A thread the user once unsettled (override `active`) takes a
  plain `thread.settle`.
- It is cancelled by a new message (user or agent) or turn after the request, by the run ending
  any way other than completed (interrupted, failed, cancelled), by the user pinning, snoozing or
  unsettling the thread, by archive or delete, and by `cancel_settle_after_run`.
- Requests live in `userdata/settle-after-run.json`, for the reason command watches do, and
  survive a restart: each is checked again when the server is active. A request that cannot be
  saved is refused. A cancel that cannot be saved reports the failure, stays cancelled in memory,
  and the file is saved again on the next recheck.
- The tool answers `{settleAfterRun: "pending", waitingFor}`, `"settled"` (already settled),
  `"cancelled"` or `"none"` (nothing to cancel).
- Upstream has its own, smaller version: an agent's plain `settle` of its own thread during a run
  answers "settles when turn ends" and waits in memory (up to 24 hours) for that run and its
  automatic follow-ups only, not for children, watches or visits, and not across a restart. Both
  end in an ordinary settle, so whichever fires first wins and ours then drops its request.
- The instructions agents get about it (and about `watch_command`) are in
  `packages/provider-core/src/server/localOrchestrationInstructions.ts`, a fourth section after
  upstream's, with a size test beside it.

## Tool output store

Command and dynamic tool output over 4,096 characters is stored once, as JSON keyed by its
SHA-256, in the `tool_outputs` table (`apps/server/src/persistence/ToolOutputStore.ts`). Turn
item rows and `turn-item.updated` events keep a short preview in `output` plus an `outputRef`, so
the event log and the projection share one copy and thread window, shell and snapshot reads stay
small. Reads that use the full text restore it: `getTurnItem` (the clients' on-demand detail),
`getThreadRecords` with turn items and `getTurnStartHistory` (handoff history), and
`getTimelinePage` (agents' `t3_thread_read`). The wire never carries `outputRef`, and clients get
the same items as before.

- The tables are created by `ensureToolOutputSchema` in the SQLite setup
  (`apps/server/src/persistence/Sqlite.ts`, after the migrations), not by a numbered migration (fork
  ids would collide with upstream's).
- Rows written before the store are moved by a background backfill once the server is active:
  short transactions with recorded progress (`tool_output_backfill`), so it resumes after a
  restart. A row is rewritten only when restoring it reproduces the original JSON byte for byte
  and its stored output reads back complete. Nothing is deleted. The file shrinks only after a
  VACUUM, which needs T3 stopped.
- Stored outputs of deleted threads stay in the table. `migrate-dev-db` keeps only the outputs its
  kept rows reference.

## Codex runs on the Standard tier

Anton's decision of 2026-11-30: no Codex run uses Ultrafast unless someone picks it. Upstream
makes the `service_tier` in `~/.codex/config.toml` (Anton's says `ultrafast`) the default of
every Codex model, and Codex applies it to any turn that names no tier. The fork instead defaults
every model's Service Tier to Standard (`applyConfiguredCodexServiceTier` in
`apps/server/src/provider/CodexProvider.ts`), and `turn/start` sends that default when the thread's
selection names no tier, or Standard before the model catalog has loaded
(`codexDefaultServiceTier` in `CodexAdapterV2.ts`). An explicit choice, Ultrafast included, still
goes as chosen. The clients save every option's value once any option is changed, so threads and
the composer's remembered settings from earlier builds can still hold `ultrafast`. Text generation
(`codex exec`) and turns Codex starts by itself on a thread no T3 turn has set yet still follow
the config.

## Settled-thread purge

`apps/server/src/persistence/ThreadPurge.ts` deletes settled threads from `statev2.sqlite` and
gives the space back with a VACUUM. It never runs by itself: the server runs it once at start,
before anything else uses the database, only when `userdata/thread-purge-request.json` exists.
CLI processes never run it.

- **Kept:** threads that are not settled (an `"active"` override counts as not settled), pinned,
  with an active or queued run or unfinished effects, bound to a scheduled task or a command watch,
  listed in `userdata/thread-purge-keep.json` (`{"keepThreadIds": [...]}`, for the Lead threads;
  edit it at a Lead handover), or whose existing worktree has uncommitted changes (untracked files
  included) or commits not on origin/main. A worktree git cannot answer for counts as holding work.
  Then, until nothing changes: every ancestor of a kept thread (subagent lineage, sidebar nesting,
  subagent rows, the source a fork reads) and the source of every unfinished transfer into one.
- **Removed:** every row of a purged thread in every table with a `thread_id` column (found from
  the schema), its V2 and imported V1 events (the V1 importer would otherwise bring it back), V1
  command receipts, the provider sessions only it owned or bound, and stored tool outputs nothing
  references. A transfer stays while either of its threads does. A kept parent's subagent rows can
  point at purged children; opening such a child says it is gone.
- **Safety:** each chunk of deletes takes the write lock first and re-checks its threads, so one
  another process woke since planning stays.
- **Modes:** the request's `"mode"` is `"dry-run"` (default) or `"purge"`. Both write the plan to
  `userdata/thread-purge-plan.json` and log its counts first; only purge deletes. Purge needs
  `"backup"` (where the database was copied) and 2 GB free, and `"approvedPlan"` (a reviewed plan
  file) limits it to the threads that plan lists, with anything they need kept.
- **Every request is consumed:** done removes it; one that is older than an hour, malformed, or
  missing its keep file, backup, plan or disk space becomes `.rejected`; a failure becomes
  `.failed`. The outcome is in `userdata/thread-purge-last.json`, and the server always starts.
- **VACUUM:** after a purge, when the disk has three times the kept data plus 1 GB free (an APFS
  clone backup keeps the old blocks); otherwise it is skipped with a log line.
- **Planning without a restart:** `node apps/server/scripts/thread-purge-plan.ts [--db <file>]
  [--keep <keep.json>] [--out <plan.json>]` opens the database read-only and writes the same plan.
- **Requesting:** `scripts/local-install.mjs` takes `--thread-purge dry-run|purge`, with
  `--db-backup <dir | host:dir>` for purge and optional `--thread-purge-plan <plan.json>`, during an
  install or with `--restart-only` (wait for idle, quit, back up, request, relaunch, no install).
  Either refuses a build without the purge. With T3 stopped it backs up the database under a read
  snapshot taken with an empty WAL (an APFS clone locally, or scp to `host:dir`), checks the copy's
  SHA-256, and publishes the request by rename. Any failure after the quit relaunches the previous
  app and leaves no request. A local backup must leave 15 GB free, so a tight Mac backs up to
  another one.

## Verification

- Focused behavioral tests, scoped lint, and typechecks for affected packages. No repository-wide
  checks unless requested.
- Terminal and WASM tests run from `apps/web`: `vp test run --project unit <test files>`.
- Consider desktop, web, mobile, and remote connections where relevant. Ask before browser or
  computer-use verification unless already authorized.
- Never start a test server against live `~/.t3/userdata`, modify its database, or copy an active
  SQLite file without a consistent snapshot. Never kill processes by matching names or paths. Never
  set `VITE_HTTP_URL` or `VITE_WS_URL` for dev.

## Building

Dependencies are installed with `vp install`; pnpm is not on PATH in agent shells. Commit first
(when authorized) so the embedded commit identifies the source, then:

```sh
T3CODE_BUILD_CACHE=1 vp run dist:desktop:artifact --platform mac --target dir --arch arm64 \
  --build-version <upstream nightly version>+local.YYYYMMDD.label.N> --output-dir release/<unique-build-folder>
```

This leaves `release/<folder>/mac-arm64/PolyCode.app`. `--target zip` still produces a ZIP,
which takes about 30 seconds longer.

`T3CODE_BUILD_CACHE=1` turns on our opt-in `vp run` cache for the web and server bundles (see
`scripts/lib/build-task-cache.ts`; upstream leaves them uncached). Unchanged bundles are restored
from `node_modules/.vite/task-cache` of that checkout. Connect's four public values for builds and dev servers default
to the committed `.env.example`, so worktrees need no `.env` for T3 Connect. Nonempty process
environment, `.env.local`, and `.env` values override those defaults, in that order (legacy aliases
also work). Both cached builds explicitly fingerprint the root env files and public config loader,
as well as environment overrides, so changing configuration invalidates the cache. Empty or removed
overrides restore defaults per field; set all four values for a separate deployment. The build
version and embedded commit are written after the cached steps, so every build gets its own. vp keeps one entry per task, so going
back to older sources rebuilds; `vp cache clean` clears it. Measured on 5 October 2026: about 34
seconds after a web change, 14 after a server-only change and 12 with no change, against 63 for
the old uncached ZIP build.

Since 0.1.x upstream also writes the build version into the web and server bundles, so a build
with a new version misses the cache; it still helps when rebuilding the same version.

Use a unique `+local` version: `DesktopUpdates.ts` turns automatic updates off only when the
version contains `+local`, so custom features stay. Such a version never matches upstream's
nightly pattern, so the app keeps the plain "PolyCode" name and the `t3code-v2` profile. On 22
November 2026 M5 got `0.1.12-nightly.20261122.5071+local.20261122.polycode.1`; M1 kept
`0.0.46+local.20261103.polycode.4`.

## Windows x64 build and install (Win1)

Use a short clone path, `C:\pz\t3code`, on branch `polyzonia`. The per-user Vite+ must match the
repo's `vite-plus` (1.9.0 as of December 2026); upgrade an existing one with `vp upgrade <version>`.
Over `ssh -n` the official `https://vite.plus/ps1` installer stops at its replace prompt unless
`$env:VP_SELF_SETUP_REPLACE_EXISTING = '1'` is set next to `VP_VERSION`. Vite+ picks Node from
`engines.node` (26.14.0) and the repo's pnpm (12.26.0) on its own. Install stable Rust through
rustup with host and target `x86_64-pc-windows-msvc`, Python 3, and Visual Studio C++
with a Windows SDK and `Microsoft.VisualStudio.Component.VC.Runtimes.x86.x64.Spectre`.
Do not reboot automatically if an installer requests one.

```powershell
git clone --branch polyzonia git@github.com:cloudberrypine/t3code.git C:\pz\t3code
Set-Location C:\pz\t3code
git config core.longpaths true
vp install --frozen-lockfile
vp run dist:desktop:win:x64 --build-version 0.0.46+local.20261029.polycode.win1 --output-dir release/win1
```

Before building, securely copy M5's root `.env` into the clone, without committing it.
The build is unsigned by default. The optional `--wsl-runtime` Linux CLI archive used
by release CI is omitted for this native Windows build. WSL backend provisioning is
therefore not included. The app keeps `com.t3tools.t3code` and the `t3code-v2` profile.

For a per-user silent NSIS install without launching the app, run the generated installer
with `/S /currentuser` and wait for its exit code. Silent mode skips the app launch
unless `--force-run` is supplied. Verify the installed
executable and Start menu shortcut before reporting success. Do not run this while an
existing PolyCode instance is active.

Win1's installer is `release/win1/T3-Code-0.0.46-x64.exe` (the filename drops local build
metadata). It installs `%LOCALAPPDATA%\Programs\t3code\PolyCode.exe` and the **PolyCode**
Start menu shortcut. The installed `resources/app.asar` package retains the full local version.

From M5, always use `ssh -n anton@win1`. PowerShell 5.1 rejects `&&` (chain with `;`), drops empty native arguments,
and native stderr can appear as `NativeCommandError` even on success, so check exit codes.
On Win1, children started directly from SSH can die when SSH disconnects. Run long steps
through a temporary scheduled task as the logged-in user, with `cmd.exe` redirecting stdout
and stderr to a log (quote the whole `/c` argument once more, `/c ""C:\x.cmd" > "C:\x.log" 2>&1"`,
or cmd strips the quotes and the task silently does nothing), then poll the log and task result over SSH. On a laptop, set
`New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries`
for these tasks, otherwise unplugging it terminates the build. Remove the tasks afterward.
Keep Win1's clone build-only. Commit documentation and push from M5.

## Installing while T3 Code is running

Installing quits T3 Code, which would kill every agent run inside it, including the one doing the
install. `scripts/local-install.mjs` therefore waits for an idle app and runs outside T3:

```sh
node scripts/local-install.mjs --launchd --app "release/<folder>/mac-arm64/PolyCode.app" \
  --version <build version> [--commit <sha>] [--max-wait-minutes 180]
```

Pass `--zip <file>` instead of `--app` for a ZIP build.

- `--launchd` resubmits the command with `launchctl submit` under a
  `com.t3code.local-install.*` label, using absolute paths, so it survives T3 quitting. The
  submitting thread then ends its turn so its own run can finish. launchd reruns submitted jobs
  every 10 seconds even after a clean exit, so the job removes its own label when it finishes. Do
  not submit the script under another label.
- **Gate:** it polls `orchestration_v2_projection_runs` in `~/.t3/userdata/statev2.sqlite`
  (read-only) every 15 seconds and proceeds only after two consecutive polls with no run in
  `queued`, `preparing`, `starting`, `running`, or `waiting`. After `--max-wait-minutes` it gives up
  without changing anything.
- Before waiting, it copies the app (or unpacks the ZIP) onto the Applications volume, checks app.asar's version, the
  embedded `t3codeCommitHash` (against `--commit` when given), and markers for our custom
  features, then signs with the stable identity and verifies.
- Once idle, it backs up the installed app to
  `~/Library/Application Support/T3 Code Backups/<timestamp>-before-<version>/` and verifies the
  archive hash, quits T3 via bundle ID `com.t3tools.t3code` and confirms it stopped, swaps the app,
  verifies signature and hash, and relaunches. If anything fails after the quit, it restores and
  relaunches the previous app. Backups are kept.
- Each step is logged to `~/Library/Logs/t3-local-install/<timestamp>.log`, and macOS
  notifications announce waiting, installing, and success or failure.
- `launchctl remove <label>` stops a waiting job. Before T3 is quit it removes its stage and
  exits; once the swap has started it finishes the swap or the restore first.
- `--dry-run` runs the gate once and every verification, including a backup copy inside the
  staging folder, without quitting or replacing anything.
- `--db-backup <dir | host:dir>` on a normal install also backs up `statev2.sqlite` after T3 is
  quit and before the swap, the way the thread purge does (empty-WAL snapshot, APFS clone or scp,
  SHA-256 check, 15 GB free rule, target checked before waiting). A failed backup relaunches the
  previous app without swapping. Use it for any install whose upstream merge adds migrations: an
  older app cannot open a migrated database, so a rollback needs the copy.

Signing uses the Apple Development identity Anton Karl Love Holmberg (H6SHQW7R8K), team
M6Z4YG5SD6, certificate SHA-1 `9996FD65608B18E540C4FE341030A5E801214B56`. Keeping it stable avoids
recurring Keychain access prompts. Older backups use names such as `20261005-before-diff-focus`.

Only install when the active conversation authorizes it; past installs are not blanket permission.

## A newer head while an installer waits

If `polyzonia` moves on while an installer still waits for idle T3, the thread with the newer build finds
the waiting job with `launchctl list | grep com.t3code.local-install.`, checks that its latest log
line under `~/Library/Logs/t3-local-install/` is still a `Gate:` line, removes it with
`launchctl remove <label>`, then builds and, with Anton's yes, submits a new installer for the
newer head.

## Settings and appearance

V2 keeps Electron data in `~/Library/Application Support/t3code-v2` and server state in
`~/.t3/userdata/statev2.sqlite`. App replacement must not touch either. Anton uses the custom
ChatGPT Graphite theme; the first V2 install lost the selection because it created a fresh profile,
and we restored the theme library and selection from the old `t3code` profile. Preserve it. Before
a future database migration, make a consistent read-only SQLite backup.

## Delivery

When publishing is requested, push to `cloudberrypine/polyzonia`. Do not create a PR unless
explicitly asked. Finish with what changed, what was verified, limitations, the branch, and whether
the local installation was replaced.
