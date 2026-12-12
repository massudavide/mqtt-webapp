// Pagina di gestione (solo admin): dispositivi da approvare/rimuovere, utenti e permessi.
const main = document.getElementById('admin');
const avviso = document.getElementById('avviso');
let dati = null;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function mostraAvviso(testo) {
  avviso.textContent = testo;
  avviso.hidden = false;
  clearTimeout(mostraAvviso.t);
  mostraAvviso.t = setTimeout(() => { avviso.hidden = true; }, 4000);
}

async function api(metodo, url, corpo) {
  try {
    const r = await fetch(url, { method: metodo, headers: { 'content-type': 'application/json' }, body: corpo && JSON.stringify(corpo), redirect: 'manual' });
    if (r.type === 'opaqueredirect' || r.status === 401) { location.reload(); return null; }  // login Cloudflare scaduto
    const j = await r.json().catch(() => ({}));
    if (!r.ok) mostraAvviso(j.error || `Operazione non riuscita (HTTP ${r.status})`);
    return r.ok ? j : null;
  } catch {
    mostraAvviso('Server non raggiungibile');
    return null;
  }
}

async function carica() {
  const r = await fetch('/api/admin');
  if (!r.ok) {
    main.innerHTML = `<p class="vuoto">${esc((await r.json().catch(() => ({}))).error || 'Accesso negato')}</p>`;
    return;
  }
  dati = await r.json();
  disegna();
}

function disegna() {
  const approvati = dati.devices.filter((d) => d.approved);
  const dispositivi = dati.devices.map((d) => `
    <li>
      <span><b>${esc(d.name)}</b>
        <small>${d.approved ? 'Approvato' : '<em class="nuovo">In attesa</em>'} · ${d.seen ? (d.online ? 'online' : 'offline') : 'non visto sul broker'}</small></span>
      ${d.approved
        ? `<button type="button" class="secondario" data-conferma data-rimuovi="${esc(d.id)}">Rimuovi</button>`
        : `<button type="button" class="primario" data-approva="${esc(d.id)}">Approva</button>`}
    </li>`).join('');

  const utenti = dati.users.map((u) => `
    <li class="utente-riga" data-email="${esc(u.email)}">
      <div class="testa">
        <b>${esc(u.email)}</b>
        <select data-ruolo aria-label="Ruolo di ${esc(u.email)}">
          <option value="user" ${u.role === 'user' ? 'selected' : ''}>Utente</option>
          <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option>
        </select>
        <button type="button" class="x" data-conferma data-elimina="${esc(u.email)}" aria-label="Elimina ${esc(u.email)}">✕</button>
      </div>
      ${u.role === 'admin' ? '<small>Gli admin vedono tutti i dispositivi approvati.</small>' : `
      <div class="permessi" role="group" aria-label="Dispositivi di ${esc(u.email)}">
        ${approvati.length ? approvati.map((d) => `
          <label><input type="checkbox" data-dev="${esc(d.id)}" ${u.devices.includes(d.id) ? 'checked' : ''}> ${esc(d.name)}</label>`).join('')
          : '<small>Approva prima un dispositivo.</small>'}
      </div>`}
    </li>`).join('');

  main.innerHTML = `
    <section class="card">
      <h2>Dispositivi</h2>
      <p class="nota">I dispositivi compaiono qui quando si annunciano via MQTT. Approvali per usarli; "Rimuovi" li nasconde e cancella i loro timer e programmi (Home Assistant non viene toccato).</p>
      ${dispositivi ? `<ul class="elenco">${dispositivi}</ul>` : '<p class="nota">Nessun dispositivo visto sul broker.</p>'}
    </section>
    <section class="card">
      <h2>Utenti</h2>
      <ul class="elenco">
        <li><span><b>${esc(dati.adminEmail)}</b><small>Amministratore principale (dal file .env)</small></span></li>
        ${utenti}
      </ul>
      <form class="nuovo-utente">
        <input name="email" type="email" required placeholder="email@esempio.it" aria-label="Email del nuovo utente" autocomplete="off">
        <select name="ruolo" aria-label="Ruolo"><option value="user">Utente</option><option value="admin">Admin</option></select>
        <button class="primario">Aggiungi</button>
      </form>
    </section>`;
}

const utente = (email) => dati.users.find((u) => u.email === email);

async function salvaUtente(u) {
  if (await api('POST', '/api/admin/users', u)) await carica();
}

main.addEventListener('click', async (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  // azioni distruttive: il primo tocco chiede conferma, il secondo esegue
  if (b.hasAttribute('data-conferma') && !b.dataset.armato) {
    b.dataset.armato = '1';
    b.dataset.testo = b.textContent;
    b.textContent = 'Confermi?';
    b.classList.add('pericolo');
    setTimeout(() => { if (b.isConnected) { delete b.dataset.armato; b.textContent = b.dataset.testo; b.classList.remove('pericolo'); } }, 3000);
    return;
  }
  if (b.dataset.approva) {
    if (await api('POST', '/api/admin/devices', { id: b.dataset.approva, approved: true })) carica();
  } else if (b.dataset.rimuovi) {
    if (await api('POST', '/api/admin/devices', { id: b.dataset.rimuovi, approved: false })) carica();
  } else if (b.dataset.elimina) {
    if (await api('DELETE', `/api/admin/users/${encodeURIComponent(b.dataset.elimina)}`)) carica();
  }
});

main.addEventListener('change', (ev) => {
  const riga = ev.target.closest('.utente-riga');
  if (!riga) return;
  // si legge tutto dalla riga a video, non da "dati": con due clic rapidi "dati" non è ancora aggiornato
  // e il secondo salvataggio cancellerebbe il primo
  const u = { ...utente(riga.dataset.email), role: riga.querySelector('[data-ruolo]').value };
  const caselle = riga.querySelectorAll('[data-dev]');
  if (caselle.length) u.devices = [...caselle].filter((c) => c.checked).map((c) => c.dataset.dev);
  salvaUtente(u);
});

main.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const f = ev.target;
  salvaUtente({ email: f.email.value, role: f.ruolo.value, devices: [] });
});

carica();
