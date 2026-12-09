import { createMultimeter, readResistor } from '/multimeter.js';

const get = (id) => document.getElementById(id);
const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });
const ohms = (value) => value >= 1000 ? format.format(value / 1000) + ' кОм' : format.format(value) + ' Ом';
const digits = [
  ['Чёрный', '#222221'], ['Коричневый', '#784221'], ['Красный', '#dc382d'],
  ['Оранжевый', '#f18636'], ['Жёлтый', '#f6df43'], ['Зелёный', '#38824c'],
  ['Синий', '#315bcc'], ['Фиолетовый', '#965bba'], ['Серый', '#808885'], ['Белый', '#f4efe3'],
].map(([name, paint], index) => ({ name, paint, digit: index, multiplier: 10 ** index }));
const gold = { name: 'Золотой', paint: '#c4a13b', multiplier: 0.1, tolerance: 0.05 };
const silver = { name: 'Серебряный', paint: '#b8c3cc', multiplier: 0.01, tolerance: 0.10 };
const pink = { name: 'Розовый', paint: '#e69cae', multiplier: 0.001 };
const colors = [...digits, gold, silver, pink];
const samples = [[3, 3, 1], [2, 2, 2], [1, 0, 1], [4, 7, 2]];
const sampleDeviation = [-0.18, 0.16, 0.24, -0.17];
const readingBands = [digits[5], digits[6], digits[2], gold];
const rounds = [220, 470, 1000, 4700, 22000];
const roundDeviation = [-0.24, 0.31, -0.18, 0.36, -0.27];
const verified = new Set();
const measured = new Set();
let stage = 'measure';
let round = 0;
let roundSolved = false;
let readSolved = false;

const buildFeedback = get('build-feedback');
const nextRound = get('next-round');
const meter = createMultimeter(get('module-meter'), {
  initialMode: 'ohm',
  mirror: get('mobile-reading'),
  dock: get('resistor-probe-dock'),
  read({ mode, black, red }) {
    if (black.part !== red.part) return { display: 'OL', note: 'В этом упражнении приложи оба щупа к одному резистору.' };
    const value = black.value();
    if (value === undefined) return { note: 'Сначала выбери все четыре кольца.' };
    return readResistor(mode, value);
  },
  onReading({ mode, value, black }) {
    if (mode === 'ohm') black.onResistance?.(value);
  },
});

function nominal([first, second, multiplier]) {
  return Number(((first.digit * 10 + second.digit) * multiplier.multiplier).toPrecision(2));
}

function measuredResistance(bands, deviation) {
  const exact = nominal(bands) * (1 + bands[3].tolerance * deviation);
  return Number(exact.toPrecision(4));
}

function tell(output, message, tone = '') {
  output.textContent = message;
  output.dataset.tone = tone;
}

function clearProbes() {
  meter.clearProbes();
}

function component(label, value, onResistance) {
  const part = document.createElement('div');
  part.className = 'component';
  const art = document.createElement('div');
  art.className = 'resistor';
  const rings = Array.from({ length: 4 }, () => document.createElement('i'));
  art.append(...rings);
  const buttons = ['левая ножка', 'правая ножка'].map((leg, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'terminal';
    button.textContent = index + 1;
    button.setAttribute('aria-label', label + ', ' + leg);
    meter.register({ part, value, onResistance }, button);
    button.addEventListener('click', () => meter.touch(button));
    return button;
  });
  part.append(buttons[0], art, buttons[1]);
  return { part, art, rings, buttons };
}

function showBands(illustration, bands) {
  illustration.rings.forEach((ring, index) => {
    ring.style.setProperty('--band', bands[index]?.paint ?? 'transparent');
  });
  const names = bands.map((color) => color?.name ?? 'пусто');
  if (names.length) {
    illustration.art.setAttribute('role', 'img');
    illustration.art.setAttribute('aria-label', 'Кольца слева направо: ' + names.join(', '));
  } else {
    illustration.art.setAttribute('aria-hidden', 'true');
  }
}

function answerInOhms(input, unit) {
  const value = input.value.trim().replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(value)) return NaN;
  const result = Number(value) * Number(unit.value);
  return Math.round(result * 100) / 100;
}

samples.forEach((code, index) => {
  const bands = [...code.map((digit) => digits[digit]), gold];
  const value = measuredResistance(bands, sampleDeviation[index]);
  const label = 'Резистор ' + (index + 1);
  const illustration = component(label, () => value, () => measured.add(index));
  showBands(illustration, bands);
  const card = document.createElement('article');
  card.className = 'sample';
  const heading = document.createElement('h3');
  heading.textContent = label;
  const form = document.createElement('form');
  form.className = 'entry';
  const input = document.createElement('input');
  input.inputMode = 'decimal';
  input.placeholder = 'Число';
  input.required = true;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', label + ', показание мультиметра');
  const unit = document.createElement('select');
  unit.setAttribute('aria-label', label + ', единица измерения');
  unit.append(new Option('Ом', '1'), new Option('кОм', '1000'));
  const verify = document.createElement('button');
  verify.type = 'submit';
  verify.textContent = 'Записать';
  verify.setAttribute('aria-label', 'Записать показание, резистор ' + (index + 1));
  const feedback = document.createElement('p');
  feedback.className = 'feedback';
  feedback.setAttribute('role', 'status');
  form.append(input, unit, verify);
  card.append(heading, illustration.part, form, feedback);
  get('samples').append(card);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!measured.has(index)) {
      tell(feedback, 'Сначала измерь этот резистор.', 'warn');
      return;
    }
    if (answerInOhms(input, unit) !== value) {
      tell(feedback, 'Сверь число и единицу измерения с экраном мультиметра.', 'warn');
      return;
    }
    verified.add(index);
    tell(feedback, 'Записано: ' + ohms(value), 'good');
    input.readOnly = true;
    unit.disabled = true;
    verify.disabled = true;
    get('measure-progress').textContent = 'Проверено ' + verified.size + ' из ' + samples.length;
    get('go-read').disabled = verified.size !== samples.length;
  });
});

