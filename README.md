# The game's website

A public page for the game, plus a private dashboard at `/admin` that keeps a live copy of everything:

- **Every save, live.** Each server sends every data store save to the site within about 2 seconds (shop data, Xol, wins, time played, donations, gifted passes, settings, everything).
- **Full backups.** Every 12 hours one server also reads every data store and leaderboard from start to finish, to catch anything else.
- **Every log.** The same logs that go to Discord also go here, searchable by player and channel. Discord stays on as a second copy.
- **Restore.** If the game gets taken down, re-upload the place to a new experience and the site writes all the data back into it.
- **Copies.** Download everything as one file at any time (Settings), and keep place files or other files in Files.

## What it costs

Railway's **Hobby plan is $5 a month** and includes $5 of usage. This site normally fits inside that. Don't use the Free plan: it puts the site to sleep and only allows a tiny volume.

## Updates

The code lives in the private GitHub repo JJKPOT/so-upset-rn-website, and the Railway service deploys every push to `main` by itself. `/health` shows which commit is live.

## Put it online (Railway)

1. Sign in at railway.com and choose the Hobby plan.
2. Deploy this folder. Pick one way:
   - **Railway CLI:** open a terminal in this folder and run `railway init` and then `railway up`.
   - **GitHub:** put this folder in a private GitHub repo, then in Railway: New Project → Deploy from GitHub repo.
3. Open the service in Railway and go to **Variables**. Add `ADMIN_PASSWORD` set to a long password only you know. This is the dashboard password.
4. Add a **Volume** to the service (right-click the service, or the command menu, then Add Volume) and set its mount path to `/data`. This is where all the data is kept. Without it, a redeploy wipes everything.
5. Go to **Settings → Networking → Generate Domain**. That's the site's address, for example `https://your-site.up.railway.app`.
6. Open that address with `/admin` on the end and sign in with your password.

## Connect the game

1. In the dashboard, go to **Settings** and press **Copy** next to the game key.
2. In Roblox Studio, open **ServerStorage → WebsiteConfig** and fill it in:
   ```lua
   return {
   	Url = "https://your-site.up.railway.app",
   	Key = "the key you copied",
   }
   ```
3. Publish. Within a few seconds of a server starting, the dot at the bottom left of the dashboard turns green, and the first full backup starts on its own.

The key stays secret because WebsiteConfig is in ServerStorage, which players can't see. If it ever leaks, press **Make a new key** and put the new one in WebsiteConfig.

## If the game gets deleted

1. In Studio, open your place file (or the last version you have) and publish it to a **new experience**. Keep `WebsiteSync`, `WebsiteData` and `WebsiteConfig` in it. Copies of all three are in the `roblox` folder here if you ever need them again.
2. Turn on **Allow HTTP Requests** and **Enable Studio Access to API Services** in the new experience's settings.
3. Join it once. It shows up in the dashboard as a new game. Its data isn't mixed into your backup.
4. Go to **Restore**, pick the new game and press **Start restore**. A running server writes everything back. Keep one server open until the progress bar says Done.
5. Make the new gamepasses and dev products again and put the new IDs in the game. Data keyed by old pass IDs (like gifted passes) needs the IDs changed to match.

## Loading everything from Studio

To send a full copy without waiting for a live server: in Studio, set the attribute `ImportFromStudio = true` on ServerScriptService.WebsiteSync, press Play, and wait for `[WebsiteSync] backup: ... DONE` in the output. Then stop and remove the attribute.

## Only your devices

The site only opens on your devices. The first device that signs in with your password becomes yours. Every other device sees a plain "Not found", even with the password. The game's connection doesn't need a device.

- **Another device of yours:** on a device that already works, go to Settings → Your devices → Add a device. Open the link it gives you on the other device within 15 minutes, then sign in.
- **Lost your device or cleared your browser:** double-click `reset-devices.cmd`. The site forgets every device, and the next sign-in becomes yours again.
- **Public page:** off by default. Turn on "Let players see the public page" in Settings if you want players to see the leaderboards. The dashboard stays yours either way.

## Good to know

- Saves from Studio playtests are real saves, so they're copied too. Logs from Studio are skipped, unless you set the attribute `LogInStudio = true` on WebsiteSync.
- If the site goes down, servers hold saves and logs and send them when it's back.
- Server browser data (MemoryStore) isn't backed up. It rebuilds itself.
- Variables you can set in Railway: `ADMIN_PASSWORD` (required), `GAME_KEY` (optional, to pick the key yourself), `DATA_DIR` (optional, defaults to `/data`), `DEVICE_RESET` (change it to forget every device).
- `update-site.cmd` uploads this folder to Railway again after changes.

## Run it on your own computer

Node 22, then in this folder: `npm install`, then `ADMIN_PASSWORD=something node server.js`, and open http://localhost:3000.
