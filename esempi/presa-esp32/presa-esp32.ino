// Esempio minimo di dispositivo per mqtt-webapp (e Home Assistant):
// un relè comandabile (switch) e un sensore del segnale WiFi (sensor).
// Librerie: PubSubClient. Scheda: qualsiasi ESP32.
// Spiegazione completa in GUIDA-ESP32.md.

#include <WiFi.h>
#include <PubSubClient.h>

// --- da compilare (non committare le password vere) ---
const char* WIFI_SSID = "NOME-RETE";
const char* WIFI_PASS = "PASSWORD-RETE";
const char* MQTT_HOST = "INDIRIZZO-DEL-BROKER";
const int   MQTT_PORT = 1883;
const char* MQTT_USER = "UTENTE-MQTT";
const char* MQTT_PASS = "PASSWORD-MQTT";
const int   PIN_RELE  = 26;  // il pin del tuo relè

WiFiClient rete;
PubSubClient mqtt(rete);
String id;          // es. presa_a1b2c3: unico per scheda, ricavato dal MAC
bool acceso = false;
unsigned long ultimoRssi = 0;

String t(const char* suffisso) { return id + "/" + suffisso; }

void pubblicaStato() {
  mqtt.publish(t("stato").c_str(), acceso ? "ON" : "OFF", true);
}

// Annunci "discovery": dicono alla web app (e a HA) quali entità esistono e su quali topic.
// Retained, così chi si collega dopo li riceve subito.
void annuncia() {
  String comune = "\"~\":\"" + id + "\",\"avty_t\":\"~/disponibile\","
                  "\"dev\":{\"ids\":[\"" + id + "\"],\"name\":\"Presa\",\"mdl\":\"ESP32\"}";
  String rele = "{\"name\":\"Presa\",\"uniq_id\":\"" + id + "_rele\","
                "\"cmd_t\":\"~/set\",\"stat_t\":\"~/stato\"," + comune + "}";
  String rssi = "{\"name\":\"Segnale WiFi\",\"uniq_id\":\"" + id + "_rssi\","
                "\"stat_t\":\"~/rssi\",\"unit_of_meas\":\"dBm\",\"dev_cla\":\"signal_strength\"," + comune + "}";
  mqtt.publish(("homeassistant/switch/" + id + "/rele/config").c_str(), rele.c_str(), true);
  mqtt.publish(("homeassistant/sensor/" + id + "/rssi/config").c_str(), rssi.c_str(), true);
}

void comando(char* topic, byte* dati, unsigned int lun) {
  String valore;
  for (unsigned int i = 0; i < lun; i++) valore += (char)dati[i];
  if (valore != "ON" && valore != "OFF") return;
  acceso = valore == "ON";
  digitalWrite(PIN_RELE, acceso ? HIGH : LOW);
  pubblicaStato();
}

void collegaMqtt() {
  // "Testamento": se la scheda sparisce, il broker pubblica "offline" al posto suo
  if (!mqtt.connect(id.c_str(), MQTT_USER, MQTT_PASS, t("disponibile").c_str(), 0, true, "offline")) return;
  mqtt.publish(t("disponibile").c_str(), "online", true);
  annuncia();
  pubblicaStato();
  mqtt.subscribe(t("set").c_str());
}

void setup() {
  pinMode(PIN_RELE, OUTPUT);
  WiFi.mode(WIFI_STA);
  String mac = WiFi.macAddress();  // "AA:BB:CC:A1:B2:C3"
  mac.replace(":", "");
  mac.toLowerCase();
  id = "presa_" + mac.substring(6);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(1024);  // il buffer standard (256 byte) è troppo piccolo per gli annunci
  mqtt.setCallback(comando);
}

void loop() {
  static unsigned long ultimoTentativo = 0;
  if (WiFi.status() == WL_CONNECTED && !mqtt.connected() && millis() - ultimoTentativo > 5000) {
    ultimoTentativo = millis();
    collegaMqtt();
  }
  mqtt.loop();
  if (mqtt.connected() && millis() - ultimoRssi > 60000) {
    ultimoRssi = millis();
    mqtt.publish(t("rssi").c_str(), String(WiFi.RSSI()).c_str(), true);
  }
}
