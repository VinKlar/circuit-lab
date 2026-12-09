import { inspectCircuit, probeCircuit } from './circuit.mjs';
import { createMultimeter } from './multimeter.js';

const exercises = {
  flashlight: {
    title: 'Собери фонарик',
    intro: 'Найди по кольцам 330 Ом и 1 кОм. Собери фонарик и сравни яркость с каждым резистором.',
    hint: 'Плюс батареек → резистор → анод светодиода (+). Катод (−) соединяется с минусом батареек.',
    tasks: {
      lit330: 'Найди по кольцам резистор 330 Ом, запиши номинал на столе и зажги светодиод.',
      lit1000: 'Найди 1 кОм, замени резистор и сравни яркость.',
      measured1000: 'При выключенном питании сними провода с резистора 1 кОм и измерь его.',
      repaired: 'Попробуй прямое подключение в симуляторе. Выключи питание, замени перегоревший светодиод и зажги новый через резистор.',
    },
  },
  switch: {
    title: 'Светодиод с выключателем',
    intro: 'Найди по кольцам 470 Ом. Собери цепь и проверь, что выключатель управляет светодиодом.',
    hint: 'Плюс батареек → выключатель → резистор → анод светодиода (+). Катод (−) соединяется с минусом батареек.',
    tasks: {
      lit470: 'Найди по кольцам 470 Ом, запиши номинал и собери рабочую цепь.',
      switched: 'Не трогая питание и провода, разомкни выключатель. Светодиод должен погаснуть.',
    },
  },
  parallel: {
    title: 'Две параллельные ветви',
    intro: 'Возьми 330 Ом и 1 кОм. Собери две ветви со своим резистором и светодиодом в каждой.',
    hint: 'И у первой, и у второй ветви путь один: плюс батареек → свой резистор → анод светодиода (+) → катод (−) → минус батареек.',
    tasks: {
      bothLit: 'Распознай 330 Ом и 1 кОм. Зажги оба светодиода, подключив каждый через свой резистор.',
      oneLit: 'Выключи питание, убери провод в одной ветви и включи снова. Второй светодиод должен продолжить работать.',
    },
  },
};
const requested = new URLSearchParams(location.search).get('circuit');
const exerciseId = Object.hasOwn(exercises, requested) ? requested : 'flashlight';
const exercise = exercises[exerciseId];
const palette = {
  black: ['чёрное', '#222221'], brown: ['коричневое', '#784221'],
  red: ['красное', '#dc382d'], orange: ['оранжевое', '#f18636'], yellow: ['жёлтое', '#f6df43'],
  violet: ['фиолетовое', '#965bba'], gold: ['золотое', '#c4a13b'],
};
const resistors = [
  { id: 'rA', name: 'Резистор А', nominal: 470, resistance: 466, colors: ['yellow', 'violet', 'brown'] },
  { id: 'rB', name: 'Резистор Б', nominal: 330, resistance: 327, colors: ['orange', 'orange', 'brown'] },
  { id: 'rC', name: 'Резистор В', nominal: 1000, resistance: 1008, colors: ['brown', 'black', 'red'] },
];
const inventory = [
  { id: 'battery', kind: 'battery', name: 'Батарейки' },
  ...resistors.map((part) => ({ ...part, kind: 'resistor' })),
  { id: 'ledA', kind: 'led', name: exerciseId === 'parallel' ? 'Светодиод А' : 'Светодиод' },
];
if (exerciseId === 'switch') inventory.push({ id: 'switch', kind: 'switch', name: 'Выключатель' });
if (exerciseId === 'parallel') inventory.push({ id: 'ledB', kind: 'led', name: 'Светодиод Б' });

const get = (id) => document.getElementById(id);
const board = get('board');
const canvas = get('wires');
const terminals = new Map();
const placed = new Map();
const completed = new Set();
const recognized = new Set();
const currentFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const wireColors = ['#78d19a', '#f9bb72', '#8cbaf8', '#e78ed2', '#f28c82'];
const boardInstruction = 'Нажми на два контакта, чтобы соединить их проводом.';
const emptyInstruction = 'Возьми детали из лотка.';
let wires = [];
let selected = null;
let powered = false;
let measuring = false;
let replacedAfterBurn = false;
let branchBroken = false;

