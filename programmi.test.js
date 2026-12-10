// npm test — orari in ora locale (new Date(anno, mese, giorno, ...)), come li usa il server
const test = require('node:test');
const assert = require('node:assert');
const { validaTimer, validaProgramma, eventiProgrammi, timerDovuti } = require('./programmi');

const ora = (g, h, m) => new Date(2026, 11, g, h, m).getTime();  // dicembre 2026: il 7 è lunedì
// come il server: un controllo ogni 15 secondi
const simula = (progs, da, a) => { const ev = []; for (let t = da; t < a; t += 15000) ev.push(...eventiProgrammi(progs, t, t + 15000)); return ev; };
const prog = (extra) => ({ id: 'p', entity: 'e', days: [1, 2, 3, 4, 5], on: '06:30', off: '08:00', enabled: true, ...extra });

test('timer: tra X minuti e alle HH:MM', () => {
  const adesso = ora(7, 10, 0);
  assert.equal(validaTimer({ entity: 'e', action: 'off', minutes: 90 }, 0, adesso).at, new Date(ora(7, 11, 30)).toISOString());
  assert.equal(validaTimer({ entity: 'e', action: 'on', at: new Date(ora(8, 6, 30)).toISOString() }, 0, adesso).action, 'on');
  assert.throws(() => validaTimer({ entity: 'e', action: 'on', at: new Date(ora(7, 9, 0)).toISOString() }, 0, adesso), /passato/);
  assert.throws(() => validaTimer({ entity: 'e', action: 'boh', minutes: 5 }, 0, adesso));
  assert.throws(() => validaTimer({ entity: 'e', action: 'on', minutes: 0 }, 0, adesso));
  assert.throws(() => validaTimer({ entity: 'e', action: 'on', minutes: 5 }, 10, adesso), /massimo 10/);
});

test('programma: validazione', () => {
  assert.deepEqual(validaProgramma({ entity: 'e', days: [5, 1, 1], on: '06:30', off: '' }, 0),
    { entity: 'e', days: [1, 5], on: '06:30', off: null, enabled: true });
  assert.throws(() => validaProgramma({ entity: 'e', days: [], on: '06:30' }, 0), /giorno/);
  assert.throws(() => validaProgramma({ entity: 'e', days: [7], on: '06:30' }, 0));
  assert.throws(() => validaProgramma({ entity: 'e', days: [1], on: '24:00' }, 0));
  assert.throws(() => validaProgramma({ entity: 'e', days: [1], on: '06:30', off: '06:30' }, 0));
  assert.throws(() => validaProgramma({ entity: 'e', days: [1], on: '06:30' }, 10), /massimo 10/);
});

test('programma: accende e spegne solo nei giorni scelti', () => {
  const lun = simula([prog()], ora(7, 6, 0), ora(7, 9, 0));
  assert.deepEqual(lun.map((e) => e.action), ['on', 'off']);
  assert.deepEqual(simula([prog()], ora(13, 6, 0), ora(13, 9, 0)), []);  // domenica
  assert.deepEqual(simula([prog({ enabled: false })], ora(7, 6, 0), ora(7, 9, 0)), []);
});

test('programma che passa la mezzanotte: lo spegnimento è il giorno dopo', () => {
  const p = prog({ days: [5], on: '22:00', off: '06:00' });  // solo venerdì sera
  assert.deepEqual(simula([p], ora(11, 21, 0), ora(11, 23, 0)).map((e) => e.action), ['on']);  // ven
  assert.deepEqual(simula([p], ora(12, 5, 0), ora(12, 7, 0)).map((e) => e.action), ['off']);   // sab mattina
  assert.deepEqual(simula([p], ora(11, 5, 0), ora(11, 7, 0)), []);  // ven mattina: giovedì non è nel programma
});

test('ogni evento una volta sola, anche con controlli ravvicinati', () => {
  const t1 = ora(7, 6, 29) + 50000, t2 = ora(7, 6, 30) + 5000, t3 = ora(7, 6, 30) + 20000;
  const eventi = [...eventiProgrammi([prog()], t1, t2), ...eventiProgrammi([prog()], t2, t3)];
  assert.equal(eventi.length, 1);
});

test('dopo un blocco lungo non recupera eventi vecchi di oltre 15 minuti', () => {
  assert.deepEqual(eventiProgrammi([prog()], ora(7, 0, 0), ora(7, 8, 10)).map((e) => e.action), ['off']);
});

test('timer dovuti, scaduti e futuri', () => {
  const t = (h, m) => ({ at: new Date(ora(7, h, m)).toISOString() });
  const r = timerDovuti([t(10, 0), t(9, 50), t(9, 30), t(10, 5)], ora(7, 10, 0));
  assert.equal(r.dovuti.length, 2);
  assert.equal(r.scaduti.length, 1);
  assert.equal(r.futuri.length, 1);
});
