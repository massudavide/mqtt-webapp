// npm test — usa la discovery vera del termostato (copiata da termEsp32.ino, pubblicaDiscovery, scheda "sala")
const test = require('node:test');
const assert = require('node:assert');
const { creaEntita, leggiValore, preparaComando } = require('./discovery');

const DEV = '"~":"termEsp32_sala/","avty_t":"~online","dev":{"ids":["termEsp32_sala"],"name":"Fancoil sala","mf":"fai-da-te","mdl":"Heltec WiFi Kit 32 V2"}';
const T_CLIMA = 'homeassistant/climate/termEsp32_sala/clima/config';
const CLIMA = `{"name":null,"uniq_id":"termEsp32_sala_clima",${DEV},"mode_cmd_t":"~modo/set","mode_stat_t":"~stato","mode_stat_tpl":"{{ value_json.modo }}","modes":["off","heat","cool"],"fan_mode_cmd_t":"~ventola/set","fan_mode_stat_t":"~stato","fan_mode_stat_tpl":"{{ value_json.ventola }}","fan_modes":["low","medium","high","auto"],"temp_cmd_t":"~tempTarget/set","temp_stat_t":"~stato","temp_stat_tpl":"{{ value_json.tempTarget }}","curr_temp_t":"~stato","curr_temp_tpl":"{{ value_json.tempStanza }}","current_humidity_topic":"~stato","current_humidity_template":"{{ value_json.humStanza }}","act_t":"~stato","act_tpl":"{{ value_json.azione }}","min_temp":16,"max_temp":30,"temp_step":0.5,"precision":0.1}`;
const ALETTE = `{"name":"Alette","uniq_id":"termEsp32_sala_alette",${DEV},"stat_t":"~stato","val_tpl":"{{ value_json.aletteAperte }}","pl_on":"1","pl_off":"0","dev_cla":"opening"}`;
const STATO = '{"stato":"on","modo":"heat","azione":"heating","ventola":"auto","tempTarget":21.5,"tempStanza":19.8,"humStanza":55,"aletteAperte":1}';

test('termostato: topic espansi, dispositivo e campi', () => {
  const e = creaEntita(T_CLIMA, CLIMA);
  assert.equal(e.id, 'termEsp32_sala_clima');
  assert.deepEqual(e.device, { id: 'termEsp32_sala', name: 'Fancoil sala', model: 'Heltec WiFi Kit 32 V2' });
  assert.equal(e.riservata, false);
  assert.equal(e.availability.topic, 'termEsp32_sala/online');
  assert.equal(e.campi.mode.commandTopic, 'termEsp32_sala/modo/set');
  assert.equal(e.campi.target.commandTopic, 'termEsp32_sala/tempTarget/set');
  assert.equal(e.campi.current.stateTopic, 'termEsp32_sala/stato');
  assert.equal(e.campi.humidity.template, '{{ value_json.humStanza }}');
  assert.deepEqual(e.options, { modes: ['off', 'heat', 'cool'], fanModes: ['low', 'medium', 'high', 'auto'], min: 16, max: 30, step: 0.5 });
});

test('valori letti dal JSON di stato', () => {
  const e = creaEntita(T_CLIMA, CLIMA);
  assert.equal(leggiValore(STATO, e.campi.mode.template), 'heat');
  assert.equal(leggiValore(STATO, e.campi.target.template), 21.5);
  assert.equal(leggiValore(STATO, e.campi.humidity.template), 55);
  assert.equal(leggiValore('{"tempStanza":null}', e.campi.current.template), null);  // sensore guasto
  assert.equal(leggiValore('non json', e.campi.current.template), null);
  assert.equal(leggiValore('online', null), 'online');  // senza template: valore grezzo
});

test('comandi validati', () => {
  const e = creaEntita(T_CLIMA, CLIMA);
  assert.deepEqual(preparaComando(e, 'mode', 'cool'), { topic: 'termEsp32_sala/modo/set', payload: 'cool' });
  assert.deepEqual(preparaComando(e, 'target', '22.5'), { topic: 'termEsp32_sala/tempTarget/set', payload: '22.5' });
  assert.throws(() => preparaComando(e, 'mode', 'turbo'));
  assert.throws(() => preparaComando(e, 'target', 99));
  assert.throws(() => preparaComando(e, 'target', 'abc'));
  assert.throws(() => preparaComando(e, 'current', 20));  // solo lettura
});

test('sensore binario e componenti non gestiti', () => {
  const a = creaEntita('homeassistant/binary_sensor/termEsp32_sala/alette/config', ALETTE);
  assert.equal(a.stateOn, '1');
  assert.equal(a.deviceClass, 'opening');
  assert.equal(a.campi.state.commandTopic, null);
  assert.equal(creaEntita('homeassistant/camera/x/config', '{}'), null);
});

test('interruttore generico (nuovo ESP32)', () => {
  const s = creaEntita('homeassistant/switch/presa1/config',
    '{"name":"Presa","uniq_id":"presa1","cmd_t":"casa/presa1/set","stat_t":"casa/presa1/stato","dev":{"ids":"presa1","name":"Presa cucina"}}');
  assert.equal(s.device.id, 'presa1');
  assert.deepEqual(preparaComando(s, 'state', 'on'), { topic: 'casa/presa1/set', payload: 'ON' });
  assert.throws(() => preparaComando(s, 'state', 'forse'));
});

test('una scheda non si spaccia per un\'altra: dispositivo e id legati al nodo del topic', () => {
  // con le ACL l'utente termEsp32_cucina scrive solo su homeassistant/+/termEsp32_cucina/#
  assert.throws(() => creaEntita('homeassistant/climate/termEsp32_cucina/clima/config', CLIMA), /diverso dal nodo/);
  const finto = CLIMA.replace('"ids":["termEsp32_sala"]', '"ids":["termEsp32_cucina"]');
  assert.throws(() => creaEntita('homeassistant/climate/termEsp32_cucina/clima/config', finto), /unique_id/);
  assert.throws(() => creaEntita('homeassistant/climate/termEsp32_sala/config', CLIMA.replace('termEsp32_sala_clima', 'presa1')), /unique_id/);
});

test('interruttore di sicurezza: impostazione riservata', () => {
  const s = creaEntita('homeassistant/switch/termEsp32_sala/pausaPompa/config',
    `{"name":"Pausa pompa","cmd_t":"~pausaPompa/set","stat_t":"~stato","val_tpl":"{{ value_json.pausaPompa }}","pl_on":"on","pl_off":"off","ent_cat":"config","uniq_id":"termEsp32_sala_pausaPompa",${DEV}}`);
  assert.equal(s.riservata, true);
  assert.deepEqual(preparaComando(s, 'state', 'off'), { topic: 'termEsp32_sala/pausaPompa/set', payload: 'off' });
});