document.title = exercise.title + ' · Резисторы';
get('practice-title').textContent = exercise.title;
get('practice-intro').textContent = exercise.intro;
get('circuit-hint').textContent = exercise.hint;
document.querySelector('[data-scenario="' + exerciseId + '"]').setAttribute('aria-current', 'page');
const taskItems = Object.entries(exercise.tasks).map(([key, label]) => {
  const item = document.createElement('li');
  item.textContent = label;
  get('tasks').append(item);
  return [key, item];
});

function setup() {
  return { powered, wires, parts: [...placed.values()] };
}

const meterHost = get('flashlight-meter');
const meter = createMultimeter(meterHost, {
  initialMode: 'ohm',
  dock: get('flashlight-probe-dock'),
  mirror: get('flashlight-reading'),
  onProbeChange({ armed, placed: attached }) {
    if (!measuring && (armed || attached)) enableMeasurement();
    updateCircuit();
  },
  read(probes) {
    return probeCircuit(probes, setup());
  },
  onReading({ mode, black, red }) {
    const part = placed.get('rC');
    if (!powered && mode === 'ohm' && part?.pins.includes(black) && part.pins.includes(red)
        && black !== red && !wires.some((wire) => wire.some((pin) => part.pins.includes(pin)))) {
      completed.add('measured1000');
    }
  },
});

function makeButton(label, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', action);
  return button;
}

function illustration(part) {
  const wrapper = document.createElement('div');
  wrapper.className = 'illustration';
  const art = document.createElement('div');
  wrapper.append(art);
  if (part.kind === 'resistor') {
    art.className = 'resistor practice-markings';
    const bands = [...part.colors, 'gold'].map((color) => palette[color]);
    art.setAttribute('role', 'img');
    art.setAttribute('aria-label', 'Кольца: ' + bands.map(([name]) => name).join(', '));
    bands.forEach(([, paint]) => {
      const band = document.createElement('i');
      band.style.setProperty('--paint', paint);
      art.append(band);
    });
  } else {
    wrapper.setAttribute('aria-hidden', 'true');
    art.className = part.kind === 'switch' ? 'switch-art' : part.kind;
    if (part.kind === 'battery') art.innerHTML = '<i></i><i></i><i></i>';
    if (part.kind === 'led') art.innerHTML = '<span class="led-pop"></span>';
  }
  return { wrapper, art };
}

function resistorForm(part) {
  const form = document.createElement('form');
  form.className = 'resistor-form';
  const input = document.createElement('input');
  input.inputMode = 'decimal';
  input.placeholder = 'Номинал';
  input.required = true;
  input.setAttribute('aria-label', part.name + ', номинал по кольцам');
  const units = document.createElement('select');
  units.add(new Option('Ом', '1'));
  units.add(new Option('кОм', '1000'));
  units.setAttribute('aria-label', part.name + ', единица номинала');
  const verify = document.createElement('button');
  verify.type = 'submit';
  verify.className = 'part-action';
  verify.textContent = 'Проверить';
  verify.setAttribute('aria-label', 'Проверить номинал, ' + part.name);
  const feedback = document.createElement('p');
  feedback.className = 'part-detail';
  feedback.setAttribute('role', 'status');
  form.append(input, units, verify, feedback);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const raw = input.value.trim().replace(',', '.');
    const correct = /^\d+(?:\.\d+)?$/.test(raw) && Number(raw) * Number(units.value) === part.nominal;
    feedback.textContent = correct ? 'Маркировка прочитана верно.' : 'Проверь обе цифры и множитель.';
    if (correct) {
      recognized.add(part.nominal);
      updateCircuit();
    }
  });
  part.clearAnswer = () => {
    form.reset();
    feedback.textContent = '';
  };
  return form;
}

