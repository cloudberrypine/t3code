# Source Control Integrations

T3 Code connects to your Git hosting provider so you can create pull requests, review code, and manage repositories without leaving the app.

## Supported Providers

T3 Code works with the platforms your team already uses:

- **GitHub** – Pull requests, repository creation, and clone integration
- **GitLab** – Merge requests, repository publishing, and hosted clones
- **Bitbucket** – Pull request workflows (via API token authentication)
- **Azure DevOps** – Pull request support for Microsoft-hosted repositories

## What You Can Do

### Start Projects from Anywhere

**Clone repositories directly**

- Open the Command Palette (`Cmd/Ctrl + K`) → **Add Project**
- Choose **GitHub repository**, **GitLab repository**, **Bitbucket repository**, **Azure DevOps repository**, or paste any **Git URL**
- Enter the repository path (`owner/repo`, `group/project`, `workspace/repository`, or `project/repository`) or a full Git URL, pick a destination, and start coding

**Publish local projects to the cloud**

- Have a local Git repository without a remote?
- Use the **Publish Repository** action to create a new hosted repository (GitHub, GitLab, Bitbucket, or Azure DevOps), add it as your origin remote, and push, in one flow
- If the local repository has no commits yet, publishing creates the remote and wires it up but does not push. Make a commit, then push normally.

### Manage Code Reviews Without Context Switching

**Create pull requests while you work**

- Push a branch and create a pull request from the Git actions controls in the toolbar
- T3 Code can suggest titles and descriptions based on your commits
- With **Repository conventions** selected, generated source control text follows the project's
  `AGENTS.md` along with recent commit subjects. Claude writers also follow `CLAUDE.md`
- Supports GitHub Pull Requests, GitLab Merge Requests, Bitbucket Pull Requests, and Azure DevOps Pull Requests

**Stay on top of open reviews**

- See if your current branch already has an open PR/MR
- When an agent finishes a turn on your thread's branch, T3 Code checks for a newly opened
  PR/MR if background activity is enabled for that repository. Known reviews keep their normal
  refresh schedule.
- Open several reviews from the **Pull requests** page as tabs in the right panel
- Your authored reviews stay at the top and use the selected sort within their group. By default,
  see passing and approved reviews first, passing reviews awaiting approval next, and conflicting
  reviews last. Smaller changes come first within each readiness group, and finished reviews follow
  open work when all states are visible.
- Filter the list by author or labels, rank authors by merges in the loaded results, see label and
  change-size context on each row, and sort the results currently shown by readiness, update time,
  creation time, or change size. Your filters, search, scope, and sort are restored when you return.
- Merge now, or on GitHub, GitLab, and Azure DevOps, leave an auto-merge instruction with a chosen
  strategy while checks are outstanding; see the completed state in the same control after the
  pull request merges
- On GitHub, approve fork workflows that are waiting to run and open a revert pull request for a
  merged change
- Timeline line counts stay hidden on merge commits, where GitHub's totals include upstream changes
  brought in from the base branch
- While working in a thread, open linked reviews in the same compact right-panel tabs without
  leaving the conversation
- Show a file tree next to a review's **Code** tab, or a thread's **Diff** panel, to browse the
  changed files as folders and jump straight to any of them. The toolbar toggle remembers your
  choice. Use **Search files** to filter the changed-file tree by name or path, including files
  whose diffs have not been loaded. Press **Cmd/Ctrl+F** with that file browser focused to focus
  its search field; **Escape** clears the filter. Drag the tree’s left edge to resize it in
  thread diffs and pull-request reviews. Its width is remembered separately from the Files panel.
  Clicking an already-selected file scrolls back to that file’s header in the diff.
  As you scroll, the tree highlights the file whose header is at the top of the diff view.
- With the diff viewer focused, **Cmd/Ctrl+F** opens text search. Search loaded diff hunks,
  including their context lines, with match-case, whole-word, and regular-expression options.
  **Enter** moves to the next match, **Shift+Enter** to the previous match, and **Escape** closes
  search. Matches in collapsed files open those files automatically. Load an omitted file's
  diff before searching its contents.
- Large working-tree and branch diffs keep every known changed file visible while limiting the
  initial patch payload to 120 MB per source and considering up to 25,600 files. Individual files
  can load up to 100 MB on demand. Files whose patches were omitted appear as collapsed **Not loaded** rows;
  expand one, or select its **Load** entry in the file tree, to fetch that file on demand. The bulk
  expand control affects only loaded files.
- Diffs follow the selected thread’s project or worktree, including projects outside the folder
  where the server was started.
- Web and desktop diffs use added/removed line backgrounds without extra highlighting on changed
  words or characters. Syntax colors and search-match highlights remain available.
  File-header added/removed counts update with the diff, including while a file is collapsed.
- In web and desktop diffs, each collapsed context section shows its remaining unchanged-line
  count. Use the up and down controls to reveal 20 lines at a time above or below a change.
  Between two changes, expand from either end of the same gap. Clicking the count reveals the
  next 20 lines from the earlier change, or above the first change at the start of a file.
  Context counts load when a file is viewed, including for turn and pull-request diffs.
  If a file changes before its context loads, the existing diff stays visible. Refresh the diff
  to load context from the updated file.
- Enable **Settings → General → Proactive panels** to open a newly linked review automatically and
  switch to the completed turn's diff when agent work finishes
- Open the review directly in your browser with one click
- If T3 Code cannot load a GitHub pull request, including when GitHub rate limits requests, use
  **Open on GitHub** in the error view
