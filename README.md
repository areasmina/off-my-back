# Off My Back

Pay off debt, track spending and see your finish line. Installable web app (works offline), hosted on GitHub Pages.

Sync across devices is end-to-end encrypted. Each device turns the secret sync code into a storage id and an AES-256-GCM key (HKDF-SHA-256, WebCrypto). Only the id and the encrypted data go to the Card Hunt worker (`card-hunt.areasmina.workers.dev/sync/<id>`); the code itself never leaves your devices. Old plaintext sync codes are moved to a new encrypted code automatically, and the old copy is wiped after 14 days.

Push notifications are optional and free: the small Cloudflare worker in [`push/`](push/README.md) wakes each device at its check-in times with an empty push. The check-in itself is worked out on the device, so the worker never sees any amounts; it only knows each device's push address, time zone and check-in times.