function buildCard(part) {
  const card = document.createElement('article');
  card.className = 'part part-' + part.kind;
  const heading = document.createElement('h3');
  heading.textContent = part.name;
  const { wrapper, art } = illustration(part);
  const detail = document.createElement('p');
  detail.className = 'part-detail';
  if (part.kind === 'battery') detail.textContent = '3 × AA · 4,5 В';
  const pins = document.createElement('div');
  pins.className = 'terminals';
  const polarized = ['led', 'battery'].includes(part.kind);
  part.pins = [part.id + ':1', part.id + ':2'];
  part.pins.forEach((pin, i) => {
    const symbol = polarized ? ['+', '−'][i] : String(i + 1);
    const button = makeButton(symbol, () => connect(pin));
    const contact = polarized ? ['плюс', 'минус'][i] : 'ножка ' + (i + 1);
    button.className = 'terminal' + (polarized ? (i === 0 ? ' positive' : ' negative') : '');
    button.setAttribute('aria-label', part.name + ', ' + contact);
    button.setAttribute('aria-pressed', 'false');
    terminals.set(pin, { button, name: part.name + ' ' + symbol });
    meter.register(pin, button);
    pins.append(button);
  });
  const tools = document.createElement('div');
  tools.className = 'part-tools';
  if (part.kind === 'switch') {
    part.toggle = makeButton('Замкнуть', () => {
      const reopen = part.closed;
      part.closed = !reopen;
      const result = updateCircuit();
      if (reopen && powered && completed.has('lit470') && result.state === 'open') {
        completed.add('switched');
        renderTasks();
      }
    });
    tools.append(part.toggle);
  }
  if (part.kind === 'led') {
    part.replace = makeButton('Заменить светодиод', () => {
      if (powered || !part.burned) return;
      part.burned = false;
      replacedAfterBurn = true;
      setInstruction('Поставлен новый светодиод. Проверь, что в цепи есть резистор.');
      updateCircuit();
      part.returnButton.focus();
    });
    tools.append(part.replace);
  }
  part.returnButton = makeButton('В лоток', () => returnPart(part));
  part.returnButton.setAttribute('aria-label', 'Вернуть в лоток, ' + part.name);
  tools.append(part.returnButton);
  for (const button of tools.children) button.className = 'part-action';
  card.append(heading, wrapper, part.kind === 'resistor' ? resistorForm(part) : detail, pins, tools);
  Object.assign(part, { card, art, detail });
}

function setInstruction(text) {
  get('instruction').textContent = text;
}

function selectContact(pin) {
  selected = pin;
  terminals.forEach(({ button }, id) => button.setAttribute('aria-pressed', String(pin === id)));
}

function enableMeasurement() {
  measuring = true;
  get('probe-mode').setAttribute('aria-pressed', 'true');
  selectContact(null);
  setInstruction('Перетащи щупы мультиметра к контактам.');
}

function clearMeasurement() {
  measuring = false;
  get('probe-mode').setAttribute('aria-pressed', 'false');
  meter.clearProbes();
}

function boardChanged() {
  get('empty-board').hidden = placed.size > 0;
  clearMeasurement();
  selectContact(null);
  setInstruction(placed.size ? boardInstruction : emptyInstruction);
  renderWires();
  updateCircuit();
}

function takePart(part, focus = false) {
  if (powered || placed.has(part.id)) return;
  placed.set(part.id, part);
  board.append(part.card);
  boardChanged();
  if (focus) part.card.querySelector('.terminal').focus({ preventScroll: true });
}

function returnPart(part) {
  if (powered) return;
  noteBranchBreak(part.pins);
  placed.delete(part.id);
  wires = wires.filter((wire) => !wire.some((pin) => part.pins.includes(pin)));
  part.card.remove();
  boardChanged();
  part.take.focus({ preventScroll: true });
}

function makeDraggable(tile, part) {
  let pointer = null;
  let ghost = null;
  let frame = 0;

  function follow() {
    frame = 0;
    if (!ghost || !pointer) return;
    const margin = Math.min(110, window.innerHeight * .18);
    const distance = pointer.y < margin ? pointer.y - margin : Math.max(0, pointer.y - (window.innerHeight - margin));
    if (distance) window.scrollBy(0, Math.max(-18, Math.min(18, distance * .22)));
    frame = requestAnimationFrame(follow);
  }

  tile.addEventListener('pointerdown', (event) => {
    if (powered || placed.has(part.id) || event.button !== 0 || event.target.closest('button')) return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    tile.setPointerCapture(event.pointerId);
  });
  tile.addEventListener('pointermove', (event) => {
    if (pointer?.id !== event.pointerId) return;
    if (!ghost && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 6) return;
    if (!ghost) {
      ghost = document.createElement('div');
      ghost.className = 'inventory-ghost';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.append(illustration(part).wrapper, part.name);
      document.body.append(ghost);
      board.setAttribute('data-drop', '');
      frame = requestAnimationFrame(follow);
    }
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    ghost.style.left = pointer.x + 'px';
    ghost.style.top = pointer.y + 'px';
  });
  function finish(event) {
    if (pointer?.id !== event.pointerId) return;
    const target = event.type === 'pointerup' && ghost && document.elementFromPoint(event.clientX, event.clientY);
    ghost?.remove();
    ghost = null;
    pointer = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    board.removeAttribute('data-drop');
    if (target && board.contains(target)) takePart(part);
  }
  tile.addEventListener('pointerup', finish);
  tile.addEventListener('pointercancel', finish);
  tile.addEventListener('lostpointercapture', finish);
}

