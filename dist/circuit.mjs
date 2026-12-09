const defaultBatteryVoltage = 4.5;
const acPeakVoltage = 4.5;
const forwardVoltage = 2;
const ledSlope = 0.1;
const diodeDrop = 0.7;
const diodeSlope = 0.5;
const capacitorEsr = 0.1;
const tolerance = 1e-7;
const windingResistance = 4;
export const meterShunt = 0.005;

function network({ parts, wires }) {
  const parents = new Map();
  const root = (pin) => parents.has(pin) ? root(parents.get(pin)) : pin;
  for (const [from, to] of [...wires, ...parts.filter((part) => part.kind === 'switch' && part.closed).map((part) => part.pins)]) {
    const a = root(from);
    const b = root(to);
    if (a !== b) parents.set(a, b);
  }
  const resistors = parts.filter((part) => part.kind === 'resistor').map((part) => ({
    id: part.id, from: root(part.pins[0]), to: root(part.pins[1]), resistance: part.resistance, drop: 0,
  })).filter(({ from, to }) => from !== to);
  const diodes = parts.filter((part) => part.kind === 'led' || part.kind === 'diode').map((part) => ({
    id: part.id, kind: part.kind, from: root(part.pins[0]), to: root(part.pins[1]), burned: part.burned,
    resistance: part.kind === 'led' ? ledSlope : diodeSlope,
    drop: part.kind === 'led' ? forwardVoltage : diodeDrop,
  }));
  const coils = parts.filter((part) => part.kind === 'inductor').map((part) => ({
    id: part.id, from: root(part.pins[0]), to: root(part.pins[1]), henries: part.henries,
    resistance: windingResistance, drop: 0,
  }));
  const supply = parts.find((part) => part.kind === 'battery' || part.kind === 'ac');
  const capacitors = parts.filter((part) => part.kind === 'capacitor').map((part) => ({
    id: part.id, from: root(part.pins[0]), to: root(part.pins[1]), farads: part.farads,
  })).filter(({ from, to }) => from !== to);
  const leds = diodes.filter(({ kind }) => kind === 'led');
  const junctions = diodes.filter(({ from, to, burned }) => !burned && from !== to);
  return { root, resistors, leds, junctions, coils, capacitors, supply, source: supply?.pins.map(root) };
}

function reachable(starts, links) {
  const seen = new Set(starts);
  const pending = [...seen];
  while (pending.length) {
    const node = pending.pop();
    for (const { from, to } of links) {
      const other = node === from ? to : node === to ? from : null;
      if (other !== null && !seen.has(other)) {
        seen.add(other);
        pending.push(other);
      }
    }
  }
  return seen;
}

function voltageMap(links, fixed) {
  const volts = new Map(fixed);
  const driven = reachable(fixed.keys(), links);
  const nodes = [...new Set(links.flatMap(({ from, to }) => [from, to]))];
  // Give each floating group its own arbitrary zero. Its voltages are not readable against the source.
  const anchored = new Set(driven);
  for (const node of nodes) {
    if (anchored.has(node)) continue;
    volts.set(node, 0);
    for (const other of reachable([node], links)) anchored.add(other);
  }
  const unknown = nodes.filter((node) => !volts.has(node));
  const index = new Map(unknown.map((node, position) => [node, position]));
  const matrix = unknown.map(() => new Array(unknown.length + 1).fill(0));
  for (const { from, to, resistance, drop } of links) {
    for (const [node, other, offset] of [[from, to, drop], [to, from, -drop]]) {
      const row = matrix[index.get(node)];
      if (!row) continue;
      const conductance = 1 / resistance;
      row[index.get(node)] += conductance;
      row[unknown.length] += conductance * offset;
      if (volts.has(other)) row[unknown.length] += conductance * volts.get(other);
      else row[index.get(other)] -= conductance;
    }
  }
  for (let column = 0; column < unknown.length; column += 1) {
    const pivot = matrix[column][column];
    for (let entry = column; entry <= unknown.length; entry += 1) matrix[column][entry] /= pivot;
    for (let line = 0; line < unknown.length; line += 1) {
      if (line === column) continue;
      const factor = matrix[line][column];
      for (let entry = column; entry <= unknown.length; entry += 1) matrix[line][entry] -= factor * matrix[column][entry];
    }
  }
  unknown.forEach((node, i) => volts.set(node, matrix[i][unknown.length]));
  return { volts, driven };
}

const difference = (volts, { from, to }) => (volts.get(from) ?? 0) - (volts.get(to) ?? 0);
const current = (volts, link) => (difference(volts, link) - link.drop) / link.resistance;

