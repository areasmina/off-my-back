# Off My Back push worker

Free, optional. It makes check-in notifications arrive on time even when the app is closed, including on iPhone
(installed to the Home Screen). It runs on Cloudflare Workers' free plan.

**What it knows:** for each device that turns Push on, the push address that device's browser made, its time zone and
its check-in times. **What it never gets:** any amount, balance, name or purchase. It sends an empty push; the phone's
service worker shows the check-in it already worked out from its own data.

## One-time setup (about 10 minutes)

Needs Node 18+ and the Cloudflare account that already runs `card-hunt`.

```sh
cd push
npx wrangler login
npx wrangler kv namespace create SUBS      # paste the id it prints into wrangler.toml
node keys.mjs                              # prints a public key and a private key
# paste the public key into wrangler.toml (VAPID_PUBLIC)
npx wrangler secret put VAPID_PRIVATE_JWK  # paste the private key line when asked
npx wrangler deploy
```

The app expects it at `https://omb-push.areasmina.workers.dev` (worker name `omb-push` on the same account as
card-hunt). Then in the app: Settings → How it reaches you → Push → Turn on, on each device.

Check it's up: `https://omb-push.areasmina.workers.dev/push/key` shows `{"key":"…"}`.

## Limits

- Free plan: one cron trigger (every 5 minutes, 288 runs a day), one KV read per run, a KV write only when a device
  changes its times or turns push off. Well inside the free limits.
- Keep the private key secret. If it leaks, run `node keys.mjs` again, update both values, deploy, and turn Push off
  and on again on each device.
- It holds up to 50 devices; past that the one not seen for longest is dropped (it re-registers next time the app opens).
