// Timer (azione singola a un'ora precisa) e programmi settimanali.
// Funzioni pure: nessun MQTT, nessun file. Gli orari sono nel fuso del PC che fa girare il server.

const MAX_PER_DISPOSITIVO = 10;
const RITARDO_MAX_MS = 15 * 60 * 1000;  // timer non eseguiti (broker giù) vengono riprovati per 15 minuti, poi scartati
const ORA = /^([01]\d|2[0-3]):[0-5]\d$/;

const minuti = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

function errore(msg) {
  const e = new Error(msg);
  e.utente = true;  // messaggio da mostrare nella pagina
  return e;
}

// { entity, action, at (ISO) } oppure { entity, action, minutes }
function validaTimer(dati, quanti, ora = Date.now()) {
  if (!['on', 'off'].includes(dati.action)) throw errore('azione non valida');
  if (quanti >= MAX_PER_DISPOSITIVO) throw errore(`massimo ${MAX_PER_DISPOSITIVO} timer per dispositivo`);
  let at;
  if (dati.minutes !== undefined) {
    const m = Number(dati.minutes);
    if (!Number.isInteger(m) || m < 1 || m > 7 * 24 * 60) throw errore('durata non valida (da 1 minuto a 7 giorni)');
    at = ora + m * 60000;
  } else {
    at = Date.parse(dati.at);
    if (!Number.isFinite(at) || at <= ora) throw errore('orario già passato o non valido');
    if (at > ora + 366 * 24 * 3600 * 1000) throw errore('orario troppo lontano');
  }
  return { entity: dati.entity, action: dati.action, at: new Date(at).toISOString() };
}

// { entity, days: [0..6] (0 = domenica), on: "HH:MM", off: "HH:MM" | null, enabled }
function validaProgramma(dati, quanti) {
  const days = [...new Set(dati.days || [])].map(Number).sort();
  if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw errore('scegli almeno un giorno');
  if (!ORA.test(dati.on || '')) throw errore('ora di accensione non valida');
  const off = dati.off || null;
  if (off !== null && !ORA.test(off)) throw errore('ora di spegnimento non valida');
  if (off === dati.on) throw errore('accensione e spegnimento coincidono');
  if (quanti >= MAX_PER_DISPOSITIVO) throw errore(`massimo ${MAX_PER_DISPOSITIVO} programmi per dispositivo`);
  return { entity: dati.entity, days, on: dati.on, off, enabled: dati.enabled !== false };
}

// Eventi dei programmi con minuto in (da, a]: [{ entity, action, programma }]
// Lo spegnimento prima dell'accensione (es. 22:00-06:00) cade il giorno dopo.
function eventiProgrammi(programmi, da, a) {
  const eventi = [];
  // ponytail: scansione minuto per minuto, al massimo RITARDO_MAX_MS di recupero: pochi cicli anche dopo un blocco
  const inizio = Math.max(da, a - RITARDO_MAX_MS);
  for (let t = Math.floor(inizio / 60000) * 60000 + 60000; t <= a; t += 60000) {
    const d = new Date(t);
    const giorno = d.getDay();
    const ieri = (giorno + 6) % 7;
    const hm = d.getHours() * 60 + d.getMinutes();
    for (const p of programmi) {
      if (!p.enabled) continue;
      if (p.days.includes(giorno) && minuti(p.on) === hm) eventi.push({ entity: p.entity, action: 'on', programma: p.id });
      if (p.off !== null && minuti(p.off) === hm) {
        const giornoInizio = minuti(p.off) > minuti(p.on) ? giorno : ieri;
        if (p.days.includes(giornoInizio)) eventi.push({ entity: p.entity, action: 'off', programma: p.id });
      }
    }
  }
  return eventi;
}

// Divide i timer in: da eseguire ora, scaduti da troppo (da scartare), futuri
function timerDovuti(timers, ora) {
  const dovuti = [], scaduti = [], futuri = [];
  for (const t of timers) {
    const at = Date.parse(t.at);
    if (at > ora) futuri.push(t);
    else if (ora - at > RITARDO_MAX_MS) scaduti.push(t);
    else dovuti.push(t);
  }
  return { dovuti, scaduti, futuri };
}

module.exports = { validaTimer, validaProgramma, eventiProgrammi, timerDovuti, MAX_PER_DISPOSITIVO };
