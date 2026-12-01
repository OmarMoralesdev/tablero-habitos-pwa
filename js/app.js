/* Tablero de Hábitos — lógica de la página */
const $ = (sel) => document.querySelector(sel);
const state = { habits: [], log: {}, editing: null, swReg: null };

const DAYS = ['D', 'L', 'M', 'X', 'J', 'V', 'S'];

/* ---------- Utilidades ---------- */
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}

function lastDays(n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    out.push(d);
  }
  return out;
}

function streak(habitId) {
  let count = 0;
  const d = new Date();
  // si hoy aún no está hecho, la racha cuenta desde ayer
  if (!(state.log[HabitDB.dayKey(d)] || []).includes(habitId)) d.setDate(d.getDate() - 1);
  while ((state.log[HabitDB.dayKey(d)] || []).includes(habitId)) {
    count++;
    d.setDate(d.getDate() - 1);
  }
  return count;
}

/* ---------- Render ---------- */
function render() {
  const today = HabitDB.dayKey();
  const doneToday = new Set(state.log[today] || []);
  const list = $('#habit-list');
  list.innerHTML = '';

  for (const h of state.habits) {
    const done = doneToday.has(h.id);
    const li = document.createElement('li');
    li.className = 'habit' + (done ? ' done' : '');
    li.style.setProperty('--c', h.color);

    const week = lastDays(7).map((d) => {
      const on = (state.log[HabitDB.dayKey(d)] || []).includes(h.id);
      const isToday = HabitDB.dayKey(d) === today;
      return `<i class="${on ? 'on' : ''} ${isToday ? 'today' : ''}" title="${d.toLocaleDateString()}">${DAYS[d.getDay()]}</i>`;
    }).join('');

    const s = streak(h.id);
    li.innerHTML = `
      <div class="info">
        <div class="name">${escapeHtml(h.name)} <button data-edit="${h.id}" aria-label="Editar ${escapeHtml(h.name)}">Editar</button></div>
        <div class="meta"><span>${h.time || 'Sin recordatorio'}</span><span>Racha: ${s} día${s === 1 ? '' : 's'}</span></div>
        <div class="week">${week}</div>
      </div>
      <button class="check" data-toggle="${h.id}" aria-pressed="${done}" aria-label="Marcar ${escapeHtml(h.name)}"></button>`;
    list.appendChild(li);
  }

  // Resumen
  const total = state.habits.length;
  const n = state.habits.filter((h) => doneToday.has(h.id)).length;
  const pct = total ? Math.round((n / total) * 100) : 0;
  $('#progress-pct').textContent = `${pct}%`;
  $('#progress-label').textContent = `${n} de ${total} completados`;
  $('#ring-fg').style.strokeDashoffset = 326.7 * (1 - pct / 100);
  const best = Math.max(0, ...state.habits.map((h) => streak(h.id)));
  $('#best-streak').textContent = best ? `Mejor racha activa: ${best} días` : '';
  $('#today-label').textContent = new Date().toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function reload() {
  state.habits = await HabitDB.getHabits();
  state.log = await HabitDB.getLog();
  render();
}

/* ---------- Acciones ---------- */
async function toggle(id, force) {
  const done = force ?? !(state.log[HabitDB.dayKey()] || []).includes(id);
  state.log = await HabitDB.setDone(id, done);
  render();
  if (done && navigator.vibrate && navigator.userActivation?.hasBeenActive) navigator.vibrate(30);
  return done;
}

/** Envía un mensaje al Service Worker activo */
async function toSW(msg) {
  const reg = state.swReg || (await navigator.serviceWorker?.ready);
  if (!reg?.active) {
    if (msg.type !== 'check') toast('El Service Worker aún no está activo');
    return;
  }
  reg.active.postMessage(msg);
}

/* ---------- Notification API: permisos ---------- */
function updatePermissionUI() {
  const card = $('#notif-card');
  const btn = $('#perm-btn');
  const status = $('#notif-status');
  card.classList.remove('granted', 'denied');

  if (!('Notification' in window)) {
    const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    status.textContent = isApple
      ? 'En iPhone o iPad (iOS 16.4 o posterior), agrega la app a la pantalla de inicio y ábrela desde su icono.'
      : 'Este navegador no es compatible con las notificaciones.';
    btn.hidden = true;
    return;
  }
  const p = Notification.permission;
  if (p === 'granted') {
    card.classList.add('granted');
    status.textContent = 'Activados. Recibirás un aviso a la hora de cada hábito pendiente.';
    btn.hidden = true;
  } else if (p === 'denied') {
    card.classList.add('denied');
    status.textContent = 'Bloqueados. Habilítalos desde la configuración del sitio en tu navegador.';
    btn.hidden = true;
  } else {
    status.textContent = 'Permite las notificaciones para recibir recordatorios diarios.';
    btn.hidden = false;
  }
}

async function requestPermission() {
  const result = await Notification.requestPermission();
  updatePermissionUI();
  if (result === 'granted') {
    toast('¡Recordatorios activados!');
    await setupBackground();
    toSW({ type: 'schedule' });
  }
}

/* ---------- Programación en segundo plano ---------- */
async function setupBackground() {
  const reg = state.swReg;
  if (!reg) return;

  // Periodic Background Sync (Chrome/Edge con la PWA instalada)
  if ('periodicSync' in reg) {
    try {
      const perm = await navigator.permissions.query({ name: 'periodic-background-sync' });
      if (perm.state === 'granted') {
        await reg.periodicSync.register('check-habits', { minInterval: 15 * 60 * 1000 });
      }
    } catch (e) {
      console.warn('periodicSync falló:', e);
    }
  }
}

/* ---------- Diálogo de hábitos ---------- */
function openDialog(habit = null) {
  state.editing = habit;
  const f = $('#habit-form');
  $('#dialog-title').textContent = habit ? 'Editar hábito' : 'Nuevo hábito';
  f.name.value = habit?.name || '';
  f.color.value = habit?.color || '#8b80f9';
  f.time.value = habit?.time || '09:00';
  $('#delete-btn').hidden = !habit;
  $('#habit-dialog').returnValue = ''; // olvida el resultado anterior (si no, Esc podría guardar)
  $('#habit-dialog').showModal();
  f.name.focus();
}

async function saveDialog() {
  const f = $('#habit-form');
  const data = { name: f.name.value.trim(), color: f.color.value, time: f.time.value };
  if (!data.name) return;
  let id = state.editing?.id;
  let canNotifyAgain = !id; // un hábito nuevo siempre puede avisar, aunque reutilice un id
  if (id) {
    const habit = state.habits.find((h) => h.id === id);
    // Si la hora cambió a una que aún no pasa, el hábito vuelve a avisar hoy
    const now = new Date().toTimeString().slice(0, 5);
    canNotifyAgain = data.time !== habit.time && data.time >= now;
    Object.assign(habit, data);
  } else {
    const base = data.name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'habito';
    let i = 2;
    id = base;
    while (state.habits.some((h) => h.id === id)) id = `${base}-${i++}`;
    state.habits.push({ id, ...data });
  }
  await HabitDB.withLock(async () => {
    await HabitDB.saveHabits(state.habits);
    if (canNotifyAgain) await HabitDB.clearNotified(id);
  });
  render();
  toSW({ type: 'schedule' });
  toast(state.editing ? 'Hábito actualizado' : 'Hábito creado');
}

async function deleteHabit() {
  if (!state.editing) return;
  state.habits = state.habits.filter((h) => h.id !== state.editing.id);
  await HabitDB.saveHabits(state.habits);
  $('#habit-dialog').close('delete');
  render();
  toSW({ type: 'schedule' });
  toast('Hábito eliminado');
}

/* ---------- Accesos directos del manifest (shortcuts) ---------- */
async function handleLaunchParams() {
  const params = new URLSearchParams(location.search);
  const action = params.get('action');
  if (!action) return;

  if (action === 'done') {
    const id = params.get('habit');
    const habit = state.habits.find((h) => h.id === id);
    if (habit) {
      await toggle(id, true);
      toast(`${habit.name}: ¡registrado desde el acceso directo!`);
    } else {
      toast('Ese hábito ya no existe');
    }
  } else if (action === 'new') {
    openDialog();
  }
  // limpia la URL para que recargar no repita la acción
  history.replaceState(null, '', location.pathname);
}

/* ---------- Instalación ---------- */
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  $('#install-btn').hidden = false;
});
window.addEventListener('appinstalled', () => {
  $('#install-btn').hidden = true;
  toast('App instalada. Mantén presionado el icono para ver los accesos directos.');
});

