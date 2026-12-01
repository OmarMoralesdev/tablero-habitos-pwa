# Práctica 2 — Tablero de Hábitos con Notificaciones Push Simuladas

PWA para el seguimiento diario de hábitos (tomar agua, hacer ejercicio, estudiar) enfocada en el pilar de **re-engagement**: la app envía un recordatorio local a la hora configurada de cada hábito y ofrece accesos directos desde el icono de la pantalla de inicio.

## Cómo ejecutarla

Los Service Workers y las notificaciones solo funcionan en `localhost` o HTTPS:

```bash
cd Practica3eliasip
python3 -m http.server 5173
```

Abrir **http://localhost:5173** en Chrome o Edge.

### Con Docker

El puerto 5173 debe estar libre (apagar antes el servidor de Python).

```bash
# Solo en esta computadora: http://localhost:5173
docker compose up -d --build

# Con enlace público HTTPS para abrirla en el teléfono
docker compose --profile compartir up -d --build
docker compose --profile compartir logs tunnel   # buscar https://….trycloudflare.com

# Apagar todo
docker compose --profile compartir down
```

Cualquiera que tenga el enlace puede abrir la app. El enlace puede cambiar al reiniciar el túnel: hay que volver a instalar la app y dar permiso. Los hábitos se guardan por separado en cada navegador y enlace. Los túneles rápidos de Cloudflare son para pruebas y no garantizan disponibilidad.

## Estructura

```
index.html          Interfaz del tablero
manifest.json       Manifest con iconos y shortcuts
sw.js               Service Worker: caché, recordatorios, push, clics
css/styles.css      Estilos (tema claro, responsive)
js/db.js            IndexedDB compartido entre página y Service Worker
js/app.js           Lógica de la página
icons/              Iconos PNG de la app y los shortcuts
Dockerfile          Imagen con nginx y los archivos de la app
nginx.conf          Configuración de nginx
compose.yaml        App y enlace público opcional
```

## Componentes técnicos evaluados

### 1. Notification API — solicitud de permisos
- `Notification.requestPermission()` se llama desde el botón **Activar notificaciones** (siempre por un gesto del usuario, como exigen los navegadores).
- La tarjeta **Recordatorios** muestra el estado: `default`, `granted` o `denied`.
- Las notificaciones se muestran con `registration.showNotification()` **desde el Service Worker**, no desde la página, para que funcionen aunque la pestaña no esté al frente.
- Cada notificación incluye `actions`: **Ya lo hice** marca el hábito como hecho directamente desde la notificación (evento `notificationclick`) sin abrir la app; **Abrir tablero** enfoca o abre la ventana.

### 2. Recordatorio local a una hora determinada
Cada hábito tiene una hora (`time`). El Service Worker decide cuándo avisar:

| Mecanismo | Cuándo actúa |
|---|---|
| `setTimeout` en el SW (`scheduleToday`) | Programa los recordatorios restantes del día |
| `checkDueReminders()` | Envía los recordatorios vencidos, no completados y aún no enviados hoy. Un bloqueo (`navigator.locks`) evita que dos revisiones simultáneas envíen el mismo aviso |
| Revisión cada 30 s y al volver a la app | Mientras la app está abierta; en segundo plano el navegador puede espaciar las revisiones |
| **Periodic Background Sync** (`periodicsync`) | Si el navegador lo permite y la PWA está instalada. La app pide un intervalo mínimo de 15 min, pero el navegador decide cuándo se ejecuta: puede tardar horas o días, o no ejecutarse |

Los datos viven en **IndexedDB** (`js/db.js`), que lee tanto la página como el SW (`importScripts`). Así el SW sabe qué hábitos hay, cuáles ya se completaron y cuáles ya se notificaron. Si la hora de un hábito cambia a una que aún no ha pasado, puede volver a avisar ese mismo día.

> Limitación conocida: sin servidor, ningún navegador garantiza despertar un Service Worker a una hora exacta. Por eso se combinan varios mecanismos. Con la app cerrada, el aviso no está garantizado. Un push real enviado por un servidor sería más fiable, aunque tampoco garantiza la hora exacta.

### Conexiones lentas o con errores
- **Red primero, con límite de tiempo:** si hay una copia guardada, espera 3 s antes de usarla. Los errores (como un 504) no se guardan en caché.
- **Instalación:** el SW intenta descargar hasta 3 veces cada archivo necesario. Los iconos son opcionales y no cancelan la instalación.
- **Reintentos:** la página vuelve a pedir los scripts y a registrar el SW si fallan. Si ya hay un SW instalado, lo sigue usando.

### 3. Push API — push simulado con DevTools
- `sw.js` escucha el evento **`push`** real (`self.addEventListener('push', …)`), que lee el payload JSON y muestra la notificación.
- No hay servidor, claves VAPID ni suscripción push, así que la app no recibe mensajes reales. El push se simula desde las herramientas de Chrome.
- El botón **DevTools → Application → Service Workers → Push** activa el evento `push` de forma local. No es un push real, porque no intervienen un servidor ni un servicio push, pero sirve para probar ese código, por ejemplo con:
  ```json
  {"title":"¡Hidrátate!","body":"Llevas 3 horas sin tomar agua","habitId":"agua"}
  ```

### 4. Manifest — accesos directos (`shortcuts`)
`manifest.json` define cuatro accesos directos, visibles al mantener presionado (Android) o hacer clic derecho (escritorio) sobre el icono de la app instalada:

| Shortcut | URL | Acción |
|---|---|---|
| Tomé agua | `index.html?action=done&habit=agua` | Marca "Tomar agua" como hecho |
| Hice ejercicio | `index.html?action=done&habit=ejercicio` | Marca "Hacer ejercicio" como hecho |
| Estudié | `index.html?action=done&habit=estudio` | Marca "Estudiar" como hecho |
| Nuevo | `index.html?action=new` | Abre el formulario de nuevo hábito |

`app.js` (`handleLaunchParams`) lee los parámetros, ejecuta la acción, muestra un aviso y limpia la URL para que recargar no repita la acción.

## Guía de prueba (para la evaluación)

1. Abrir `http://localhost:5173` → **Activar notificaciones** → Permitir.
2. Crear un hábito con la hora actual + 1 o 2 minutos, dejarlo sin marcar y mantener la app abierta: llega el recordatorio enviado por el Service Worker.
3. En la notificación, pulsar **Ya lo hice** → el hábito aparece completado en el tablero.
4. Simular un push: DevTools → Application → Service Workers → pegar el JSON de ejemplo en **Push** y pulsar el botón.
5. Instalar la app (botón **Instalar app** o el icono de la barra de direcciones). Clic derecho / mantener presionado el icono → usar un acceso directo.
6. DevTools → Application → *Manifest* muestra los shortcuts; con la red en *Offline*, la app sigue funcionando.

> En macOS, si no aparece nada, revisar **Ajustes del Sistema → Notificaciones → Google Chrome** y que el modo *No molestar* esté desactivado.
