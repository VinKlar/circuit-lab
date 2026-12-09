import { analyzeSignal, inspectCircuit, meterShunt, probeCircuit, sampleVoltage } from './circuit.mjs?v=11';
import { createMultimeter } from './multimeter.js?v=11';
import { createProbeLeads } from './probe-leads.js';

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const grid = { columns: 10, rows: 8 };
const palette = {
  black: { cable: '#496b82', edge: '#c0dbe7', handle: '#496b82' },
  red: { cable: '#3ebbb8', edge: '#17565a', handle: '#36a3a3' },
};

function valueAt(signal, elapsed) {
  const { values, period } = signal;
  if (!period) return values[0];
  const n = values.length;
  const index = (elapsed % period) / period * n - 1 + n;
  const start = Math.floor(index);
  const first = values[start % n];
  return first + (values[(start + 1) % n] - first) * (index - start);
}

function risingTrigger({ values, period }) {
  const level = (Math.min(...values) + Math.max(...values)) / 2;
  const crossing = values.findIndex((value, i) => value > level && values.at(i - 1) <= level);
  if (crossing === -1) return null;
  const low = values.at(crossing - 1);
  const fraction = (level - low) / (values[crossing] - low);
  return (crossing + fraction) * period / values.length;
}

function createOscilloscope(host, { read, onProbeChange, onReading }) {
  host.innerHTML = `
    <div class="scope-case">
      <h2>Осциллограф</h2>
      <canvas class="scope-plot" role="img" aria-label="Осциллограмма напряжения"></canvas>
      <div class="scope-controls">
        <label>В/дел <select aria-label="Вольт на деление" data-volts></select></label>
        <label>мс/дел <select aria-label="Миллисекунд на деление" data-time></select></label>
        <label>Вход <select aria-label="Связь входа осциллографа" data-coupling><option>DC</option><option>AC</option></select></label>
        <label class="scope-sync">Синхронизация <select data-sync><option value="free">Свободная</option><option value="signal">По частоте</option><option value="manual">Вручную</option></select></label>
        <label class="scope-sync" data-manual-sync hidden>Опорная частота, Гц <input type="number" min="1" max="1000" step="any" value="50" required></label>
      </div>
      <div class="scope-probes" role="group" aria-label="Щупы осциллографа"></div>
      <p class="scope-info" role="status"></p>
      <div class="scope-actions">
        <button type="button" class="scope-run">Пауза</button>
        <button type="button" class="scope-clear">Снять щупы осциллографа</button>
      </div>
    </div>`;
  const canvas = host.querySelector('canvas');
  const pen = canvas.getContext('2d');
  const volts = host.querySelector('[data-volts]');
  const time = host.querySelector('[data-time]');
  const coupling = host.querySelector('[data-coupling]');
  const sync = host.querySelector('[data-sync]');
  const manualSync = host.querySelector('[data-manual-sync]');
  const referenceInput = manualSync.querySelector('input');
  const tray = host.querySelector('.scope-probes');
  const message = host.querySelector('.scope-info');
  const clear = host.querySelector('.scope-clear');
  const run = host.querySelector('.scope-run');
  const timeRanges = [.5, 1, 2, 5, 10, 20, 50, 100, 200];
  const maxDuration = timeRanges.at(-1) * grid.columns / 1000;
  const history = [];
  let signal;
  let probePair;
  let pausedAt = null;
  let frame = 0;
  let referenceFrequency = referenceInput.valueAsNumber;

  function options(selector, values, initial) {
    for (const value of values) selector.add(new Option(number.format(value), String(value), value === initial, value === initial));
  }
  options(volts, [.1, .2, .5, 1, 2, 5, 10], 2);
  options(time, timeRanges, 5);

  const leads = createProbeLeads(tray, {
    jack: (color) => tray.querySelector('[data-lead="' + color + '"]'),
    marker: 'scope-probe',
    names: { black: 'Опорный щуп', red: 'Щуп канала' },
    palette,
    onChange(change) {
      onProbeChange(change);
    },
  });

  function draw(now = performance.now() / 1000) {
    if (host.hidden) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * scale);
    const pixelHeight = Math.round(height * scale);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    pen.lineWidth = 1;
    pen.fillStyle = '#0e2226';
    pen.fillRect(0, 0, width, height);
    for (let x = 1; x < grid.columns; x++) {
      pen.strokeStyle = x === grid.columns / 2 ? '#749293' : '#355257';
      pen.beginPath();
      pen.moveTo(x * width / grid.columns, 0);
      pen.lineTo(x * width / grid.columns, height);
      pen.stroke();
    }
    for (let y = 1; y < grid.rows; y++) {
      pen.strokeStyle = y === grid.rows / 2 ? '#749293' : '#355257';
      pen.beginPath();
      pen.moveTo(0, y * height / grid.rows);
      pen.lineTo(width, y * height / grid.rows);
      pen.stroke();
    }
    const latest = history.at(-1);
    run.disabled = !latest;
    if (!latest) {
      setInfo('Осциллограмма без измерения', signal?.note ?? 'Подключи опорный щуп и щуп канала к двум точкам цепи.');
      return;
    }
    const { metrics } = latest;
    const acOnly = coupling.value === 'AC';
    const vertical = Number(volts.value);
    const duration = Number(time.value) * grid.columns / 1000;
    let start = (pausedAt ?? now) - duration;
    let syncStatus = '';
    if (sync.value !== 'free') {
      syncStatus = ' Периодического сигнала для синхронизации нет.';
      const { trigger, phaseStart, signal: { period } } = latest;
      if (trigger !== null) {
        const manual = sync.value === 'manual';
        const sweep = manual ? 1 / referenceFrequency : period;
        const firstCrossing = phaseStart + trigger;
        const aligned = firstCrossing + Math.floor((start - firstCrossing) / sweep) * sweep;
        if (aligned >= latest.start) {
          start = aligned;
          const matches = Math.abs(metrics.frequency - referenceFrequency) < 1e-6;
          syncStatus = manual ? ` Опорная ${number.format(referenceFrequency)} Гц. ${matches ? 'Частоты совпадают.' : 'Частоты различаются.'}` : ' Развёртка синхронизирована.';
        } else {
          syncStatus = ' Ожидание синхронизации.';
        }
      }
    }
    const vScale = height / (vertical * grid.rows);
    const fastest = history.reduce((frequency, sample) => Math.max(frequency, sample.metrics.frequency), 0);
    const points = Math.max(width, Math.ceil(duration * fastest * 16));
    let segment = 0;
    let started = false;
    let clipped = false;
    pen.beginPath();
    for (let i = 0; i <= points; i++) {
      const timestamp = start + i * duration / points;
      if (timestamp < history[0].start) continue;
      while (segment + 1 < history.length && history[segment + 1].start <= timestamp) segment++;
      const sample = history[segment];
      const offset = acOnly ? sample.metrics.average : 0;
      const y = height / 2 - (valueAt(sample.signal, timestamp - sample.phaseStart) - offset) * vScale;
      if (y < 0 || y > height) clipped = true;
      const x = i * width / points;
      if (started) pen.lineTo(x, y);
      else pen.moveTo(x, y);
      started = true;
    }
    pen.strokeStyle = '#71f4c9';
    pen.lineWidth = 2;
    pen.stroke();
    const label = 'Размах ' + number.format(metrics.span) + ' В · среднее ' + number.format(acOnly ? 0 : metrics.average) + ' В' +
      (metrics.frequency ? ' · ' + number.format(metrics.frequency) + ' Гц' : '');
    const reading = label + '.' + syncStatus;
    setInfo('Осциллограмма. ' + reading, reading + (clipped ? ' Увеличь В/дел: график выходит за экран.' : ''));
  }

  function setInfo(label, text) {
    if (canvas.getAttribute('aria-label') !== label) canvas.setAttribute('aria-label', label);
    if (message.textContent !== text) message.textContent = text;
  }

  function updateTrace() {
    frame = 0;
    if (host.hidden) return;
    const now = performance.now() / 1000;
    while (history.length > 1 && history[1].start <= now - maxDuration) history.shift();
    draw(now);
    const latest = history.at(-1);
    if (pausedAt === null && latest && (latest.metrics.frequency || now - latest.start < maxDuration)) {
      frame = requestAnimationFrame(updateTrace);
    }
  }

  function refresh() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (host.hidden) {
      history.length = 0;
      signal = null;
      probePair = null;
      pausedAt = null;
      run.textContent = 'Пауза';
      return;
    }
    const { black, red } = leads.connected;
    clear.disabled = !black && !red;
    if (pausedAt !== null) {
      draw();
      return;
    }
    const samePair = probePair?.black === black?.contact && probePair?.red === red?.contact;
    probePair = black && red ? { black: black.contact, red: red.contact } : null;
    signal = probePair ? read(probePair) : null;
    if (!samePair || !signal?.values) history.length = 0;
    if (signal?.values) {
      let latest = history.at(-1);
      if (!latest || latest.signal.period !== signal.period || latest.signal.values.length !== signal.values.length ||
          !signal.values.every((value, index) => value === latest.signal.values[index])) {
        const now = performance.now() / 1000;
        const period = latest?.signal.period;
        const phase = period ? ((now - latest.phaseStart) % period) / period : 0;
        const metrics = analyzeSignal(signal);
        latest = { signal, metrics, start: now, phaseStart: now - phase * signal.period,
          trigger: metrics.frequency ? risingTrigger(signal) : null };
        history.push(latest);
      }
      onReading?.({ mode: 'scope', value: latest.metrics.span, frequency: latest.metrics.frequency, ...probePair });
    }
    updateTrace();
  }

  clear.addEventListener('click', () => {
    leads.clear();
    onProbeChange({ placed: false });
  });
  run.addEventListener('click', () => {
    if (pausedAt === null) {
      pausedAt = performance.now() / 1000;
      run.textContent = 'Продолжить';
    } else {
      pausedAt = null;
      history.length = 0;
      run.textContent = 'Пауза';
    }
    refresh();
  });
  for (const control of [volts, time, coupling]) control.addEventListener('change', () => draw());
  function setSync(mode) {
    sync.value = mode;
    manualSync.hidden = sync.value !== 'manual';
    draw();
  }
  sync.addEventListener('change', () => setSync(sync.value));
  referenceInput.addEventListener('input', () => {
    if (!referenceInput.validity.valid) return;
    referenceFrequency = referenceInput.valueAsNumber;
    draw();
  });
  referenceInput.addEventListener('change', () => {
    if (!referenceInput.validity.valid) referenceInput.value = String(referenceFrequency);
    else referenceFrequency = referenceInput.valueAsNumber;
    draw();
  });
  new ResizeObserver(() => draw()).observe(canvas);
  return {
    register: leads.register, unregister: leads.unregister, touch: leads.touch,
    clearProbes: leads.clear, disarm: leads.disarm, redrawLeads: leads.invalidate, refresh, setSync,
  };
}

