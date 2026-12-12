// Pagina: riceve lo stato dal server (SSE) e manda i comandi con POST /api/command.
const lista = document.getElementById('lista');
const conn = document.getElementById('conn');
const utente = document.getElementById('utente');
const gestione = document.getElementById('gestione');
const avviso = document.getElementById('avviso');

const NOMI = {
  mode: { off: 'Spento', heat: 'Caldo', cool: 'Freddo', auto: 'Auto', dry: 'Deumid.', fan_only: 'Ventola' },
  fan: { low: 'Bassa', medium: 'Media', high: 'Alta', auto: 'Auto' },
  action: { off: 'Spento', heating: 'Sta scaldando', cooling: 'Sta raffreddando', idle: 'In attesa',
    preheating: 'Attende l’acqua', fan: 'Ventilazione finale', drying: 'Deumidifica' },
};

let stato = { mqtt: false, devices: [] };
const inAttesa = new Map();  // id entità -> temperatura scelta ma non ancora confermata dal dispositivo

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v, dec = 1) => (v === null || v === undefined || v === '' ? '–' : Number(v).toFixed(dec));

function mostraAvviso(testo) {
  avviso.textContent = testo;
  avviso.hidden = false;
  clearTimeout(mostraAvviso.t);
  mostraAvviso.t = setTimeout(() => { avviso.hidden = true; }, 4000);
}

// Chiamata al server; in caso di errore mostra il messaggio e restituisce false.
// Login Cloudflare scaduto con la pagina aperta: lo stream SSE resta vivo ma i POST vengono rediretti
// al login (su un altro dominio, quindi bloccati): si ricarica la pagina per rifare l'accesso.
async function api(metodo, url, corpo) {
  try {
    const r = await fetch(url, {
      method: metodo, headers: { 'content-type': 'application/json' },
      body: corpo && JSON.stringify(corpo), redirect: 'manual',
    });
    if (r.type === 'opaqueredirect' || r.status === 401) { location.reload(); return false; }
    if (!r.ok) mostraAvviso((await r.json().catch(() => ({}))).error || `Operazione non riuscita (HTTP ${r.status})`);
    return r.ok;
  } catch {
    mostraAvviso('Server non raggiungibile');
    return false;
  }
}

const comando = (entity, field, value) => api('POST', '/api/command', { entity, field, value });

// ---- disegno ----

function climate(e, online) {
  const v = e.values;
  const acceso = v.mode && v.mode !== 'off';
  const o = e.options;
  const target = inAttesa.get(e.id) ?? v.target;
  const modi = o.modes.filter((m) => m !== 'off');
  const dis = online ? '' : 'disabled';
  return `
    <div class="clima ${acceso ? 'acceso' : ''}">
      <div class="lettura">
        <span class="grande">${num(v.current)}<small>°C</small></span>
        <span class="sotto">${v.humidity != null ? `Umidità ${num(v.humidity, 0)}%` : ''}</span>
        <span class="azione">${esc(NOMI.action[v.action] || v.action || '')}</span>
      </div>
      <button class="power" ${dis} data-e="${esc(e.id)}" data-f="power" data-v="${acceso ? 'off' : 'on'}"
        aria-pressed="${acceso}" aria-label="${acceso ? 'Spegni' : 'Accendi'}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v8M6.3 6.6a8 8 0 1 0 11.4 0"/></svg>
      </button>
    </div>
    ${e.commands.includes('target') ? `
    <div class="riga">
      <span>Temperatura</span>
      <div class="passo">
        <button ${dis} data-e="${esc(e.id)}" data-step="-1" aria-label="Diminuisci">−</button>
        <output>${num(target)}°</output>
        <button ${dis} data-e="${esc(e.id)}" data-step="1" aria-label="Aumenta">+</button>
      </div>
    </div>` : ''}
    ${modi.length > 1 && e.commands.includes('mode') ? scelta('Modalità', e, 'mode', modi, acceso ? v.mode : null, NOMI.mode, dis) : ''}
    ${o.fanModes && e.commands.includes('fan_mode') ? scelta('Ventola', e, 'fan_mode', o.fanModes, v.fan_mode, NOMI.fan, dis) : ''}`;
}

function scelta(etichetta, e, campo, valori, attivo, nomi, dis) {
  return `
    <div class="riga">
      <span>${etichetta}</span>
      <div class="segmenti" role="group" aria-label="${etichetta}">
        ${valori.map((m) => `<button ${dis} data-e="${esc(e.id)}" data-f="${campo}" data-v="${esc(m)}"
          aria-pressed="${m === attivo}">${esc(nomi[m] || m)}</button>`).join('')}
      </div>
    </div>`;
}

