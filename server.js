// Server della web app: tiene la connessione MQTT, serve la pagina e inoltra i comandi.
// Avvio: npm start (legge .env). Aggiornamenti alla pagina via SSE (HTTP normale, niente WebSocket).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const mqtt = require('mqtt');
const { randomUUID } = require('node:crypto');
const { creaEntita, leggiValore, preparaComando } = require('./discovery');
const { validaTimer, validaProgramma, eventiProgrammi, timerDovuti } = require('./programmi');
const { utenteDa, validaUtente, puoUsare, normalizza } = require('./utenti');

// Ogni riga di log porta data e ora locali (es. "2026-12-12 10:30:05"): restano anche se il log
// viene copiato altrove o il container ricostruito. Vale anche per cloudflare.js.
for (const tipo of ['log', 'error']) {
  const originale = console[tipo];
  console[tipo] = (...args) => originale(new Date().toLocaleString('sv-SE'), ...args);
}

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '127.0.0.1';
const DISCOVERY = process.env.DISCOVERY_PREFIX || 'homeassistant';
const PUBLIC = path.join(__dirname, 'public');
const FILE_DATI = process.env.DATA_FILE || path.join(__dirname, 'data', 'stato.json');
const ADMIN_EMAIL = normalizza(process.env.ADMIN_EMAIL);
const DEV_USER = normalizza(process.env.DEV_USER) || ADMIN_EMAIL;
const CF_TEAM_DOMAIN = process.env.CF_TEAM_DOMAIN;  // es. nome.cloudflareaccess.com
const CF_AUD = process.env.CF_AUD;                  // "Application Audience (AUD) Tag" dell'app in Cloudflare Access
const CLOUDFLARE = !!(CF_TEAM_DOMAIN && CF_AUD);

// ---- Avvio sicuro ----
// Con Cloudflare Access ogni richiesta deve portare un JWT valido. Senza, l'utente è quello del .env:
// va bene solo su questo PC, quindi in rete il server non parte.
const LOCALE = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
if (!ADMIN_EMAIL) {
  console.error('Manca ADMIN_EMAIL nel .env: è l\'email dell\'amministratore');
  process.exit(1);
}
if (!LOCALE && !CLOUDFLARE) {
  console.error(`HOST=${HOST} esporrebbe la pagina in rete senza login: imposta CF_TEAM_DOMAIN e CF_AUD, oppure HOST=127.0.0.1`);
  process.exit(1);
}
const emailCloudflare = CLOUDFLARE && require('./cloudflare').creaVerificatore({ teamDomain: CF_TEAM_DOMAIN, aud: CF_AUD });
if (!process.env.MQTT_URL) {
  console.error('Manca MQTT_URL: copia .env.example in .env e compilalo');
  process.exit(1);
}

const entita = new Map();       // id entità -> entità normalizzata (da discovery.js)
const ultimi = new Map();       // topic -> ultimo payload ricevuto
const iscritti = new Set();     // topic di stato già sottoscritti
const clientiSSE = new Set();   // { res, email }

// ---- Dati salvati: utenti, dispositivi approvati, timer, programmi, ultima modalità ----

const VUOTO = () => ({ users: [], devices: {}, timers: [], programs: [], lastMode: {} });

function carica() {
  try {
    return { ...VUOTO(), ...JSON.parse(fs.readFileSync(FILE_DATI, 'utf8')) };
  } catch (err) {
    if (err.code !== 'ENOENT') {  // file rovinato: lo mette da parte invece di sovrascriverlo
      const copia = `${FILE_DATI}.rotto-${Date.now()}`;
      fs.renameSync(FILE_DATI, copia);
      console.error('stato.json non leggibile, spostato in', copia);
    }
    return VUOTO();
  }
}
const dati = carica();

// Scrive su un file temporaneo e poi rinomina: un crash a metà non rovina i dati
function salva() {
  fs.mkdirSync(path.dirname(FILE_DATI), { recursive: true });
  fs.writeFileSync(FILE_DATI + '.tmp', JSON.stringify(dati, null, 1));
  fs.renameSync(FILE_DATI + '.tmp', FILE_DATI);
}

const approvati = () => new Set(Object.keys(dati.devices).filter((id) => dati.devices[id].approved));

// ---- MQTT ----