const sheet = document.getElementById('sandbox-sheet');
const viewport = document.getElementById('sandbox-scroll');
const marquee = document.getElementById('sandbox-marquee');
const boardMenu = document.getElementById('sandbox-menu');
const zoomReadout = document.getElementById('sandbox-zoom');
const zoomOut = document.getElementById('sandbox-zoom-out');
const zoomIn = document.getElementById('sandbox-zoom-in');
const pan = document.getElementById('sandbox-pan');
const zoomLevels = [.25, .35, .5, .65, .8, 1, 1.25, 1.5, 1.75, 2];
let zoom = 1;
let viewOrigin = { x: 0, y: 0 };
let selectedParts = new Set();
const canvas = document.getElementById('sandbox-wires');
const canvasPen = canvas.getContext('2d');
const empty = document.getElementById('sandbox-empty');
const power = document.getElementById('sandbox-power');
const undo = document.getElementById('sandbox-undo');
const reset = document.getElementById('sandbox-reset');
const status = document.getElementById('sandbox-status');
const wireItems = document.getElementById('sandbox-wire-items');
const wireCount = document.getElementById('sandbox-count');
const selectionStatus = document.getElementById('sandbox-wire-selection');

const kinds = {
  led: { name: 'Светодиод', maximum: 6 },
  resistor: { name: 'Резистор' },
  battery: { name: 'Батарейка', maximum: 1 },
  switch: { name: 'Ключ' },
  inductor: { name: 'Катушка' },
  capacitor: { name: 'Конденсатор' },
  diode: { name: 'Диод', maximum: 8 },
  ac: { name: 'Источник AC', maximum: 1 },
};
const isSource = (kind) => kind === 'battery' || kind === 'ac';
const isJunction = (kind) => kind === 'led' || kind === 'diode';
const bands = ['#242322', '#784221', '#dc382d', '#f18636', '#f6df43', '#38824c', '#315bcc', '#965bba', '#808885', '#f4efe3'];
const nominalOptions = [22, 47, 100, 220, 330, 470, 1000, 2200, 4700];
const wireColors = ['#167651', '#a16b20', '#386eaa', '#9c4e86', '#aa4b45'];
const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const parts = new Map();
const contacts = new Map();
const paletteButtons = new Map();
const wires = [];
const wirePaths = new Map();
let nextPart = 1;
let powered = false;
let selectedPin = null;
let wireTip = null;
let selectedWire = null;
let activeProbe = null;
let observeLessonReading = null;

const instruments = document.getElementById('sandbox-instruments');
const meterHost = document.getElementById('sandbox-multimeter');
const scopeHost = document.getElementById('sandbox-oscilloscope');
const meter = createMultimeter(meterHost, {
  initialMode: 'dcV',
  read: (probes) => probeCircuit(probes, circuitSetup()),
  onProbeChange: (change) => probeChanged(meter, change),
  onReading: (reading) => observeLessonReading?.(reading),
  findSeriesConnection(probes) {
    const { black, red } = probes;
    if (black === red) return null;
    const wire = wires.find((link) => link.includes(black) && link.includes(red));
    if (!wire) return null;
    const withoutWire = { ...circuitSetup(), wires: wires.filter((link) => link !== wire), powered: false };
    return probeCircuit(probes, withoutWire).sameNode ? null : () => removeWire(wire);
  },
});
const scope = createOscilloscope(scopeHost, {
  read: (probes) => sampleVoltage(probes, circuitSetup(true)),
  onProbeChange: (change) => probeChanged(scope, change),
  onReading: (reading) => observeLessonReading?.(reading),
});

function circuitSetup(withMeter = false) {
  const rows = [...parts.values()];
  if (withMeter && !meterHost.hidden) {
    const bridge = meter.currentBridge();
    if (bridge) rows.push({ id: 'meter-shunt', kind: 'resistor', pins: bridge, resistance: meterShunt });
  }
  return { parts: rows, wires, powered };
}

function probeChanged(instrument, { armed, placed }) {
  if (armed) {
    activeProbe = instrument;
    (instrument === meter ? scope : meter).disarm();
    selectPin(null);
  } else if (activeProbe === instrument || placed) {
    activeProbe?.disarm();
    activeProbe = null;
  }
  updateCircuit();
}

document.querySelectorAll('.sandbox-tools button').forEach((toggle) => {
  const panel = document.getElementById(toggle.getAttribute('aria-controls'));
  toggle.addEventListener('click', () => {
    const opening = panel.hidden;
    panel.hidden = !opening;
    toggle.setAttribute('aria-expanded', String(opening));
    const instrument = panel === meterHost ? meter : scope;
    if (!opening) {
      instrument.clearProbes();
      if (activeProbe === instrument) activeProbe = null;
    }
    instruments.hidden = meterHost.hidden && scopeHost.hidden;
    updateCircuit();
    if (opening && panel.getBoundingClientRect().top > window.innerHeight - 80) {
      panel.scrollIntoView({ block: 'nearest' });
    }
  });
});
meterHost.addEventListener('click', () => updateCircuit());
meterHost.addEventListener('change', () => updateCircuit());

function button(text, label) {
  const action = document.createElement('button');
  action.type = 'button';
  action.textContent = text;
  if (label) action.setAttribute('aria-label', label);
  return action;
}

function illustration(kind, resistance = 330) {
  const wrapper = document.createElement('span');
  wrapper.className = 'sandbox-art';
  wrapper.setAttribute('aria-hidden', 'true');
  const art = document.createElement('span');
  wrapper.append(art);
  if (kind === 'led') {
    art.className = 'led';
    art.innerHTML = '<span class="led-pop"></span>';
  }
  if (kind === 'battery') {
    art.className = 'battery';
    art.innerHTML = '<i></i><i></i><i></i>';
  }
  if (kind === 'switch') art.className = 'sandbox-key';
  if (kind === 'inductor') {
    art.className = 'sandbox-coil';
    art.innerHTML = '<i></i><i></i><i></i><i></i>';
  }
  if (kind === 'capacitor') art.className = 'sandbox-capacitor';
  if (kind === 'diode') art.className = 'sandbox-diode';
  if (kind === 'ac') {
    art.className = 'sandbox-ac-mark';
    art.textContent = '∿';
  }
  if (kind === 'resistor') {
    art.className = 'resistor';
    const digits = String(resistance);
    for (const color of [bands[digits[0]], bands[digits[1]], bands[digits.length - 2], '#c4a13b']) {
      const band = document.createElement('i');
      band.style.setProperty('--band', color);
      art.append(band);
    }
  }
  return wrapper;
}

function point(event) {
  const box = sheet.getBoundingClientRect();
  return { x: viewOrigin.x + (event.clientX - box.left) / zoom, y: viewOrigin.y + (event.clientY - box.top) / zoom };
}

function nodeAt(event) {
  return document.elementFromPoint(event.clientX, event.clientY);
}

function drag(handle, callbacks) {
  let start = null;
  let moved = false;
  let panFrame = 0;
  let pointer;
  function panAtEdge() {
    panFrame = 0;
    const { left, top, right, bottom } = sheet.getBoundingClientRect();
    const speed = (position, min, max) => Math.min(20, Math.max(0, position - max + 40) / 3) -
      Math.min(20, Math.max(0, min + 40 - position) / 3);
    const dx = speed(pointer.clientX, left, right);
    const dy = speed(pointer.clientY, top, bottom);
    if (!dx && !dy) return;
    translateView(dx, dy);
    callbacks.move(pointer, start);
    panFrame = requestAnimationFrame(panAtEdge);
  }
  handle.addEventListener('pointerdown', (event) => {
    if (start) return;
    moved = false;
    if (!event.isPrimary || !(callbacks.press ? callbacks.press(event) : event.button === 0)) return;
    start = { id: event.pointerId, x: event.clientX, y: event.clientY, world: point(event), shift: event.shiftKey };
    (callbacks.captureTarget ? event.target : handle).setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove', (event) => {
    if (start?.id !== event.pointerId) return;
    if (!moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6) return;
    if (!moved) {
      moved = true;
      callbacks.start?.(start);
    }
    callbacks.move(event, start);
    if (callbacks.autoPan) {
      pointer = event;
      if (!panFrame) panFrame = requestAnimationFrame(panAtEdge);
    }
  });
  const finish = (event) => {
    if (start?.id !== event.pointerId) return;
    cancelAnimationFrame(panFrame);
    panFrame = 0;
    start = null;
    if (moved) callbacks.end(event, event.type === 'pointerup');
  };
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
  handle.addEventListener('lostpointercapture', finish);
  handle.addEventListener('click', (event) => {
    if (moved && event.detail > 0) event.stopImmediatePropagation();
  }, true);
}

function movePart(part, x, y) {
  part.x = Math.round(x);
  part.y = Math.round(y);
  placePart(part);
}

function placePart({ x, y, card }) {
  card.style.left = (x - viewOrigin.x) * zoom + 'px';
  card.style.top = (y - viewOrigin.y) * zoom + 'px';
}

function revealPart(part) {
  const { left, right, top, bottom } = partBounds([part]);
  const x = (left - viewOrigin.x) * zoom;
  const y = (top - viewOrigin.y) * zoom;
  const dx = x < 12 ? x - 12 : Math.max(0, (right - viewOrigin.x) * zoom + 12 - sheet.clientWidth);
  const dy = y < 12 ? y - 12 : Math.max(0, (bottom - viewOrigin.y) * zoom + 12 - sheet.clientHeight);
  translateView(dx, dy);
}

function partBounds(group) {
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { x, y, card } of group) {
    bounds.left = Math.min(bounds.left, x);
    bounds.top = Math.min(bounds.top, y);
    bounds.right = Math.max(bounds.right, x + card.offsetWidth);
    bounds.bottom = Math.max(bounds.bottom, y + card.offsetHeight);
  }
  return bounds;
}

function displayBoard() {
  const grid = Math.max(10, 20 * zoom);
  sheet.style.setProperty('--board-zoom', zoom);
  sheet.style.backgroundSize = grid + 'px ' + grid + 'px';
  sheet.style.backgroundPosition = `${-viewOrigin.x * zoom % grid}px ${-viewOrigin.y * zoom % grid}px`;
  for (const part of parts.values()) placePart(part);
  zoomReadout.value = format.format(zoom * 100) + '%';
  zoomOut.disabled = zoom <= zoomLevels[0];
  zoomIn.disabled = zoom >= zoomLevels.at(-1);
  drawWires();
}

function translateView(dx, dy) {
  viewOrigin.x += dx / zoom;
  viewOrigin.y += dy / zoom;
  displayBoard();
}