function interruttore(e, online) {
  const on = e.values.state === e.stateOn;
  return `
    <div class="riga">
      <span>${esc(e.name || (e.component === 'light' ? 'Luce' : 'Interruttore'))}</span>
      <button class="switch" role="switch" aria-checked="${on}" ${online ? '' : 'disabled'}
        data-e="${esc(e.id)}" data-f="state" data-v="${on ? 'off' : 'on'}"><span></span></button>
    </div>`;
}

function valoreSensore(e) {
  const val = e.values.value ?? e.values.state;
  if (val == null) return '–';  // nessun dato ancora: non mostrare "Chiuso"/"No" a caso
  if (e.component === 'binary_sensor') {
    const on = String(val) === String(e.stateOn) || val === 1 || val === '1';
    return e.deviceClass === 'opening' ? (on ? 'Aperto' : 'Chiuso') : (on ? 'Sì' : 'No');
  }
  if (typeof val === 'number') return num(val) + (e.unit ? ` ${e.unit}` : '');
  return e.unit ? `${val} ${e.unit}` : String(val);
}

function sensore(e) {
  return `<div class="riga info"><span>${esc(e.name || 'Sensore')}</span><span>${esc(valoreSensore(e))}</span></div>`;
}

// ---- elenco: una riga per dispositivo, con l'interruttore principale ----

const ICONE = {
  climate: '<path d="M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0zM12 17.5v-4"/>',
  light: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/>',
  switch: '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>',
  sensor: '<path d="M4 18a8 8 0 1 1 16 0M12 18l4-5"/>',
};
const POWER = '<path d="M12 3v8M6.3 6.6a8 8 0 1 0 11.4 0"/>';
const svg = (p) => `<svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;

// Il comando principale del dispositivo: il termostato, altrimenti il primo interruttore/luce
const principale = (d) => d.entities.find((e) => e.component === 'climate' && e.commands.includes('mode'))
  || d.entities.find((e) => (e.component === 'switch' || e.component === 'light') && e.commands.includes('state'));
const acceso = (e) => (e.component === 'climate' ? !!e.values.mode && e.values.mode !== 'off' : e.values.state === e.stateOn);

function riassunto(d, p) {
  if (!d.online) return 'Offline';
  const on = p && acceso(p);
  if (p?.component === 'climate') return `${on ? NOMI.mode[p.values.mode] || p.values.mode : 'Spento'} · ${num(p.values.current)}°C`;
  if (p) return on ? 'Acceso' : 'Spento';
  const s = d.entities.find((e) => e.component === 'sensor' || e.component === 'binary_sensor');
  return s ? `${s.name ? s.name + ' ' : ''}${valoreSensore(s)}` : '';
}

function tessera(d) {
  const p = principale(d);
  const on = !!p && d.online && acceso(p);
  const tipo = p?.component || d.entities[0]?.component;
  const n = stato.timers.filter((t) => d.entities.some((e) => e.id === t.entity)).length
    + stato.programs.filter((x) => x.enabled && d.entities.some((e) => e.id === x.entity)).length;
  return `
    <article class="tessera ${on ? 'on' : ''} ${d.online ? '' : 'offline'}">
      <span class="icona">${svg(ICONE[tipo] || ICONE.sensor)}</span>
      <span class="testo">
        <button type="button" class="apri" data-apri="${esc(d.id)}">${esc(d.name)}</button>
        <small>${esc(riassunto(d, p))}${n ? ` · ⏱ ${n}` : ''}</small>
      </span>
      ${p ? `<button class="switch" role="switch" aria-checked="${on}" aria-label="${on ? 'Spegni' : 'Accendi'} ${esc(d.name)}"
        ${d.online ? '' : 'disabled'} data-e="${esc(p.id)}" data-f="${p.component === 'climate' ? 'power' : 'state'}"
        data-v="${on ? 'off' : 'on'}"><span></span></button>` : ''}
    </article>`;
}

// ---- scheda del dispositivo ----

function dettaglio(d) {
  const p = principale(d);
  const ents = [...d.entities].sort((a, b) => ORDINE[a.component] - ORDINE[b.component]);
  // per prese e luci il comando principale diventa il pulsante grande in alto
  const grande = p && p.component !== 'climate';
  const on = grande && acceso(p);
  const righe = ents.filter((e) => !(grande && e === p)).map((e) => {
    if (e.component === 'climate') return climate(e, d.online);
    if (e.component === 'switch' || e.component === 'light') return interruttore(e, d.online);
    return sensore(e);
  }).join('');
  const prog = programmabili(d);
  const pannelli = prog.map((e) => pannello(e, prog.length > 1 ? `Timer e programmi · ${e.name || 'Interruttore'}` : 'Timer e programmi')).join('');
  return `
    ${grande ? `
    <div class="hero">
      <button class="power enorme" ${d.online ? '' : 'disabled'} data-e="${esc(p.id)}" data-f="state" data-v="${on ? 'off' : 'on'}"
        aria-pressed="${on}" aria-label="${on ? 'Spegni' : 'Accendi'}">${svg(POWER)}</button>
      <span>${on ? 'Acceso' : 'Spento'}</span>
    </div>` : ''}
    ${righe ? `<section class="card">${righe}</section>` : ''}
    ${pannelli ? `<section class="card">${pannelli}</section>` : ''}`;
}

// ---- timer e programmi ----

const GIORNI = [[1, 'Lu'], [2, 'Ma'], [3, 'Me'], [4, 'Gi'], [5, 'Ve'], [6, 'Sa'], [0, 'Do']];
const NOMI_GIORNI = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];
const aperti = new Set();  // pannelli aperti, per non chiuderli quando arrivano aggiornamenti

function quando(iso) {
  const d = new Date(iso);
  const hm = d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  const giorni = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
  if (giorni === 0) return `oggi ${hm}`;
  if (giorni === 1) return `domani ${hm}`;
  return `${d.toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short' })} ${hm}`;
}