/* ---------- Eventos ---------- */
function bindEvents() {
  $('#habit-list').addEventListener('click', (e) => {
    const t = e.target.closest('[data-toggle]');
    if (t) return toggle(t.dataset.toggle);
    const ed = e.target.closest('[data-edit]');
    if (ed) openDialog(state.habits.find((h) => h.id === ed.dataset.edit));
  });

  $('#perm-btn').addEventListener('click', requestPermission);
  $('#new-btn').addEventListener('click', () => openDialog());
  $('#delete-btn').addEventListener('click', deleteHabit);
  $('#cancel-btn').addEventListener('click', () => $('#habit-dialog').close('cancel'));
  $('#habit-dialog').addEventListener('close', () => {
    if ($('#habit-dialog').returnValue === 'save') saveDialog();
  });

  $('#install-btn').addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    $('#install-btn').hidden = true;
  });

  // Mensajes que llegan desde el Service Worker
  navigator.serviceWorker?.addEventListener('message', (e) => {
    const { type, title, message } = e.data || {};
    if (type === 'log-updated') reload();
    if (type === 'notification-sent') toast(title);
    // Sin permiso, la tarjeta ya explica qué hacer; aquí solo se muestran otros errores
    if (type === 'notification-error' && 'Notification' in window && Notification.permission === 'granted') {
      $('#notif-status').textContent = `No se pudo mostrar el aviso: ${message}`;
    }
  });

  // Al volver a la app, refrescar (p. ej. se marcó un hábito desde la notificación o cambió el día)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      reload();
      toSW({ type: 'check' });
    }
  });
}