const client = mqtt.connect(process.env.MQTT_URL, {
  username: process.env.MQTT_USER || undefined,
  password: process.env.MQTT_PASS || undefined,
  clientId: 'webapp-' + Math.random().toString(16).slice(2, 8),
  reconnectPeriod: 5000,
});

client.on('connect', () => {
  console.log('MQTT connesso a', process.env.MQTT_URL);
  client.subscribe([`${DISCOVERY}/+/+/config`, `${DISCOVERY}/+/+/+/config`]);
  aggiorna();
});
client.on('error', (e) => console.error('MQTT:', e.message));
client.on('close', () => aggiorna());

function iscrivi(topic) {
  if (topic && !iscritti.has(topic)) {
    iscritti.add(topic);
    client.subscribe(topic);
  }
}

client.on('message', (topic, buf) => {
  const payload = buf.toString();
  if (topic.startsWith(DISCOVERY + '/') && topic.endsWith('/config')) {
    for (const [id, e] of entita) if (e.configTopic === topic) entita.delete(id);
    if (payload) {
      try {
        const e = creaEntita(topic, payload);
        if (e) {
          entita.set(e.id, e);
          iscrivi(e.availability?.topic);
          for (const c of Object.values(e.campi)) iscrivi(c.stateTopic);
        }
      } catch (err) {
        console.error('Discovery non valida su', topic, err.message);
      }
    }
  } else {
    ultimi.set(topic, payload);
  }
  aggiorna();
});

// ---- Vista per la pagina (niente topic: la pagina parla solo per id) ----

function online(e) {
  if (!client.connected) return false;
  if (!e.availability) return true;
  return ultimi.get(e.availability.topic) === e.availability.on;
}