inventory.forEach((part) => {
  buildCard(part);
  const tile = document.createElement('div');
  tile.className = 'inventory-item';
  const name = document.createElement('strong');
  name.textContent = part.name;
  const { wrapper } = illustration(part);
  part.take = makeButton('Взять', () => takePart(part, true));
  part.take.setAttribute('aria-label', 'Взять, ' + part.name);
  part.tile = tile;
  tile.append(name, wrapper, part.take);
  makeDraggable(tile, part);
  get('inventory').append(tile);
});

function drawWires() {
  const area = board.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(area.width * scale);
  canvas.height = Math.round(area.height * scale);
  const context = canvas.getContext('2d');
  context.scale(scale, scale);
  context.lineCap = 'round';

  function pinPosition(pin) {
    const bounds = terminals.get(pin).button.getBoundingClientRect();
    return { x: bounds.left - area.left + bounds.width / 2, y: bounds.top - area.top + bounds.height / 2 };
  }

  wires.forEach(([from, to], i) => {
    const start = pinPosition(from);
    const end = pinPosition(to);
    const bend = Math.min(72, 29 + Math.abs(end.x - start.x) * .05 + i * 3);
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.bezierCurveTo(start.x, start.y + bend, end.x, end.y + bend, end.x, end.y);
    context.strokeStyle = '#0d1815';
    context.lineWidth = 7;
    context.stroke();
    context.strokeStyle = wireColors[i % wireColors.length];
    context.lineWidth = 3.5;
    context.stroke();
  });
}

function renderWires() {
  get('wire-count').textContent = '(' + wires.length + ')';
  get('undo').disabled = !wires.length || powered;
  const rows = wires.map(([from, to], index) => {
    const item = document.createElement('li');
    const name = terminals.get(from).name + ' / ' + terminals.get(to).name;
    const button = makeButton('Убрать', () => {
      removeWire(index);
      get('wire-list').querySelector('button')?.focus();
    });
    button.setAttribute('aria-label', 'Убрать провод ' + name);
    button.disabled = powered;
    item.append(name, button);
    return item;
  });
  get('wire-list').replaceChildren(...rows);
  drawWires();
}

function connect(pin) {
  if (measuring) {
    meter.touch(terminals.get(pin).button);
    return;
  }
  if (powered) {
    setInstruction('Выключи питание, чтобы переподключить провода.');
    return;
  }
  if (!selected) {
    selectContact(pin);
    setInstruction('Выбран контакт «' + terminals.get(pin).name + '». Нажми на второй контакт.');
    return;
  }
  if (selected !== pin && !wires.some((wire) => wire.includes(selected) && wire.includes(pin))) {
    wires.push([selected, pin]);
  }
  selectContact(null);
  setInstruction(boardInstruction);
  renderWires();
  updateCircuit();
}

function noteBranchBreak(pins) {
  if (exerciseId === 'parallel' && completed.has('bothLit') && wires.some((wire) => wire.some((pin) => pins.includes(pin)))) {
    branchBroken = true;
  }
}

function removeWire(index) {
  if (powered || !wires[index]) return;
  noteBranchBreak(wires[index]);
  wires.splice(index, 1);
  boardChanged();
}

function approxCurrent(amps, nominal) {
  return Math.abs(amps - 2.5 / (resistors.find((resistor) => resistor.nominal === nominal).resistance + .1)) < .00002;
}

function markExercises(lit) {
  const hasTarget = (nominal) => recognized.has(nominal) && lit.some(([, reading]) => approxCurrent(reading.amps, nominal));
  if (exerciseId === 'flashlight') {
    if (hasTarget(330)) completed.add('lit330');
    if (completed.has('lit330') && hasTarget(1000)) completed.add('lit1000');
    if (lit.length && replacedAfterBurn) completed.add('repaired');
  }
  if (exerciseId === 'switch' && hasTarget(470) && placed.get('switch')?.closed) {
    const openSwitch = setup();
    openSwitch.parts = openSwitch.parts.map((part) => part.kind === 'switch' ? { ...part, closed: false } : part);
    if (inspectCircuit(openSwitch).state === 'open') completed.add('lit470');
  }
  if (exerciseId === 'parallel') {
    if (lit.length === 2 && hasTarget(330) && hasTarget(1000)) completed.add('bothLit');
    if (branchBroken && lit.length === 1 && (hasTarget(330) || hasTarget(1000))) completed.add('oneLit');
  }
}