function energized(circuit, extra = [], voltage = circuit.supply.voltage ?? defaultBatteryVoltage, previousMask = 0) {
  const { source, junctions, resistors } = circuit;
  const [plus, minus] = source;
  const fixed = new Map([[plus, voltage], [minus, 0]]);
  const combinations = 2 ** junctions.length;
  for (let index = 0; index < combinations; index++) {
    const mask = (index + previousMask) % combinations;
    const on = junctions.filter((_, i) => mask & (1 << i));
    const leakage = junctions.filter((_, i) => !(mask & (1 << i))).map((diode) => ({ ...diode, resistance: 1e9, drop: 0 }));
    const links = [...resistors, ...on, ...leakage, ...extra];
    const result = voltageMap(links, fixed);
    const consistent = junctions.every((diode, i) => {
      if (!result.driven.has(diode.from) || !result.driven.has(diode.to)) return true;
      return mask & (1 << i)
        ? current(result.volts, diode) >= -tolerance
        : difference(result.volts, diode) <= diode.drop + tolerance;
    });
    if (consistent) return { ...result, on, links, mask };
  }
  return { ...voltageMap([...resistors, ...extra], fixed), on: [], links: [...resistors, ...extra], mask: 0 };
}

function readLeds(leds, solution) {
  const readings = new Map(leds.map(({ id, burned }) => [id, { state: burned ? 'burned' : 'dark', amps: 0 }]));
  if (!solution) return readings;
  const { volts, on, driven } = solution;
  for (const led of leds.filter(({ burned }) => !burned)) {
    if (on.includes(led)) {
      const amps = Math.max(0, current(volts, led));
      if (amps > 0.03) readings.set(led.id, { state: 'overload', amps });
      else if (amps > tolerance) readings.set(led.id, { state: 'lit', amps });
    } else if (led.from === led.to) {
      readings.set(led.id, { state: 'bypassed', amps: 0 });
    } else if (driven.has(led.from) && driven.has(led.to) && difference(volts, led) < -tolerance) {
      readings.set(led.id, { state: 'reversed', amps: 0 });
    }
  }
  return readings;
}

function ledState(readings) {
  const states = [...readings.values()].map(({ state }) => state);
  return ['overload', 'lit', 'burned', 'reversed', 'bypassed'].find((value) => states.includes(value)) ?? 'open';
}

function supplyCurrent(plus, { volts, links }) {
  return links.reduce((sum, link) => sum + (link.from === plus ? current(volts, link) : link.to === plus ? -current(volts, link) : 0), 0);
}

export function inspectCircuit(setup) {
  const circuit = network(setup);
  const { leds, source, resistors, coils, supply } = circuit;
  const result = { state: 'off', leds: readLeds(leds), coilAmps: new Map(), capacitorAmps: new Map(), resistorAmps: new Map(), sourceAmps: 0 };
  if (!setup.powered || !source) return result;
  if (source[0] === source[1]) return { ...result, state: 'short' };
  const connectedCoils = coils.filter(({ from, to }) => from !== to);
  if (supply.kind === 'ac') return inspectAc(circuit, connectedCoils);

  const solution = energized(circuit, connectedCoils);
  const readings = readLeds(leds, solution);
  return {
    state: ledState(readings), leds: readings,
    coilAmps: new Map(connectedCoils.map((coil) => [coil.id, Math.abs(current(solution.volts, coil))])),
    capacitorAmps: new Map(),
    resistorAmps: new Map(resistors.map((resistor) => [resistor.id, Math.abs(current(solution.volts, resistor))])),
    sourceAmps: Math.abs(supplyCurrent(source[0], solution)),
  };
}

