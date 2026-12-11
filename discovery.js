// Legge gli annunci "MQTT discovery" (formato Home Assistant) e li trasforma in dispositivi
// con entità pronte da mostrare e comandare. Nessuna dipendenza: testabile da solo.

// Abbreviazioni usate dai dispositivi (sottoinsieme di quelle di Home Assistant: aggiungere qui se ne servono altre)
const ABBR = {
  act_t: 'action_topic', act_tpl: 'action_template',
  avty_t: 'availability_topic', pl_avail: 'payload_available', pl_not_avail: 'payload_not_available',
  cmd_t: 'command_topic', stat_t: 'state_topic', val_tpl: 'value_template',
  curr_temp_t: 'current_temperature_topic', curr_temp_tpl: 'current_temperature_template',
  dev: 'device', dev_cla: 'device_class', ent_cat: 'entity_category', ic: 'icon', ids: 'identifiers', mf: 'manufacturer', mdl: 'model',
  fan_mode_cmd_t: 'fan_mode_command_topic', fan_mode_stat_t: 'fan_mode_state_topic', fan_mode_stat_tpl: 'fan_mode_state_template',
  mode_cmd_t: 'mode_command_topic', mode_stat_t: 'mode_state_topic', mode_stat_tpl: 'mode_state_template',
  temp_cmd_t: 'temperature_command_topic', temp_stat_t: 'temperature_state_topic', temp_stat_tpl: 'temperature_state_template',
  pl_on: 'payload_on', pl_off: 'payload_off', stat_on: 'state_on', stat_off: 'state_off',
  uniq_id: 'unique_id', unit_of_meas: 'unit_of_measurement',
};

// Componenti gestiti e, per ciascuno, i campi: [stato letto, template, comando]
const CAMPI = {
  climate: {
    mode: ['mode_state_topic', 'mode_state_template', 'mode_command_topic'],
    fan_mode: ['fan_mode_state_topic', 'fan_mode_state_template', 'fan_mode_command_topic'],
    target: ['temperature_state_topic', 'temperature_state_template', 'temperature_command_topic'],
    current: ['current_temperature_topic', 'current_temperature_template'],
    humidity: ['current_humidity_topic', 'current_humidity_template'],
    action: ['action_topic', 'action_template'],
  },
  switch: { state: ['state_topic', 'value_template', 'command_topic'] },
  light: { state: ['state_topic', 'value_template', 'command_topic'] },
  sensor: { value: ['state_topic', 'value_template'] },
  binary_sensor: { state: ['state_topic', 'value_template'] },
};

function espandi(cfg) {
  const out = {};
  for (const [k, v] of Object.entries(cfg)) out[ABBR[k] || k] = v;
  if (out.device) out.device = espandi(out.device);
  const base = out['~'];
  if (base) {
    for (const [k, v] of Object.entries(out)) {
      if (typeof v !== 'string' || !/(_topic|^topic)$/.test(k)) continue;
      if (v.startsWith('~')) out[k] = base + v.slice(1);
      else if (v.endsWith('~')) out[k] = v.slice(0, -1) + base;
    }
  }
  return out;
}

// "{{ value_json.tempStanza }}" -> "tempStanza"; altri template non supportati -> valore grezzo
function chiaveTemplate(tpl) {
  const m = /value_json(?:\.(\w+)|\[['"](\w+)['"]\])/.exec(tpl || '');
  return m ? (m[1] || m[2]) : null;
}

function leggiValore(payload, tpl) {
  const chiave = chiaveTemplate(tpl);
  if (!chiave) return payload;
  try {
    const v = JSON.parse(payload)[chiave];
    return v === undefined ? null : v;
  } catch {
    return null;
  }
}

// Restituisce l'entità normalizzata, oppure null se il componente non è gestito.
// Topic: homeassistant/<componente>/<nodo>/[<oggetto>/]config. Con le ACL del broker solo l'utente <nodo>
// scrive lì: il dispositivo dichiarato deve essere <nodo> e l'id dell'entità deve iniziare con <nodo>,
// altrimenti una scheda potrebbe infilarsi nella card di un'altra o sostituirne le entità.
function creaEntita(topic, payload) {
  const [, comp, nodo] = topic.split('/');
  if (!CAMPI[comp]) return null;
  const c = espandi(JSON.parse(payload));
  const dev = c.device || {};
  const devId = String([].concat(dev.identifiers || [])[0] || c.unique_id || topic);
  const id = c.unique_id || topic;
  if (devId !== nodo) throw new Error(`dispositivo "${devId}" diverso dal nodo del topic "${nodo}"`);
  if (id !== nodo && !id.startsWith(nodo + '_')) throw new Error(`unique_id "${id}" non inizia con "${nodo}_"`);
  const campi = {};
  for (const [nome, [stat, tpl, cmd]] of Object.entries(CAMPI[comp])) {
    if (!c[stat] && !c[cmd]) continue;
    campi[nome] = { stateTopic: c[stat] || null, template: c[tpl] || null, commandTopic: (cmd && c[cmd]) || null, value: null };
  }
  return {
    id,
    configTopic: topic,
    component: comp,
    name: c.name ?? null,
    device: { id: devId, name: dev.name || c.name || devId, model: dev.model || null },
    riservata: c.entity_category === 'config',  // impostazioni del dispositivo (es. sicurezze): solo admin
    availability: c.availability_topic
      ? { topic: c.availability_topic, on: c.payload_available || 'online', off: c.payload_not_available || 'offline' }
      : null,
    unit: c.unit_of_measurement || null,
    deviceClass: c.device_class || null,
    payloadOn: c.payload_on ?? 'ON',
    payloadOff: c.payload_off ?? 'OFF',
    stateOn: c.state_on ?? c.payload_on ?? 'ON',
    options: comp === 'climate'
      ? { modes: c.modes || ['off', 'heat', 'cool'], fanModes: c.fan_modes || null,
          min: c.min_temp ?? 7, max: c.max_temp ?? 35, step: c.temp_step ?? 0.5 }
      : null,
    campi,
  };
}

// Valida un comando dalla pagina e restituisce { topic, payload } da pubblicare, oppure lancia un errore
function preparaComando(ent, campo, valore) {
  const f = ent.campi[campo];
  if (!f || !f.commandTopic) throw new Error(`campo "${campo}" non comandabile`);
  const o = ent.options;
  if (campo === 'mode' && !o.modes.includes(valore)) throw new Error('modalità non valida');
  if (campo === 'fan_mode' && !(o.fanModes || []).includes(valore)) throw new Error('velocità non valida');
  if (campo === 'target') {
    const n = Number(valore);
    if (!Number.isFinite(n) || n < o.min || n > o.max) throw new Error(`temperatura fuori da ${o.min}-${o.max}`);
    return { topic: f.commandTopic, payload: String(n) };
  }
  if (campo === 'state') {
    if (valore !== 'on' && valore !== 'off') throw new Error('stato non valido');
    return { topic: f.commandTopic, payload: valore === 'on' ? ent.payloadOn : ent.payloadOff };
  }
  return { topic: f.commandTopic, payload: String(valore) };
}

module.exports = { creaEntita, leggiValore, preparaComando, espandi };
