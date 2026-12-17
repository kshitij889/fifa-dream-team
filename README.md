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

## How to play: party mode (everyone bids from their own phone)

1. **The host** opens the site, enters their name and presses **Create party**. They get a 5-character **party code** like `PXWZ2`.
2. The host shares the code, or the **🔗 Invite** link, which fills the code in for you.
3. **Everyone else** opens the site, enters **their name and the party code**, and presses **Join party**.
4. Managers take turns to **nominate** a player. The site shows whose turn it is, and the host can always nominate for anyone.
5. Everyone bids from their own screen with the big **Bid** button. The first bid is 2, and each bid after that adds 0.5. **Jump bid** lets you bid a higher amount, still in steps of 0.5. If someone else bids first, you get a *"Too late!"* message and can bid again.
6. The **host** presses **🔨 Sold** to give the player to the highest bidder, or **Pass** if nobody bid. The host can also **↶ Undo**, change rules, release players and remove people.
7. The auction is complete when every manager has at least 18 players. Use **Teams → Export squads CSV** to share the results.

Good to know:
- **The host's browser runs the party.** Keep that tab open (and the device awake) until the auction ends. The auction is saved on the host's device, so if the host refreshes or loses Wi-Fi, the same party code reopens and everyone reconnects automatically.
- **Rejoining:** if your phone drops out, open the site again with the same name and code and you get your own seat back.
- Names must be unique within a party.
- Prefer one screen? On the start page, choose **"Or run it on one shared screen"** to use the original single-device mode.

### How party mode works

Devices connect directly to the host's browser using WebRTC through [PeerJS](https://peerjs.com/). The free public PeerJS server is used only to introduce the devices to each other. There's no backend to deploy, so the site still runs on GitHub Pages.

Very strict networks (some office/school Wi-Fi or mobile carriers) can block direct connections. If someone can't connect, ask them to switch networks (e.g. from mobile data to Wi-Fi). You can also run your own PeerJS server (`npx peer --port 9000`) and point the site at it with
`?peerHost=your.host&peerPort=443&peerPath=/`.

## Player pool: official EA ratings

`players.js` holds every **men's player rated 78+ in EA SPORTS FC 27** (about 870 players), downloaded from EA's official ratings site, https://www.ea.com/games/ea-sports-fc/ratings.

- **Automatic refresh:** EA updates ratings every few weeks. The *Update player ratings* GitHub Action checks twice a week (Mon & Thu) and commits a new `players.js` whenever anything changed. You can also run it by hand from the repo's **Actions** tab, or locally with `node scripts/update-players.mjs` (pass a number to change the minimum overall, e.g. `node scripts/update-players.mjs 75`).
- **Auction already under way?** After the list updates, the host refreshes the page and presses **Players → ↻ Apply latest ratings**. Ratings, clubs and positions are updated, new players are added, and every sale and bid is kept.
- **Your own list:** **Players → Import CSV** with columns `name,position,club,nation,overall` replaces the pool (and resets the auction). **＋ Add player** adds one player.

## Hosting

This is a static site with no build step and no server. (`vendor/peerjs.min.js` is PeerJS 1.5.5, MIT licence.)

- **Locally:** open `index.html` in a browser.
- **GitHub Pages:** go to the repo's *Settings → Pages*, choose *Deploy from a branch*, then pick `main` and `/ (root)`. The site will be at `https://<your-username>.github.io/fifa-dream-team/`.

---
Fan-made project. Not affiliated with EA SPORTS or FIFA.
