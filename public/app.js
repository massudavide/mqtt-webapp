// Pagina: riceve lo stato dal server (SSE) e manda i comandi con POST /api/command.
const lista = document.getElementById('lista');
const conn = document.getElementById('conn');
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

async function comando(entity, field, value) {
  try {
    const r = await fetch('/api/command', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entity, field, value }),
    });
    if (!r.ok) mostraAvviso((await r.json()).error || 'Comando non riuscito');
  } catch {
    mostraAvviso('Server non raggiungibile');
  }
}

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
      <button class="power" ${dis} data-e="${e.id}" data-f="power" data-v="${acceso ? 'off' : 'on'}"
        aria-pressed="${acceso}" aria-label="${acceso ? 'Spegni' : 'Accendi'}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v8M6.3 6.6a8 8 0 1 0 11.4 0"/></svg>
      </button>
    </div>
    ${e.commands.includes('target') ? `
    <div class="riga">
      <span>Temperatura</span>
      <div class="passo">
        <button ${dis} data-e="${e.id}" data-step="-1" aria-label="Diminuisci">−</button>
        <output>${num(target)}°</output>
        <button ${dis} data-e="${e.id}" data-step="1" aria-label="Aumenta">+</button>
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
        ${valori.map((m) => `<button ${dis} data-e="${e.id}" data-f="${campo}" data-v="${esc(m)}"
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
        data-e="${e.id}" data-f="state" data-v="${on ? 'off' : 'on'}"><span></span></button>
    </div>`;
}

function sensore(e) {
  let val = e.values.value ?? e.values.state;
  if (val == null) {
    val = '–';  // nessun dato ancora: non mostrare "Chiuso"/"No" a caso
  } else if (e.component === 'binary_sensor') {
    const on = String(val) === String(e.stateOn) || val === 1 || val === '1';
    val = e.deviceClass === 'opening' ? (on ? 'Aperto' : 'Chiuso') : (on ? 'Sì' : 'No');
  } else if (typeof val === 'number') {
    val = num(val) + (e.unit ? ` ${e.unit}` : '');
  } else if (val != null && e.unit) {
    val = `${val} ${e.unit}`;
  }
  return `<div class="riga info"><span>${esc(e.name || 'Sensore')}</span><span>${esc(val ?? '–')}</span></div>`;
}

const ORDINE = { climate: 0, light: 1, switch: 2, sensor: 3, binary_sensor: 4 };

function disegna() {
  conn.textContent = stato.mqtt ? 'Collegato' : 'Broker non raggiungibile';
  conn.classList.toggle('ko', !stato.mqtt);
  if (!stato.devices.length) {
    lista.innerHTML = `<p class="vuoto">${stato.mqtt ? 'Nessun dispositivo trovato. I dispositivi compaiono qui quando si annunciano via MQTT.' : 'In attesa del broker MQTT…'}</p>`;
    return;
  }
  lista.innerHTML = stato.devices.map((d) => {
    const ents = [...d.entities].sort((a, b) => ORDINE[a.component] - ORDINE[b.component]);
    const corpo = ents.map((e) => {
      if (e.component === 'climate') return climate(e, d.online);
      if (e.component === 'switch' || e.component === 'light') return interruttore(e, d.online);
      return sensore(e);
    }).join('');
    return `
      <section class="card ${d.online ? '' : 'offline'}" aria-label="${esc(d.name)}">
        <h2>${esc(d.name)}<span class="stato">${d.online ? 'Online' : 'Offline'}</span></h2>
        ${corpo}
      </section>`;
  }).join('');
}

// ---- eventi ----

let invioTarget = null;
lista.addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b || b.disabled) return;
  const id = b.dataset.e;
  if (b.dataset.step) {  // +/-: aggiorna subito a video, invia dopo una breve pausa
    const e = stato.devices.flatMap((d) => d.entities).find((x) => x.id === id);
    const { min, max, step } = e.options;
    const attuale = Number(inAttesa.get(id) ?? e.values.target ?? min);
    const nuovo = Math.min(max, Math.max(min, Math.round((attuale + step * Number(b.dataset.step)) / step) * step));
    inAttesa.set(id, nuovo);
    disegna();
    clearTimeout(invioTarget);
    invioTarget = setTimeout(async () => {
      await comando(id, 'target', nuovo);
      setTimeout(() => { inAttesa.delete(id); disegna(); }, 3000);  // poi torna a mostrare il valore del dispositivo
    }, 700);
    return;
  }
  comando(id, b.dataset.f, b.dataset.v);
});

function collega() {
  const es = new EventSource('/api/events');
  es.onmessage = (m) => { stato = JSON.parse(m.data); disegna(); };
  es.onerror = () => { conn.textContent = 'Server non raggiungibile'; conn.classList.add('ko'); };
}
collega();
