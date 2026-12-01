/* Service Worker — Tablero de Hábitos
 * - Caché del app shell (funciona sin conexión)
 * - Recordatorios locales programados (Notification API desde el SW)
 * - Manejador del evento "push" (Push API)
 * - Acciones en la notificación ("Hecho" marca el hábito sin abrir la app)
 */
importScripts('js/db.js');

const CACHE = 'habitos-v12';
// Sin estos archivos la app no puede abrir
const SHELL = ['index.html', 'manifest.json', 'css/styles.css', 'js/app.js', 'js/db.js'];
// Opcionales: si fallan, no impiden que se instale el Service Worker
const ICONS = [
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png',
  'icons/shortcut-agua.png', 'icons/shortcut-ejercicio.png', 'icons/shortcut-estudio.png', 'icons/shortcut-nuevo.png',
];

/* ---------- Red con límite de tiempo ---------- */
const WAIT_WITH_COPY = 3000;     // si hay copia guardada, espera poco
const WAIT_WITHOUT_COPY = 15000; // si no la hay, da más tiempo
let slowUntil = 0;               // tras una falla, usa las copias unos segundos sin esperar

/** Ignora los parámetros y trata "/" e "index.html" como el mismo archivo. */
const cacheKey = (url) => new URL(url, location.href).href.split(/[?#]/)[0].replace(/\/$/, '/index.html');

/** Descarga un archivo completo y lo guarda solo si la respuesta es correcta. */
async function download(url, timeout) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    // 'no-cache' => siempre revalida con el servidor
    const res = await fetch(new Request(url, { cache: 'no-cache', credentials: 'same-origin', signal: ctrl.signal }));
    if (res.ok && !res.redirected) {
      const cache = await caches.open(CACHE);
      await cache.put(cacheKey(url), res.clone());
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/** Guarda los archivos necesarios; si uno falla, lo intenta hasta 3 veces. */
async function installShell() {
  await Promise.all(SHELL.map(async (file) => {
    const url = new URL(file, location.href).href;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await download(url, 8000);
        if (res.ok && !res.redirected) return;
      } catch { /* sin respuesta: se vuelve a intentar */ }
    }
    throw new Error(`No se pudo descargar ${file}`);
  }));
  // Sin await: los iconos no retrasan ni cancelan la instalación
  ICONS.forEach((file) => download(new URL(file, location.href).href, 15000).catch(() => {}));
}

/** Red primero; si tarda o falla, usa la copia guardada. */
async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  const copy = await cache.match(cacheKey(request.url));
  if (copy && Date.now() < slowUntil) return copy;
  try {
    const res = await download(request.url, copy ? WAIT_WITH_COPY : WAIT_WITHOUT_COPY);
    if (res.ok && !res.redirected) return res;
    if (res.status >= 500) slowUntil = Date.now() + 10000;
    if (copy && (res.status >= 500 || res.redirected)) return copy;
    if (res.redirected && request.mode === 'navigate') return Response.redirect(res.url);
    return res;
  } catch {
    slowUntil = Date.now() + 10000;
    return copy || Response.error();
  }
}