/* ---------- Service Worker ---------- */
/** Registra el SW. Si la red falla, usa el que ya esté instalado o reintenta. */
async function startServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  // El SW que ya está instalado sirve aunque falle la actualización
  const current = await navigator.serviceWorker.getRegistration();
  if (current?.active) await useServiceWorker(current);

  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
      if (!reg.active) await waitUntilActive(reg.installing || reg.waiting);
      if (!state.swReg) await useServiceWorker(reg);
      return updatePermissionUI();
    } catch (e) {
      console.error(`Error registrando el Service Worker (intento ${attempt}):`, e);
      if (!state.swReg) $('#notif-status').textContent = 'La conexión está fallando. Reintentando…';
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
  if (!state.swReg) {
    $('#notif-status').textContent = 'No se pudieron preparar los recordatorios. Revisa la conexión y vuelve a abrir la app.';
  }
}

/** Espera a que el SW se active; si la instalación falla, lanza un error para reintentar. */
function waitUntilActive(worker) {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (worker.state === 'activated') resolve();
      if (worker.state === 'redundant') reject(new Error('Falló la instalación del Service Worker'));
    };
    worker.addEventListener('statechange', check);
    check();
  });
}

async function useServiceWorker(reg) {
  state.swReg = reg;
  if ('Notification' in window && Notification.permission === 'granted') {
    await setupBackground();
    toSW({ type: 'schedule' });
  }
}

/* ---------- Arranque ---------- */
async function init() {
  bindEvents();
  await reload();
  updatePermissionUI();

  await handleLaunchParams();
  startServiceWorker(); // sin await: la app se puede usar aunque la red tarde

  // Mientras la app esté abierta, pedir al SW que revise los recordatorios cada 30 s
  setInterval(() => toSW({ type: 'check' }), 30_000);
}

init();
