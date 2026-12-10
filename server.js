// Server della web app: tiene la connessione MQTT, serve la pagina e inoltra i comandi.
// Avvio: npm start (legge .env). Aggiornamenti alla pagina via SSE (HTTP normale, niente WebSocket).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const mqtt = require('mqtt');
const { randomUUID } = require('node:crypto');
const { creaEntita, leggiValore, preparaComando } = require('./discovery');
const { validaTimer, validaProgramma, eventiProgrammi, timerDovuti } = require('./programmi');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '127.0.0.1';  // solo questo PC finché non c'è il login (fase 3/4)
const DISCOVERY = process.env.DISCOVERY_PREFIX || 'homeassistant';
const PUBLIC = path.join(__dirname, 'public');
const FILE_DATI = process.env.DATA_FILE || path.join(__dirname, 'data', 'stato.json');

const entita = new Map();       // id entità -> entità normalizzata (da discovery.js)
const ultimi = new Map();       // topic -> ultimo payload ricevuto
const iscritti = new Set();     // topic di stato già sottoscritti
const clientiSSE = new Set();

// ---- Dati salvati: timer, programmi, ultima modalità dei termostati ----

function carica() {
  try {
    return { timers: [], programs: [], lastMode: {}, ...JSON.parse(fs.readFileSync(FILE_DATI, 'utf8')) };
  } catch (err) {
    if (err.code !== 'ENOENT') {  // file rovinato: lo mette da parte invece di sovrascriverlo
      const copia = `${FILE_DATI}.rotto-${Date.now()}`;
      fs.renameSync(FILE_DATI, copia);
      console.error('stato.json non leggibile, spostato in', copia);
    }
    return { timers: [], programs: [], lastMode: {} };
  }
}
const dati = carica();

// Scrive su un file temporaneo e poi rinomina: un crash a metà non rovina i dati
function salva() {
  fs.mkdirSync(path.dirname(FILE_DATI), { recursive: true });
  fs.writeFileSync(FILE_DATI + '.tmp', JSON.stringify(dati, null, 1));
  fs.renameSync(FILE_DATI + '.tmp', FILE_DATI);
}

// ---- MQTT ----

if (!process.env.MQTT_URL) {
  console.error('Manca MQTT_URL: copia .env.example in .env e compilalo');
  process.exit(1);
}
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

function dispositivi() {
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
      stateOn: e.stateOn, options: e.options, values: valori,
      commands: Object.keys(e.campi).filter((k) => e.campi[k].commandTopic),
      schedulable: !!campoAccensione(e),
    });
  }
  return {
    mqtt: client.connected,
    devices: [...devs.values()].sort((a, b) => a.name.localeCompare(b.name)),
    timers: dati.timers,
    programs: dati.programs,
  };
}

// Le raffiche di messaggi (es. discovery all'avvio) diventano un solo invio alla pagina
let timerAggiorna = null;
function aggiorna() {
  if (timerAggiorna) return;
  timerAggiorna = setTimeout(() => {
    timerAggiorna = null;
    const dati = `data: ${JSON.stringify(dispositivi())}\n\n`;
    for (const res of clientiSSE) res.write(dati);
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

// ---- Gestione di timer e programmi dalla pagina ----

function richiediProgrammabile(entity) {
  const e = entita.get(entity);
  if (!e || !campoAccensione(e)) throw new Error('dispositivo non programmabile');
}

function creaTimer(corpo) {
  richiediProgrammabile(corpo.entity);
  const quanti = dati.timers.filter((t) => t.entity === corpo.entity).length;
  const t = { id: randomUUID(), ...validaTimer(corpo, quanti) };
  dati.timers.push(t);
  return t;
}

function salvaProgramma(corpo) {
  richiediProgrammabile(corpo.entity);
  const altri = dati.programs.filter((p) => p.id !== corpo.id);  // con id: modifica di un programma esistente
  if (corpo.id && altri.length === dati.programs.length) throw new Error('programma non trovato');
  const p = { id: corpo.id || randomUUID(), ...validaProgramma(corpo, altri.filter((x) => x.entity === corpo.entity).length) };
  dati.programs = [...altri, p];
  return p;
}

function elimina(lista, id) {
  const prima = dati[lista].length;
  dati[lista] = dati[lista].filter((x) => x.id !== id);
  if (dati[lista].length === prima) throw new Error('non trovato');
}

// ---- HTTP ----

const TIPI = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json' });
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');

  if (url.pathname === '/api/events' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify(dispositivi())}\n\n`);
    clientiSSE.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);  // tiene viva la connessione dietro i proxy
    req.on('close', () => { clearInterval(ping); clientiSSE.delete(res); });
    return;
  }
  if (url.pathname === '/api/devices' && req.method === 'GET') return json(res, 200, dispositivi());
  if (url.pathname === '/api/command' && req.method === 'POST') {
    try {
      eseguiComando(await leggiCorpo(req));
      return json(res, 200, { ok: true });
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  }
  // POST /api/timers, POST /api/programs, DELETE /api/timers/<id>, DELETE /api/programs/<id>
  const m = /^\/api\/(timers|programs)(?:\/([\w-]+))?$/.exec(url.pathname);
  if (m) {
    try {
      let risultato;
      if (req.method === 'POST' && !m[2]) {
        const corpo = await leggiCorpo(req);
        risultato = m[1] === 'timers' ? creaTimer(corpo) : salvaProgramma(corpo);
      } else if (req.method === 'DELETE' && m[2]) {
        elimina(m[1], m[2]);
      } else {
        return json(res, 405, { error: 'metodo non permesso' });
      }
      salva();
      aggiorna();
      return json(res, 200, { ok: true, ...(risultato && { item: risultato }) });
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  }

  // file statici da public/
  const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  if (!file.startsWith(PUBLIC + path.sep) || req.method !== 'GET') return json(res, 404, { error: 'non trovato' });
  fs.readFile(file, (err, data) => {
    if (err) return json(res, 404, { error: 'non trovato' });
    res.writeHead(200, { 'content-type': TIPI[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(PORT, HOST, () => console.log(`Web app su http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`));
