# Spear Duel

A 1v1 castle spear-throwing game. Pull back like a slingshot to throw spears, daggers, javelins, axes and bombs. Weapons collide and break in mid-air.

Modes: 10-level campaign, quick duel vs CPU, two players on one device, and **online duels** with a room code.
Everything runs in the browser; the server only serves the game and relays online matches.

## Features

- **Modes:** 10-level campaign with two boss fights, Quick Duel vs CPU, endless Survival waves, Two Players on one device, Online Duel (room code, invite link or Quick Match).
- **Nine weapons:** spear, dagger, javelin, axe, bomb, boomerang (returns to you), flame spear (burns), bow, throwing stars (three at once). Weapons collide and break in mid-air.
- **Shields and power-ups:** heal, shield and double-damage orbs appear between the towers; hit them with a throw to collect.
- **Hero abilities:** every skin has a special move (Volley, Double throw, Guard, Berserk, Focus, Phase, Heal) on a 15 second cooldown. Gold ring or the F key.
- **Progress:** coins, skins, weapon upgrades (Armory), daily bonus and challenges, achievements. Saved in the player's browser.
- **Polish:** tutorial, kill-cam replay of the final blow, vibration, separate music and effects volume, emotes in online matches.

## Run it

Requires Node.js 18 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000. To play on phones on the same Wi-Fi, open `http://<your-computer-ip>:3000` on each phone.

## Play online

1. One player taps **Online Duel**, then **Create room**, and sends the 4-character code (or the invite link) to a friend.
2. The friend opens the same site, taps **Online Duel**, types the code and taps **Join**. Opening the invite link joins automatically.
3. The match starts when both are in. It is first to 3 rounds; the server picks each round's level and wind.

A room holds two players. Rooms disappear when empty and nothing is stored on the server.

## Deploy

The server is a single Node process with in-memory rooms. WebSockets need a host that supports them (all below do). Use HTTPS in production so phones can install the game and use the clipboard and share buttons.

**Render** (free tier): push this folder to GitHub, then New > Blueprint and select the repo (`render.yaml` is included). Free instances sleep after idle time, so the first load can take about 30 seconds.

**Railway / Heroku-style hosts**: connect the repo. `Procfile` and `npm start` are enough; the host provides `PORT`.

**Fly.io**: `fly launch --copy-config --no-deploy`, then `fly deploy` (`fly.toml` and `Dockerfile` are included).

**Docker**:
```bash
docker build -t spear-duel .
docker run -p 3000:3000 spear-duel
```

**Your own server** (nginx in front, with WebSocket headers):
```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_read_timeout 120s;
}
```
Run it with `pm2 start server.js --name spear-duel` or a systemd service.

Environment: `PORT` (default 3000). Health check: `GET /healthz`.

## Editing the game

- Edit `src/index.html` (readable source: all game code, styles and the network client).
- Run `npm install` once, then `npm run build`. This minifies it into `public/index.html`, which is what the server sends to players.
- The built `public/` folder is already included, so you can deploy without running the build.
- The server compresses pages with Brotli or gzip and answers repeat visits with a 304, so the game downloads in about 21 KB instead of 68 KB.

## How it works

- `src/index.html` is the readable source and `public/` is the built game: `index.html` (game, UI, skins, weapons), a PWA manifest and service worker (installable on phones, plays offline against the CPU), and icons.
- `server.js` serves `public/` and handles `/ws`. Each player's game simulates the match locally; the server relays throws, hits and aim between the two players and:
  - assigns seats in join order and limits rooms to two players;
  - validates and rebuilds every message (ranges, speeds, size), drops anything else;
  - generates round settings itself, so neither player controls the level or wind;
  - rate limits each connection and pings clients to clean up dead connections.
- The player who throws a weapon decides whether it hits, so your own throws always register instantly on your screen, and your rival's screen is told about the hit. The other player's copy of your spear is moved forward by the measured network delay, so it appears where it really is. Bombs explode where the thrower's bomb exploded. This is built for friends, not for ranked play: a modified client could lie about its own hits. A server-side simulation would be the next step if you need that.
- Progress, coins and skins are saved in each player's browser (localStorage).

## Make it feel faster

Network delay mostly depends on how far the server is from the players. Create the host in the region closest to you (on Render choose a region such as Singapore or Frankfurt when creating the service; a region cannot be changed afterwards). Free hosts also sleep after idle time, which makes the first connection slow.

## Android app (APK)

The game is an installable web app (manifest, icons, service worker), so a real Android app can be generated from your live address without Android Studio:

1. Deploy the game over HTTPS and open it once in Chrome to check it loads.
2. Go to https://www.pwabuilder.com, paste your game's address and click Start.
3. Choose Package for stores, then Android, and set the app name to Spear Duel.
4. Download the package. It contains a signed `.apk` you can install on a phone directly (allow installs from unknown sources) and an `.aab` for the Play Store.
4b. In the PWABuilder Android options set Display mode to Fullscreen so the status and navigation bars are hidden too.
5. To hide the browser address bar inside the app, copy the `assetlinks.json` file from the package into `public/.well-known/assetlinks.json`, commit it and redeploy.

You can also build your own wrapper with Capacitor or Bubblewrap if you prefer.

## Test

```bash
npm test
```
Starts the server on a random port and checks rooms, relaying, validation, rate limiting and cleanup.

## Scaling

One instance handles many rooms. To run several instances, route every player of a room to the same instance (for example hash the room code in your load balancer), or move room state into Redis pub/sub.
