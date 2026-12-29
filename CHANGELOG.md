# GitKite changelog

## [1.0.0](https://github.com/virtuosyo/gitkite/tree/v1.0.0) · 2026-12-29

### Git Log and file icons

- **Commit graph** — Rows are now 28 px tall, up from 26 px. Solid dots mark regular commits, hollow circles mark merges, and an outer ring marks HEAD.
- **Dates and authors** — Both columns now sit to the left of the graph. Today's commits show elapsed time, the previous six days include the time of day, and older commits show `YYYY/MM/DD HH:mm`. Hover over a date to see seconds and the time zone.
- **Continuous scrolling** — Scroll to the bottom to load older commits automatically. If loading fails, retry without losing your place.
- **File icons** — Commit details, comparisons, file history and the Commit sidebar use your VS Code file icon theme. GitKite matches names and extensions such as `package.json`, `.d.ts` and `.ts`, with built-in icons as a fallback.

**Upgrading from 0.6.5** — Update GitKite in place. GitKite no longer requests author avatars. You can remove `branchdesk.remoteAvatars` from your settings if you set it previously.

### 中文更新日志

- **提交图** — 行高从 26 px 增至 28 px。实心点表示普通提交，空心圈表示合并提交，外圈标出 HEAD。
- **日期与作者** — 两列移到提交图左侧。今天的提交显示「刚刚」「3 小时前」等，前六天显示「昨天 19:25」「3 天前 10:00」等，更早的提交显示完整年月日和时分。悬停可查看秒数和时区。
- **连续滚动** — 滚动到底部时自动加载更早的提交，加载失败可在原位置重试。
- **文件图标** — 提交详情、版本比较、文件历史和提交侧栏跟随 VS Code 文件图标主题，按文件名和后缀区分 `package.json`、`.d.ts`、`.ts` 等文件，主题不可用时使用内置图标。

**从 0.6.5 升级** — 直接更新即可。GitKite 已停止请求作者头像，之前手动配置过 `branchdesk.remoteAvatars` 的用户可以删除该设置。

## [0.6.5](https://github.com/virtuosyo/gitkite/tree/v0.6.5)

- Keep your selection, scroll position and loaded history when saving files or switching back to VS Code.
- Read relative author dates in the log. Hover or use the keyboard for the exact local timestamp and time zone. Absolute dates remain available in settings.
- See GitHub and GitLab author avatars on the graph, with local initials when an image is unavailable. Disable remote lookups with `branchdesk.remoteAvatars`.
- Right-click any commit to open it on GitHub or GitLab in your default browser.
- Open the Commit sidebar once to see the selected repository’s changed-file count on the GitKite Activity Bar icon.

## [0.6.3](https://github.com/virtuosyo/gitkite/tree/v0.6.3)

- The Commit sidebar and Git Log now follow your VS Code color theme by default and update when you switch themes. Palenight remains available as an option for dark themes.
- Commit dates in the Git Log now include the four-digit year, making it easier to distinguish commits from different years.

## [0.6.2](https://github.com/virtuosyo/gitkite/tree/v0.6.2)

- Removed the extra background and padding that VS Code added to commit hashes. Refined scrollbars, search fields, and file status colors.
- Displayed branches, remote branches, and tags separately in the log. Hover over a label to see the full list on narrow screens.
- Adjusted the default panel sizes and fixed the file list divider. Double-click a divider to restore its default size.
- Added Marketplace installation links and illustrated guides in English and Simplified Chinese.
- Linked the extension manifest to the source repository and issue tracker.
- Licensed GitKite under MIT and included the license in the VSIX.

## [0.6.1](https://github.com/virtuosyo/gitkite/tree/v0.6.1)

First release on the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=GitKite.gitkite).

- Browse the commit graph, compare branches and revisions, and trace a file or selected lines through history.
- Split changes into changelists and commit or roll back individual lines.
- Switch tasks with shelves, stashes, Smart Checkout, and worktrees.
- Preview a push, edit local history with interactive rebase, and resolve conflicts in the VS Code merge editor.
- Use English or Simplified Chinese based on the VS Code display language.
