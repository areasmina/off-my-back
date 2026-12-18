// Makes a VAPID key pair for the push worker. Run once: node keys.mjs
// The PUBLIC key goes in wrangler.toml (VAPID_PUBLIC). The PRIVATE key is a secret: give it to Cloudflare with
//   npx wrangler secret put VAPID_PRIVATE_JWK
// and paste the JSON line when asked. Don't commit it or share it.
const { subtle } = globalThis.crypto;
const kp = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const raw = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
const jwk = await subtle.exportKey('jwk', kp.privateKey);
const b64u = b => Buffer.from(b).toString('base64url');
console.log('VAPID_PUBLIC (put in wrangler.toml):\n' + b64u(raw) + '\n');
console.log('VAPID_PRIVATE_JWK (secret, paste into `npx wrangler secret put VAPID_PRIVATE_JWK`):\n' + JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }));