function inspectAc(circuit, coils, { extra = [], observe } = {}) {
  const samples = circuit.capacitors.length ? 256 : 128;
  const frequency = circuit.supply.frequency;
  const reactive = [
    ...coils.map((coil) => ({ ...coil, step: 2 * coil.henries * frequency * samples })),
    ...circuit.capacitors.map((cap) => ({ ...cap, step: 1 / (2 * cap.farads * frequency * samples) })),
  ];
  const memory = reactive.map(() => ({ amps: 0, volts: 0 }));
  const ledSamples = new Map(circuit.leds.map((led) => [led.id, { squared: 0, peak: 0 }]));
  const reactiveSamples = new Map(reactive.map((part) => [part.id, 0]));
  const resistorSamples = new Map(circuit.resistors.map((resistor) => [resistor.id, 0]));
  let mask = 0;
  let sourceSquared = 0;

  function cycle(record) {
    for (let i = 1; i <= samples; i++) {
      // Trapezoidal companion resistances and history voltages for L and C.
      const links = reactive.map((part, index) => {
        const previous = memory[index];
        const resistance = (part.henries ? windingResistance : capacitorEsr) + part.step;
        const drop = part.henries
          ? (windingResistance - part.step) * previous.amps - previous.volts
          : previous.volts + (part.step - capacitorEsr) * previous.amps;
        return { ...part, resistance, drop };
      });
      const volts = acPeakVoltage * Math.sin(2 * Math.PI * i / samples);
      const solution = energized(circuit, [...links, ...extra], volts, mask);
      mask = solution.mask;
      links.forEach((link, index) => {
        const amps = current(solution.volts, link);
        memory[index] = { amps, volts: difference(solution.volts, link) };
        if (record) reactiveSamples.set(link.id, reactiveSamples.get(link.id) + amps ** 2);
      });
      if (!record) continue;
      observe?.(solution);
      sourceSquared += supplyCurrent(circuit.source[0], solution) ** 2;
      for (const resistor of circuit.resistors) {
        resistorSamples.set(resistor.id, resistorSamples.get(resistor.id) + current(solution.volts, resistor) ** 2);
      }
      for (const led of solution.on) {
        const stats = ledSamples.get(led.id);
        if (!stats) continue;
        const amps = Math.max(0, current(solution.volts, led));
        stats.squared += amps ** 2;
        stats.peak = Math.max(stats.peak, amps);
      }
    }
  }

  let settled = !reactive.length;
  if (reactive.length) {
    // Let startup settle before measuring a complete cycle.
    const load = Math.max(1, ...circuit.resistors.map(({ resistance }) => resistance));
    const slowest = Math.max(
      ...coils.map(({ henries }) => 2 * henries / windingResistance),
      ...circuit.capacitors.map(({ farads }) => load * farads),
    );
    const maxCycles = Math.min(256, Math.ceil(10 * slowest * frequency) + 2);
    for (let period = 0; period < maxCycles; period++) {
      const previous = memory.slice();
      cycle(false);
      settled = memory.every((point, index) => Math.abs(point.amps - previous[index].amps) < 1e-7 &&
          Math.abs(point.volts - previous[index].volts) < 1e-5);
      if (settled) break;
    }
  }
  cycle(true);
  const readings = readLeds(circuit.leds);
  const rms = (squared) => Math.sqrt(squared / samples);
  ledSamples.forEach(({ squared, peak }, id) => {
    if (peak > .03) readings.set(id, { state: 'overload', amps: rms(squared) });
    else if (peak > tolerance) readings.set(id, { state: 'lit', amps: rms(squared) });
  });
  return {
    state: ledState(readings), leds: readings, ac: true, settled,
    coilAmps: new Map(coils.map(({ id }) => [id, rms(reactiveSamples.get(id))])),
    capacitorAmps: new Map(circuit.capacitors.map(({ id }) => [id, rms(reactiveSamples.get(id))])),
    resistorAmps: new Map([...resistorSamples].map(([id, squared]) => [id, rms(squared)])),
    sourceAmps: rms(sourceSquared),
  };
}

const coilsIn = (circuit) => circuit.coils.filter(({ from, to }) => from !== to);

function voltageSignal(circuit, powered, low, high) {
  if (!powered || !circuit.source || low === high) return { values: [0], period: 0 };
  if (circuit.source[0] === circuit.source[1]) return { note: 'Устрани короткое замыкание.' };
  const coils = coilsIn(circuit);
  const values = [];
  function observe({ driven, volts }) {
    if (driven.has(low) && driven.has(high)) values.push(volts.get(high) - volts.get(low));
  }
  const alternating = circuit.supply.kind === 'ac';
  if (alternating) inspectAc(circuit, coils, { observe });
  else observe(energized(circuit, coils));
  return values.length
    ? { values, period: alternating ? 1 / circuit.supply.frequency : 0 }
    : { note: 'Один из контактов электрически не связан с источником.' };
}

export function sampleVoltage({ black, red }, setup) {
  const circuit = network(setup);
  return voltageSignal(circuit, setup.powered, circuit.root(black), circuit.root(red));
}

export function analyzeSignal({ values, period }) {
  const sum = (term) => values.reduce((total, value) => total + term(value), 0);
  const average = sum((value) => value) / values.length;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const midpoint = (min + max) / 2;
  const edges = values.filter((value, i) => value > midpoint && values.at(i - 1) <= midpoint).length;
  return {
    average: Math.abs(average) < tolerance ? 0 : average,
    rms: Math.sqrt(sum((value) => value ** 2) / values.length),
    acRms: Math.sqrt(sum((value) => (value - average) ** 2) / values.length),
    span,
    frequency: period && span > tolerance ? edges / period : 0,
    duty: period && span > tolerance ? 100 * values.filter((value) => value > midpoint).length / values.length : 0,
  };
}