function showBoardPoint(scale, { x, y }, anchorX = sheet.clientWidth / 2, anchorY = sheet.clientHeight / 2) {
  zoom = scale;
  viewOrigin = { x: x - anchorX / zoom, y: y - anchorY / zoom };
  displayBoard();
}

function changeZoom(direction) {
  const center = { x: viewOrigin.x + sheet.clientWidth / (2 * zoom), y: viewOrigin.y + sheet.clientHeight / (2 * zoom) };
  const next = direction > 0 ? (zoom < zoomLevels[0] ? Math.min(zoomLevels[0], zoom * 1.5) : zoomLevels.find((level) => level > zoom)) :
    zoomLevels.findLast((level) => level < zoom);
  if (next !== undefined) showBoardPoint(next, center);
}

function centerBoard() {
  if (!parts.size) {
    showBoardPoint(1, { x: sheet.clientWidth / 2, y: sheet.clientHeight / 2 });
    return;
  }
  const { left, top, right, bottom } = partBounds(parts.values());
  const fit = Math.min(sheet.clientWidth / (right - left + 36), sheet.clientHeight / (bottom - top + 36));
  if (fit > 0) showBoardPoint(Math.min(zoom, zoomLevels.findLast((level) => level <= fit) ?? fit),
    { x: (left + right) / 2, y: (top + bottom) / 2 });
}

function selectParts(next) {
  selectedParts = next;
  for (const part of parts.values()) part.card.toggleAttribute('data-selected', next.has(part));
}

function selectPart(part, add) {
  const next = new Set(add ? selectedParts : []);
  if (next.has(part)) next.delete(part);
  else next.add(part);
  selectParts(next);
  selectPin(null);
  selectWire(null);
}

function freeSpot() {
  const left = Math.round(viewOrigin.x) + 16;
  const top = Math.round(viewOrigin.y) + 16;
  const right = left + Math.max(156, sheet.clientWidth / zoom - 32);
  const placed = [...parts.values()];
  for (let y = top; ; y += 154) {
    for (let x = left; x + 156 <= right; x += 172) {
      if (!placed.some((part) => part.x < x + 156 && part.x + 156 > x &&
          part.y < y + 146 && part.y + part.card.offsetHeight > y)) return { x, y };
    }
  }
}

function selectPin(pin) {
  selectedPin = pin;
  contacts.forEach(({ control }, id) => control.setAttribute('aria-pressed', String(id === pin)));
  if (pin && selectedWire) selectWire(null);
}

function selectWire(wire) {
  selectedWire = wire;
  selectionStatus.textContent = wire ? 'Провод выбран · Delete — удалить' : '';
  drawWires();
}

function join(first, second) {
  if (first === second || !contacts.has(first) || !contacts.has(second)) return;
  if (wires.some((wire) => wire.includes(first) && wire.includes(second))) return;
  wires.push([first, second]);
  renderWires();
  updateCircuit();
}

function terminal(part, pin, index) {
  const polarized = part.kind === 'battery' || part.kind === 'led';
  const text = polarized ? ['+', '−'][index] : part.kind === 'ac' ? ['A', 'B'][index] : part.kind === 'diode' ? ['А', 'К'][index] : String(index + 1);
  const terminalName = polarized ? ['плюс', 'минус'][index] : part.kind === 'diode' ? ['анод', 'катод'][index] : 'контакт ' + text;
  const label = part.label + ', ' + terminalName;
  const control = button(text, label);
  control.className = 'sandbox-pin';
  control.dataset.pin = pin;
  if (polarized) control.dataset.polarity = index ? 'negative' : 'positive';
  control.setAttribute('aria-pressed', 'false');
  contacts.set(pin, { control, label });
  meter.register(pin, control);
  scope.register(pin, control);
  drag(control, {
    autoPan: true,
    start() { selectPin(pin); },
    move(event) {
      wireTip = point(event);
      drawWires();
    },
    end(event, dropped) {
      const target = dropped ? nodeAt(event)?.closest('[data-pin]') : null;
      wireTip = null;
      selectPin(null);
      if (target) join(pin, target.dataset.pin);
      drawWires();
    },
  });
  control.addEventListener('click', () => {
    if (activeProbe) {
      activeProbe.touch(control);
      return;
    }
    if (selectedPin) {
      const start = selectedPin;
      selectPin(null);
      join(start, pin);
    } else {
      selectPin(pin);
    }
  });
  return control;
}

function setting(part, title, values, initial, unit, onChange) {
  const selector = document.createElement('select');
  selector.setAttribute('aria-label', title + ', ' + part.label);
  for (const value of values) {
    selector.add(new Option(unit(value), String(value), value === initial, value === initial));
  }
  selector.addEventListener('change', () => {
    onChange(Number(selector.value));
    updateCircuit();
  });
  return selector;
}

function generatorFrequency(part) {
  const control = document.createElement('label');
  control.className = 'sandbox-frequency';
  const input = document.createElement('input');
  input.type = 'number';
  input.min = '10';
  input.max = '200';
  input.step = 'any';
  input.required = true;
  input.value = String(part.frequency);
  input.title = 'Частота от 10 до 200 Гц';
  input.setAttribute('aria-label', 'Частота, ' + part.label);
  const presets = document.createElement('datalist');
  presets.id = 'frequency-options-' + part.id;
  input.setAttribute('list', presets.id);
  for (const frequency of [10, 25, 50, 100, 200]) presets.append(new Option('', String(frequency)));
  input.addEventListener('change', () => {
    if (!input.validity.valid) {
      input.value = String(part.frequency);
      return;
    }
    part.frequency = input.valueAsNumber;
    updateCircuit();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') input.blur();
  });
  control.append(input, 'Гц', presets);
  return control;
}

function addPart(kind, drop) {
  const config = kinds[kind];
  if (paletteButtons.get(kind).disabled) return;
  const number = nextPart++;
  const part = { id: String(number), kind, label: config.name + ' ' + number, pins: [number + ':1', number + ':2'] };
  const spot = drop ? { x: drop.x - 78, y: drop.y - 60 } : freeSpot();
  const card = document.createElement('article');
  card.className = 'sandbox-part';
  card.dataset.partId = part.id;
  card.setAttribute('aria-label', part.label);
  const head = document.createElement('header');
  const handle = button(part.label, 'Переместить, ' + part.label);
  handle.className = 'sandbox-handle';
  const remove = button('×', 'Убрать, ' + part.label);
  remove.className = 'sandbox-delete';
  remove.addEventListener('click', () => removeParts([part]));
  head.append(handle, remove);
  const body = document.createElement('div');
  body.className = 'sandbox-body';
  const art = illustration(kind);
  body.append(terminal(part, part.pins[0], 0), art, terminal(part, part.pins[1], 1));
  const detail = document.createElement('div');
  detail.className = 'sandbox-detail';
  if (kind === 'battery') {
    part.voltage = 4.5;
    detail.append(setting(part, 'Напряжение', [1.5, 3, 4.5, 6, 9, 12], 4.5,
      (value) => format.format(value) + ' В', (value) => { part.voltage = value; }));
  }
  if (kind === 'resistor') {
    part.resistance = 330;
    card.classList.add('sandbox-part-metered');
    part.readout = document.createElement('span');
    part.readout.className = 'sandbox-readout';
    const unit = (ohms) => ohms >= 1000 ? format.format(ohms / 1000) + ' кОм' : ohms + ' Ом';
    detail.append(setting(part, 'Номинал', nominalOptions, 330, unit, (ohms) => {
      part.resistance = ohms;
      art.replaceChildren(...illustration(kind, part.resistance).childNodes);
    }), part.readout);
  }
  if (kind === 'diode') detail.textContent = 'Кремниевый · 0,7 В';
  if (kind === 'inductor' || kind === 'capacitor' || kind === 'ac') {
    card.classList.add('sandbox-part-metered');
    const coil = kind === 'inductor';
    part.readout = document.createElement('span');
    part.readout.className = 'sandbox-readout';
    if (coil) {
      part.henries = 0.1;
      part.readout.title = 'Сопротивление обмотки в модели — 4 Ом';
      detail.append(setting(part, 'Индуктивность', [10, 47, 100, 220, 470], 100,
        (value) => value + ' мГн', (value) => { part.henries = value / 1000; }));
    } else if (kind === 'capacitor') {
      part.farads = 100e-6;
      part.readout.title = 'Неполярный конденсатор. Сопротивление потерь в модели — 0,1 Ом.';
      detail.append(setting(part, 'Ёмкость', [1, 10, 47, 100, 220, 470, 1000], 100,
        (value) => value + ' мкФ', (value) => { part.farads = value * 1e-6; }));
    } else {
      part.frequency = 50;
      part.readout.title = 'Синусоида, 4,5 В амплитуда';
      detail.append(generatorFrequency(part));
    }
    detail.append(part.readout);
  }
  if (kind === 'switch') {
    part.toggle = button('Замкнуть');
    part.toggle.addEventListener('click', () => {
      part.closed = !part.closed;
      updateCircuit();
      if (!meterHost.hidden && part.closed) meter.refresh({ sound: true });
    });
    detail.append(part.toggle);
  }
  if (kind === 'led') {
    part.ledLabel = document.createElement('span');
    part.replace = button('Заменить', 'Заменить, ' + part.label);
    part.replace.addEventListener('click', () => {
      part.burned = false;
      updateCircuit();
    });
    detail.append(part.ledLabel, part.replace);
  }
  card.append(head, body, detail);
  Object.assign(part, { card, art, handle });
  parts.set(part.id, part);
  sheet.append(card);
  movePart(part, spot.x, spot.y);
  let origins;
  drag(card, {
    press: (event) => event.button === 0 && (!event.target.closest('button, select, input') || handle.contains(event.target)),
    captureTarget: true,
    autoPan: true,
    start() {
      if (!selectedParts.has(part)) selectParts(new Set([part]));
      origins = [...selectedParts].map((item) => [item, item.x, item.y]);
      for (const [item] of origins) item.card.setAttribute('data-moving', '');
    },
    move(event, from) {
      const { x: pointerX, y: pointerY } = point(event);
      const dx = pointerX - from.world.x;
      const dy = pointerY - from.world.y;
      for (const [item, x, y] of origins) movePart(item, x + dx, y + dy);
      drawWires();
    },
    end(event, dropped) {
      for (const [item, x, y] of origins) {
        if (!dropped) movePart(item, x, y);
        item.card.removeAttribute('data-moving');
      }
      drawWires();
    },
  });
  handle.addEventListener('click', (event) => selectPart(part, event.shiftKey));
  handle.addEventListener('keydown', (event) => {
    const directions = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] };
    const offset = directions[event.key];
    if (!offset) return;
    event.preventDefault();
    movePart(part, part.x + offset[0], part.y + offset[1]);
    revealPart(part);
  });
  if (!drop) {
    revealPart(part);
    handle.focus({ preventScroll: true });
  }
  updateCircuit();
  return part;
}

