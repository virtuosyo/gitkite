<p align="center">
  <img src="media/gitkite.png" width="80" height="80" alt="">
</p>

<h1 align="center">GitKite</h1>

<p align="center">
  Explore Git history, compare branches, and commit individual lines in VS Code.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=GitKite.gitkite"><strong>Install for VS Code</strong></a> ·
  <a href="https://github.com/virtuosyo/gitkite/blob/main/docs/README.zh-CN.md">简体中文</a> ·
  <a href="https://github.com/virtuosyo/gitkite/blob/main/CHANGELOG.md">Changelog</a> ·
  <a href="https://github.com/virtuosyo/gitkite/issues">Report an issue</a>
</p>

![GitKite showing three selected files in the Commit sidebar, a branching commit graph, and the files in the selected commit.](docs/images/gitkite.png)

Keep a bug fix separate from a refactor, even when they touch the same file. Review the history in **Git Log**, pick the lines for the fix in **Commit**, then check the diff before committing. Full diffs and three-way merges open in VS Code’s native editors.

[Commit by line](#prepare-a-commit) · [Trace a change](#trace-a-file-or-a-line) · [Compare branches](#compare-without-switching-branches) · [Undo a commit](#undo-revert-or-rewrite-commits) · [Shortcuts](#keyboard-shortcuts)

## Get started

1. Install [GitKite from the Marketplace](https://marketplace.visualstudio.com/items?itemName=GitKite.gitkite) or search for `@id:gitkite.gitkite` in the Extensions view.
2. Open a trusted Git repository in desktop VS Code 1.96 or later.
3. Open the Command Palette with **Ctrl+Shift+P** (**Cmd+Shift+P** on macOS). Type **GitKite** and pick a command.

| Command | What you can do |
| --- | --- |
| **Open Git Log** | Browse the commit graph, search history, and compare revisions. |
| **Open Commit Panel** | Organize changes by task, select individual lines, and preview a commit. |
| **Switch Repository** | Inspect the status of each repository in your workspace and choose one to work in. |

Git 2.38 or later is recommended and is required for the history editing tools. Enable the built-in Git extension for three-way merges.

**GitKite: Open User Guide** follows your VS Code display language, as do the panels and commands. Chinese locales use Simplified Chinese. Other locales use English. To switch, run **Configure Display Language** and restart VS Code when prompted. Branch names, commit messages, and custom changelist names stay as written.

## Prepare a commit

Open **Commit** once in each VS Code window to activate the GitKite Activity Bar badge. It counts changed files in the selected repository across all changelists, including untracked files. A file with both staged and unstaged changes counts once. The badge keeps updating with the sidebar closed and disappears when the working tree is clean.

1. Save your files and open **Commit**. Check a whole file, or expand a modified UTF-8 text file to pick hunks and individual lines. Each replacement pairs the old line with its new version.
2. Select **Preview** to check the exact diff. Enter a commit message, or select **Amend** to revise the last commit.
3. In the message box, press **Ctrl+Enter** to commit or **Ctrl+Shift+Enter** to commit and push. On macOS, use **Cmd** in place of **Ctrl**.

**Whole-file commits include all saved edits**, even changes made after staging. A partial commit preserves other independent staged changes. If GitKite cannot separate overlapping edits, review the staging area first. Select new, deleted, renamed, and binary files as whole files.

With a filename focused, press **Space** to select it, **Enter** to preview the diff, **Ctrl+Enter** or **Cmd+Enter** to open the file, or **Shift+F10** to open its menu.

### Keep unrelated changes separate

Suppose you fix a bug and clean up a nearby function in the same file. In **Commit**, select **+** next to the changelist name and create a list for the cleanup. Expand the file and use the folder arrow beside the cleanup hunk to move it. Switch back to the original list to preview and commit the fix.

- Each changelist has its own draft. Lists belong to a workspace, repository, and branch. New changes go to the active list.
- To move whole files, right-click a file and choose **Move to Changelist…**, or select several files and use the folder arrow. A hunk is the smallest unit you can move between lists.
- **Select all changes** applies to the active list. Deleting a list moves its changes back to the default list and leaves files on disk untouched. **Stash All** covers the whole repository.

GitKite tracks paths and hunk fingerprints. Edited or identical hunks can be difficult to match. If the sidebar shows a warning, review the selection in **Preview** before committing.

### Check changes before committing

Open **Commit Options** above the message box to set the author, add a Signed-off-by line, or enable commit title checks. By default, GitKite checks added lines for trailing whitespace, TODO or FIXME comments, and VS Code diagnostics. Select an issue to inspect the diff.

Formatting and organizing imports affect only the whole file you choose. Review, save, and reselect it afterward. **Git Hooks** lists detected hooks. The checks leave hooks alone. An actual commit runs the hooks configured by the repository.

## Search the history

In **Git Log**, press **Ctrl+L** or **Cmd+L** to focus search. Combine filters with spaces, use each filter once, and quote values containing spaces.

| Search | Finds |
| --- | --- |
| `@me file:src` | Commits under `src` by the author matching this repository’s Git email. |
| `author:Lee message:"fix: search"` | Commits matching both an author and a message. |
| `change:"getUser(" file:src/search` | Commits that added or removed the call under `src/search`. |

**Match Case** and **Use Regular Expression** apply to text. File paths are literal and relative to the repository root. Searching code can take longer on large histories. A new search cancels the previous one in that list.

### Trace a file or a line

- **Show File History** opens a timeline and diff from an editor, tab, or Explorer item. GitKite follows renames Git can detect. Use the arrow keys to browse revisions, switch between inline and side-by-side diffs, or double-click to open the native editor for large, binary, or differently encoded files.
- **Related Files** shows other files in the same commit. **Go to Log** opens the graph at that commit and keeps the history tab. File history search covers loaded entries. Load older entries to search further back.
- **Show Line or Selection History** finds changes to the selected lines. Save first. GitKite accounts for local line shifts above the selection. If the selection itself contains uncommitted edits, use file history instead. Toggle **Selection Only** to see the whole file.
- **Find Commits That Added or Removed Selected Code** searches across branches for up to 250 characters of single-line text. Select a branch to narrow the results.

Inline blame shows the author, date, and message for the current line. Hover over it or run **Show Commit for Current Line** to view the diff, trace the previous revision, copy the hash, or jump to the log. Use **Toggle File Blame** for the entire file. GitKite hides its inline annotation when VS Code’s built-in Git inline blame is enabled.

## Browse branches and compare revisions

Scroll to the bottom of the log to load older commits automatically. Saving a file or returning to VS Code keeps your place in the log, including your selection and loaded pages. Comparisons with the working tree still update.

- **Dates and authors** appear to the left of the graph. Today's commits show elapsed time, the previous six days include the clock time (e.g. Yesterday 19:25), and older commits show `YYYY/MM/DD HH:mm`. Hover over the date or focus the row with the keyboard for the full local timestamp and time zone. Set `branchdesk.logDateFormat` to `absolute` to always show the date and time.
- **Graph nodes** show a solid dot for a regular commit and a hollow circle for a merge. An outer ring marks HEAD.
- **Open Remote Commit in Browser** opens the commit you right-click in your default browser. GitKite recognizes HTTPS and SSH remotes for GitHub and GitLab, including GitLab subgroups. Choose a remote if several match. If no remote-tracking branch contains the commit, GitKite warns you before opening the link.

Drag a divider to resize the branch list, file list, or commit details. Double-click it to restore its default size. Hover over a branch or tag label in the graph to see all names on that commit, including any hidden behind a count.

Click a branch to filter the log. The bold branch is checked out, and the highlighted row is the current filter. **Ctrl+click** or **Cmd+click** opens a separate tab. To switch branches, right-click and select **Check Out**.

Hover over a branch to see its upstream and latest commit, or select the star to mark it as a favorite. The star beside **All Branches** toggles **Favorites Only**. In **Branch View Options**, group by directory, include underscore prefixes, or use a flat list. GitKite remembers favorites, sorting, grouping, and collapsed folders per repository in your workspace.

Search includes collapsed folders. Navigate with the arrow keys, open the menu with **Shift+F10**, or copy a branch name with **Ctrl+C** or **Cmd+C**. **Reveal Current Branch** locates the branch and keeps your filter.

Hover over a commit node to highlight its parents and children. Click the short hash to copy the full hash. Select a file on the right to preview its diff, then double-click or press **Enter** to keep it open. Use **Shift** for a range and **Ctrl** or **Cmd** for separate commits. To apply ordinary commits from another branch, select them and choose **Cherry-Pick**.

### Compare without switching branches

Select **Compare** and pick two branches, tags, or commits. You can also right-click a revision, choose **Pin as Base**, and compare another revision against it from a different tab.

- The two lists show commits unique to each side. Search or filter each list independently by author, date, or path.
- Switch between **File Diff** and **Selected Commit**. **Merge Base** compares files from the common ancestor to the target and keeps both commit lists intact.
- Each endpoint stays at its selected hash. Reselect an endpoint to pick up new commits, or use the arrows to swap sides.

For one file, choose **Compare File with Another Branch or Tag…**. The selected revision appears on the left, with your working copy on the right. If the path changed, trace the rename in file history.

## Switch tasks

| Goal | Action |
| --- | --- |
| Set aside selected files | Select whole files and choose **Shelve**. GitKite saves their staged state and leaves other files in place. |
| Set aside all changes | Choose **Stash All**. You can include untracked files. Ignored files stay in place. |
| Review a saved entry | Expand it in **Shelf** or **Stash**. Click a file to preview the diff, or double-click to keep it open. |
| Restore changes | **Unshelve** and **Apply** keep the entry. **Unshelve and Remove** and **Pop** remove it after success. Resolve overlapping local edits first. |

Both options require an initial commit. Shelves live in local Git refs, separate from IntelliJ IDEA’s Shelf. You can rename shelves and recover deleted ones from **Recently Deleted**. Stashes are shared with the Git CLI. Dropped stashes bypass **Recently Deleted**.

**Smart Checkout** backs up tracked edits, switches branches, then tries to restore staged and working tree changes. Untracked and ignored files stay in place. A path collision blocks checkout. If interrupted or conflicted, check the current branch and files, then look under **Shelf** for the entry named after both branches.

To return to the last local branch, click the current branch name and choose **Switch to Previous Branch**. Recent branches reflect checkouts in this worktree, including terminal checkouts. Deleted branches are skipped.

## Roll back local changes

**For individual lines**, use the rollback arrow beside a line or the action for selected lines within a hunk. Partial rollback restores the selected working tree content to HEAD and preserves the index, including any staged version of those lines.

**For whole files**, right-click and select **Roll Back Entire File…**. For a file split across lists, **Roll Back List Changes…** covers its hunks in the active list. To roll back several whole files, select them and click the rollback arrow beside **Changes**. Review the paths in the confirmation dialog.

| File state | Result |
| --- | --- |
| Unstaged edit or deletion | Restores the staged version. |
| Staged edit, deletion, or rename only | Restores the index and working tree to HEAD, including the old path after a rename. |
| Staged and unstaged changes | Preserves staged changes by default. You can include them. Files with only staged edits in the same batch still return to HEAD. |
| Staged new file or copy with later edits or deletion | Restores the staged addition or copy. |

GitKite creates a local backup in **Shelf** before rollback. The current branch stays at the same commit. To recover, review the backup and select **Unshelve** or **Unshelve and Remove**. Recovery checks the base commit, affected index entries, and subsequent edits. For partial rollbacks, the file must still match the post-rollback content.

GitKite leaves untracked files and unchanged staged additions or copies in place. Rollback stops before the initial commit, on unresolved conflicts, or when affected files are unsaved, unsupported, or cannot be backed up exactly. Exclude those files from batch operations.

## Undo, revert, or rewrite commits

| Goal | Action and effect |
| --- | --- |
| Continue editing the last local commit | Choose **Undo Commit**. The branch moves to its parent while staged and working tree changes stay intact. The original message returns to the editor. The previous draft remains in message history. |
| Reverse an older or published commit | Clear local edits to tracked files, then choose **Revert Commit…**. This creates a new inverse commit locally. For merges, select the mainline parent. |
| Reverse one file | Right-click the file in a commit and choose **Revert File Changes in Working Tree…**. Review the edits before committing. The index stays intact. Merge changes use the first parent. |

Undo requires a regular, unpublished tip commit on a local branch. It stops at an initial commit, a merge, or an unfinished Git operation. **Fetch first if publication status is uncertain.** GitKite checks local remote-tracking refs.

### Edit the current branch history

Check the branch name in the toolbar before confirming. The log filter can point to a different branch. Save and commit, shelve, or stash your edits before rebasing.

- **Interactive Rebase from Here…** includes the selected commit and lists commits oldest first. Drag rows or use **Alt+Up/Down** to reorder. Choose **Pick**, **Reword**, **Edit**, **Squash**, **Fixup**, or **Drop**.
- **Squash Selected Commits…** combines adjacent commits. Enter the combined message. Later commits replay in their original order.
- To rebase onto another local or remote branch, right-click the target and check the base and commits to replay. Rebase and squash require linear history.
- **Reset Current Branch to Here…** offers four modes. **Soft** keeps the index and working tree. **Mixed** rebuilds the index. **Keep** preserves compatible edits. **Hard** replaces tracked content with the target version. GitKite blocks hard reset with tracked changes and blocks mixed or keep reset with staged changes.

After an **Edit** stop, stage your edits in Source Control, choose **Amend Paused Commit…**, and continue. **Skip** discards the current step and its conflict resolutions. Finish external rebases in the terminal if a message still needs editing.

Open **Git Log → … → History Backups…** to inspect the previous tip before deciding whether to reset. These backups store local commit pointers only. Ordinary branch pushes exclude backup and shelf refs. A mirror push may include them.

## Sync changes

**Fetch Multiple Repositories** fetches the selected repositories one at a time and leaves local branches unchanged. Click the repository name to inspect each branch, change count, conflicts, and ahead or behind status. GitKite keeps log tabs and filters separately for each repository.

**Update Current Branch…** fetches the upstream of the current branch. Start with a clean tracked working tree. GitKite fast-forwards when possible. If histories diverge, choose merge, rebase, or cancel. Only merge is offered for published local commits or unsupported rebase histories. Canceling keeps fetched refs. A successful update opens a comparison of the old and new tips.

**Push Current Branch** shows outgoing commits in pages of 100 based on local remote-tracking refs. Fetch first if those refs are stale. Select a commit or **Net Changes** to inspect files. A new branch without a tracking ref shows its full history. Check the remote and branch in the final confirmation. Press **Esc** to cancel. If a push fails or is canceled after a commit, the commit stays local. Retry the push directly.

### Resolve conflicts

Open the merge action beside a conflicted file in **Commit**, or choose **Resolve Conflicts…** from the log. Review both sides in the three-way editor, save the result, and complete the merge. Handle deletions, submodules, and special files in Source Control.

Stage resolved files and choose **Continue** in Git Log. Aborting a merge, cherry-pick, rebase, or revert can discard conflict resolutions. If applying a shelf or stash produces conflicts, the entry is retained and there is no Git operation to continue.

## Manage worktrees

Choose **Manage Worktrees** or right-click a branch, tag, or commit to create one. Use a new branch, an available local branch, or detached HEAD. Choose a parent directory and a folder name. Select **Open** to work in another VS Code window.

**Removing a worktree deletes its directory.** GitKite checks for modified, untracked, and ignored files and protects the main and current worktrees. **Prune Worktrees** previews stale records before removal.

## Keyboard shortcuts

Press **Ctrl+Alt+G** (**Control+Option+G** on macOS), release the keys, then press the second key. Customize these bindings under **Git Log → … → GitKite Keyboard Shortcuts…**.

| Key | Action |
| --- | --- |
| **L** | Open Git Log |
| **C** | Open Commit Panel |
| **B** | Branch Actions |
| **D** | Compare with Branch |
| **H** | Show File History |
| **S** | Show Line or Selection History |
| **F** | Compare File with Another Branch or Tag |
| **R** | Switch Repository |
| **W** | Manage Worktrees |
| **Left Arrow** | Switch to Previous Branch |
| **P** | Preview a push |

## Appearance

The Commit sidebar and Git Log follow your VS Code color theme by default and update when you switch themes. To use the blue-gray Palenight palette in dark mode, search for `branchdesk.darkPanelTheme` in Settings and select **Palenight**. Light and high contrast themes always use VS Code colors.

Changed files use your VS Code file icon theme. GitKite matches file names such as `package.json` first, then extensions such as `.d.ts` and `.ts`. If the theme is unavailable, GitKite uses built-in icons. The letter on the right shows the Git status.

Choose **Branch View Options → Branch Icon…** in Git Log to change the local branch icon in both panels. A green dot marks the current branch and a gold star marks favorites.

## Local development

[![Build and test status](https://github.com/virtuosyo/gitkite/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/virtuosyo/gitkite/actions/workflows/ci.yml)

Use Node.js 22 or 24, npm, and Git 2.38 or later. Run these commands from the repository root.

```sh
npm ci
npm test
npm run check
npm run build
```

The tests use temporary Git repositories. Press **F5** in VS Code to start the Extension Development Host and open a test repository.

To build a local installer, run `npm install -g @vscode/vsce@3.9.1` once, then `npm run package`. This checks types, builds both panels and the extension host, and writes `../gitkite.vsix`. Choose **Extensions → … → Install from VSIX…** to install it.

For bug reports, include the GitKite, VS Code, and Git versions, plus the smallest example that reproduces the problem. [Open an issue](https://github.com/virtuosyo/gitkite/issues/new/choose) with sample data and remove private paths, remotes, and credentials.

## License

GitKite is available under the [MIT License](https://github.com/virtuosyo/gitkite/blob/main/LICENSE). Copyright © 2026 virtuosyo.

Bundled dependencies retain their [own licenses and copyright notices](https://github.com/virtuosyo/gitkite/blob/main/THIRD_PARTY_NOTICES.txt).
