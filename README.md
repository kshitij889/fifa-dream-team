# ⚽ FIFA Dream Team Auction

A website for running a live auction draft of **EA SPORTS FC 27 men's players**. Every manager bids on players to build their dream team.

## Rules (defaults; you can change them under **Setup → Rules**)

| Rule | Default |
|---|---|
| Budget per manager | **100** units |
| Starting price of every player | **2** units |
| Bid increment | **0.5** units |
| Minimum squad size | **18** players |
| Maximum squad size | none |

**Budget guard:** a manager can never bid so much that they couldn't afford the starting price (2) for every slot they still need to reach 18 players. With an empty squad your max bid is `100 − 17 × 2 = 66`.

## How to run an auction

1. Open the site and go to **Setup**. Add every manager (2 or more).
2. On **Auction**, the manager whose turn it is nominates a player (or press 🎲 **Random**).
3. Managers bid by clicking their name. The first bid is 2, and each bid after that adds 0.5. Use **Jump bid** to bid a higher amount, which must still be in steps of 0.5.
4. Press **🔨 Sold** to give the player to the highest bidder, or **Pass** if nobody wants him.
5. Mistake? Press **↶ Undo** (or Ctrl/Cmd+Z). On the **Teams** page you can also release a player and refund the price.
6. The auction is complete when every manager has at least 18 players. Use **Teams → Export squads CSV** to share the results.

The auction is run from **one screen**, shared on a TV or a video call, by whoever is the auctioneer. Everything autosaves in that browser. Use **Setup → Download backup / Restore backup** to move an auction to another device.

## Player pool

`players.js` holds ~220 top men's players. **The overall ratings are estimates and some clubs may be out of date.** To use the official FC 27 ratings, go to **Players → Import CSV** and import a file with these columns:

```csv
name,position,club,nation,overall
Kylian Mbappé,ST,Real Madrid,France,91
```

You can also add a single player with **Players → ＋ Add player**.

## Hosting

This is a static site with no build step and no server.

- **Locally:** open `index.html` in a browser.
- **GitHub Pages:** go to the repo's *Settings → Pages*, choose *Deploy from a branch*, then pick `main` and `/ (root)`. The site will be at `https://<your-username>.github.io/fifa-dream-team/`.

---
Fan-made project. Not affiliated with EA SPORTS or FIFA.
