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

## Dopo la prima accensione

1. La scheda compare in **Gestione** come "in attesa".
2. Approvala; se serve, assegnala agli utenti spuntando la casella.
3. Da quel momento appare nella pagina principale.

## Rimuovere un dispositivo

- **Solo dalla web app**: "Rimuovi" in Gestione. Cancella i suoi timer e programmi; HA continua a vederlo.
- **Da tutto (web app e HA)**: pubblica un messaggio vuoto retained su ogni topic `.../config`,
  ad esempio con MQTT Explorer, oppure `mosquitto_pub -r -n -t homeassistant/switch/presa_a1b2c3/rele/config`.

## Problemi comuni

| Sintomo | Causa probabile |
|---|---|
| Non compare in Gestione | annuncio non retained, buffer PubSubClient troppo piccolo, JSON non valido (vedi `data\server.log`) |
| Compare ma i valori restano "–" | lo stato non è retained o non è ancora stato pubblicato; template sbagliato |
| Due card per la stessa scheda | `dev.ids` diverso tra le entità |
| Sempre "offline" | manca il `online` retained dopo la connessione, o il topic di `avty_t` non coincide |
