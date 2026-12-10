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

## Sicurezza

Il server non ha ancora un login: di default ascolta solo su `127.0.0.1`. Non esporlo in rete finché l'accesso non è protetto.
Le credenziali MQTT stanno solo in `.env`, escluso da git.