// Tutti i dispositivi visti sul broker, senza filtri
function tuttiIDispositivi() {
  const devs = new Map();
  for (const e of entita.values()) {
    const valori = {};
    for (const [nome, c] of Object.entries(e.campi)) {
      const p = ultimi.get(c.stateTopic);
      valori[nome] = p === undefined ? null : leggiValore(p, c.template);
    }
    if (e.component === 'climate' && valori.mode && valori.mode !== 'off' && dati.lastMode[e.id] !== valori.mode) {
      dati.lastMode[e.id] = valori.mode;
      salva();
    }
    if (!devs.has(e.device.id)) devs.set(e.device.id, { ...e.device, online: true, entities: [] });
    const d = devs.get(e.device.id);
    d.online = d.online && online(e);
    d.entities.push({
      id: e.id, component: e.component, name: e.name, unit: e.unit, deviceClass: e.deviceClass,
      stateOn: e.stateOn, options: e.options, values: valori, riservata: e.riservata,
      commands: Object.keys(e.campi).filter((k) => e.campi[k].commandTopic),
      schedulable: !!campoAccensione(e),
    });
  }
  return [...devs.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Quello che può vedere un utente: solo i suoi dispositivi, e timer/programmi di quei dispositivi
function vista(utente) {
  const ok = approvati();
  const devices = tuttiIDispositivi().filter((d) => puoUsare(utente, d.id, ok))
    .map((d) => (utente.role === 'admin' ? d : { ...d, entities: d.entities.filter((e) => !e.riservata) }));
  const mie = new Set(devices.flatMap((d) => d.entities.map((e) => e.id)));
  return {
    me: { email: utente.email, role: utente.role },
    mqtt: client.connected,
    devices,
    timers: dati.timers.filter((t) => mie.has(t.entity)),
    programs: dati.programs.filter((p) => mie.has(p.entity)),
  };
}

// Le raffiche di messaggi (es. discovery all'avvio) diventano un solo invio alla pagina
let timerAggiorna = null;
function aggiorna() {
  if (timerAggiorna) return;
  timerAggiorna = setTimeout(() => {
    timerAggiorna = null;
    for (const c of clientiSSE) {
      const u = utenteDa(c.email, dati.users, ADMIN_EMAIL);
      if (!u) { c.res.end(); continue; }  // utente rimosso nel frattempo: chiude la connessione
      c.res.write(`data: ${JSON.stringify(vista(u))}\n\n`);
    }
  }, 150);
}

// ---- Comandi ----

function eseguiComando({ entity, field, value }) {
  const e = entita.get(entity);
  if (!e) throw new Error('dispositivo sconosciuto');
  if (!client.connected) throw new Error('broker MQTT non raggiungibile');
  if (field === 'power') {  // acceso/spento per i termostati: modalità off oppure l'ultima usata
    if (e.component !== 'climate') throw new Error('power vale solo per i termostati');
    const modo = value === 'off' ? 'off' : (dati.lastMode[e.id] || e.options.modes.find((m) => m !== 'off'));
    return eseguiComando({ entity, field: 'mode', value: modo });
  }
  const { topic, payload } = preparaComando(e, field, value);
  client.publish(topic, payload);
  console.log('Comando', topic, payload);
}

// Quale campo accende/spegne l'entità (null = non programmabile)
function campoAccensione(e) {
  if (e.component === 'climate' && e.campi.mode?.commandTopic) return 'power';
  if ((e.component === 'switch' || e.component === 'light') && e.campi.state?.commandTopic) return 'state';
  return null;
}

function accendiSpegni(entity, action) {
  const e = entita.get(entity);
  if (!e) throw new Error('dispositivo sconosciuto');
  eseguiComando({ entity, field: campoAccensione(e), value: action });
}

// ---- Esecuzione di timer e programmi ----

let ultimoControllo = Date.now();
function controllaProgrammi() {
  if (!client.connected) return;  // broker giù: si recupera al ritorno (fino a 15 minuti di ritardo)
  const ora = Date.now();
  const { dovuti, scaduti, futuri } = timerDovuti(dati.timers, ora);
  const rimasti = [...futuri];
  for (const t of dovuti) {
    try {
      accendiSpegni(t.entity, t.action);
      console.log('Timer eseguito:', t.entity, t.action);
    } catch (err) {
      console.error('Timer non eseguito, riprovo:', t.entity, err.message);
      rimasti.push(t);
    }
  }
  for (const t of scaduti) console.error('Timer scartato (troppo in ritardo):', t.entity, t.action, t.at);
  for (const ev of eventiProgrammi(dati.programs, ultimoControllo, ora)) {
    try {
      accendiSpegni(ev.entity, ev.action);
      console.log('Programma eseguito:', ev.entity, ev.action);
    } catch (err) {
      console.error('Programma non eseguito:', ev.entity, ev.action, err.message);
    }
  }
  ultimoControllo = ora;
  if (rimasti.length !== dati.timers.length) {
    dati.timers = rimasti;
    salva();
    aggiorna();
  }
}
setInterval(controllaProgrammi, 15000);

// ---- Permessi ----

class Vietato extends Error {}

// L'entità deve esistere e appartenere a un dispositivo che l'utente può usare
function richiediEntita(utente, entity) {
  const e = entita.get(entity);
  if (!e || !puoUsare(utente, e.device.id, approvati())) throw new Vietato('dispositivo non disponibile');
  if (e.riservata && utente.role !== 'admin') throw new Vietato('impostazione riservata agli amministratori');
  return e;
}

function richiediProgrammabile(utente, entity) {
  if (!campoAccensione(richiediEntita(utente, entity))) throw new Error('dispositivo non programmabile');
}

// ---- Timer e programmi dalla pagina ----

function creaTimer(utente, corpo) {
  richiediProgrammabile(utente, corpo.entity);
  const quanti = dati.timers.filter((t) => t.entity === corpo.entity).length;
  const t = { id: randomUUID(), ...validaTimer(corpo, quanti) };
  dati.timers.push(t);
  return t;
}

function salvaProgramma(utente, corpo) {
  richiediProgrammabile(utente, corpo.entity);
  const esistente = corpo.id && dati.programs.find((p) => p.id === corpo.id);  // con id: modifica
  if (corpo.id && !esistente) throw new Error('programma non trovato');
  if (esistente) richiediEntita(utente, esistente.entity);  // non si modificano i programmi di altri dispositivi
  const altri = dati.programs.filter((p) => p.id !== corpo.id);
  const p = { id: corpo.id || randomUUID(), ...validaProgramma(corpo, altri.filter((x) => x.entity === corpo.entity).length) };
  dati.programs = [...altri, p];
  return p;
}

function elimina(utente, lista, id) {
  const voce = dati[lista].find((x) => x.id === id);
  if (!voce) throw new Error('non trovato');
  if (entita.has(voce.entity)) richiediEntita(utente, voce.entity);
  else if (utente.role !== 'admin') throw new Vietato('dispositivo non disponibile');  // dispositivo sparito: solo admin
  dati[lista] = dati[lista].filter((x) => x.id !== id);
}

// ---- Gestione (solo admin) ----

function vistaAdmin() {
  const visti = new Map(tuttiIDispositivi().map((d) => [d.id, d]));
  const ids = new Set([...visti.keys(), ...Object.keys(dati.devices)]);
  return {
    adminEmail: ADMIN_EMAIL,
    users: dati.users,
    devices: [...ids].map((id) => ({
      id,
      name: visti.get(id)?.name || dati.devices[id]?.name || id,
      model: visti.get(id)?.model || null,
      online: visti.get(id)?.online || false,
      seen: visti.has(id),
      approved: !!dati.devices[id]?.approved,
    })).sort((a, b) => a.approved - b.approved || a.name.localeCompare(b.name)),  // prima quelli in attesa
  };
}

function salvaUtente(corpo) {
  const u = validaUtente(corpo, new Set(Object.keys(dati.devices)));
  if (u.email === ADMIN_EMAIL) throw new Error('l\'amministratore principale si cambia solo nel .env');
  dati.users = [...dati.users.filter((x) => x.email !== u.email), u].sort((a, b) => a.email.localeCompare(b.email));
  return u;
}

function eliminaUtente(email) {
  const prima = dati.users.length;
  dati.users = dati.users.filter((u) => u.email !== normalizza(email));
  if (dati.users.length === prima) throw new Error('utente non trovato');
}

// Approva o nasconde un dispositivo. Nasconderlo cancella i suoi timer/programmi e lo toglie agli utenti.
// I messaggi sul broker non vengono toccati: Home Assistant continua a vederlo.
function approvaDispositivo({ id, approved }) {
  const d = tuttiIDispositivi().find((x) => x.id === id);
  if (!d && !dati.devices[id]) throw new Error('dispositivo sconosciuto');
  if (approved) {
    dati.devices[id] = { approved: true, name: d?.name || dati.devices[id]?.name || id };
    return;
  }
  const sue = new Set([...entita.values()].filter((e) => e.device.id === id).map((e) => e.id));
  dati.timers = dati.timers.filter((t) => !sue.has(t.entity));
  dati.programs = dati.programs.filter((p) => !sue.has(p.entity));
  dati.users = dati.users.map((u) => ({ ...u, devices: u.devices.filter((x) => x !== id) }));
  delete dati.devices[id];
}

// ---- HTTP ----

// Chi sta facendo la richiesta: email verificata da Cloudflare Access, oppure (solo in locale) l'utente del .env
async function identifica(req) {
  const email = CLOUDFLARE ? await emailCloudflare(req) : DEV_USER;
  return utenteDa(email, dati.users, ADMIN_EMAIL);
}

const TIPI = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function leggiCorpo(req) {
  return new Promise((ok, ko) => {
    let s = '';
    req.on('data', (c) => {
      s += c;
      if (s.length > 4096) { ko(new Error('richiesta troppo grande')); req.destroy(); }
    });
    req.on('end', () => { try { ok(JSON.parse(s || '{}')); } catch { ko(new Error('JSON non valido')); } });
  });
}

// Contro le richieste partite da altri siti: le modifiche arrivano solo come JSON e dalla stessa origine
function richiestaAffidabile(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) return false;
  const origin = req.headers.origin;
  return !origin || new URL(origin).host === req.headers.host;
}

async function api(req, res, url, utente) {
  const p = url.pathname;
  const metodo = req.method;

  if (p === '/api/events' && metodo === 'GET') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(`data: ${JSON.stringify(vista(utente))}\n\n`);
    const c = { res, email: utente.email };
    clientiSSE.add(c);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);  // tiene viva la connessione dietro i proxy
    req.on('close', () => { clearInterval(ping); clientiSSE.delete(c); });
    return;
  }
  if (p === '/api/devices' && metodo === 'GET') return json(res, 200, vista(utente));
  if (p === '/api/admin' && metodo === 'GET') {
    if (utente.role !== 'admin') throw new Vietato('riservato agli amministratori');
    return json(res, 200, vistaAdmin());
  }

  if (metodo !== 'POST' && metodo !== 'DELETE') return json(res, 405, { error: 'metodo non permesso' });
  if (!richiestaAffidabile(req)) return json(res, 403, { error: 'richiesta non permessa' });
  const corpo = metodo === 'POST' ? await leggiCorpo(req) : {};
  let m;
  let risultato;

  if (p === '/api/command' && metodo === 'POST') {
    richiediEntita(utente, corpo.entity);
    eseguiComando(corpo);
    return json(res, 200, { ok: true });
  } else if ((m = /^\/api\/(timers|programs)(?:\/([\w-]+))?$/.exec(p))) {
    if (metodo === 'POST' && !m[2]) risultato = m[1] === 'timers' ? creaTimer(utente, corpo) : salvaProgramma(utente, corpo);
    else if (metodo === 'DELETE' && m[2]) elimina(utente, m[1], m[2]);
    else return json(res, 405, { error: 'metodo non permesso' });
  } else if ((m = /^\/api\/admin\/(users|devices)(?:\/([^/]+))?$/.exec(p))) {
    if (utente.role !== 'admin') throw new Vietato('riservato agli amministratori');
    if (m[1] === 'users' && metodo === 'POST' && !m[2]) risultato = salvaUtente(corpo);
    else if (m[1] === 'users' && metodo === 'DELETE' && m[2]) eliminaUtente(decodeURIComponent(m[2]));
    else if (m[1] === 'devices' && metodo === 'POST' && !m[2]) approvaDispositivo(corpo);
    else return json(res, 405, { error: 'metodo non permesso' });
  } else {
    return json(res, 404, { error: 'non trovato' });
  }
  salva();
  aggiorna();
  return json(res, 200, { ok: true, ...(risultato && { item: risultato }) });
}