/* ---------- Ciclo de vida ---------- */
self.addEventListener('install', (e) => {
  e.waitUntil(installShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Red primero, con límite de tiempo; si no responde, usa la copia guardada
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  if (new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(networkFirst(e.request));
});

/* ---------- Utilidades ---------- */
async function broadcast(data) {
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  clients.forEach((c) => c.postMessage(data));
}

function minutesOf(hhmm) {
  if (!hhmm) return null; // sin recordatorio
  const [h, m] = hhmm.split(':').map(Number);
  return Number.isFinite(h) ? h * 60 + (m || 0) : null;
}

/**
 * Muestra la notificación y le dice a la página si el navegador la aceptó.
 * No se consulta Notification.permission porque hay reportes de que iOS puede
 * devolver un valor incorrecto: si falta el permiso, showNotification() falla.
 */
async function showHabitNotification(habit, { title, body, tag } = {}) {
  const opts = {
    body: body || `Es hora de: ${habit ? habit.name : 'tus hábitos'}. ¡No rompas tu racha!`,
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: tag || (habit ? `habit-${habit.id}` : 'habitos'),
    renotify: true,
    requireInteraction: false,
    vibrate: [120, 60, 120],
    timestamp: Date.now(),
    data: { habitId: habit?.id || null, url: './index.html' },
    actions: habit
      ? [{ action: 'done', title: 'Ya lo hice' }, { action: 'open', title: 'Abrir tablero' }]
      : [{ action: 'open', title: 'Abrir tablero' }],
  };
  const defaultTitle = habit ? `Recordatorio: ${habit.name}` : 'Recordatorio de hábito';
  const finalTitle = title || defaultTitle;
  try {
    await self.registration.showNotification(finalTitle, opts);
  } catch (err) {
    console.error('No se pudo mostrar la notificación:', err);
    await broadcast({ type: 'notification-error', message: err.message });
    return false;
  }
  await broadcast({ type: 'notification-sent', title: finalTitle });
  return true;
}

/**
 * Revisa qué hábitos tienen el recordatorio vencido hoy, no están hechos
 * y aún no se notificaron. El bloqueo hace que las revisiones vayan de una
 * en una: así dos a la vez no envían el mismo aviso.
 */
function checkDueReminders() {
  return HabitDB.withLock(sendDueReminders);
}

async function sendDueReminders() {
  const [habits, log_] = [await HabitDB.getHabits(), await HabitDB.getLog()];
  const today = HabitDB.dayKey();
  const done = new Set(log_[today] || []);
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();

  for (const h of habits) {
    const t = minutesOf(h.time);
    if (t === null || t > nowMin || done.has(h.id)) continue;
    if (await HabitDB.wasNotified(h.id, today)) continue;
    if (!(await showHabitNotification(h))) break; // falló (p. ej. sin permiso): reintentar más tarde
    await HabitDB.markNotified(h.id, today);
  }
}

/* Timers en memoria para los recordatorios de hoy. El navegador puede
 * suspender el SW, por eso además se revisa con periodicSync, al abrir la
 * app y cada 30 s mientras está abierta. */
let timers = [];
async function scheduleToday() {
  timers.forEach(clearTimeout);
  timers = [];
  const habits = await HabitDB.getHabits();
  const now = Date.now();

  for (const h of habits) {
    const t = minutesOf(h.time);
    if (t === null) continue;
    const at = new Date();
    at.setHours(Math.floor(t / 60), t % 60, 0, 0);
    const delay = at.getTime() - now;
    if (delay <= 0) continue;
    timers.push(setTimeout(checkDueReminders, delay + 500));
  }
  await checkDueReminders();
}

/* ---------- Mensajes desde la página ---------- */
self.addEventListener('message', (e) => {
  const { type } = e.data || {};
  let job;
  if (type === 'schedule') job = scheduleToday();
  else if (type === 'check') job = checkDueReminders();
  else return;

  e.waitUntil(job.catch((err) => console.error('Error en el Service Worker:', err)));
});

/* ---------- Push API ---------- */
async function handlePush(payload) {
  const habits = await HabitDB.getHabits();
  const habit = habits.find((h) => h.id === payload?.habitId);
  await showHabitNotification(habit, {
    title: payload?.title || 'Mensaje push',
    body: payload?.body || 'Recuerda revisar tus hábitos de hoy.',
    tag: 'push-' + Date.now(),
  });
}

// Lo activa un push real (servidor con VAPID) o, solo para pruebas locales,
// el botón Push de DevTools → Application → Service Workers
self.addEventListener('push', (e) => {
  let payload;
  try { payload = e.data ? e.data.json() : null; }
  catch { payload = { body: e.data.text() }; }
  e.waitUntil(handlePush(payload));
});

/* ---------- Periodic Background Sync ---------- */
self.addEventListener('periodicsync', (e) => {
  if (e.tag === 'check-habits') e.waitUntil(checkDueReminders());
});

/* ---------- Clic en la notificación ---------- */
self.addEventListener('notificationclick', (e) => {
  const { habitId, url } = e.notification.data || {};
  e.notification.close();

  e.waitUntil((async () => {
    if (e.action === 'done' && habitId) {
      await HabitDB.setDone(habitId, true);
      await broadcast({ type: 'log-updated' });
      return;
    }
    // Abrir o enfocar la app
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = clients.find((c) => new URL(c.url).pathname.startsWith(new URL(self.registration.scope).pathname));
    if (existing) return existing.focus();
    return self.clients.openWindow(url || './');
  })());
});
