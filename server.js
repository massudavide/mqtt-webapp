// Server della web app: tiene la connessione MQTT, serve la pagina e inoltra i comandi.
// Avvio: npm start (legge .env). Aggiornamenti alla pagina via SSE (HTTP normale, niente WebSocket).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const mqtt = require('mqtt');
const { creaEntita, leggiValore, preparaComando } = require('./discovery');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '127.0.0.1';  // solo questo PC finché non c'è il login (fase 3/4)
const DISCOVERY = process.env.DISCOVERY_PREFIX || 'homeassistant';
const PUBLIC = path.join(__dirname, 'public');

const entita = new Map();       // id entità -> entità normalizzata (da discovery.js)
const ultimi = new Map();       // topic -> ultimo payload ricevuto
const iscritti = new Set();     // topic di stato già sottoscritti
const ultimoModo = new Map();   // id entità climate -> ultima modalità diversa da "off" (per il tasto accendi)
const clientiSSE = new Set();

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
    if (e.component === 'climate' && valori.mode && valori.mode !== 'off') ultimoModo.set(e.id, valori.mode);
    if (!devs.has(e.device.id)) devs.set(e.device.id, { ...e.device, online: true, entities: [] });
    const d = devs.get(e.device.id);
    d.online = d.online && online(e);
    d.entities.push({
      id: e.id, component: e.component, name: e.name, unit: e.unit, deviceClass: e.deviceClass,
      stateOn: e.stateOn, options: e.options, values: valori,
      commands: Object.keys(e.campi).filter((k) => e.campi[k].commandTopic),
    });
  }
  return { mqtt: client.connected, devices: [...devs.values()].sort((a, b) => a.name.localeCompare(b.name)) };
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
    const modo = value === 'off' ? 'off' : (ultimoModo.get(e.id) || e.options.modes.find((m) => m !== 'off'));
    return eseguiComando({ entity, field: 'mode', value: modo });
  }
  const { topic, payload } = preparaComando(e, field, value);
  client.publish(topic, payload);
  console.log('Comando', topic, payload);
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
