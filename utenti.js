// Utenti, ruoli e permessi. Funzioni pure: i dati arrivano da server.js (data/stato.json).
// Utente salvato: { email, role: 'admin' | 'user', devices: [id dispositivo, ...] }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normalizza = (email) => String(email || '').trim().toLowerCase();

function errore(msg) {
  const e = new Error(msg);
  e.utente = true;
  return e;
}

// Chi è questa email per l'app: null = non autorizzato. ADMIN_EMAIL è sempre admin (nessuno resta chiuso fuori).
function utenteDa(email, utenti, adminEmail) {
  const e = normalizza(email);
  if (!e) return null;
  if (e === normalizza(adminEmail)) return { email: e, role: 'admin', devices: [] };
  return utenti.find((u) => u.email === e) || null;
}

function validaUtente(dati, dispositiviNoti) {
  const email = normalizza(dati.email);
  if (!EMAIL.test(email)) throw errore('email non valida');
  if (!['admin', 'user'].includes(dati.role)) throw errore('ruolo non valido');
  const devices = [...new Set(dati.devices || [])].map(String);
  const ignoti = devices.filter((d) => !dispositiviNoti.has(d));
  if (ignoti.length) throw errore(`dispositivo sconosciuto: ${ignoti[0]}`);
  return { email, role: dati.role, devices };
}

// Un admin vede tutti i dispositivi approvati; un utente solo quelli approvati e assegnati a lui
function puoUsare(utente, deviceId, approvati) {
  if (!utente || !approvati.has(deviceId)) return false;
  return utente.role === 'admin' || utente.devices.includes(deviceId);
}

module.exports = { utenteDa, validaUtente, puoUsare, normalizza };