function removeParts(group) {
  const removedPins = new Set(group.flatMap(({ pins }) => pins));
  if (group.some(({ kind }) => isSource(kind))) powered = false;
  for (let i = wires.length - 1; i >= 0; i--) {
    if (wires[i].some((pin) => removedPins.has(pin))) wires.splice(i, 1);
  }
  if (selectedWire && !wires.includes(selectedWire)) selectWire(null);
  if (removedPins.has(selectedPin)) selectPin(null);
  for (const pin of removedPins) {
    const { control } = contacts.get(pin);
    meter.unregister(control);
    scope.unregister(control);
    contacts.delete(pin);
  }
  for (const part of group) {
    selectedParts.delete(part);
    parts.delete(part.id);
    part.card.remove();
  }
  renderWires();
  updateCircuit();
  paletteButtons.get(group[0].kind).focus({ preventScroll: true });
}

for (const [kind, { name }] of Object.entries(kinds)) {
  const tile = button(name);
  tile.className = 'sandbox-tile';
  tile.prepend(illustration(kind));
  paletteButtons.set(kind, tile);
  document.getElementById('palette-items').append(tile);
  let ghost;
  drag(tile, {
    start() {
      ghost = document.createElement('span');
      ghost.className = 'sandbox-ghost';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.append(illustration(kind));
      document.body.append(ghost);
      sheet.setAttribute('data-drop', '');
    },
    move(event) {
      ghost.style.left = event.clientX + 'px';
      ghost.style.top = event.clientY + 'px';
    },
    end(event, dropped) {
      ghost.remove();
      sheet.removeAttribute('data-drop');
      if (dropped && sheet.contains(nodeAt(event))) addPart(kind, point(event));
    },
  });
  tile.addEventListener('click', () => addPart(kind));
}

function position(pin, sheetBox) {
  const rect = contacts.get(pin).control.getBoundingClientRect();
  const direction = pin.endsWith(':1') ? -1 : 1;
  return { x: (rect.left + rect.width / 2 - sheetBox.left + direction * rect.width / 2) / zoom - direction,
    y: (rect.top + rect.height / 2 - sheetBox.top) / zoom, direction };
}

function wirePath(from, to) {
  const path = new Path2D();
  const reach = Math.min(75, 15 + Math.hypot(to.x - from.x, to.y - from.y) * .28);
  const drop = Math.abs(to.y - from.y) < 70 ? 18 : 0;
  path.moveTo(from.x, from.y);
  path.bezierCurveTo(from.x + from.direction * reach, from.y + drop,
    to.x + (to.direction ?? 0) * reach, to.y + drop, to.x, to.y);
  return path;
}

function drawWires() {
  const { left, top } = sheet.getBoundingClientRect();
  const width = sheet.clientWidth;
  const height = sheet.clientHeight;
  if (!width || !height) return;
  const scale = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * scale);
  const pixelHeight = Math.round(height * scale);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  canvasPen.setTransform(scale, 0, 0, scale, 0, 0);
  canvasPen.clearRect(0, 0, width, height);
  canvasPen.scale(zoom, zoom);
  canvasPen.lineCap = 'round';
  wirePaths.clear();
  function draw(path, color, highlighted = false) {
    canvasPen.lineWidth = highlighted ? 11 : 5.5;
    canvasPen.strokeStyle = highlighted ? '#ffffff' : '#fafff7';
    canvasPen.stroke(path);
    if (highlighted) {
      canvasPen.lineWidth = 8;
      canvasPen.strokeStyle = '#ffcb63';
      canvasPen.stroke(path);
    }
    canvasPen.lineWidth = highlighted ? 4 : 3;
    canvasPen.strokeStyle = color;
    canvasPen.stroke(path);
  }
  wires.forEach((wire, i) => {
    const [first, last] = wire;
    const path = wirePath(position(first, { left, top }), position(last, { left, top }));
    wirePaths.set(wire, path);
    if (wire !== selectedWire) draw(path, wireColors[i % wireColors.length]);
  });
  if (selectedWire) draw(wirePaths.get(selectedWire), '#744224', true);
  if (wireTip && selectedPin) draw(wirePath(position(selectedPin, { left, top }), {
    x: wireTip.x - viewOrigin.x, y: wireTip.y - viewOrigin.y,
  }), '#346e4e');
  meter.redrawLeads();
  scope.redrawLeads();
}

function hitWire(event) {
  if (event.target.closest('button, select, input')) return null;
  const { x, y } = point(event);
  canvasPen.save();
  canvasPen.setTransform(1, 0, 0, 1, 0, 0);
  canvasPen.lineWidth = 16 / zoom;
  const match = [...wires].reverse().find((wire) => canvasPen.isPointInStroke(wirePaths.get(wire), x - viewOrigin.x, y - viewOrigin.y));
  canvasPen.restore();
  return match ?? null;
}

function removeWire(wire) {
  const index = wires.indexOf(wire);
  if (index < 0) return;
  if (wire === selectedWire) selectWire(null);
  wires.splice(index, 1);
  sheet.removeAttribute('data-wire-hover');
  renderWires();
  updateCircuit();
}

function partAt(target) {
  return parts.get(target.closest('[data-part-id]')?.dataset.partId);
}

let menuAnchor;
function closeBoardMenu(restoreFocus = false) {
  if (boardMenu.hidden) return;
  boardMenu.hidden = true;
  if (restoreFocus) menuAnchor.focus({ preventScroll: true });
  menuAnchor = null;
}

function openBoardMenu({ part, wire, x, y, anchor }) {
  const items = [];
  selectPin(null);
  selectWire(wire ?? null);
  if (wire) {
    selectParts(new Set());
    boardMenu.setAttribute('aria-label', 'Действия с проводом');
    items.push(['Удалить провод', () => removeWire(wire), true]);
  } else if (part) {
    if (!selectedParts.has(part)) selectParts(new Set([part]));
    boardMenu.setAttribute('aria-label', part.label);
    if (part.toggle) items.push([part.closed ? 'Разомкнуть ключ' : 'Замкнуть ключ', () => part.toggle.click()]);
    if (part.burned) items.push(['Заменить светодиод', () => part.replace.click()]);
    items.push(['Удалить деталь', () => removeParts([part]), true]);
    if (selectedParts.size > 1) {
      const group = [...selectedParts];
      items.push(['Удалить выделенные (' + group.length + ')', () => removeParts(group), true]);
    }
  } else {
    boardMenu.setAttribute('aria-label', 'Действия на доске');
    items.push(['Центрировать', centerBoard]);
    if (parts.size) items.push(['Выделить все детали', () => selectParts(new Set(parts.values()))]);
    if (selectedParts.size) items.push(['Снять выделение', () => selectParts(new Set())]);
  }
  boardMenu.replaceChildren(...items.map(([label, run, danger]) => {
    const item = button(label);
    item.setAttribute('role', 'menuitem');
    item.tabIndex = -1;
    item.toggleAttribute('data-danger', Boolean(danger));
    item.addEventListener('click', () => {
      closeBoardMenu(true);
      run();
    });
    return item;
  }));
  menuAnchor = anchor;
  boardMenu.hidden = false;
  boardMenu.style.left = Math.max(8, Math.min(x, document.documentElement.clientWidth - boardMenu.offsetWidth - 8)) + 'px';
  boardMenu.style.top = Math.max(8, Math.min(y, window.innerHeight - boardMenu.offsetHeight - 8)) + 'px';
  boardMenu.firstElementChild.focus({ preventScroll: true });
}

function renderWires() {
  wireCount.textContent = '(' + wires.length + ')';
  undo.disabled = !wires.length;
  wireItems.replaceChildren(...wires.map((wire) => {
    const [from, to] = wire;
    const row = document.createElement('li');
    const label = contacts.get(from).label + ' / ' + contacts.get(to).label;
    const remove = button('Убрать', 'Убрать провод ' + label);
    remove.addEventListener('click', () => {
      removeWire(wire);
      (wireItems.querySelector('button') ?? wireItems.previousElementSibling).focus();
    });
    row.append(label, remove);
    return row;
  }));
  drawWires();
}

function updateCircuit() {
  const rows = [...parts.values()];
  const result = inspectCircuit(circuitSetup(true));
  for (const part of rows) {
    if (['inductor', 'resistor', 'capacitor'].includes(part.kind)) {
      const currents = part.kind === 'inductor' ? result.coilAmps : part.kind === 'capacitor' ? result.capacitorAmps : result.resistorAmps;
      const amps = currents.get(part.id) ?? 0;
      part.readout.textContent = format.format(amps * 1000) + ' мА' + (result.ac ? ' действ.' : '');
    }
    if (part.kind === 'ac') part.readout.textContent = '3,18 В действ.';
    if (part.kind === 'switch') {
      part.art.firstElementChild.classList.toggle('closed', Boolean(part.closed));
      part.toggle.textContent = part.closed ? 'Разомкнуть' : 'Замкнуть';
    }
    if (part.kind !== 'led') continue;
    const reading = result.leds.get(part.id);
    const art = part.art.firstElementChild;
    const lit = reading.state === 'lit';
    if (reading.state === 'overload') part.burned = true;
    art.classList.toggle('bright', lit && reading.amps >= .005);
    art.classList.toggle('dim', lit && reading.amps < .005);
    art.classList.toggle('popping', reading.state === 'overload');
    art.classList.toggle('burned', Boolean(part.burned));
    part.replace.hidden = !part.burned;
    part.replace.disabled = powered;
    part.ledLabel.hidden = Boolean(part.burned);
    part.ledLabel.textContent = lit ? format.format(reading.amps * 1000) + ' мА' + (result.ac ? ' действ.' : '') : 'Не горит';
  }
  const messages = {
    off: 'Питание выключено.',
    open: 'Питание включено. Светодиоды не горят. Проверь соединения и положение ключа.',
    lit: 'Цепь работает. Ток указан рядом с горящими светодиодами.',
    short: 'Короткое замыкание. Проверь, не соединяются ли плюс и минус напрямую.',
    overload: 'Светодиод перегорел от слишком большого тока. Выключи питание, проверь резистор и замени светодиод.',
    burned: 'Замени перегоревший светодиод при выключенном питании.',
    reversed: 'Светодиод подключён в обратной полярности.',
    bypassed: 'Два контакта светодиода соединены проводом в обход детали.',
  };
  const currentLabel = result.ac ? 'Действующий ток источника' : 'Ток источника';
  if (result.ac && result.settled === false) {
    status.textContent = 'Расчёт не достиг установившегося режима. Показания за последний период приблизительные.';
  } else if (result.state === 'open' && (result.sourceAmps > 1e-6 || !rows.some(({ kind }) => kind === 'led'))) {
    status.textContent = currentLabel + ' · ' + format.format(result.sourceAmps * 1000) + ' мА.';
  } else if (result.state === 'lit' && result.ac) {
    status.textContent = currentLabel + ' · ' + format.format(result.sourceAmps * 1000) + ' мА. Светодиод проводит при прямой полярности.';
  } else {
    status.textContent = messages[result.state];
  }
  status.dataset.tone = result.state === 'lit' ? 'good' : powered && result.state !== 'open' ? 'warn' : '';
  power.setAttribute('aria-pressed', String(powered));
  power.textContent = powered ? 'Выключить питание' : 'Включить питание';
  const sourcePresent = rows.some(({ kind }) => isSource(kind));
  const junctionCount = rows.filter(({ kind }) => isJunction(kind)).length;
  power.disabled = !sourcePresent;
  reset.disabled = !rows.length;
  empty.hidden = Boolean(rows.length);
  paletteButtons.forEach((control, kind) => {
    const max = kinds[kind].maximum;
    const sameKindLimit = max !== undefined && rows.filter((part) => part.kind === kind).length >= max;
    control.disabled = isSource(kind) ? sourcePresent : sameKindLimit || isJunction(kind) && junctionCount >= 8;
    control.title = !control.disabled ? '' : isSource(kind) ? 'На доске уже есть источник питания'
      : junctionCount >= 8 ? 'На доске уже восемь диодов и светодиодов' : 'На доске уже ' + max + ' шт.';
  });
  if (!meterHost.hidden) meter.refresh();
  scope.refresh();
}