function renderTasks() {
  for (const [key, item] of taskItems) {
    if (item.classList.toggle('done', completed.has(key))) item.setAttribute('aria-label', 'Выполнено. ' + item.textContent);
    else item.removeAttribute('aria-label');
  }
}

function updateCircuit() {
  meter.refresh();
  const bridge = meter.currentBridge();
  const result = inspectCircuit({ ...setup(), wires: bridge ? [...wires, bridge] : wires });
  const messages = {
    off: 'Питание выключено.',
    short: 'Короткое замыкание. Выключи питание и проверь, не соединены ли плюс и минус только проводами.',
    open: 'Цепь разомкнута. Проверь путь от плюса батареек до минуса.',
    overload: 'Хлопок! Светодиод перегорел от слишком большого тока. Выключи питание, добавь резистор и замени светодиод.',
    burned: 'Светодиод перегорел. Выключи питание и замени его.',
    reversed: 'Светодиод развёрнут. Проверь, к какой ножке приходит плюс.',
    bypassed: 'Провод соединяет ножки светодиода в обход детали.',
  };
  for (const part of inventory) {
    const inUse = placed.has(part.id);
    part.tile.toggleAttribute('data-placed', inUse);
    part.take.disabled = powered || inUse;
    part.take.textContent = inUse ? 'На столе' : 'Взять';
    part.returnButton.disabled = powered;
    if (part.kind === 'switch') {
      part.art.classList.toggle('closed', part.closed);
      part.toggle.textContent = part.closed ? 'Разомкнуть' : 'Замкнуть';
      part.detail.textContent = part.closed ? 'Замкнут' : 'Разомкнут';
    }
    if (part.kind === 'led') {
      const reading = result.leds.get(part.id);
      if (reading?.state === 'overload') part.burned = true;
      const lit = reading?.state === 'lit';
      part.art.classList.toggle('bright', lit && reading.amps >= .005);
      part.art.classList.toggle('dim', lit && reading.amps < .005);
      part.art.classList.toggle('popping', reading?.state === 'overload');
      part.art.classList.toggle('burned', Boolean(part.burned));
      part.detail.textContent = part.burned ? 'Перегорел' : lit ? 'Горит · ' + currentFormat.format(reading.amps * 1000) + ' мА' : 'Не горит';
      part.replace.hidden = !part.burned;
      part.replace.disabled = powered;
    }
  }
  const lit = [...result.leds].filter(([, reading]) => reading.state === 'lit');
  get('circuit-result').textContent = result.state === 'lit'
    ? (lit.length === 2 ? 'Горят оба светодиода.' : 'Горит один светодиод.') + ' Ток указан рядом с каждой горящей деталью.'
    : messages[result.state];
  get('circuit-result').dataset.tone = result.state === 'lit' ? 'good' : powered ? 'warn' : '';
  board.classList.toggle('shorted', result.state === 'short');
  get('power').disabled = !placed.has('battery');
  markExercises(lit);
  renderTasks();
  return result;
}

get('power').addEventListener('click', () => {
  powered = !powered;
  get('power').setAttribute('aria-pressed', String(powered));
  get('power').textContent = powered ? 'Выключить питание' : 'Включить питание';
  if (!measuring) setInstruction(powered ? 'Питание включено. Проверь, что показывает схема.' : boardInstruction);
  renderWires();
  updateCircuit();
});
get('probe-mode').addEventListener('click', () => {
  if (!measuring) {
    enableMeasurement();
    return;
  }
  clearMeasurement();
  setInstruction(placed.size ? boardInstruction : emptyInstruction);
  updateCircuit();
});
get('undo').addEventListener('click', () => removeWire(wires.length - 1));
get('reset').addEventListener('click', () => {
  powered = false;
  wires = [];
  completed.clear();
  recognized.clear();
  replacedAfterBurn = false;
  branchBroken = false;
  placed.clear();
  for (const part of inventory) {
    part.card.remove();
    part.burned = false;
    part.closed = false;
    part.clearAnswer?.();
  }
  get('power').setAttribute('aria-pressed', 'false');
  get('power').textContent = 'Включить питание';
  meter.setMode('ohm');
  boardChanged();
});
meterHost.addEventListener('click', updateCircuit);
meterHost.addEventListener('change', updateCircuit);
new ResizeObserver(drawWires).observe(board);
boardChanged();
