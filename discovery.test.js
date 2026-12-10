// npm test — usa la discovery vera del termostato (copiata da termEsp32.ino, pubblicaDiscovery)
const test = require('node:test');
const assert = require('node:assert');
const { creaEntita, leggiValore, preparaComando } = require('./discovery');

const DEV = '"~":"casa/termostato/","avty_t":"~online","dev":{"ids":["termEsp32"],"name":"Fancoil","mf":"fai-da-te","mdl":"Heltec WiFi Kit 32 V2"}';
const CLIMA = `{"name":null,"uniq_id":"termEsp32_clima",${DEV},"mode_cmd_t":"~modo/set","mode_stat_t":"~stato","mode_stat_tpl":"{{ value_json.modo }}","modes":["off","heat","cool"],"fan_mode_cmd_t":"~ventola/set","fan_mode_stat_t":"~stato","fan_mode_stat_tpl":"{{ value_json.ventola }}","fan_modes":["low","medium","high","auto"],"temp_cmd_t":"~tempTarget/set","temp_stat_t":"~stato","temp_stat_tpl":"{{ value_json.tempTarget }}","curr_temp_t":"~stato","curr_temp_tpl":"{{ value_json.tempStanza }}","current_humidity_topic":"~stato","current_humidity_template":"{{ value_json.humStanza }}","act_t":"~stato","act_tpl":"{{ value_json.azione }}","min_temp":16,"max_temp":30,"temp_step":0.5,"precision":0.1}`;
const ALETTE = `{"name":"Alette","uniq_id":"termEsp32_alette",${DEV},"stat_t":"~stato","val_tpl":"{{ value_json.aletteAperte }}","pl_on":"1","pl_off":"0","dev_cla":"opening"}`;
const STATO = '{"stato":"on","modo":"heat","azione":"heating","ventola":"auto","tempTarget":21.5,"tempStanza":19.8,"humStanza":55,"aletteAperte":1}';

test('termostato: topic espansi, dispositivo e campi', () => {
  const e = creaEntita('homeassistant/climate/termEsp32/config', CLIMA);
  assert.equal(e.id, 'termEsp32_clima');
  assert.deepEqual(e.device, { id: 'termEsp32', name: 'Fancoil', model: 'Heltec WiFi Kit 32 V2' });
  assert.equal(e.availability.topic, 'casa/termostato/online');
  assert.equal(e.campi.mode.commandTopic, 'casa/termostato/modo/set');
  assert.equal(e.campi.target.commandTopic, 'casa/termostato/tempTarget/set');
  assert.equal(e.campi.current.stateTopic, 'casa/termostato/stato');
  assert.equal(e.campi.humidity.template, '{{ value_json.humStanza }}');
  assert.deepEqual(e.options, { modes: ['off', 'heat', 'cool'], fanModes: ['low', 'medium', 'high', 'auto'], min: 16, max: 30, step: 0.5 });
});

test('valori letti dal JSON di stato', () => {
  const e = creaEntita('homeassistant/climate/termEsp32/config', CLIMA);
  assert.equal(leggiValore(STATO, e.campi.mode.template), 'heat');
  assert.equal(leggiValore(STATO, e.campi.target.template), 21.5);
  assert.equal(leggiValore(STATO, e.campi.humidity.template), 55);
  assert.equal(leggiValore('{"tempStanza":null}', e.campi.current.template), null);  // sensore guasto
  assert.equal(leggiValore('non json', e.campi.current.template), null);
  assert.equal(leggiValore('online', null), 'online');  // senza template: valore grezzo
});

test('comandi validati', () => {
  const e = creaEntita('homeassistant/climate/termEsp32/config', CLIMA);
  assert.deepEqual(preparaComando(e, 'mode', 'cool'), { topic: 'casa/termostato/modo/set', payload: 'cool' });
  assert.deepEqual(preparaComando(e, 'target', '22.5'), { topic: 'casa/termostato/tempTarget/set', payload: '22.5' });
  assert.throws(() => preparaComando(e, 'mode', 'turbo'));
  assert.throws(() => preparaComando(e, 'target', 99));
  assert.throws(() => preparaComando(e, 'target', 'abc'));
  assert.throws(() => preparaComando(e, 'current', 20));  // solo lettura
});

test('sensore binario e componenti non gestiti', () => {
  const a = creaEntita('homeassistant/binary_sensor/termEsp32_alette/config', ALETTE);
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