const readIllustration = component('Резистор с маркировкой', () => measuredResistance(readingBands, 0.12),
  (value) => tell(get('read-feedback'),
    'На кольцах ' + ohms(nominal(readingBands)) + ', мультиметр показывает ' + ohms(value) + '. Разница укладывается в допуск ±5%.', 'good'));
showBands(readIllustration, readingBands);
readIllustration.buttons.forEach((button) => { button.disabled = true; });
get('read-part').append(readIllustration.part);
get('read-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const answer = answerInOhms(get('read-value'), get('read-unit'));
  if (answer !== nominal(readingBands)) {
    tell(get('read-feedback'), 'Собери число из первых двух колец и умножь его на множитель третьего.', 'warn');
    return;
  }
  readSolved = true;
  tell(get('read-feedback'), 'Верно: ' + ohms(answer) + '. Можешь сверить со щупами.', 'good');
  readIllustration.buttons.forEach((button) => { button.disabled = false; });
  get('read-value').readOnly = true;
  get('read-unit').disabled = true;
  event.submitter.disabled = true;
  get('go-build').disabled = false;
  clearProbes();
});

const buildIllustration = component('Резистор из задания', () => {
  const bands = chosenColors();
  if (bands.every(Boolean)) return measuredResistance(bands, roundDeviation[round]);
}, checkBands);
get('build-part').append(buildIllustration.part);
const bandDescriptions = [
  ['1. Первая цифра', digits.slice(1)],
  ['2. Вторая цифра', digits],
  ['3. Множитель', colors],
  ['4. Допуск', [gold, silver]],
];
const selectors = bandDescriptions.map(([title, choices]) => {
  const label = document.createElement('label');
  label.textContent = title;
  const select = document.createElement('select');
  select.add(new Option('Выбери цвет', ''));
  choices.forEach((color) => select.add(new Option(color.name, String(colors.indexOf(color)))));
  select.addEventListener('change', () => {
    showBands(buildIllustration, chosenColors());
    tell(buildFeedback, 'Приложи щупы к обеим ножкам, чтобы проверить маркировку.');
    meter.refresh();
  });
  label.append(select);
  get('band-controls').append(label);
  return select;
});

function chosenColors() {
  return selectors.map((select) => select.value === '' ? null : colors[Number(select.value)]);
}

function checkBands(value) {
  const bands = chosenColors();
  const rated = nominal(bands);
  const comparison = 'Номинал по кольцам ' + ohms(rated) + '. Мультиметр показывает ' + ohms(value) + '.';
  if (rated !== rounds[round]) {
    tell(buildFeedback, comparison + ' Проверь первые две цифры и множитель.', 'warn');
    return;
  }
  roundSolved = true;
  selectors.forEach((select) => { select.disabled = true; });
  if (round === rounds.length - 1) {
    tell(buildFeedback, comparison + ' Все пять раундов пройдены. Теперь собери фонарик.', 'good');
    nextRound.hidden = true;
    get('go-flashlight').hidden = false;
  } else {
    tell(buildFeedback, comparison + ' Разница в пределах допуска. Можно перейти дальше.', 'good');
    nextRound.disabled = false;
  }
}

function renderRound() {
  clearProbes();
  roundSolved = false;
  get('round-number').textContent = 'Раунд ' + (round + 1) + ' из ' + rounds.length;
  get('round-target').textContent = ohms(rounds[round]);
  selectors.forEach((select) => {
    select.disabled = false;
    select.value = '';
  });
  showBands(buildIllustration, chosenColors());
  tell(buildFeedback, 'Выбери цвета и приложи щупы к обеим ножкам.');
  nextRound.disabled = true;
}

function openStage(name) {
  stage = name;
  document.querySelectorAll('[data-stage]').forEach((button) => {
    const active = button.dataset.stage === name;
    get(button.dataset.stage).hidden = !active;
    if (active) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
  clearProbes();
  get(name).querySelector('h2').focus();
}

colors.forEach((color) => {
  const row = document.createElement('tr');
  const name = document.createElement('th');
  name.scope = 'row';
  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  swatch.style.backgroundColor = color.paint;
  swatch.setAttribute('aria-hidden', 'true');
  name.append(swatch, color.name);
  const digit = document.createElement('td');
  digit.textContent = color.digit ?? '—';
  const multiplier = document.createElement('td');
  multiplier.textContent = '×' + format.format(color.multiplier);
  row.append(name, digit, multiplier);
  get('color-table').append(row);
});

document.querySelectorAll('[data-stage]').forEach((button) => {
  button.addEventListener('click', () => openStage(button.dataset.stage));
});
get('go-read').addEventListener('click', () => openStage('read'));
get('go-build').addEventListener('click', () => openStage('build'));
nextRound.addEventListener('click', () => {
  if (!roundSolved || round >= rounds.length - 1) return;
  round += 1;
  renderRound();
  selectors[0].focus();
});
renderRound();
