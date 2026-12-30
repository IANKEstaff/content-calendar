# Content calendar

A Trello-style board and month calendar for planning posts. It is a plain website: no server, no build step.

- **This repository** holds the app. It has no posts in it, so it can be public (free GitHub Pages needs that).
- **A second, private repository** (`content-calendar-data`) holds your posts in `board.json`. Each save is a commit, so you can go back to any earlier version.

## Put it online

1. Create a public repository called `content-calendar` and upload every file in this folder.
2. In the repository, go to Settings, then Pages. Under "Deploy from a branch" choose `main` and `/ (root)`, then Save.
3. After a minute or so your board is at `https://YOUR-USERNAME.github.io/content-calendar/`.
4. Open it, choose Settings, and follow the three GitHub steps there.

On another phone or computer, open the same address and connect again with a token.

## Good to know

- The token is kept in the browser you connect from. Limit it to `content-calendar-data` only. If a device is lost, delete the token on GitHub.
- When the token expires, the board says it is not saving. Make a new token and connect again.
- Two devices can edit at once. Changes to different posts are combined; if both change the same field of one post, the last save wins.
