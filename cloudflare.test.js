// npm test — verifica del JWT di Cloudflare Access con una coppia di chiavi generata qui
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { verificaJwt } = require('./cloudflare');

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const altra = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const TEAM = 'squadra.cloudflareaccess.com';
const AUD = 'aud-tag-123';
const ORA = 1_800_000_000_000;
const opz = { teamDomain: TEAM, aud: AUD, chiavi: new Map([['k1', publicKey]]), ora: ORA };

const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function firma(claims, { kid = 'k1', alg = 'RS256', chiave = privateKey } = {}) {
  const h = enc({ alg, kid }), p = enc(claims);
  return `${h}.${p}.${crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), chiave).toString('base64url')}`;
}
const buono = (extra) => ({ iss: `https://${TEAM}`, aud: [AUD], email: 'mario@example.com', exp: ORA / 1000 + 600, nbf: ORA / 1000 - 10, ...extra });

test('token valido: restituisce l\'email', () => {
  assert.equal(verificaJwt(firma(buono()), opz), 'mario@example.com');
});

test('token rifiutati', () => {
  assert.throws(() => verificaJwt(firma(buono(), { chiave: altra }), opz), /firma/);          // firmato da altri
  assert.throws(() => verificaJwt(firma(buono({ aud: ['altra-app'] })), opz), /applicazione/);
  assert.throws(() => verificaJwt(firma(buono({ iss: 'https://falso.example' })), opz), /emittente/);
  assert.throws(() => verificaJwt(firma(buono({ exp: ORA / 1000 - 3600 })), opz), /scaduto/);
  assert.throws(() => verificaJwt(firma(buono({ nbf: ORA / 1000 + 3600 })), opz), /non ancora/);
  assert.throws(() => verificaJwt(firma(buono({ email: undefined })), opz), /email/);
  assert.throws(() => verificaJwt(firma(buono(), { kid: 'k9' }), opz), /chiave/);
  assert.throws(() => verificaJwt(firma(buono(), { alg: 'none' }), opz), /algoritmo/);
  assert.throws(() => verificaJwt('', opz), /malformato/);
});

test('payload modificato dopo la firma: rifiutato', () => {
  const [h, , s] = firma(buono()).split('.');
  assert.throws(() => verificaJwt(`${h}.${enc(buono({ email: 'admin@example.com' }))}.${s}`, opz), /firma/);
});