function giorniTesto(days) {
  const k = days.join();
  if (k === '0,1,2,3,4,5,6') return 'Tutti i giorni';
  if (k === '1,2,3,4,5') return 'Lun–Ven';
  if (k === '0,6') return 'Sab e Dom';
  return [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((g) => NOMI_GIORNI[g]).join(', ');
}

function pannello(e, titolo) {
  const timers = stato.timers.filter((t) => t.entity === e.id).sort((a, b) => a.at.localeCompare(b.at));
  const progs = stato.programs.filter((p) => p.entity === e.id);
  const sig = JSON.stringify([titolo, timers, progs]);
  const n = timers.length + progs.filter((p) => p.enabled).length;
  return `
    <details class="prog" data-pann="${esc(e.id)}" data-sig="${esc(sig)}" ${aperti.has(e.id) ? 'open' : ''}>
      <summary>${esc(titolo)}<span class="conta">${n ? `${n} attiv${n === 1 ? 'o' : 'i'}` : ''}</span></summary>

      <h3>Timer</h3>
      ${timers.length ? `<ul>${timers.map((t) => `
        <li><span><b>${t.action === 'on' ? 'Accende' : 'Spegne'}</b> ${quando(t.at)}</span>
          <button type="button" class="x" data-del="timers/${t.id}" aria-label="Elimina timer">✕</button></li>`).join('')}</ul>` : ''}
      <div class="rapidi">
        ${[30, 60, 120].map((m) => `<button type="button" data-quick="${m}" data-e="${esc(e.id)}">Spegni tra ${m < 60 ? m + ' min' : m / 60 + ' h'}</button>`).join('')}
      </div>
      <form class="f-timer" data-e="${esc(e.id)}">
        <select name="azione" aria-label="Azione"><option value="on">Accendi</option><option value="off">Spegni</option></select>
        <select name="tipo" aria-label="Quando"><option value="alle">alle</option><option value="tra">tra</option></select>
        <input name="ora" type="time" required aria-label="Ora">
        <input name="minuti" type="number" min="1" max="10080" value="60" hidden aria-label="Minuti"><span class="min" hidden>min</span>
        <button>Aggiungi</button>
      </form>

      <h3>Programmi settimanali</h3>
      ${progs.length ? `<ul>${progs.map((p) => `
        <li class="${p.enabled ? '' : 'spento'}"><span><b>${giorniTesto(p.days)}</b> ${p.on}${p.off ? ` → ${p.off}` : ' (solo accensione)'}</span>
          <span class="azioni">
            <button type="button" class="switch piccolo" role="switch" aria-checked="${p.enabled}" data-prog="${p.id}" aria-label="Attivo"><span></span></button>
            <button type="button" class="x" data-del="programs/${p.id}" aria-label="Elimina programma">✕</button>
          </span></li>`).join('')}</ul>` : ''}
      <form class="f-prog" data-e="${esc(e.id)}">
        <div class="giorni" role="group" aria-label="Giorni">
          ${GIORNI.map(([g, nome]) => `<button type="button" data-day="${g}" aria-pressed="${g >= 1 && g <= 5}">${nome}</button>`).join('')}
        </div>
        <label>Accendi <input name="on" type="time" required value="06:30"></label>
        <label>Spegni <input name="off" type="time" value="08:00"></label>
        <button>Aggiungi</button>
      </form>
    </details>`;
}

// Entità con il pannello: il termostato se c'è, altrimenti ogni luce/interruttore del dispositivo
function programmabili(d) {
  const ents = d.entities.filter((e) => e.schedulable);
  const clima = ents.filter((e) => e.component === 'climate');
  return clima.length ? clima : ents;
}

const ORDINE = { climate: 0, light: 1, switch: 2, sensor: 3, binary_sensor: 4 };

function disegna() {
  conn.textContent = stato.mqtt ? 'Collegato' : 'Broker non raggiungibile';
  conn.classList.toggle('ko', !stato.mqtt);
  const admin = stato.me?.role === 'admin';
  utente.textContent = stato.me?.email || '';
  gestione.hidden = !admin;
  if (!stato.devices.length) {
    const msg = !stato.mqtt ? 'In attesa del broker MQTT…'
      : admin ? 'Nessun dispositivo approvato. I nuovi dispositivi compaiono in <a href="/admin.html">Gestione</a>, dove puoi approvarli.'
        : 'Nessun dispositivo assegnato al tuo account. Chiedi all’amministratore.';
    metti(lista, `<p class="vuoto">${msg}</p>`);
    return;
  }
  metti(lista, stato.devices.map(tessera).join(''));
  if (apertoId) disegnaScheda();
}

// Rimpiazza il contenuto solo se è cambiato: ogni rimpiazzo distrugge i pulsanti (e il loro focus)
function metti(el, html) {
  if (el.dataset.html === html) return false;
  el.innerHTML = html;
  el.dataset.html = html;
  return true;
}

// Se un aggiornamento arriva mentre il dito è sul pulsante, il pulsante sparirebbe a metà tocco
// e il clic andrebbe perso: si aspetta che il dito si alzi.
let premuto = 0;  // momento in cui il dito si è appoggiato (0 = alzato)
let daDisegnare = false;
function disegnaQuandoLibero() {
  if (premuto && performance.now() - premuto < 2000) daDisegnare = true;  // oltre 2 s: il rilascio è andato perso
  else disegna();
}
document.addEventListener('pointerdown', () => { premuto = performance.now(); }, true);
for (const tipo of ['pointerup', 'pointercancel']) {
  document.addEventListener(tipo, () => {
    premuto = 0;
    if (daDisegnare) { daDisegnare = false; setTimeout(disegna); }  // dopo il "click", che arriva subito dopo
  }, true);
}

const scheda = document.getElementById('scheda');
const corpoScheda = document.getElementById('scheda-corpo');
let apertoId = null;

function disegnaScheda() {
  const d = stato.devices.find((x) => x.id === apertoId);
  if (!d) return void (scheda.open && scheda.close());  // dispositivo rimosso o non più assegnato
  document.getElementById('scheda-titolo').textContent = d.name;
  const st = document.getElementById('scheda-stato');
  st.textContent = d.online ? 'Online' : 'Offline';
  st.classList.toggle('ko', !d.online);
  // i pannelli non cambiati restano gli stessi elementi: non si perde quello che si sta compilando
  const vecchi = new Map([...corpoScheda.querySelectorAll('.prog')].map((p) => [p.dataset.pann, p]));
  if (!metti(corpoScheda, dettaglio(d))) return;
  for (const nuovo of corpoScheda.querySelectorAll('.prog')) {
    const v = vecchi.get(nuovo.dataset.pann);
    if (v && v.dataset.sig === nuovo.dataset.sig) nuovo.replaceWith(v);
  }
}

// La scheda è una voce della cronologia: il tasto/gesto "indietro" del telefono la chiude
function apri(id) {
  apertoId = id;
  metti(corpoScheda, '');
  disegnaScheda();
  scheda.showModal();
  corpoScheda.scrollTop = 0;
  history.pushState({ scheda: id }, '');
}
scheda.addEventListener('close', () => {
  apertoId = null;
  if (history.state?.scheda) history.back();
});
addEventListener('popstate', () => { if (scheda.open) scheda.close(); });

// ---- eventi (elenco e scheda) ----

let invioTarget = null;
let ripristino = null;
document.addEventListener('click', (ev) => {
  if (ev.target === scheda) return scheda.close();  // clic sullo sfondo scuro
  const b = ev.target.closest('button');
  if (!b || b.disabled) return;
  if (b.dataset.apri) return apri(b.dataset.apri);
  if (b.hasAttribute('data-chiudi')) return scheda.close();
  const id = b.dataset.e;
  if (b.dataset.day) return b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true');
  if (b.dataset.del) return api('DELETE', `/api/${b.dataset.del}`);
  if (b.dataset.quick) return api('POST', '/api/timers', { entity: id, action: 'off', minutes: Number(b.dataset.quick) });
  if (b.dataset.prog) {
    const p = stato.programs.find((x) => x.id === b.dataset.prog);
    return api('POST', '/api/programs', { ...p, enabled: !p.enabled });
  }
  if (b.dataset.step) {  // +/-: aggiorna subito a video, invia dopo una breve pausa
    const e = stato.devices.flatMap((d) => d.entities).find((x) => x.id === id);
    const { min, max, step } = e.options;
    const attuale = Number(inAttesa.get(id) ?? e.values.target ?? min);
    const nuovo = Math.min(max, Math.max(min, Math.round((attuale + step * Number(b.dataset.step)) / step) * step));
    inAttesa.set(id, nuovo);
    disegna();
    clearTimeout(invioTarget);
    clearTimeout(ripristino);
    invioTarget = setTimeout(async () => {
      await comando(id, 'target', nuovo);
      ripristino = setTimeout(() => { inAttesa.delete(id); disegna(); }, 3000);  // poi torna a mostrare il valore del dispositivo
    }, 700);
    return;
  }
  if (!b.dataset.f) return;  // pulsanti "Aggiungi" dei moduli: li gestisce submit
  comando(id, b.dataset.f, b.dataset.v);
});

document.addEventListener('toggle', (ev) => {
  const p = ev.target.dataset?.pann;
  if (p) ev.target.open ? aperti.add(p) : aperti.delete(p);
}, true);  // "toggle" non risale: si ascolta in fase di cattura

document.addEventListener('change', (ev) => {  // "tra X min" / "alle HH:MM": mostra il campo giusto
  const f = ev.target.closest('.f-timer');
  if (!f || ev.target.name !== 'tipo') return;
  const tra = f.tipo.value === 'tra';
  f.ora.hidden = tra; f.ora.required = !tra;
  f.minuti.hidden = !tra; f.querySelector('.min').hidden = !tra;
});

document.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const entity = f.dataset.e;
  if (f.classList.contains('f-timer')) {
    const corpo = { entity, action: f.azione.value };  // "action" sarebbe l'attributo del form
    if (f.tipo.value === 'tra') {
      corpo.minutes = Number(f.minuti.value);
    } else {  // prossima volta che sarà quell'ora: oggi, o domani se è già passata
      const [h, m] = f.ora.value.split(':').map(Number);
      const at = new Date();
      at.setHours(h, m, 0, 0);
      if (at <= new Date()) at.setDate(at.getDate() + 1);
      corpo.at = at.toISOString();
    }
    await api('POST', '/api/timers', corpo);
  } else if (f.classList.contains('f-prog')) {
    const days = [...f.querySelectorAll('[data-day][aria-pressed="true"]')].map((b) => Number(b.dataset.day));
    await api('POST', '/api/programs', { entity, days, on: f.on.value, off: f.off.value || null });
  }
});

async function collega() {
  // prima una richiesta normale: EventSource non dice perché fallisce (es. utente non autorizzato)
  try {
    const r = await fetch('/api/devices', { redirect: 'manual' });
    if (r.type === 'opaqueredirect') return location.reload();  // sessione Cloudflare scaduta: rifà il login
    if (!r.ok) {
      metti(lista, `<p class="vuoto">${esc((await r.json().catch(() => ({}))).error || `Accesso non riuscito (HTTP ${r.status})`)}</p>`);
      conn.textContent = 'Accesso negato';
      conn.classList.add('ko');
      return;
    }
  } catch {
    conn.textContent = 'Server non raggiungibile';
    conn.classList.add('ko');
    return void setTimeout(collega, 5000);
  }
  const es = new EventSource('/api/events');
  es.onmessage = (m) => { stato = JSON.parse(m.data); disegnaQuandoLibero(); };
  es.onerror = () => {
    conn.textContent = 'Server non raggiungibile';
    conn.classList.add('ko');
    // dietro Cloudflare un errore (server riavviato, login scaduto) chiude EventSource per sempre: si ricomincia
    if (es.readyState === EventSource.CLOSED) setTimeout(collega, 5000);
  };
}
collega();
