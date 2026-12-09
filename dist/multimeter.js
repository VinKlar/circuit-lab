import { createProbeLeads } from './probe-leads.js';

const numeric = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

const modes = {
  off: { label: 'Выключен', mark: 'OFF' },
  dcV: { label: 'Постоянное напряжение', mark: 'V⎓', unit: 'В', ranges: [0.6, 6, 60, 600] },
  acV: { label: 'Переменное напряжение', mark: 'V~', unit: 'В', ranges: [6, 60, 600] },
  ohm: { label: 'Сопротивление', mark: 'Ω', unit: 'Ом', ranges: [600, 6000, 60000, 600000, 6000000, 60000000] },
  beep: { label: 'Прозвонка', mark: ')))', unit: 'Ом' },
  diode: { label: 'Проверка диода', mark: '▷│', unit: 'В' },
  cap: { label: 'Ёмкость', mark: 'F', unit: 'Ф', ranges: [60e-9, 600e-9, 6e-6, 60e-6, 600e-6, 6e-3] },
  freq: { label: 'Частота', mark: 'Hz', unit: 'Гц', ranges: [60, 600, 6000, 60000, 600000, 6000000] },
  duty: { label: 'Коэффициент заполнения', mark: '%', unit: '%' },
  dcA: { label: 'Постоянный ток', mark: 'A⎓', unit: 'А', current: true, ranges: [0.006, 0.06, 0.6, 10] },
  acA: { label: 'Переменный ток', mark: 'A~', unit: 'А', current: true, ranges: [0.006, 0.06, 0.6, 10] },
  temp: { label: 'Температура', mark: '°C', unit: '°C' },
};

function displayValue(value, unit) {
  const absolute = Math.abs(value);
  if (unit === 'Ф') return numeric.format(value / (absolute >= 1e-6 ? 1e-6 : 1e-9)) + (absolute >= 1e-6 ? ' мкФ' : ' нФ');
  if (unit === 'А' && absolute < 1) return numeric.format(value * 1000) + ' мА';
  if (unit === 'Ом' && absolute >= 1e6) return numeric.format(value / 1e6) + ' МОм';
  if (['Ом', 'Гц'].includes(unit) && absolute >= 1000) return numeric.format(value / 1000) + ' к' + unit;
  if (unit === 'В' && absolute > 0 && absolute < 1) return numeric.format(value * 1000) + ' мВ';
  return numeric.format(value) + ' ' + unit;
}