power.addEventListener('click', () => {
  powered = !powered;
  updateCircuit();
});
undo.addEventListener('click', () => removeWire(wires.at(-1)));
function clearBoard() {
  powered = false;
  selectedParts.clear();
  selectWire(null);
  wires.length = 0;
  for (const part of parts.values()) part.card.remove();
  parts.clear();
  for (const { control } of contacts.values()) {
    meter.unregister(control);
    scope.unregister(control);
  }
  contacts.clear();
  meter.clearProbes();
  scope.clearProbes();
  activeProbe = null;
  selectPin(null);
  wireTip = null;
  nextPart = 1;
  centerBoard();
  renderWires();
  updateCircuit();
}
reset.addEventListener('click', () => {
  clearBoard();
  paletteButtons.get('led').focus();
});
zoomOut.addEventListener('click', () => changeZoom(-1));
zoomIn.addEventListener('click', () => changeZoom(1));
sheet.addEventListener('wheel', (event) => {
  if (event.ctrlKey || event.metaKey || event.target.closest('input:focus')) return;
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? sheet.clientHeight : 1;
  if (!event.deltaY) return;
  event.preventDefault();
  closeBoardMenu();
  const amount = Math.max(-180, Math.min(180, event.deltaY * unit));
  const next = Math.max(Math.min(zoom, zoomLevels[0]), Math.min(zoomLevels.at(-1), zoom * Math.exp(-amount / 450)));
  if (next === zoom) return;
  const { left, top } = sheet.getBoundingClientRect();
  showBoardPoint(next, point(event), event.clientX - left, event.clientY - top);
}, { passive: false });
document.getElementById('sandbox-center').addEventListener('click', centerBoard);
pan.addEventListener('click', () => {
  const enabled = sheet.toggleAttribute('data-pan-mode');
  pan.setAttribute('aria-pressed', String(enabled));
});

let panOrigin;
drag(sheet, {
  press(event) {
    if (event.button !== 1 && !(event.button === 0 && event.target === sheet && sheet.hasAttribute('data-pan-mode'))) return false;
    event.preventDefault();
    return true;
  },
  start() {
    panOrigin = { ...viewOrigin };
    sheet.setAttribute('data-panning', '');
  },
  move(event, from) {
    viewOrigin = { x: panOrigin.x + (from.x - event.clientX) / zoom, y: panOrigin.y + (from.y - event.clientY) / zoom };
    displayBoard();
  },
  end(event, dropped) {
    if (!dropped) {
      viewOrigin = panOrigin;
      displayBoard();
    }
    sheet.removeAttribute('data-panning');
  },
});
sheet.addEventListener('auxclick', (event) => {
  if (event.button === 1) event.preventDefault();
});

let previousSelection, initialSelection, selectionOrigin;
drag(sheet, {
  press: (event) => event.button === 0 && event.pointerType !== 'touch' && event.target === sheet && !sheet.hasAttribute('data-pan-mode'),
  autoPan: true,
  start(from) {
    previousSelection = selectedParts;
    initialSelection = from.shift ? previousSelection : new Set();
    selectionOrigin = from.world;
    selectPin(null);
    selectWire(null);
    sheet.removeAttribute('data-wire-hover');
    marquee.hidden = false;
  },
  move(event) {
    const pointer = point(event);
    const left = Math.min(pointer.x, selectionOrigin.x);
    const right = Math.max(pointer.x, selectionOrigin.x);
    const top = Math.min(pointer.y, selectionOrigin.y);
    const bottom = Math.max(pointer.y, selectionOrigin.y);
    Object.assign(marquee.style, {
      left: (left - viewOrigin.x) * zoom + 'px', top: (top - viewOrigin.y) * zoom + 'px',
      width: (right - left) * zoom + 'px', height: (bottom - top) * zoom + 'px',
    });
    const next = new Set(initialSelection);
    for (const part of parts.values()) {
      if (part.x < right && part.x + part.card.offsetWidth > left &&
          part.y < bottom && part.y + part.card.offsetHeight > top) next.add(part);
    }
    selectParts(next);
  },
  end(event, dropped) {
    if (!dropped) selectParts(previousSelection);
    marquee.hidden = true;
  },
});
sheet.addEventListener('pointermove', (event) => {
  sheet.toggleAttribute('data-wire-hover', Boolean(marquee.hidden && !wireTip && !sheet.hasAttribute('data-pan-mode') && !sheet.hasAttribute('data-panning') && hitWire(event)));
});
sheet.addEventListener('pointerleave', () => sheet.removeAttribute('data-wire-hover'));
sheet.addEventListener('click', (event) => {
  if (event.target.closest('button, select, input') || (event.target === sheet && sheet.hasAttribute('data-pan-mode'))) return;
  const wire = hitWire(event);
  const part = !wire && partAt(event.target);
  if (part) {
    selectPart(part, event.shiftKey);
    return;
  }
  if (!event.shiftKey || wire) selectParts(new Set());
  selectPin(null);
  selectWire(wire);
  if (wire) sheet.focus({ preventScroll: true });
});
sheet.addEventListener('contextmenu', (event) => {
  if (event.target.closest('input')) return;
  event.preventDefault();
  const wire = hitWire(event);
  const part = wire ? undefined : partAt(event.target);
  openBoardMenu({ part, wire, x: event.clientX, y: event.clientY, anchor: part?.handle ?? sheet });
});
sheet.addEventListener('keydown', (event) => {
  if (event.target.closest('input')) return;
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault();
    const part = partAt(event.target);
    const wire = part ? null : selectedWire;
    const anchor = part?.handle ?? sheet;
    const { left, bottom, top } = anchor.getBoundingClientRect();
    openBoardMenu({ part, wire, x: left + 10, y: part ? bottom : top + 10, anchor });
    return;
  }
  if (event.target !== sheet) return;
  const directions = { ArrowLeft: [-80, 0], ArrowRight: [80, 0], ArrowUp: [0, -80], ArrowDown: [0, 80] };
  if (directions[event.key]) {
    event.preventDefault();
    translateView(...directions[event.key]);
  } else if (event.key === 'Delete' && selectedWire) {
    event.preventDefault();
    removeWire(selectedWire);
  }
});
boardMenu.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') event.preventDefault();
    event.stopPropagation();
    closeBoardMenu(true);
    return;
  }
  const items = Array.from(boardMenu.children);
  const index = items.indexOf(document.activeElement);
  const next = { ArrowDown: (index + 1) % items.length, ArrowUp: (index + items.length - 1) % items.length, Home: 0, End: items.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  items[next].focus({ preventScroll: true });
});
boardMenu.addEventListener('focusout', (event) => {
  if (!boardMenu.contains(event.relatedTarget)) closeBoardMenu();
});
document.addEventListener('pointerdown', (event) => {
  if (!boardMenu.contains(event.target)) closeBoardMenu();
});
window.addEventListener('resize', () => closeBoardMenu());
window.addEventListener('scroll', () => closeBoardMenu(), { passive: true });
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    activeProbe?.disarm();
    activeProbe = null;
    selectParts(new Set());
    selectPin(null);
    wireTip = null;
    selectWire(null);
  }
});
new ResizeObserver(displayBoard).observe(viewport);
displayBoard();
updateCircuit();

function loadLessonExample(example, scroll = false) {
  const [, components, nets, positions] = example;
  clearBoard();
  components.forEach(([kind, value], position) => {
    const [x, y] = positions?.[position] ?? [102 + position % 3 * 170, 81 + Math.floor(position / 3) * 148];
    const part = addPart(kind, { x, y });
    if (value !== undefined) {
      const control = part.card.querySelector('select, input[type="number"]');
      control.value = String(value);
      control.dispatchEvent(new Event('change'));
    }
  });
  for (const [first, ...others] of nets) {
    for (const other of others) wires.push([first, other]);
  }
  renderWires();
  updateCircuit();
  centerBoard();
  if (scroll) viewport.scrollIntoView({ block: 'center' });
}

