// Login con Cloudflare Access: ogni richiesta che passa da Cloudflare porta l'header
// Cf-Access-Jwt-Assertion, un JWT firmato da Cloudflare con l'email dell'utente.
// Qui si verifica firma, emittente, destinatario (AUD) e scadenza. Solo node:crypto.
const crypto = require('node:crypto');

const b64 = (s) => Buffer.from(s, 'base64url');
const TOLLERANZA_S = 60;  // orologi non perfettamente allineati

// Restituisce l'email verificata, oppure lancia un errore
function verificaJwt(token, { teamDomain, aud, chiavi, ora = Date.now() }) {
  const parti = String(token || '').split('.');
  if (parti.length !== 3) throw new Error('token mancante o malformato');
  const [h, p, firma] = parti;
  const testa = JSON.parse(b64(h));
  if (testa.alg !== 'RS256') throw new Error('algoritmo non ammesso');  // mai "none" o HMAC
  const chiave = chiavi.get(testa.kid);
  if (!chiave) throw new Error('chiave sconosciuta');
  if (!crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), chiave, b64(firma))) throw new Error('firma non valida');
  const c = JSON.parse(b64(p));
  const adesso = ora / 1000;
  if (c.iss !== `https://${teamDomain}`) throw new Error('emittente sbagliato');
  if (![].concat(c.aud).includes(aud)) throw new Error('token di un\'altra applicazione');
  if (!(c.exp > adesso - TOLLERANZA_S)) throw new Error('token scaduto');
  if (c.nbf && c.nbf > adesso + TOLLERANZA_S) throw new Error('token non ancora valido');
  if (!c.email) throw new Error('token senza email');
  return c.email;
}

// Chiavi pubbliche di Cloudflare, ricaricate ogni ora (o subito se arriva una chiave nuova, max 1 volta al minuto)
function creaVerificatore({ teamDomain, aud }) {
  let chiavi = new Map();
  let caricate = 0;
  async function carica() {
    const r = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`chiavi Cloudflare: HTTP ${r.status}`);
    const { keys } = await r.json();
    chiavi = new Map(keys.map((k) => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })]));
    caricate = Date.now();
  }
  return async function emailDa(req) {
    const token = req.headers['cf-access-jwt-assertion'];
    if (!token) return null;
    const kid = (() => { try { return JSON.parse(b64(token.split('.')[0])).kid; } catch { return null; } })();
    const vecchie = Date.now() - caricate > 3600_000;
    if (vecchie || (!chiavi.has(kid) && Date.now() - caricate > 60_000)) await carica();
    try {
      return verificaJwt(token, { teamDomain, aud, chiavi });
    } catch (err) {
      console.error('Accesso rifiutato:', err.message);
      return null;
    }
  };
}

module.exports = { verificaJwt, creaVerificatore };
