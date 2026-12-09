const colors = ['black', 'red'];
const paint = {
  black: { cable: '#14191c', edge: '#a4b3ae', handle: '#313b40' },
  red: { cable: '#d94c46', edge: '#481d20', handle: '#b63337' },
};

const midpoint = (element) => {
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
};

export function createProbeLeads(tray, {
  dock, jack, summary, onChange, marker = 'probe', names, palette = paint,
}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'probe-cables';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  const context = canvas.getContext('2d');
  const contacts = new Map();
  const connected = { black: null, red: null };
  const handles = { black: [], red: [] };
  let selected = null;
  let drag = null;
  let hovered = null;
  let frame = 0;

  function register(contact, button) {
    button.classList.add('probe-contact');
    contacts.set(button, { contact, button });
  }

  function unregister(button) {
    for (const color of colors) {
      if (connected[color]?.button === button) connected[color] = null;
    }
    contacts.delete(button);
    mark(button);
    invalidate();
  }

  function targetAt(x, y) {
    const button = document.elementFromPoint(x, y)?.closest('.probe-contact');
    return button && !button.disabled ? contacts.get(button) : null;
  }

  function select(color) {
    selected = color;
    for (const name of colors) {
      handles[name].forEach((button) => button.setAttribute('aria-pressed', String(name === color)));
    }
  }

  function mark(button) {
    if (!button) return;
    const active = colors.filter((color) => connected[color]?.button === button);
    if (active.length) button.setAttribute('data-' + marker, active.join(' '));
    else button.removeAttribute('data-' + marker);
  }

  function place(color, target) {
    const old = connected[color];
    connected[color] = target;
    mark(old?.button);
    mark(target?.button);
    select(null);
    invalidate();
    onChange({ placed: Boolean(target), sound: true });
  }

  function clear() {
    const previous = colors.map((color) => connected[color]?.button);
    for (const color of colors) connected[color] = null;
    previous.forEach(mark);
    select(null);
    invalidate();
  }

  function touch(button) {
    const target = contacts.get(button);
    if (!target || button.disabled) return;
    if (selected) {
      place(selected, target);
      return;
    }
    const attached = colors.find((color) => connected[color]?.button === button);
    if (attached) {
      place(attached, null);
      return;
    }
    if (connected.black && connected.red) clear();
    place(connected.black ? 'red' : 'black', target);
  }

  function drawCable(color, source, tip) {
    const style = palette[color];
    const approach = tip.x < source.x ? -1 : 1;
    const rear = { x: tip.x + approach * 22, y: tip.y + 19 };
    const bend = Math.min(105, Math.abs(tip.x - source.x) * .18 + 26);
    context.beginPath();
    context.moveTo(source.x, source.y);
    context.bezierCurveTo(source.x, source.y + bend, rear.x + approach * bend, rear.y + bend, rear.x, rear.y);
    context.lineCap = 'round';
    context.lineWidth = 5;
    context.strokeStyle = style.edge;
    context.stroke();
    context.lineWidth = 3;
    context.strokeStyle = style.cable;
    context.stroke();
    context.beginPath();
    context.moveTo(rear.x, rear.y);
    context.lineTo(tip.x + approach * 6, tip.y + 5);
    context.lineWidth = 7;
    context.strokeStyle = style.handle;
    context.stroke();
    context.beginPath();
    context.moveTo(tip.x + approach * 6, tip.y + 5);
    context.lineTo(tip.x, tip.y);
    context.lineWidth = 2.5;
    context.strokeStyle = '#e5eee9';
    context.stroke();
  }

  function draw() {
    if (!context) return;
    const scale = window.devicePixelRatio || 1;
    const width = Math.round(canvas.clientWidth * scale);
    const height = Math.round(canvas.clientHeight * scale);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width / scale, height / scale);
    for (const color of colors) {
      const button = connected[color]?.button;
      const moving = drag?.color === color && drag.moved;
      if (!moving && !button?.getClientRects().length) continue;
      const tip = moving ? { x: drag.x, y: drag.y } : midpoint(button);
      const viewport = !moving && button.closest('[data-probe-viewport]')?.getBoundingClientRect();
      if (viewport && (tip.x < viewport.left || tip.x > viewport.right || tip.y < viewport.top || tip.y > viewport.bottom)) continue;
      const socket = jack(color);
      const source = midpoint(socket.getClientRects().length ? socket : summary ?? tray);
      source.y += 10;
      tip.x += color === 'black' ? -3 : 3;
      drawCable(color, source, tip);
    }
  }

  function invalidate() {
    if (!frame) frame = requestAnimationFrame(update);
  }

  function update() {
    frame = 0;
    if (drag?.moved) {
      const band = Math.min(125, window.innerHeight * .2);
      const edge = drag.y < band ? drag.y - band : Math.max(0, drag.y - (window.innerHeight - band));
      if (edge) window.scrollBy({ top: Math.max(-22, Math.min(22, edge * .23)), behavior: 'instant' });
      const next = targetAt(drag.x, drag.y)?.button;
      if (next !== hovered) {
        hovered?.removeAttribute('data-probe-hover');
        hovered = next;
        hovered?.setAttribute('data-probe-hover', drag.color);
      }
      invalidate();
    }
    draw();
  }

  function addHandles(container) {
    for (const color of colors) {
      const name = names?.[color] ?? (color === 'black' ? 'Чёрный щуп' : 'Красный щуп');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'probe-handle';
      button.dataset.lead = color;
      button.setAttribute('aria-pressed', 'false');
      button.innerHTML = '<span class="probe-icon" aria-hidden="true"></span><span>' + name + '</span>';
      handles[color].push(button);
      container.append(button);
      let dragged = false;

      button.addEventListener('click', (event) => {
        if (dragged && event.detail > 0) return;
        select(selected === color ? null : color);
        onChange({ armed: Boolean(selected) });
      });
      button.addEventListener('pointerdown', (event) => {
        if (drag || event.button !== 0) return;
        dragged = false;
        drag = { color, id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
        button.setPointerCapture(event.pointerId);
      });
      button.addEventListener('pointermove', (event) => {
        if (drag?.id !== event.pointerId) return;
        if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
        drag.moved = true;
        drag.x = event.clientX;
        drag.y = event.clientY;
        dragged = true;
        invalidate();
      });
      const finish = (event) => {
        if (drag?.id !== event.pointerId) return;
        const moved = drag.moved;
        drag = null;
        hovered?.removeAttribute('data-probe-hover');
        hovered = null;
        if (moved && event.type === 'pointerup') place(color, targetAt(event.clientX, event.clientY));
        invalidate();
      };
      button.addEventListener('pointerup', finish);
      button.addEventListener('pointercancel', finish);
      button.addEventListener('lostpointercapture', finish);
    }
  }

  addHandles(tray);
  if (dock) addHandles(dock);
  window.addEventListener('scroll', invalidate, { capture: true, passive: true });
  window.addEventListener('resize', invalidate);
  new ResizeObserver(invalidate).observe(document.body);
  summary?.parentElement.addEventListener('toggle', invalidate);
  return { register, unregister, touch, clear, invalidate, connected, selected: () => selected, disarm: () => select(null) };
}