function runGuidedLesson(lesson, container, layout, navigation) {
  const prompts = {
    'part-resistor': {
      meter: ['ohm', '2:1', '2:2', 330, 'Ω'],
      measure: 'При выключенном питании приложи щупы к ножкам резистора и запиши сопротивление.',
      question: 'Что произойдёт с током, если увеличить напряжение с 3 до 6 В при том же резисторе?',
      choices: ['Удвоится', 'Уменьшится вдвое', 'Останется прежним'], correct: 0,
      build: 'Подключи к батарейке 6 В резистор 1 кОм. Включи питание. Ток должен быть 6 мА.',
      check: ({ battery, resistors, result }) => battery?.voltage === 6 && resistors.some(({ resistance }) => resistance === 1000) && near(result.sourceAmps, .006),
    },
    'part-led': {
      meter: ['diode', '3:2', '3:1', 2, 'В'],
      measure: 'Выключи питание. В режиме «Проверка диода» подведи чёрный щуп к минусу светодиода, красный к плюсу. Запиши падение напряжения.',
      question: 'Как уменьшить ток через светодиод при той же батарейке?',
      choices: ['Поставить меньший резистор', 'Поставить больший резистор последовательно', 'Соединить ножки светодиода проводом'], correct: 1,
      build: 'Собери цепь с батарейкой 4,5 В, светодиодом и резистором 1 кОм. Включи питание. Светодиод должен загореться при токе около 2,50 мА.',
      check: ({ battery, resistors, result }) => battery?.voltage === 4.5 && resistors.some(({ resistance }) => resistance === 1000) &&
        [...result.leds.values()].some(({ state, amps }) => state === 'lit' && near(amps, .0025)),
    },
    'part-battery': {
      meter: ['dcV', '1:2', '1:1', 4.5, 'В'],
      measure: 'Включи батарейку. В режиме DC подведи красный щуп к плюсу, чёрный к минусу. Запиши напряжение.',
      question: 'Каким станет показание, если переставить щупы местами?',
      choices: ['0 В', '+4,5 В', '−4,5 В'], correct: 2,
      build: 'Выбери 9 В и подключи к батарейке нагрузку 1 кОм. Включи питание и проверь, что ток равен 9 мА.',
      check: ({ battery, resistors, result }) => battery?.voltage === 9 && resistors.some(({ resistance }) => resistance === 1000) && near(result.sourceAmps, .009),
    },
    'part-switch': {
      meter: ['beep', '1:1', '1:2', 0, 'Ω'],
      measure: 'В режиме «Прозвонка» подведи щупы к выводам ключа. Замкни ключ и запиши показание.',
      question: 'Что покажет прозвонка, если разомкнуть ключ?',
      choices: ['OL, проводящего пути нет', '0 Ом, проводящий путь есть', '4,5 В'], correct: 0,
      build: 'Поставь ключ последовательно с батарейкой 4,5 В и резистором 1 кОм. Включи питание и сравни ток при замкнутом и разомкнутом ключе. Перед проверкой снова замкни ключ.',
      check: ({ battery, parts: rows, result, setup }) => battery?.voltage === 4.5 && rows.some(({ kind, closed }) => kind === 'switch' && closed) &&
        near(result.sourceAmps, .0045) && inspectCircuit({ ...setup, parts: rows.map((part) => part.kind === 'switch' ? { ...part, closed: false } : part) }).sourceAmps < 1e-6,
    },
    'part-inductor': {
      meter: ['ohm', '3:1', '3:2', 4, 'Ω'],
      measure: 'При выключенном питании измерь сопротивление обмотки катушки в режиме Ω.',
      question: 'Что произойдёт с переменным током в последовательной цепи при увеличении индуктивности и той же частоте?',
      choices: ['Увеличится', 'Уменьшится', 'Не изменится'], correct: 1,
      build: 'Собери последовательную цепь при 200 Гц с резистором 330 Ом и катушкой 470 мГн. Сверь ток катушки, около 4,69 мА.',
      check: ({ ac, resistors, parts: rows, result }) => ac?.frequency === 200 && resistors.some(({ resistance }) => resistance === 330) &&
        rows.some((part) => part.kind === 'inductor' && part.henries === .47 && near(result.coilAmps.get(part.id), .00469)),
    },
    'part-capacitor': {
      meter: ['cap', '1:1', '1:2', 100e-6, 'Ф'],
      measure: 'Подключи щупы к конденсатору на обесточенной доске. Выбери режим «Ёмкость» и запиши показание.',
      question: 'Какую ёмкость дадут два конденсатора по 100 мкФ, если соединить их последовательно?',
      choices: ['200 мкФ', '100 мкФ', '50 мкФ'], correct: 2,
      build: 'Соедини два конденсатора по 100 мкФ параллельно. Измерь ёмкость между их общими узлами. Должно получиться 200 мкФ.',
      check: ({ parts: rows, setup, last }) => !setup.powered && last?.mode === 'cap' && Math.abs(probeCircuit(last, setup).value - 200e-6) < 1e-9 &&
        rows.filter(({ kind, farads }) => kind === 'capacitor' && Math.abs(farads - 100e-6) < 1e-9).length === 2,
    },
    'part-diode': {
      meter: ['diode', '3:2', '3:1', .7, 'В'],
      measure: 'В режиме «Проверка диода» подведи чёрный щуп к катоду со стороны полоски, красный — к аноду. Питание выключено.',
      question: 'Что покажет мультиметр в режиме проверки диодов, если поменять щупы местами?',
      choices: ['OL', '0 Ом', 'Те же 0,7 В'], correct: 0,
      build: 'Собери цепь из батарейки 4,5 В, резистора 330 Ом и диода в обратном направлении. Включи питание. Ток должен быть близок к нулю.',
      check: ({ battery, resistors, parts: rows, result, setup }) => battery?.voltage === 4.5 && resistors.some(({ resistance }) => resistance === 330) &&
        result.sourceAmps < 1e-6 && inspectCircuit({ ...setup, parts: rows.map((part) => part.kind === 'diode' ? { ...part, pins: [...part.pins].reverse() } : part) }).sourceAmps > .01,
    },
    'part-ac': {
      meter: ['acV', '1:2', '1:1', 4.5 / Math.SQRT2, 'В'],
      measure: 'Подключи щупы мультиметра к A и B источника, выбери переменное напряжение и включи питание. Запиши действующее значение.',
      question: 'Как меняется период синусоиды при переходе с 50 на 100 Гц?',
      choices: ['Увеличивается с 20 до 40 мс', 'Уменьшается с 20 до 10 мс', 'Остаётся 20 мс'], correct: 1,
      build: 'Подключи 1 кОм к источнику AC и выставь 100 Гц. Включи питание. Опорный щуп осциллографа подведи к B, щуп канала — к A.',
      check: ({ ac, resistors, result, last }) => ac?.frequency === 100 && resistors.some(({ resistance }) => resistance === 1000) &&
        near(result.sourceAmps, .003182) && last?.mode === 'scope' && last.frequency === 100 &&
        last.black === ac.pins[1] && last.red === ac.pins[0],
    },
  };
  const config = prompts[lesson.id];
  const units = { 'Ω': [['Ом', 1], ['кОм', 1000]], 'В': [['В', 1], ['мВ', .001]], 'Ф': [['мкФ', 1e-6], ['нФ', 1e-9]] };
  const [mode, black, red, target, unit] = config.meter;
  let step = 0;
  let measured = false;
  let measurementPassed = false;
  let questionPassed = false;
  let assembled = false;
  let checked = false;
  let lastReading;
  const stages = document.createElement('nav');
  stages.className = 'lesson-stages';
  stages.setAttribute('aria-label', 'Этапы урока');
  const stageButtons = ['1. Измерь', '2. Объясни', '3. Собери'].map((name, index) => {
    const tab = button(name);
    tab.addEventListener('click', () => show(index));
    stages.append(tab);
    return tab;
  });
  const work = document.createElement('div');
  work.className = 'lesson-overview';
  container.append(stages, work, navigation);

  function near(actual, expected) {
    return Number.isFinite(actual) && Math.abs(actual - expected) < Math.max(1e-8, .007 * Math.abs(expected));
  }

  function connectedReading() {
    if (!lastReading) return null;
    const isScope = lastReading.mode === 'scope';
    const host = isScope ? scopeHost : meterHost;
    const marker = isScope ? 'data-scope-probe' : 'data-probe';
    const connected = (color) => contacts.get(lastReading[color])?.control.getAttribute(marker)?.split(' ').includes(color);
    return !host.hidden && connected('black') && connected('red') ? lastReading : null;
  }

  observeLessonReading = (reading) => {
    if (step === 2 && (reading.mode === 'scope' || reading.mode === 'cap')) lastReading = reading;
    if (step !== 0 || reading.mode !== mode) return;
    const direct = reading.black === black && reading.red === red;
    const swapped = ['ohm', 'cap', 'beep', 'acV'].includes(mode) && reading.black === red && reading.red === black;
    if ((direct || swapped) && near(reading.value, target)) measured = true;
  };

  function show(next) {
    step = next;
    layout.hidden = step === 1;
    stageButtons.forEach((tab, index) => {
      tab.disabled = index === 1 && !measurementPassed || index === 2 && !questionPassed;
      if (step === index) tab.setAttribute('aria-current', 'step');
      else tab.removeAttribute('aria-current');
    });
    const message = document.createElement('p');
    message.className = 'lesson-action-status';
    message.setAttribute('role', 'status');
    const tell = (text, ok = false) => {
      message.textContent = text;
      message.dataset.ok = String(ok);
    };
    const title = document.createElement('h2');
    title.textContent = ['Сними показание', 'Объясни результат', 'Собери самостоятельно'][step];

    if (step === 0) {
      const form = document.createElement('form');
      form.className = 'lesson-answer';
      const input = document.createElement('input');
      input.inputMode = 'decimal';
      input.required = true;
      input.placeholder = 'Число';
      input.setAttribute('aria-label', 'Показание прибора');
      const select = document.createElement('select');
      select.setAttribute('aria-label', 'Единица измерения');
      for (const [symbol, factor] of units[unit]) select.add(new Option(symbol, factor));
      const submit = button('Записать показание');
      submit.type = 'submit';
      const next = button('Перейти к объяснению');
      next.disabled = !measurementPassed;
      next.addEventListener('click', () => show(1));
      form.append(input, select, submit, next);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!measured) {
          tell('Сначала сними показание прибором на указанных контактах.');
          return;
        }
        const text = input.value.trim().replace(',', '.');
        if (!/^\d+(?:\.\d+)?$/.test(text) || !near(Number(text) * Number(select.value), target)) {
          tell('Сверь число и единицу с экраном прибора.');
          return;
        }
        measurementPassed = true;
        stageButtons[1].disabled = false;
        next.disabled = false;
        tell('Верно. Теперь ответь на вопрос по опыту.', true);
      });
      const restore = button('Восстановить стенд');
      restore.addEventListener('click', () => {
        measured = false;
        loadLessonExample(lesson.examples[0]);
        tell('Стенд готов. Повтори измерение.');
      });
      const toolbar = document.createElement('div');
      toolbar.className = 'lesson-actions';
      toolbar.append(restore);
      work.replaceChildren(title, config.measure, form, message, toolbar);
      return;
    }

    if (step === 1) {
      const choices = document.createElement('div');
      choices.className = 'lesson-choices';
      const next = button('Перейти к сборке');
      next.disabled = !questionPassed;
      next.addEventListener('click', () => show(2));
      config.choices.forEach((answer, index) => {
        const choose = button(answer);
        choose.addEventListener('click', () => {
          if (index !== config.correct) {
            tell('Пока неверно. Вспомни показание и попробуй ещё раз.');
            return;
          }
          questionPassed = true;
          stageButtons[2].disabled = false;
          next.disabled = false;
          tell('Верно. Теперь проверь это на своей схеме.', true);
        });
        choices.append(choose);
      });
      work.replaceChildren(title, config.question, choices, message, next);
      return;
    }

    if (!assembled) {
      clearBoard();
      assembled = true;
    }
    const verify = button('Проверить схему');
    verify.addEventListener('click', () => {
      const setup = circuitSetup(true);
      const rows = [...parts.values()];
      const result = inspectCircuit(setup);
      if (config.check({
        battery: rows.find(({ kind }) => kind === 'battery'),
        ac: rows.find(({ kind }) => kind === 'ac'),
        resistors: rows.filter(({ kind }) => kind === 'resistor'),
        parts: rows, result, setup, last: connectedReading(),
      })) {
        checked = true;
        tell('Схема работает. Урок пройден.', true);
      } else {
        tell('Проверь соединения, настройки деталей и положение ключа или щупов.');
      }
    });
    const hint = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Примеры и контрольные показания';
    const instructions = document.createElement('ol');
    for (const text of lesson.steps) {
      const item = document.createElement('li');
      item.textContent = text;
      instructions.append(item);
    }
    const examples = document.createElement('div');
    examples.className = 'lesson-actions';
    for (const example of lesson.examples) {
      const load = button('Загрузить схему «' + example[0] + '»');
      load.addEventListener('click', () => {
        lastReading = null;
        loadLessonExample(example, true);
      });
      examples.append(load);
    }
    hint.append(summary, instructions, examples, lesson.answer);
    if (checked) tell('Урок пройден.', true);
    work.replaceChildren(title, config.build, verify, message, hint);
  }

  show(0);
  loadLessonExample(lesson.examples[0]);
  document.querySelector('[aria-controls="sandbox-multimeter"]').click();
}

