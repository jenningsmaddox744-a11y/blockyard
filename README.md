# Blockyard

A free multiplayer block-building game in the browser. One small Node server (no npm packages) serves the page, keeps the shared world, relays chat and voice, and checks the admin password.

## Run it on your computer

1. Install Node 18 or newer from nodejs.org.
2. In this folder run:

       ADMIN_PASSWORD=pick-a-password node server.js

   On Windows (PowerShell):

       $env:ADMIN_PASSWORD="pick-a-password"; node server.js

3. Open http://localhost:3000. Friends on your Wi-Fi can use http://YOUR-COMPUTER-IP:3000.

If you skip ADMIN_PASSWORD the default is `blockyard-admin`. Change it before sharing the game.

## Put it online

Any host that runs Node and supports WebSockets works (Render, Railway, Fly.io, a VPS). Set the start command to `node server.js`, set the ADMIN_PASSWORD environment variable, and use the port the host gives you (the server reads PORT). Choose a plan with a persistent disk if you want builds to survive restarts; the world is saved to `world-edits.json`, or to the path in DATA_FILE.

**Use https.** Browsers only allow microphone access (voice chat) on https pages or on localhost. Hosts like Render and Railway give you https automatically.

## Make it an app

- **Phone:** open your site, then use Add to Home Screen (iOS Safari, Android Chrome).
- **Wrapper tools** (Capacitor, PWABuilder, Median and similar): point them at your https site URL. Because the game talks to your server, multiplayer, saved builds, chat and voice keep working.

## The world

The world is endless in practice (200,000 blocks in every direction from the start). Only the land around you exists on your device: chunks appear ahead of you as you walk and are thrown away behind you, so memory use stays flat however far you go. Everyone sees the same land because it is generated from the same formula; the server only saves the blocks players change (up to 400,000 changed blocks). To draw more or less distance, change `const R=6` in `public/index.html` (chunks of 16 blocks; lower is faster on weak phones).

## Controls

- Drag to look. Joystick or WASD to move. Jump or Space to hop.
- Tap or left click acts on the block under the crosshair. The Break/Build button switches what a tap does. Right click builds on desktop.
- Chat button, or Enter / T. Voice button turns your microphone on; everyone with voice on can hear each other.

## Admin

Open Menu, enter the password, press Resume. Commands (type in chat): /fly, /speed n, /tp name, /bring name, /kick name, /announce text, /clear confirm. /help lists them.

The server checks the password and rate-limits wrong guesses. Admin actions are enforced on the server.

## Limits

- Up to 32 players at once.
- Voice is direct browser-to-browser (WebRTC) with Google's free STUN server. It works for most home networks; some strict corporate or mobile networks need a TURN server, which this project does not include. With many players talking, quality drops, so it suits small groups.
- Block edits are saved, not player positions or inventories. Very far from the start, movement gets slightly less smooth because of how computers store decimals. There are no accounts; anyone with the admin password is an admin.
- The page loads the 3D library (three.js) from cdnjs and fonts from Google Fonts, so players need internet access.