export function probeCircuit({ mode, black, red }, setup) {
  const circuit = network(setup);
  const { root, source, junctions, resistors, capacitors } = circuit;
  const low = root(black);
  const high = root(red);
  const active = setup.powered && source;
  const coils = coilsIn(circuit);
  if (['ohm', 'beep', 'diode', 'cap'].includes(mode) && active) {
    return { note: 'Сначала выключи питание. В этом режиме мультиметр подаёт свой испытательный сигнал.' };
  }
  if (mode === 'ohm' || mode === 'beep') {
    if (low === high) return { value: 0 };
    const links = [...resistors, ...coils];
    const { volts } = voltageMap(links, new Map([[high, 1], [low, 0]]));
    const amps = supplyCurrent(high, { volts, links });
    return amps > tolerance
      ? { value: Number((1 / amps).toPrecision(6)) }
      : { display: 'OL', note: 'Между щупами нет проводящего пути.' };
  }
  if (mode === 'diode') {
    if (low === high) return { value: 0, note: 'Щупы на одном узле.' };
    const diode = junctions.find(({ from, to }) => from === high && to === low);
    if (diode) return { value: diode.drop, note: 'Красный щуп на аноде.' };
    return { display: 'OL', note: 'Диод не проводит. Проверь полярность и состояние детали.' };
  }
  if (['dcV', 'acV', 'freq', 'duty'].includes(mode)) {
    const signal = voltageSignal(circuit, setup.powered, low, high);
    if (!signal.values) return signal;
    const metrics = analyzeSignal(signal);
    if (mode === 'dcV') return { value: metrics.average };
    if (mode === 'acV') return { value: metrics.acRms, note: 'Действующее значение переменной составляющей (True RMS).' };
    if (!metrics.frequency) return { note: 'Для этого измерения нужен периодический сигнал.' };
    return { value: mode === 'freq' ? metrics.frequency : metrics.duty };
  }
  if (mode === 'dcA' || mode === 'acA') {
    if (low === high) {
      return { value: 0, sameNode: true, note: 'Щупы на одном узле. Разорви ветвь и подключи по щупу к каждому концу разрыва.' };
    }
    if (!active) {
      return { value: 0, note: source ? 'Питание выключено. Чтобы измерить ток, включи питание.' : 'На доске нет источника питания.' };
    }
    if (source[0] === source[1]) return { note: 'Устрани короткое замыкание.' };
    const bridged = inspectCircuit({ ...setup, wires: [...setup.wires, [black, red]] });
    if (['short', 'overload'].includes(bridged.state)) return { note: 'Так амперметр замкнёт цепь в обход деталей. Включи его последовательно в разрыв.' };
    const shunt = { from: high, to: low, resistance: meterShunt, drop: 0 };
    const values = [];
    const observe = ({ volts }) => values.push(current(volts, shunt));
    if (circuit.supply.kind === 'ac') inspectAc(circuit, coils, { extra: [shunt], observe });
    else observe(energized(circuit, [...coils, shunt]));
    const metrics = analyzeSignal({ values, period: 0 });
    if (metrics.rms < tolerance) return { value: 0, note: 'Через щупы ток не идёт. Найди разрыв в нужной ветви.' };
    return {
      value: mode === 'acA' ? metrics.acRms : metrics.average, series: true,
      note: mode === 'acA' ? 'Действующий ток переменной составляющей через щупы.' :
        metrics.average < 0 ? 'Ток идёт от чёрного щупа к красному. Для положительного показания поменяй щупы местами.' : 'Средний ток через щупы.',
    };
  }
  if (mode === 'cap') {
    if (low === high) return { note: 'Щупы замкнуты. Подключи их к разным выводам конденсатора.' };
    if (reachable([high], [...resistors, ...coils, ...junctions]).has(low)) {
      return { note: 'Разряди конденсатор и отсоедини хотя бы одну ножку от остальной цепи.' };
    }
    const links = capacitors.map((cap) => ({ ...cap, resistance: 1e-6 / cap.farads, drop: 0 }));
    const { volts } = voltageMap(links, new Map([[high, 1], [low, 0]]));
    const farads = supplyCurrent(high, { volts, links }) * 1e-6;
    return farads > 1e-12 ? { value: farads } : { note: 'Подключи щупы к разряженному конденсатору.' };
  }
  if (mode === 'temp') return { note: 'Для измерения температуры нужна термопара.' };
  return { note: 'Для выбранного режима нужен периодический сигнал.' };
}
