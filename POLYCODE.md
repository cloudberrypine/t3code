# PolyCode: how this fork is kept

This checkout is Anton's fork of T3 Code. Its installed builds are called PolyCode. This page is
the routine for changing, updating, building and installing it. What the fork's own features do
is in [docs/local-fork.md](docs/local-fork.md).

## One branch

- `polyzonia` is the only long-lived branch. It lives on GitHub as `cloudberrypine/polyzonia`.
  Every build and every install comes from it.
- The main checkout, `~/Projects/t3code`, stays on `polyzonia`. Nobody edits there. It is only
  where finished branches are merged and builds are made.
- `main` only follows upstream's `origin/main`. Nothing of ours goes on it.
- There are no other branches of our own: no `local/*`, no `backup/*`, no clones or copies of the
  repository elsewhere. A branch that is gone but worth remembering is kept as a tag,
  `archive/<name>`.
- Never force push.

## Who does the work

All PolyCode work happens in the T3 project **T3 Code (PolyCode fork)**
(`mcp:bc7bb149-5ee4-4fc1-923a-778f4d74532f`), whose folder is this checkout. Every request gets
its own new thread there. There is no standing coordinator thread: each thread carries its change
from start to finish. Other projects' threads (Polyzonia, the rewrite) do not do t3code work. They
start a thread here instead.

## Making a change

1. Start a new thread in the project with a new T3 worktree from `polyzonia` on a new branch
   `pc/<topic>`. T3 puts the worktree under `~/.t3/worktrees/t3code/<name>` and runs the setup
   script. One change per thread.
2. Commit on the branch. Run focused tests and `vp run check:changed polyzonia`.
3. Review: a reviewer that did not write the change reads the diff. Fix real findings on the
   branch.
4. Land it, one thread at a time. In the main checkout, check that `git status` is clean and
   `polyzonia` matches `cloudberrypine/polyzonia`. If `polyzonia` moved, merge it into your branch
   and check again. Then `git merge --no-ff pc/<topic>`, run
   `vp run check:changed <previous polyzonia head>`, and push `polyzonia` to `cloudberrypine`. If
   the push is refused, someone landed first: fetch, merge, check, push again.
5. Remove the worktree (`git worktree remove`), delete the branch (`git branch -d`), and settle the
   thread.

## Upstream

- `origin` is upstream, `pingdotgg/t3code`. We merge its nightly tags
  (`v<version>-nightly.<date>.<n>`), not arbitrary `main` commits.
- Merge upstream about once a week, or sooner when a fix we need lands. Before a merge, check its
  size with `git merge-tree --write-tree --name-only polyzonia <tag>`.
- An upstream merge is a change like any other: a task thread on `pc/upstream-<date>` runs
  `git merge <tag>`, keeps upstream's version wherever it now covers one of our features, and
  ports ours where it does not. Its merge message lists each of our changes as kept, superseded or
  dropped, and `docs/local-fork.md` is updated to match.
- An upstream merge that adds database migrations is installed with `--db-backup`.

## Builds

Build only from the head of `polyzonia` in the main checkout, after it is pushed. The thread that
landed a user-visible change builds it:

```sh
vp i
T3CODE_BUILD_CACHE=1 vp run dist:desktop:artifact --platform mac --target dir --arch arm64 \
  --build-version <upstream version>+local.<YYYYMMDD>.<label>.<n> --output-dir release/<label>-<n>
```

For example `0.1.12-nightly.20261122.5071+local.20261130.clean.1`. The upstream part is the
nightly `polyzonia` is based on. `+local` keeps automatic updates off, so the fork's features stay.
Every build gets a new version.

The global `vp` must match the repo's `vite-plus` (`vp upgrade <version>`); an older one fails the
build with "No usable pnpm was found on PATH".

## Installs

Install only when Anton says yes in the current conversation. A yes for one build is not a yes for
the next. If an installer from another thread is still waiting, replace it with the newer build
(see the link below) rather than queue a second one. The installer waits until PolyCode is idle, then quits it, swaps the app and relaunches:

```sh
node scripts/local-install.mjs --launchd --app "release/<label>-<n>/mac-arm64/PolyCode.app" \
  --version <build version> --commit <sha>
```

More options and the log locations are in [docs/local-fork.md](docs/local-fork.md#installing-while-t3-code-is-running).

The phone app is built from the same `polyzonia` head as the desktop build, also only with Anton's
yes, by `scripts/local-install-ios.sh` run in the main checkout like the desktop build (its header
lists the flags). It signs with Cloudberry Pine AB's paid team and installs on Anton's iPhone over
Wi-Fi. A desktop install quits PolyCode, which kills a phone build started from a PolyCode thread,
so build the phone app first or after the desktop install has run.