// Le pagine non hanno script né stili inline: la CSP blocca qualsiasi codice iniettato nell'HTML
const SICUREZZA = {
  'content-security-policy': "default-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
};

// Senza Cloudflare chiunque raggiunga il server è admin: solo nomi locali, contro il "DNS rebinding"
// (un sito esterno che fa puntare il suo dominio a 127.0.0.1 per parlare con questo server)
function hostLocale(req) {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(`http://${req.headers.host}`).hostname);
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SICUREZZA)) res.setHeader(k, v);
  if (!CLOUDFLARE && !hostLocale(req)) return json(res, 403, { error: 'host non permesso' });
  const url = new URL(req.url, 'http://x');

  if (url.pathname.startsWith('/api/')) {
    let utente;
    try {
      utente = await identifica(req);
    } catch (err) {  // es. chiavi di Cloudflare non scaricabili
      console.error('Verifica accesso non riuscita:', err.message);
      return json(res, 503, { error: 'verifica dell\'accesso non disponibile, riprova tra poco' });
    }
    if (!utente) return json(res, 403, { error: 'non autorizzato: chiedi all\'amministratore di aggiungerti' });
    try {
      return await api(req, res, url, utente);
    } catch (err) {
      if (err instanceof Vietato) return json(res, 403, { error: err.message });
      // i nostri errori (new Error) hanno messaggi per l'utente; TypeError & co. sono bug: restano nel log
      if (err.constructor === Error) return json(res, 400, { error: err.message });
      console.error('Errore interno:', req.method, url.pathname, err);
      return json(res, 500, { error: 'errore interno, riprova' });
    }
  }

  // file statici da public/
  const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  if (!file.startsWith(PUBLIC + path.sep) || req.method !== 'GET') return json(res, 404, { error: 'non trovato' });
  fs.readFile(file, (err, data) => {
    if (err) return json(res, 404, { error: 'non trovato' });
    // Cloudflare tiene in cache JS e CSS per ore ignorando no-cache: nelle pagine ogni link porta la data
    // del file (?v=...), così una modifica cambia indirizzo e arriva subito
    if (file.endsWith('.html')) {
      data = data.toString().replace(/(src|href)="\/([\w.-]+\.(?:js|css))"/g, (tutto, attr, nome) => {
        try { return `${attr}="/${nome}?v=${fs.statSync(path.join(PUBLIC, nome)).mtimeMs.toString(36)}"`; } catch { return tutto; }
      });
    }
    res.writeHead(200, { 'content-type': TIPI[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});

server.listen(PORT, HOST, () => console.log(`Web app su http://${HOST}:${PORT} - accesso: ${CLOUDFLARE ? `Cloudflare Access (${CF_TEAM_DOMAIN})` : `utente di sviluppo ${DEV_USER}`}`));
