/* Almacenamiento compartido entre la página y el Service Worker (IndexedDB).
 * Se carga con <script> en la página y con importScripts() en el SW. */
(function (global) {
  const DB_NAME = 'habitos-db';
  const STORE = 'kv';

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function tx(mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const result = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
      t.onerror = () => reject(t.error);
    });
  }

  const DEFAULT_HABITS = [
    { id: 'agua', name: 'Tomar agua', color: '#0ea5e9', time: '10:00' },
    { id: 'ejercicio', name: 'Hacer ejercicio', color: '#f97316', time: '18:00' },
    { id: 'estudio', name: 'Estudiar', color: '#10b981', time: '20:00' },
  ];

  /** Fecha local en formato AAAA-MM-DD */
  function dayKey(d = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  const HabitDB = {
    get: (key) => tx('readonly', (s) => s.get(key)),
    set: (key, value) => tx('readwrite', (s) => { s.put(value, key); }),

    async getHabits() {
      const h = await this.get('habits');
      if (h) return h;
      await this.set('habits', DEFAULT_HABITS);
      return DEFAULT_HABITS;
    },
    saveHabits: (habits) => HabitDB.set('habits', habits),

    /** log = { 'AAAA-MM-DD': ['agua', 'estudio'] } */
    async getLog() { return (await this.get('log')) || {}; },

    async setDone(habitId, done, date = dayKey()) {
      const log = await this.getLog();
      const set = new Set(log[date] || []);
      done ? set.add(habitId) : set.delete(habitId);
      log[date] = [...set];
      await this.set('log', log);
      return log;
    },

    /** Registro de qué recordatorios ya se enviaron hoy (evita duplicados). */
    async wasNotified(habitId, date = dayKey()) {
      const n = (await this.get('notified')) || {};
      return (n[date] || []).includes(habitId);
    },
    async markNotified(habitId, date = dayKey()) {
      const n = (await this.get('notified')) || {};
      // conservar sólo el día actual
      const today = new Set(n[date] || []);
      today.add(habitId);
      await this.set('notified', { [date]: [...today] });
    },
    /** Permite que un hábito vuelva a avisar hoy (p. ej. si cambió su hora). */
    async clearNotified(habitId, date = dayKey()) {
      const n = (await this.get('notified')) || {};
      await this.set('notified', { [date]: (n[date] || []).filter((id) => id !== habitId) });
    },

    /** Ejecuta fn sin que otra revisión (página o SW) corra al mismo tiempo. */
    withLock: (fn) => navigator.locks.request('habitos-recordatorios', () => fn()),

    dayKey,
  };

  global.HabitDB = HabitDB;
})(typeof self !== 'undefined' ? self : window);