function renderLessons() {
  const params = new URLSearchParams(location.search);
  const lessonId = params.get('lesson');
  if (!lessonId) return;

  const dc = ['battery', 4.5];
  const ac = ['ac', 50];
  const resistor = (ohms) => ['resistor', ohms];
  const coil = (millihenries) => ['inductor', millihenries];
  const cap = (microfarads) => ['capacitor', microfarads];
  const chain = (count) => [
    ...Array.from({ length: count - 2 }, (_, index) => [`${index + 2}:2`, `${index + 3}:1`]),
    ['1:1', '2:1'], [`${count}:2`, '1:2'],
  ];
  const branches = (count) => [
    ['1:1', ...Array.from({ length: count - 1 }, (_, index) => `${index + 2}:1`)],
    ['1:2', ...Array.from({ length: count - 1 }, (_, index) => `${index + 2}:2`)],
  ];
  const halfNets = chain(3);
  const bridgeNets = [
    ['1:1', '2:1', '4:2'], ['1:2', '3:1', '5:2'],
    ['6:1', '2:2', '3:2'], ['6:2', '4:1', '5:1'],
  ];
  const silicon = ['diode'];
  const chainLessons = [
    {
      id: 'flashlight', title: '1. Светодиод и ключ',
      goal: 'Зажги светодиод и выясни, как ключ и резистор управляют цепью.',
      steps: [
        'Собери цепь от плюса батарейки 4,5 В через ключ и резистор 330 Ом к аноду светодиода. Катод соедини с минусом.',
        'Включи питание. Замыкай и размыкай ключ. Затем поставь 1 кОм и сравни ток при замкнутом ключе.',
        'Поменяй местами провода на светодиоде и посмотри, что изменится.',
      ],
      answer: 'С замкнутым ключом получишь около 7,57 мА при 330 Ом и 2,50 мА при 1 кОм. При разомкнутом ключе светодиод погаснет. При обратной полярности он останется тёмным.',
      examples: [['Фонарик', [dc, ['switch'], resistor(330), ['led']], chain(4)]],
    },
    {
      id: 'resistor-networks', title: '2. Резисторы последовательно и параллельно',
      goal: 'Измерь токи и напряжения и пойми, что остаётся общим при каждом соединении.',
      steps: [
        'Собери последовательно 330 Ом и 1 кОм с батарейкой 4,5 В. Запиши ток на обеих карточках. Мультиметром в режиме DC измерь напряжение на каждом резисторе.',
        'Подключи те же резисторы параллельно. Сравни напряжения и токи ветвей. Ток батарейки указан под доской.',
        'Проверь, как меняется ток источника после снятия одного провода с любой ветви.',
      ],
      answer: 'Последовательно через оба резистора идёт около 3,38 мА. Напряжения примерно 1,12 и 3,38 В. Параллельно на каждом резисторе 4,5 В, токи равны 13,64 и 4,50 мА, вместе 18,14 мА.',
      examples: [
        ['Последовательно', [dc, resistor(330), resistor(1000)], chain(3)],
        ['Параллельно', [dc, resistor(330), resistor(1000)], branches(3)],
      ],
    },
    {
      id: 'rc', title: '3. Конденсатор и RC-цепь',
      goal: 'Сравни напряжение на конденсаторе от батарейки и от источника AC.',
      steps: [
        'Соедини резистор 330 Ом и конденсатор 100 мкФ последовательно с батарейкой 4,5 В. Измерь постоянное напряжение на конденсаторе.',
        'Замени батарейку источником AC. Установи 10 Гц, затем 50 Гц. В обоих случаях измерь переменное напряжение между ножками конденсатора.',
        'Поставь осциллограф на те же точки. Сравни высоту синусоиды и число периодов на экране.',
      ],
      answer: 'С батарейкой установившийся ток равен нулю, на конденсаторе 4,5 В. При 10 Гц конденсатор получает около 1,38 В действующего напряжения, при 50 Гц около 0,31 В. Снимаем выход с конденсатора и получаем фильтр низких частот.',
      examples: [
        ['RC с батарейкой', [dc, resistor(330), cap(100)], chain(3)],
        ['RC на переменном токе', [['ac', 10], resistor(330), cap(100)], chain(3)],
      ],
    },
    {
      id: 'rl', title: '4. Катушка и RL-цепь',
      goal: 'Узнай, почему при повышении частоты ток уменьшается.',
      steps: [
        'Соедини источник AC, резистор 330 Ом и катушку 470 мГн последовательно.',
        'Запиши ток источника при 50 Гц. Не меняя детали, подними частоту до 200 Гц.',
        'В режиме AC измерь напряжение на резисторе и на катушке. Осциллографом сравни формы сигналов.',
      ],
      answer: 'Ток снижается примерно с 8,71 до 4,69 мА. Через обе детали течёт один и тот же ток. Их напряжения сдвинуты по фазе, поэтому действующие напряжения на деталях складываются с учётом фаз.',
      examples: [['RL-цепь', [ac, resistor(330), coil(470)], chain(3)]],
    },
    {
      id: 'half-wave', title: '5. Один диод и сглаживание',
      goal: 'Увидь на осциллографе, как диод пропускает один полупериод и как конденсатор сглаживает выход.',
      steps: [
        'Соедини источник AC 50 Гц, диод и нагрузку 1 кОм последовательно. Направь катод диода к нагрузке.',
        'Подключи опорный щуп к стороне нагрузки, которая идёт к источнику, и щуп канала к стороне диода. Выбери вход DC и посмотри форму напряжения.',
        'Подключи 470 мкФ параллельно нагрузке. Измерь новый размах осциллографом и постоянное напряжение мультиметром.',
      ],
      answer: 'Без конденсатора на выходе импульсы 50 Гц с размахом около 3,80 В. С 470 мкФ среднее напряжение около 3,71 В, размах пульсаций около 0,15 В.',
      examples: [
        ['Один диод', [ac, silicon, resistor(1000)], halfNets],
        ['С конденсатором', [ac, silicon, resistor(1000), cap(470)], [...halfNets, ['3:1', '4:1'], ['3:2', '4:2']]],
      ],
    },
    {
      id: 'bridge', title: '6. Диодный мост',
      goal: 'Используй оба полупериода и проверь, почему пульсации становятся вдвое чаще.',
      steps: [
        'Собери мост из четырёх диодов. Два катода, соединённые вместе, образуют плюс выхода. Два соединённых анода образуют минус.',
        'На каждом из двух оставшихся узлов соедини свободный анод одной пары со свободным катодом другой. Подключи к этим узлам контакты A и B источника 50 Гц.',
        'Поставь 1 кОм между плюсом и минусом выхода. Измерь напряжение на нагрузке осциллографом. Добавь 470 мкФ параллельно и измерь снова.',
      ],
      answer: 'Выходные импульсы повторяются с частотой 100 Гц. Без конденсатора размах около 3,10 В. С 470 мкФ среднее напряжение около 3,04 В, размах пульсаций около 0,06 В. Для просмотра пульсаций выбери вход AC и 0,1 В/дел.',
      examples: [
        ['Мост без фильтра', [ac, silicon, silicon, silicon, silicon, resistor(1000)], bridgeNets],
        ['Мост с фильтром', [ac, silicon, silicon, silicon, silicon, resistor(1000), cap(470)], [...bridgeNets, ['6:1', '7:1'], ['6:2', '7:2']]],
      ],
    },
    {
      id: 'rlc', title: '7. Резонанс с катушкой и конденсатором',
      goal: 'Найди частоту, где схема реагирует сильнее всего, и сравни два способа соединения.',
      steps: [
        'Соедини 22 Ом, 100 мГн и 100 мкФ последовательно с источником AC.',
        'Измерь ток источника при 25, 50 и 100 Гц. Найди наибольшее показание.',
        'Подключи три детали параллельно и повтори измерения. Сравни токи источника и отдельных ветвей при 50 Гц.',
      ],
      answer: 'Расчётная частота около 50,3 Гц. В последовательной цепи получишь примерно 58, 122 и 59 мА. В параллельной около 239, 158 и 211 мА. Среди этих точек на 50 Гц последовательная схема даёт максимум, а параллельная — минимум тока источника.',
      examples: [
        ['Последовательная RLC', [ac, resistor(22), coil(100), cap(100)],
          [['1:2', '2:1'], ['2:2', '3:2'], ['3:1', '4:2'], ['4:1', '1:1']],
          [[105, 95], [350, 95], [350, 280], [105, 280]]],
        ['Параллельная RLC', [ac, resistor(22), coil(100), cap(100)], branches(4)],
      ],
    },
  ];

  const partLessons = [
    {
      id: 'part-resistor', title: '1. Резистор',
      goal: 'Определи номинал по кольцам и проверь, как напряжение и сопротивление влияют на ток.',
      steps: [
        'Возьми резистор 330 Ом. Прочитай кольца на корпусе и измерь сопротивление щупами в режиме Ω при выключенном питании.',
        'Подключи резистор к батарейке. Сравни ток на карточке при 3 В и 6 В. Мультиметром в режиме DC проверь напряжение между ножками.',
        'Оставь 6 В и поставь 1 кОм. Сначала предскажи ток, потом посмотри на карточку.',
      ],
      answer: 'Оранжевый, оранжевый и коричневый кодируют 33 × 10 = 330 Ом. При 3 В ток около 9,09 мА, при 6 В — 18,18 мА. При 6 В и 1 кОм получится 6,00 мА. Для расчёта раздели напряжение на сопротивление.',
      examples: [['Резистор с батарейкой', [['battery', 3], resistor(330)], chain(2)]],
    },
    {
      id: 'part-led', title: '2. Светодиод',
      goal: 'Найди анод и катод, проверь прямое падение напряжения и подбери резистор для нужной яркости.',
      steps: [
        'Выключи питание. В режиме «Проверка диода» подведи красный щуп к аноду, чёрный к катоду. Затем переставь щупы местами.',
        'Подключи светодиод к батарейке 4,5 В через 330 Ом. Измерь постоянное напряжение на светодиоде.',
        'Переключи резистор на 1 кОм. Сравни ток на карточке и яркость светодиода.',
      ],
      answer: 'В режиме проверки диодов прямое показание около 2 В, обратное — OL. В рабочей цепи на светодиоде около 2 В, ток меняется примерно с 7,57 до 2,50 мА. Чем больше последовательное сопротивление, тем меньше ток и яркость.',
      examples: [['Светодиод с резистором', [dc, resistor(330), ['led']], chain(3)]],
    },
    {
      id: 'part-battery', title: '3. Батарейка',
      goal: 'Проверь полярность батарейки и измерь её напряжение с нагрузкой и без неё.',
      steps: [
        'Поставь батарейку 4,5 В на доску и включи питание. Измерь напряжение в режиме DC, подключив красный щуп к плюсу батарейки.',
        'Переставь щупы. Запиши показание со знаком. Верни щупы в исходное положение.',
        'Подключи резистор 1 кОм к выводам батарейки и сравни напряжение. Затем выставь 9 В и запиши новый ток.',
      ],
      answer: 'Прямое показание +4,5 В, после перестановки щупов −4,5 В. В модели источник идеальный, поэтому с нагрузкой 1 кОм напряжение остаётся 4,5 В, а ток равен 4,5 мА. При 9 В ток станет 9 мА.',
      examples: [
        ['Батарейка без нагрузки', [dc], []],
        ['Батарейка с нагрузкой', [dc, resistor(1000)], chain(2)],
      ],
    },
    {
      id: 'part-switch', title: '4. Ключ',
      goal: 'Проверь ключ прозвонкой и посмотри, как он управляет током.',
      steps: [
        'Выключи питание и подведи щупы к двум контактам ключа. Включи режим «Прозвонка».',
        'Разомкни и замкни ключ. Сравни показания и послушай сигнал.',
        'Включи ключ последовательно с батарейкой 4,5 В и резистором 1 кОм. Сними щупы, включи питание и проверь ток при обоих положениях.',
      ],
      answer: 'Разомкнутый ключ даёт OL, замкнутый — 0 Ом. В замкнутой цепи с резистором ток 4,5 мА. При размыкании ток падает до нуля.',
      examples: [
        ['Ключ отдельно', [['switch']], []],
        ['Ключ в цепи', [dc, ['switch'], resistor(1000)], chain(3)],
      ],
    },
    {
      id: 'part-inductor', title: '5. Катушка',
      goal: 'Измерь сопротивление обмотки и выясни, как индуктивность меняет переменный ток.',
      steps: [
        'В режиме Ω при выключенном питании измерь сопротивление между выводами катушки. Сравни настройки 100 и 470 мГн.',
        'Подключи катушку последовательно с резистором 330 Ом и батарейкой 4,5 В. Запиши установившийся ток.',
        'Поставь вместо батарейки источник AC 200 Гц. Сравни ток при 100 и 470 мГн.',
      ],
      answer: 'Сопротивление обмотки модели — 4 Ом при обеих настройках. С батарейкой ток около 13,47 мА. При 200 Гц ток около 8,92 мА для 100 мГн и 4,69 мА для 470 мГн. Индуктивность влияет на ток при его изменении.',
      examples: [
        ['Катушка с батарейкой', [dc, resistor(330), coil(100)], chain(3)],
        ['Катушка при 200 Гц', [['ac', 200], resistor(330), coil(100)], chain(3)],
      ],
    },
    {
      id: 'part-capacitor', title: '6. Конденсатор',
      goal: 'Измерь ёмкость одной детали и сравни ёмкость двух конденсаторов в разных соединениях.',
      steps: [
        'На доске без питания поставь 100 мкФ. Выбери на мультиметре режим ёмкости и подведи щупы к двум ножкам.',
        'Соедини два конденсатора по 100 мкФ последовательно. Измерь ёмкость между крайними свободными ножками.',
        'Соедини те же конденсаторы параллельно. Измерь ёмкость между двумя общими узлами.',
      ],
      answer: 'Одна деталь даёт 100 мкФ, две последовательно — 50 мкФ, две параллельно — 200 мкФ. Перед измерением реального конденсатора его нужно разрядить.',
      examples: [
        ['Один конденсатор', [cap(100)], []],
        ['Два последовательно', [cap(100), cap(100)], [['1:2', '2:1']]],
        ['Два параллельно', [cap(100), cap(100)], [['1:1', '2:1'], ['1:2', '2:2']]],
      ],
    },
    {
      id: 'part-diode', title: '7. Кремниевый диод',
      goal: 'Найди катод по полоске и измерь падение напряжения в прямом включении.',
      steps: [
        'В режиме «Проверка диода» подключи красный щуп к аноду, чёрный к катоду. Сверь показание и поменяй щупы местами.',
        'Включи диод последовательно с резистором 330 Ом и батарейкой 4,5 В. Сравни напряжение двух деталей. Измеряй в режиме DC между ножками каждой детали.',
        'Поменяй направление диода и проверь ток источника.',
      ],
      answer: 'При проверке диода получишь около 0,7 В в прямом направлении и OL в обратном. В прямой цепи ток примерно 11,50 мА, падение на диоде около 0,71 В. При обратном включении ток практически нулевой.',
      examples: [
        ['Диод в прямом направлении', [dc, resistor(330), silicon], chain(3)],
        ['Диод в обратном направлении', [dc, resistor(330), silicon], [['1:1', '2:1'], ['2:2', '3:2'], ['3:1', '1:2']]],
      ],
    },
    {
      id: 'part-ac', title: '8. Источник переменного напряжения',
      goal: 'Измерь амплитуду, размах, действующее значение и период одной синусоиды.',
      steps: [
        'Подключи к источнику AC резистор 1 кОм. Подведи щупы осциллографа к контактам A и B источника. Начни с 50 Гц, 2 В/дел и 2 мс/дел.',
        'Найди на графике верхний и нижний пики. Измерь напряжение мультиметром в режимах AC и DC на тех же точках.',
        'Увеличь частоту до 100 Гц. Сравни период и показание вольтметра.',
      ],
      answer: 'Амплитуда 4,5 В, размах 9 В, действующее значение около 3,18 В, среднее 0 В. Период составляет 20 мс на 50 Гц и 10 мс на 100 Гц. При переключении частоты настройка напряжения источника сохраняется.',
      examples: [['Источник AC с нагрузкой', [ac, resistor(1000)], chain(2)]],
    },
  ];

  const showingParts = lessonId === 'parts' || lessonId.startsWith('part-');
  const lessons = showingParts ? partLessons : chainLessons;
  const catalogUrl = '/sandbox?lesson=' + (showingParts ? 'parts' : 'all');
  const container = document.getElementById('circuit-lessons');
  const layout = document.getElementById('sandbox-layout');
  const heading = document.getElementById('sandbox-title');
  const index = lessons.findIndex(({ id }) => id === lessonId);
  const link = (lesson, label = lesson.title) => {
    const anchor = document.createElement('a');
    anchor.href = '/sandbox?lesson=' + lesson.id;
    anchor.textContent = label;
    return anchor;
  };
  const paragraph = (text) => {
    const p = document.createElement('p');
    p.textContent = text;
    return p;
  };
  container.hidden = false;
  if (index < 0) {
    layout.hidden = true;
    heading.textContent = showingParts ? 'Уроки по деталям' : 'Уроки по цепям';
    document.title = heading.textContent + ' · Практикум по схемотехнике';
    container.className = 'lesson-library';
    for (const lesson of lessons) {
      const card = document.createElement('article');
      card.className = 'panel';
      const title = document.createElement('h2');
      title.append(link(lesson));
      card.append(title, paragraph(lesson.goal));
      container.append(card);
    }
    return;
  }

  const lesson = lessons[index];
  heading.textContent = lesson.title;
  document.title = lesson.title + ' · Практикум по схемотехнике';
  document.body.classList.add('lesson-board');
  container.className = 'panel lesson-overview';
  const navigation = document.createElement('nav');
  navigation.className = 'lesson-navigation';
  navigation.setAttribute('aria-label', 'Порядок уроков');
  const catalog = document.createElement('a');
  catalog.href = catalogUrl;
  catalog.textContent = 'Все уроки';
  navigation.append(catalog);
  if (lessons[index + 1]) navigation.append(link(lessons[index + 1], 'Следующий урок'));
  if (showingParts) {
    runGuidedLesson(lesson, container, layout, navigation);
    return;
  }
  const instructions = document.createElement('ol');
  for (const step of lesson.steps) {
    const item = document.createElement('li');
    item.textContent = step;
    instructions.append(item);
  }
  const feedback = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Контрольные показания';
  feedback.append(summary, paragraph(lesson.answer));

  const controls = document.createElement('div');
  controls.className = 'lesson-actions';
  for (const example of lesson.examples) {
    const load = button('Загрузить схему «' + example[0] + '»');
    load.addEventListener('click', () => loadLessonExample(example, true));
    controls.append(load);
  }
  const openResonanceDemo = lessonId === 'rlc' && params.get('demo') === 'series';
  if (lessonId === 'rlc') {
    const demoLink = link(lesson, 'Открыть стенд с осциллографом');
    demoLink.search += '&demo=series';
    controls.append(demoLink);
  }
  container.append(paragraph(lesson.goal), instructions, feedback, controls,
    paragraph(openResonanceDemo ? 'Стенд запущен около резонанса. Осциллограф подключён к резистору. Меняй частоту источника и сравнивай ток и размах напряжения.' :
      'Начни с пустой доски или загрузи пример. Загрузка заменяет текущую схему.'), navigation);
  if (openResonanceDemo) {
    document.querySelector('[aria-controls="sandbox-oscilloscope"]').click();
    const [title, components, nets, positions] = lesson.examples[0];
    loadLessonExample([title, [['ac', 50.3], ...components.slice(1)], nets, positions]);
    scope.setSync('signal');
    scope.touch(contacts.get('2:2').control);
    scope.touch(contacts.get('2:1').control);
    powered = true;
    updateCircuit();
  }
}

renderLessons();
