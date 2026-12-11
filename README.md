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

### Con Docker

```sh
cp .env.example .env        # compila broker, ADMIN_EMAIL e (per l'accesso da fuori) CF_TEAM_DOMAIN/CF_AUD
docker compose up -d --build
docker compose logs -f      # log del server
```

Il container riparte da solo (anche quando si riavvia Docker) e tiene i dati in `./data`.
Dentro il container `HOST` è sempre `0.0.0.0`, quindi serve Cloudflare Access configurato:
senza, il server si rifiuta di partire. Il fuso orario è `Europe/Rome` (lo usano i programmi settimanali).
Dopo una modifica al codice: `docker compose up -d --build`.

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

## Nuovi dispositivi

Vedi [GUIDA-ESP32.md](GUIDA-ESP32.md): cosa deve pubblicare un ESP32 per comparire da solo, con uno sketch d'esempio.

## Accesso da fuori (Cloudflare Access)

1. Nel tunnel Cloudflare aggiungi un host pubblico (es. `mqtt.tuodominio`) che punta a `http://IP-DEL-PC:8080`.
2. In Zero Trust → Access crea un'applicazione per quell'host con una policy "email" per chi può entrare.
3. Nel `.env` metti `CF_TEAM_DOMAIN` (es. `tuoteam.cloudflareaccess.com`) e `CF_AUD` (Application Audience tag).

Il server verifica la firma del token `Cf-Access-Jwt-Assertion` di ogni richiesta e usa l'email contenuta.
Per aggiungere un utente: inserisci la sua email **sia** nella policy di Cloudflare **sia** in Gestione.

## Sicurezza

- Senza `CF_TEAM_DOMAIN`/`CF_AUD` l'utente è quello del `.env` (`DEV_USER`, oppure `ADMIN_EMAIL`)
  e il server **si rifiuta di partire** se `HOST` non è `127.0.0.1`.
- Con Cloudflare attivo ogni richiesta senza token valido riceve 403, anche da rete locale.
- Senza Cloudflare il server risponde solo a `localhost`, `127.0.0.1` e `[::1]`: un sito esterno
  che fa puntare il suo dominio a questo PC ("DNS rebinding") riceve 403.
- Le modifiche sono accettate solo come JSON e dalla stessa origine (protezione contro richieste da altri siti).
- Content-Security-Policy rigida: le pagine eseguono solo i propri file JS, quindi un nome o un id
  malevolo arrivato via MQTT non può eseguire codice nel browser.
- Gli errori imprevisti finiscono nel log del server; la pagina riceve solo "errore interno".
- Le credenziali MQTT stanno solo in `.env`, escluso da git.
- Sul broker un utente MQTT per ogni scheda, con le regole di EMQX: vedi
  [GUIDA-ESP32.md](GUIDA-ESP32.md#sicurezza-del-broker-emqx-un-utente-mqtt-per-ogni-scheda).
  La web app accetta solo annunci il cui dispositivo coincide con il nodo del topic.
- Le entità di configurazione (`ent_cat: config`, es. le sicurezze del fancoil) le vedono e
  comandano solo gli admin.