- Command-click (Control-click on Windows and Linux) a pull request number in the sidebar to open it in your browser instead of in T3 Code
- Check out a teammate's branch to review code locally

**Fix what you wrote, in place**

- Comment while closing an open pull request or reopening a closed one when the host offers that
  action
- Rewrite a pull request's title and description from the review itself, in Markdown, with a
  preview before you save
- Rewrite your own comments the same way, wherever they are shown
- Works on GitHub, GitLab, and Bitbucket. Azure DevOps takes a new title and description; its
  comments stay read-only here, as they already were
- On GitHub, put a label on a pull request or take one off from the **Labels** row of the review.
  Changing labels needs triage access or better on the repository

### Know Your Setup at a Glance

The **Source Control settings** page shows you exactly what's connected:

- ✅ Which providers are authenticated and ready
- ⚠️ What's missing and how to fix it
- 👤 Which account is signed in (when available)

Run a quick **Rescan** after setting up a new machine or changing credentials.

## Getting Started

### For GitHub (Recommended for most users)

1. Install the GitHub CLI (version 2.81.0 or newer) on the machine running T3 Code:
   ```bash
   brew install gh
   ```
2. Sign in:
   ```bash
   gh auth login
   ```
3. Open **Settings → Source Control** in T3 Code and verify GitHub shows as authenticated

You can now clone, publish, and create pull requests.

### For GitLab

1. Install the GitLab CLI:
   ```bash
   brew install glab
   ```
2. Authenticate:
   ```bash
   glab auth login
   ```
3. Check **Settings → Source Control** to confirm the connection

### For Bitbucket

Bitbucket uses tokens instead of a CLI tool. Two options, both set as environment variables on the
machine running T3 Code.

Recommended, a Bitbucket access token:

```bash
export T3CODE_BITBUCKET_ACCESS_TOKEN="your-access-token"
```

Or an Atlassian account email plus API token, with read/write access to pull requests and
repositories, plus read access to your user account (`read:user:bitbucket`, used to verify the
connection):

```bash
export T3CODE_BITBUCKET_EMAIL="you@example.com"
export T3CODE_BITBUCKET_API_TOKEN="your-token"
```

If both are set, the access token wins. Restart T3 Code and verify the connection in **Source
Control settings**.

### For Azure DevOps

1. Install Azure CLI:
   ```bash
   brew install azure-cli
   ```
2. Add the DevOps extension:
   ```bash
   az extension add --name azure-devops
   ```
3. Sign in:
   ```bash
   az login
   ```

---

## Requirements & Troubleshooting

**Git is required** – T3 Code uses Git for all local operations. Ensure `git` is installed on your server.

**Server-side setup** – Authentication happens on the machine running T3 Code (the server), not your local browser. If you're using a hosted or team instance, your administrator may have already configured providers.

**Common issues:**

- **Provider shows "Not authenticated"** – Run the login command for that provider (e.g., `gh auth login`) in a terminal on the server, then rescan in Settings
- **GitHub says it could not verify sign-in status** – T3 Code needs GitHub CLI 2.81.0 or newer to check sign-in status. Update `gh` (e.g., `brew upgrade gh`), then rescan
- **Bitbucket not connecting** – Double-check your environment variables are set in the correct shell profile and the server was restarted
- **Can't push to a remote** – Verify your Git remote URL matches the provider you've authenticated with (SSH vs HTTPS remotes may need different credentials)

**Need more help?** Check your provider's CLI documentation:

- [GitHub CLI](https://cli.github.com/)
- [GitLab CLI](https://gitlab.com/gitlab-org/cli)
- [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/)

### Refreshing files

The **Files** browser and its file-name search include gitignored files, including generated files.
Git metadata and files inside nested checkouts are excluded. Very large directory trees retain
the file browser's listing limit.

The web and desktop **Files** panel refreshes after file changes and completed commands reported
by the current thread, and after its checkpoints. It does not continuously watch every file on
disk. To see edits from another agent, thread, or application, select the file again or use the
file browser's **Refresh files** button. Both actions reload the selected preview, including SVGs,
other images, videos, and PDFs. Pending local text edits finish saving before a refresh is applied.

Drag the left edge of the file list to resize it beside the preview. Its width is remembered.

With the file browser focused, **Cmd/Ctrl+F** focuses **Search files**. When the selected file's
source editor has focus, the same shortcut opens text search inside that file.

### AngelScript highlighting

AngelScript files use language-specific syntax highlighting in file previews and diffs.
T3 Code searches the current worktree for a file named **ScriptingAPI.as** and uses its declarations
to highlight API types, constants, globals and functions. The file can live anywhere in the worktree
and may be gitignored. Dependencies in `node_modules`, T3 runtime data and nested checkouts are not searched.
If more than one API file is found, basic syntax highlighting remains available without choosing
one arbitrarily.

Calls to methods annotated with `/** await */` or `/** await(State) */` have an amber line
background. The receiver must be identifiable from the available source; unrelated methods with
the same name are not highlighted. Added and removed lines retain their diff gutter markers.
Both sides of a diff use the current worktree's API.

The API is checked again when the pane opens, after relevant workspace updates, when the app
regains focus and every ten seconds while visible. Only changed API files are downloaded again.
When the API disappears, its symbol highlights are cleared and basic syntax highlighting remains.
Semantic highlighting is limited to source segments up to two million characters.

File-name headers in the diff view have a persistent background slightly brighter than the
collapsed-context markers, making file boundaries easier to find.