export function createMultimeter(host, {
  initialMode = 'off', read, onReading = () => {}, onProbeChange = () => {}, findSeriesConnection, mirror, dock,
}) {
  host.innerHTML = `
    <div class="dmm">
      <div class="dmm-head"><h2>Мультиметр</h2></div>
      <div class="dmm-screen">
        <span class="dmm-indicator"></span>
        <output aria-label="Показание мультиметра" aria-live="polite"></output>
      </div>
      <div class="dmm-probes" role="group" aria-label="Щупы мультиметра"></div>
      <div class="dmm-controls">
        <button type="button" data-hold aria-label="Удержать показание" aria-pressed="false">HOLD</button>
        <label><span class="visually-hidden">Диапазон измерения</span><select data-range></select></label>
      </div>
      <div class="dmm-dial" role="group" aria-label="Переключатель режимов">
        <div class="dmm-knob" aria-hidden="true"></div>
      </div>
      <p class="dmm-mode-name"></p>
      <div class="dmm-jacks" role="group" aria-label="Гнёзда для щупов">
        <button type="button" data-jack="10A" aria-label="Красный щуп в гнездо 10 А">10 A</button>
        <button type="button" data-jack="mA" aria-label="Красный щуп в гнездо мА">mA</button>
        <span class="dmm-com" title="Чёрный щуп подключён к общему гнезду">COM</span>
        <button type="button" data-jack="VΩ" aria-label="Красный щуп в гнездо VΩ">VΩ</button>
      </div>
      <p class="dmm-message" role="status"></p>
      <button type="button" class="dmm-clear">Снять щупы</button>
    </div>`;
  const output = host.querySelector('output');
  const message = host.querySelector('.dmm-message');
  const indicator = host.querySelector('.dmm-indicator');
  const modeName = host.querySelector('.dmm-mode-name');
  const dial = host.querySelector('.dmm-dial');
  const knob = host.querySelector('.dmm-knob');
  const holdButton = host.querySelector('[data-hold]');
  const rangeSelect = host.querySelector('[data-range]');
  const clear = host.querySelector('.dmm-clear');
  const seriesButton = findSeriesConnection && document.createElement('button');
  let connectInSeries;
  if (seriesButton) {
    seriesButton.type = 'button';
    seriesButton.className = 'dmm-series';
    seriesButton.textContent = 'Вставить вместо провода';
    seriesButton.hidden = true;
    seriesButton.addEventListener('click', () => {
      clear.focus({ preventScroll: true });
      connectInSeries?.();
    });
    clear.before(seriesButton);
  }
  const jacks = [...host.querySelectorAll('[data-jack]')];
  let mode = initialMode;
  let jack = 'VΩ';
  let held = false;
  let audio;
  const leads = createProbeLeads(host.querySelector('.dmm-probes'), {
    dock,
    jack: (color) => color === 'black' ? host.querySelector('.dmm-com') : jacks.find((button) => button.dataset.jack === jack),
    summary: host.closest('details')?.querySelector('summary'),
    onChange(change) {
      refresh({ sound: change.sound });
      onProbeChange(change);
    },
  });

  function display(value) {
    if (output.textContent !== value) output.textContent = value;
    if (mirror) mirror.textContent = modes[mode].mark + '   ' + value;
  }

  function tone() {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    audio ??= new Audio();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.frequency.value = 1050;
    gain.gain.value = 0.065;
    oscillator.connect(gain);
    gain.connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + 0.17);
  }

  function refresh({ sound = false } = {}) {
    const { black, red } = leads.connected;
    const config = modes[mode];
    clear.disabled = !black && !red;
    connectInSeries = null;
    if (seriesButton) seriesButton.hidden = true;
    indicator.textContent = config.mark + (held ? ' · HOLD' : rangeSelect.value === 'auto' && config.ranges ? ' · AUTO' : '');
    if (mode === 'off') {
      display('—');
      message.textContent = 'Поверни переключатель, чтобы включить мультиметр.';
      return;
    }
    if (held) {
      message.textContent = 'Показание удерживается. Нажми HOLD для нового измерения.';
      return;
    }
    if (config.current ? jack === 'VΩ' : jack !== 'VΩ') {
      display('—');
      message.textContent = config.current
        ? 'Для измерения тока переставь красный щуп в mA или 10 A.'
        : 'Переставь красный щуп в гнездо VΩ.';
      return;
    }
    if (!black || !red) {
      display(['ohm', 'beep', 'diode'].includes(mode) ? 'OL' : '—');
      const selected = leads.selected();
      if (selected) {
        message.textContent = selected === 'black' ? 'Выбран чёрный щуп. Нажми на нужный контакт.' : 'Выбран красный щуп. Нажми на нужный контакт.';
      } else if (black || red) {
        message.textContent = black ? 'Приложи красный щуп ко второму контакту.' : 'Приложи чёрный щуп ко второму контакту.';
      } else {
        message.textContent = 'Перетащи каждый щуп к контакту или нажми на щуп, затем на контакт.';
      }
      return;
    }
    const probes = { mode, black: black.contact, red: red.contact };
    const result = read(probes);
    if (result.value === undefined) {
      display(result.display ?? '—');
      message.textContent = result.note;
      return;
    }
    const limit = config.current ? (jack === 'mA' ? 0.6 : 10) : config.ranges?.at(-1) ?? Infinity;
    const range = rangeSelect.value === 'auto' ? limit : Math.min(limit, Number(rangeSelect.value));
    if (Math.abs(result.value) >= range) {
      display('OL');
      message.textContent = 'Значение вне диапазона. Выбери более высокий диапазон или AUTO.';
      return;
    }
    display(displayValue(result.value, config.unit));
    const beeps = mode === 'beep' && result.value < 50;
    message.textContent = result.note ?? (beeps ? 'Есть контакт. Сопротивление меньше 50 Ом.' : mode === 'beep' ? 'Сопротивление слишком велико для сигнала прозвонки.' : 'Показание на экране.');
    if (seriesButton && config.current && result.sameNode) {
      connectInSeries = findSeriesConnection(probes);
      seriesButton.hidden = !connectInSeries;
      if (connectInSeries) message.textContent = 'Провод соединяет контакты напрямую. Вставь вместо него мультиметр, чтобы измерить ток.';
    }
    if (beeps && sound) tone();
    onReading({ mode, value: result.value, black: black.contact, red: red.contact });
  }

  function setHold(on) {
    held = on;
    holdButton.setAttribute('aria-pressed', String(on));
  }

  function clearProbes() {
    leads.clear();
    refresh();
  }

  function configureRange() {
    const config = modes[mode];
    const available = config.current && jack === 'mA' ? [0.006, 0.06, 0.6] : config.ranges;
    rangeSelect.replaceChildren(new Option(available ? 'AUTO' : 'Диапазон', 'auto'));
    available?.forEach((range) => rangeSelect.add(new Option(displayValue(range, config.unit), String(range))));
    rangeSelect.disabled = !available;
  }

  const positions = Object.entries(modes);
  const modeButtons = positions.map(([key, config], index) => {
    const angle = index * 360 / positions.length;
    const radians = angle * Math.PI / 180;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = config.mark;
    button.title = config.label;
    button.setAttribute('aria-label', config.label);
    button.style.left = (50 + 43 * Math.sin(radians)) + '%';
    button.style.top = (50 - 41 * Math.cos(radians)) + '%';
    button.addEventListener('click', () => setMode(key));
    dial.append(button);
    return button;
  });

  function setMode(key) {
    mode = key;
    setHold(false);
    const index = positions.findIndex(([id]) => id === key);
    modeName.textContent = modes[mode].label;
    knob.style.setProperty('--direction', (index * 360 / positions.length) + 'deg');
    modeButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    configureRange();
    refresh();
  }

  function setJack(next) {
    jack = next;
    jacks.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.jack === jack)));
    setHold(false);
    configureRange();
    refresh();
    leads.invalidate();
  }

  function currentBridge() {
    const { black, red } = leads.connected;
    if (!modes[mode].current || jack === 'VΩ' || !black || !red) return null;
    const result = read({ mode, black: black.contact, red: red.contact });
    return result.series ? [black.contact, red.contact] : null;
  }

  clear.addEventListener('click', () => {
    const first = (leads.connected.black ?? leads.connected.red)?.button;
    clearProbes();
    onProbeChange({ placed: false });
    first?.focus();
  });
  rangeSelect.addEventListener('change', () => {
    setHold(false);
    refresh();
  });
  holdButton.addEventListener('click', () => {
    if (mode === 'off' || (!held && output.textContent === '—')) return;
    setHold(!held);
    refresh();
  });
  jacks.forEach((button) => button.addEventListener('click', () => setJack(button.dataset.jack)));
  setMode(initialMode);
  setJack(jack);
  return {
    touch: leads.touch, register: leads.register, unregister: leads.unregister, clearProbes,
    refresh, setMode, currentBridge, disarm: leads.disarm, redrawLeads: leads.invalidate,
  };
}

export function readResistor(mode, ohms) {
  switch (mode) {
    case 'ohm':
    case 'beep':
      return { value: ohms };
    case 'dcV':
    case 'acV':
      return { value: 0, note: 'На отдельном резисторе нет напряжения.' };
    case 'dcA':
    case 'acA':
      return { note: 'Для измерения тока включи прибор последовательно в разрыв работающей цепи.' };
    case 'diode':
      return { display: 'OL', note: 'В этом упражнении для проверки диода нужна деталь с полярностью.' };
    case 'cap':
      return { note: 'Подключи разряженный конденсатор.' };
    case 'freq':
    case 'duty':
      return { note: 'Для этого измерения нужен периодический сигнал.' };
    case 'temp':
      return { note: 'Для измерения температуры нужна термопара.' };
  }
}
