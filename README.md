# mqtt-webapp

Pagina web per comandare dispositivi ESP32 via MQTT: termostati, luci, prese.
I dispositivi compaiono da soli se pubblicano un annuncio **MQTT discovery** (lo stesso formato di Home Assistant).

## Avvio

Serve Node.js 22 o più recente.

```sh
npm install
cp .env.example .env   # poi compila indirizzo, utente e password del broker
npm start              # apre la pagina su http://127.0.0.1:8080
npm test
```

## Come funziona

- `server.js` si collega al broker, legge gli annunci `homeassistant/<tipo>/.../config` e lo stato dei dispositivi,
  serve la pagina e inoltra i comandi dopo averli controllati.
- La pagina riceve gli aggiornamenti con Server-Sent Events (`/api/events`) e invia i comandi con `POST /api/command`.
- Tipi gestiti: `climate`, `switch`, `light`, `sensor`, `binary_sensor`.

## Timer e programmi

Per ogni termostato (o luce/interruttore) si possono impostare fino a 10 timer e 10 programmi settimanali.
Li esegue il server, anche a pagina chiusa, con l'orario del PC su cui gira.

- **Timer**: un'azione singola, "accendi alle 6:30" oppure "spegni tra 2 ore". Dopo l'esecuzione sparisce.
- **Programma**: giorni della settimana, ora di accensione e (facoltativa) ora di spegnimento.
  Se lo spegnimento è prima dell'accensione (es. 22:00 → 06:00) avviene il giorno dopo.
- Se il server o il broker sono fermi, al ritorno recupera solo gli eventi degli ultimi 15 minuti.

I dati sono salvati in `data/stato.json` (percorso modificabile con `DATA_FILE` nel `.env`).

## Utenti e permessi

- `ADMIN_EMAIL` (nel `.env`) è sempre amministratore. Gli altri utenti si aggiungono dalla pagina **Gestione** (`/admin.html`).
- **Admin**: vede tutti i dispositivi approvati, approva i nuovi, gestisce utenti e permessi.
- **Utente**: vede e comanda (timer e programmi compresi) solo i dispositivi che gli sono assegnati.
- Un dispositivo nuovo resta "in attesa" finché un admin non lo approva. "Rimuovi" lo nasconde e cancella
  i suoi timer e programmi; i messaggi sul broker non vengono toccati (Home Assistant continua a vederlo).

## Sicurezza

- Finché non c'è il login di Cloudflare Access, l'utente è quello del `.env` (`DEV_USER`, oppure `ADMIN_EMAIL`)
  e il server **si rifiuta di partire** se `HOST` non è `127.0.0.1`.
- Le modifiche sono accettate solo come JSON e dalla stessa origine (protezione contro richieste da altri siti).
- Le credenziali MQTT stanno solo in `.env`, escluso da git.
