# Aggiungere un nuovo ESP32

La web app non ha un elenco di dispositivi da configurare: li scopre da sola dagli annunci
**MQTT discovery** (lo stesso formato di Home Assistant). Un ESP32 che si annuncia bene compare
in automatico sia nella web app sia in HA.

Esempio pronto da copiare: [esempi/presa-esp32/presa-esp32.ino](esempi/presa-esp32/presa-esp32.ino)
(un relè comandabile e un sensore del segnale WiFi, libreria PubSubClient).

## Cosa deve pubblicare la scheda

Per ogni entità (relè, sensore, termostato…) un messaggio **retained** su

```
homeassistant/<componente>/<id-scheda>/<oggetto>/config
```

con un JSON che dice nome, topic di stato e di comando. Esempio di un relè:

```json
{
  "~": "presa_a1b2c3",
  "name": "Presa",
  "uniq_id": "presa_a1b2c3_rele",
  "cmd_t": "~/set",
  "stat_t": "~/stato",
  "avty_t": "~/disponibile",
  "dev": { "ids": ["presa_a1b2c3"], "name": "Presa", "mdl": "ESP32" }
}
```

- `~` è un prefisso: `~/set` diventa `presa_a1b2c3/set`.
- `uniq_id` deve essere unico per ogni entità.
- `dev.ids` uguale per tutte le entità della stessa scheda: così finiscono nella stessa card.
- `avty_t` + "testamento" MQTT (`offline`, retained) mostrano se la scheda è online.

## Componenti supportati

| Componente | Campi | Comando dalla web app |
|---|---|---|
| `switch`, `light` | `stat_t`, `cmd_t`, `pl_on`/`pl_off` (default `ON`/`OFF`) | acceso/spento, timer, programmi |
| `sensor` | `stat_t`, `unit_of_meas`, `dev_cla` | solo lettura |
| `binary_sensor` | `stat_t`, `pl_on`/`pl_off` | solo lettura |
| `climate` | `mode_cmd_t`/`mode_stat_t`, `temp_cmd_t`/`temp_stat_t`, `fan_mode_cmd_t`/`fan_mode_stat_t`, `curr_temp_t`, `current_humidity_topic`, `act_t`, `modes`, `fan_modes`, `min_temp`, `max_temp`, `temp_step` | modalità, temperatura, ventola, timer, programmi |

Per i termostati "spegni" manda `off` sul topic della modalità, "accendi" rimanda l'ultima modalità usata.

Altri componenti (button, number, select…) vengono ignorati dalla web app ma restano visibili in HA.

## Regole da rispettare

1. **Retained** su annunci e stati: la web app e HA possono riavviarsi in qualsiasi momento.
2. Dopo ogni cambio, ripubblica lo stato (anche quando arriva un comando): la pagina mostra
   ciò che la scheda conferma.
3. Template: solo la forma `{{ value_json.chiave }}` (per leggere un campo da uno stato JSON).
   Senza template viene usato il messaggio così com'è.
4. PubSubClient: chiama `mqtt.setBufferSize(1024)`, altrimenti gli annunci più lunghi di 256 byte
   non partono (senza errori visibili).
5. Niente password nel codice committato: usa un file escluso da git (come `arduino_secrets.h`).

## Sicurezza del broker (EMQX): un utente MQTT per ogni scheda

Web app e Home Assistant si fidano di quello che arriva sul broker. Se tutte le schede usano lo
stesso utente MQTT, una scheda compromessa (o chi legge la password dal firmware) può spacciarsi
per un'altra: annunci falsi, stati falsi, comandi. Con le regole di autorizzazione di EMQX ogni
scheda scrive solo sui propri topic; HA e web app continuano a vedere e comandare tutto.

**Convenzione:** utente MQTT = id della scheda = prefisso dei suoi topic = `<nodo>` degli annunci.
Per la presa d'esempio `presa_a1b2c3` (stampato sul monitor seriale), per il fancoil `termEsp32_<nome>`:

| | presa d'esempio | fancoil `sala` |
|---|---|---|
| utente MQTT | `presa_a1b2c3` | `termEsp32_sala` |
| topic | `presa_a1b2c3/...` | `termEsp32_sala/...` |
| annunci | `homeassistant/<comp>/presa_a1b2c3/<oggetto>/config` | `homeassistant/<comp>/termEsp32_sala/<oggetto>/config` |

La web app scarta gli annunci in cui `dev.ids` è diverso da `<nodo>` o `uniq_id` non inizia con
`<nodo>_` (il motivo finisce nel log): così una scheda non può infilarsi nella card di un'altra.

Tutto dalla dashboard di EMQX (Home Assistant → EMQX):

1. **Utenti** — *Access Control → Authentication → Built-in Database → Users*: un utente per scheda
   (password diversa per ognuna) e uno `webapp` per la web app (`MQTT_USER=webapp` nel suo `.env`).
2. **Regole** — *Access Control → Authorization → Built-in Database → Permissions → Username*:
   | Utente | Azione | Permesso | Topic |
   |---|---|---|---|
   | `homeassistant` | Publish & Subscribe | Allow | `#` |
   | `webapp` | Publish & Subscribe | Allow | `#` |
   | ogni scheda, es. `termEsp32_sala` | Publish & Subscribe | Allow | `termEsp32_sala/#` |
   | ogni scheda, es. `termEsp32_sala` | Publish | Allow | `homeassistant/+/termEsp32_sala/#` |

   Altri client (Zigbee2MQTT, Node-RED, MQTT Explorer…) vanno aggiunti con le regole che servono,
   altrimenti al passo 3 smettono di funzionare.
3. **Chiudi il resto** — *Authorization → File → Settings*: l'ultima regola del file è `{allow, all}.`,
   che lascia passare tutto ciò che non ha una regola. Cambiala in `{deny, all}.` e salva
   (in *Authorization → Settings* "No Match Action" deve restare `deny`). Fallo **solo dopo** che
   tutte le schede usano il proprio utente: guarda *Clients*, colonna Username.
4. **Prova**: le schede devono tornare online in HA e nella web app e rispondere ai comandi.
   Una scheda che si collega ma non compare ha l'utente sbagliato: il broker scarta i suoi
   messaggi senza errori (vedi *Clients* e il log di EMQX).

Il controllo si basa sul **nome utente**, non sul client id: il client id lo sceglie la scheda,
quindi non dimostra niente.

## Dopo la prima accensione

1. La scheda compare in **Gestione** come "in attesa".
2. Approvala; se serve, assegnala agli utenti spuntando la casella.
3. Da quel momento appare nella pagina principale.

## Rimuovere un dispositivo

- **Solo dalla web app**: "Rimuovi" in Gestione. Cancella i suoi timer e programmi; HA continua a vederlo.
- **Da tutto (web app e HA)**: pubblica un messaggio vuoto retained su ogni topic `.../config`,
  ad esempio con MQTT Explorer, dalla dashboard di EMQX (*Retained Messages*) oppure
  `mosquitto_pub -r -n -t homeassistant/switch/presa_a1b2c3/rele/config`.

## Problemi comuni

| Sintomo | Causa probabile |
|---|---|
| Non compare in Gestione | annuncio non retained, buffer PubSubClient troppo piccolo, JSON non valido, `dev.ids` diverso dal nodo del topic (vedi il log della web app) |
| Compare ma i valori restano "–" | lo stato non è retained o non è ancora stato pubblicato; template sbagliato |
| Due card per la stessa scheda | `dev.ids` diverso tra le entità |
| Sempre "offline" | manca il `online` retained dopo la connessione, o il topic di `avty_t` non coincide |
