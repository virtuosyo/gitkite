# GitKite roadmap

## 1.0.0 · Git Log and file icons

- [x] Move dates and authors to the left of the graph. Show elapsed time today, include the time for the previous six days and show a full date and time for older commits.
- [x] Load older commits on scroll and offer a retry when loading fails.
- [x] Restore graph nodes in place of avatars, remove avatar requests and increase row height to 28 px.
- [x] Match changed files to the VS Code file icon theme and provide built-in fallback icons.

## 0.6.5 · Git Log and Commit sidebar

- [x] Show the selected repository’s changed-file count on the Activity Bar after the Commit sidebar first opens. Count a partially staged file once, skip ignored files and clear the badge when the working tree is clean.

### Keep your place in the Git Log and read dates at a glance

- [x] Preserve the selected commit, scroll position and loaded pages when saving a file or returning to VS Code. With 600 commits loaded and the 550th selected, save a file ten times and switch away and back. The same commit should remain in view while the Commit sidebar and comparisons against the working tree pick up the edits.
- [x] Show relative author dates by default in commit rows. Examples in Chinese include “昨天”, “前天”, “5 个月前” and “1 年前”. Use the VS Code display language and local calendar days so that a commit made just before midnight reads “昨天” the next morning. Refresh the labels when the panel stays open overnight.
- [x] Show the full local author date, time and time zone on hover or keyboard focus, including the four-digit year introduced in 0.6.3. Keep the exact date in commit details and offer an absolute-date list setting. Verify Chinese and English across midnight and New Year with a commit whose author and committer dates differ.

### Recognize authors and open commits on GitHub or GitLab

- [x] Show a small account avatar at the commit node alongside the existing author column. Keep graph lines, merge markers and the current HEAD distinguishable at normal and narrow panel widths.
- [x] Resolve avatars from the repository’s hosting provider, starting with GitHub and GitLab. Match the commit author to a provider account. For unlinked commits, unsupported hosts and offline use, show a stable local fallback. Never associate accounts by display name alone.
- [x] Load avatars for visible rows asynchronously, cache repeated authors and provide an option to disable remote avatars. Verify that two authors with the same display name get their own avatars, scrolling past repeated commits reuses the cached image, and the log remains usable offline.
- [x] Add “Open Remote Commit in Browser” (在浏览器中打开远程提交) to the context menu of a Git Log commit. Open the hosting provider’s page for the right-clicked commit’s full hash in the system default browser. Support GitHub and GitLab remotes configured over HTTPS or SSH. If several remotes could apply, let the user choose by name and repository path.
- [x] Verify by right-clicking an older commit while a different row is selected and by opening a commit in a GitLab subgroup. For a commit that only exists locally, explain that it may need to be pushed. If the repository has no supported remote, explain why the action is unavailable.

## Planned · Update and rebase with local changes

- [ ] Offer to shelve tracked changes before updating a branch and restore them when the update or rebase finishes. Show the Git commands used and distinguish conflicts during rebase from conflicts while restoring the shelf.
- [ ] Exercise success, abort, both conflict stages and editor restart with a partially staged file. Users can locate the backup, preserve staged and unstaged work, and resume without applying a shelf twice.

## Planned · Shelve a changelist within a file

- [ ] Support shelving individual text hunks from the active changelist. With a feature and a fix in the same file, shelve the feature, commit the fix, then restore the feature. Unrelated staged edits should survive all three steps.

## Candidate for a later release

Explore whether a fix reached a release branch, including cherry-picked commits with a different hash. Surface possible patch matches for review and validate the workflow with developers maintaining several release branches.
