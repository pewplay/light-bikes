# Multiplayer test

Automated two-player test: two browser pages (host + guest) play a full
online match and a rematch through the Firebase relay path (direct WebRTC
disabled), with a fake Firebase that reproduces real Realtime Database
semantics (null/empty values are dropped in transit).

Run it from the game folder:

```bash
npm i --no-save playwright
npx playwright install chromium
node tests/multiplayer.test.cjs
```

Simulate a bad network (relay delay, jitter, duplicated messages):

```bash
node tests/multiplayer.test.cjs --delay 150 --jitter 80 --duplicate 0.1 --seed 42
```

Exit code 0 = pass. The `tests/` folder is excluded from the published site.

Regression test for the guest head going diagonal after rapid turns
(samples both drawn heads every frame, asserts single-axis movement):

```bash
node tests/guest-turns.test.cjs --delay 120 --jitter 60
```
