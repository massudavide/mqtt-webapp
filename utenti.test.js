// npm test — chi può vedere e comandare cosa
const test = require('node:test');
const assert = require('node:assert');
const { utenteDa, validaUtente, puoUsare } = require('./utenti');

const UTENTI = [
  { email: 'mario@example.com', role: 'user', devices: ['termo1'] },
  { email: 'anna@example.com', role: 'admin', devices: [] },
];
const APPROVATI = new Set(['termo1', 'luce1']);

test('ADMIN_EMAIL è sempre admin, anche se non è nella lista', () => {
  assert.equal(utenteDa(' Capo@Example.com ', UTENTI, 'capo@example.com').role, 'admin');
});

test('email sconosciuta o vuota: nessun accesso', () => {
  assert.equal(utenteDa('estraneo@example.com', UTENTI, 'capo@example.com'), null);
  assert.equal(utenteDa('', UTENTI, ''), null);  // senza ADMIN_EMAIL nessuno diventa admin per sbaglio
  assert.equal(utenteDa(undefined, UTENTI, undefined), null);
});

test('utente: solo i dispositivi assegnati e approvati', () => {
  const mario = utenteDa('MARIO@example.com', UTENTI, 'capo@example.com');
  assert.equal(puoUsare(mario, 'termo1', APPROVATI), true);
  assert.equal(puoUsare(mario, 'luce1', APPROVATI), false);            // non assegnato
  assert.equal(puoUsare(mario, 'termo1', new Set(['luce1'])), false);  // assegnato ma rimosso
});

test('admin: tutti gli approvati, nessuno di quelli in attesa', () => {
  const anna = utenteDa('anna@example.com', UTENTI, 'capo@example.com');
  assert.equal(puoUsare(anna, 'luce1', APPROVATI), true);
  assert.equal(puoUsare(anna, 'nuovo', APPROVATI), false);
  assert.equal(puoUsare(null, 'luce1', APPROVATI), false);
});

test('validazione utente', () => {
  const noti = new Set(['termo1']);
  assert.deepEqual(validaUtente({ email: ' Luca@Example.com', role: 'user', devices: ['termo1', 'termo1'] }, noti),
    { email: 'luca@example.com', role: 'user', devices: ['termo1'] });
  assert.throws(() => validaUtente({ email: 'non-email', role: 'user' }, noti), /email/);
  assert.throws(() => validaUtente({ email: 'a@b.it', role: 'root' }, noti), /ruolo/);
  assert.throws(() => validaUtente({ email: 'a@b.it', role: 'user', devices: ['boh'] }, noti), /sconosciuto/);
});
