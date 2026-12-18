// ============================================================
// SUPABASE API — reemplaza Google Apps Script en diario.propi
// Casino de Puerto Varas — Fondo Solidario de Propina
// ============================================================

const SUPABASE_URL_REC = 'https://lpulmjzboogixbdxxayo.supabase.co';
const SUPABASE_KEY_REC = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxwdWxtanpib29naXhiZHh4YXlvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU2NjY0NzMsImV4cCI6MjA5MTI0MjQ3M30.vjebyQb4Bb62ZQlNaJZveuxdBYDOmtC4bM7uwAilDzY';

const dbRec = supabase.createClient(SUPABASE_URL_REC, SUPABASE_KEY_REC);

// ============================================================
// PRESENCIA EN RECAUDACIÓN (tiempo real ENTRE apps)
// Canal compartido 'rec-presencia' en el proyecto REC. Muestra quién está
// en el módulo de recaudación (y qué tipo ingresa) y avisa cuando alguien
// agrega un dato. Lo usan propi.solicitada, diario.propi y socios-comicion.
// ============================================================
(function () {
    const DB = dbRec;                // cliente del proyecto de recaudaciones
    const APP = 'Diario';            // etiqueta de esta app
    const TIPO_LABEL = { TarjetaMDA: 'Tarjeta MDA', EfectivoMDA: 'Efectivo MDA', SalaDeJuegos: 'Sala de Juegos', Boveda: 'Bóveda', TotalGeneral: 'Total General (todas las áreas)' };
    const KEY = 'rp_' + Math.random().toString(36).slice(2) + Date.now();
    let ch = null, mio = null, toastT = null, listo = false, hbT = null, otrosDb = [];
    let miSocioId = '';   // para que el mismo socio no se vea a sí mismo en otra app
    const _esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));

    // Tarjeta de presencia EN EL FLUJO del contenido (#recPresenciaCard, arriba de
    // las estadísticas): se ve en TODOS los paneles y NO tapa la barra de
    // navegación ni el contenido. Igual que en socios-comicion.
    function _banner(otros) {
        const el = document.getElementById('recPresenciaCard');
        if (!el) return;
        if (!otros.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
        const filas = otros.map(o => {
            const donde = o.app ? _esc(o.app) : '';
            const t = o.tipo ? (' · ' + _esc(TIPO_LABEL[o.tipo] || o.tipo)) : '';
            return '<div style="display:flex;align-items:center;gap:8px;min-width:0;">'
                + '<span style="width:8px;height:8px;border-radius:50%;background:#10b981;flex-shrink:0;"></span>'
                + '<span style="min-width:0;font-size:0.82em;color:var(--text-main,#1e293b);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">'
                +   '<b>' + _esc(o.nombre || 'Alguien') + '</b>'
                +   '<span style="color:var(--text-muted,#64748b);"> en ' + donde + t + '</span>'
                + '</span></div>';
        }).join('');
        el.style.cssText = 'background:var(--bg-card,#fff);border:1px solid var(--border,#e2e8f0);'
            + 'border-left:4px solid #10b981;border-radius:12px;padding:10px 14px;margin-bottom:16px;'
            + 'box-shadow:0 2px 8px rgba(0,0,0,0.05);display:block;';
        el.innerHTML = '<div style="font-size:0.68em;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#10b981;margin-bottom:6px;">'
            + '🟢 En recaudaciones (' + otros.length + ')</div>'
            + '<div style="display:flex;flex-direction:column;gap:5px;">' + filas + '</div>';
    }
    function _toast(msg) {
        let el = document.getElementById('recPresenciaToast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'recPresenciaToast';
            el.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);top:calc(12px + env(safe-area-inset-top));z-index:9001;max-width:92%;background:#1e3a5f;color:#fff;border-radius:14px;padding:11px 16px;font-size:13px;font-weight:700;box-shadow:0 6px 22px rgba(0,0,0,0.32);display:none;text-align:center;';
            document.body.appendChild(el);
        }
        el.innerHTML = '📊 ' + _esc(msg);
        el.style.display = 'block';
        clearTimeout(toastT);
        toastT = setTimeout(() => { el.style.display = 'none'; }, 5000);
    }
    // Combina lo que llega por el canal en vivo + lo leído de la tabla (respaldo)
    // Descarta mi sesión Y cualquier presencia del MISMO socio en otra app
    // Oculta SOLO mi propia línea de ESTA app (mi sesión). Si el mismo socio
    // está en OTRA app (p. ej. Diario), SÍ se muestra: es justo lo que interesa ver.
    const _esMio = m => !m || m.key === KEY
        || (m.app === APP && miSocioId && String(m.socioId || '') === String(miSocioId))
        || (mio && m.app === APP && String(m.nombre || '') === String(mio.nombre || ''));
    // Identidad ESTABLE de una presencia: la misma persona puede llegar por el
    // canal en vivo (clave aleatoria de sesión) y por la tabla (clave app:socio),
    // así que se deduplica por app + socio (o nombre si no hay id). Sin esto el
    // mismo socio aparecía DOS VECES en la tarjeta.
    const _idOf = m => String(m.app || '') + '|' + String(m.socioId || m.nombre || '');
    function _otrosActuales() {
        const out = [], vistos = {};
        const agregar = m => {
            if (!m || _esMio(m)) return;
            const id = _idOf(m);
            if (vistos[id]) return;
            vistos[id] = 1;
            out.push(m);
        };
        if (ch) {
            const st = ch.presenceState();
            Object.keys(st).forEach(k => (st[k] || []).forEach(m => { if (m && m.enModal) agregar(m); }));
        }
        otrosDb.forEach(agregar);
        return out;
    }
    function _render() {
        // Limpieza: eliminar la tarjeta flotante de versiones anteriores
        const viejo = document.getElementById('recPresenciaBanner');
        if (viejo) viejo.remove();
        _banner(_otrosActuales());
    }

    // ── Respaldo por BASE DE DATOS: aunque el canal realtime falle en algún
    // dispositivo, la presencia se escribe en la tabla rec_presencia (latido
    // cada 20s) y TODAS las apps la leen cada 5s. Garantiza que el nombre
    // SIEMPRE aparezca, sin depender del websocket. ──
    // ID de fila FIJO por socio+app: al recargar la app se sobreescribe la MISMA
    // fila en vez de crear una nueva. Así un socio nunca se ve a sí mismo por
    // culpa de una sesión anterior que quedó viva.
    const _rowId = () => miSocioId ? (APP + ':' + miSocioId) : KEY;
    function _dbUp() {
        if (!mio) return;
        try { DB.from('rec_presencia').upsert({ id: _rowId(), nombre: mio.nombre, app: APP, tipo: mio.tipo || '', socio_id: miSocioId || '', updated_at: new Date().toISOString() }).then(() => {}, () => {}); } catch (e) {}
    }
    function _dbDel() {
        try { DB.from('rec_presencia').delete().eq('id', _rowId()).then(() => {}, () => {}); } catch (e) {}
    }
    async function _dbPoll() {
        try {
            const desde = new Date(Date.now() - 180000).toISOString(); // 3 min: cubre pantalla apagada / cambio de app
            const { data } = await DB.from('rec_presencia').select('id, nombre, app, tipo, socio_id').gt('updated_at', desde).neq('id', _rowId());
            otrosDb = (data || []).map(r => ({ key: r.id, nombre: r.nombre, app: r.app, tipo: r.tipo, socioId: r.socio_id || '', enModal: true }));
            // Limpieza oportunista de filas muertas (muy antigua = cliente que no alcanzó a borrar)
            if (Math.random() < 0.02) { try { DB.from('rec_presencia').delete().lt('updated_at', new Date(Date.now() - 3600000).toISOString()).then(() => {}, () => {}); } catch (e2) {} }
        } catch (e) {}
        _render();
    }
    // Al volver la app al frente: re-marcar la presencia propia y re-leer la tabla
    // al instante. OJO: ya NO se borra la fila al pasar a segundo plano — eso
    // borraba la presencia justo cuando el socio cambiaba de app o se le apagaba
    // la pantalla, que es la dinámica normal de la operación.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') { _dbUp(); _dbPoll(); }
    });
    function iniciar() {
        if (ch || typeof DB === 'undefined' || !DB) return;
        ch = DB.channel('rec-presencia', { config: { presence: { key: KEY } } });
        ch.on('presence', { event: 'sync' }, _render)
          .on('presence', { event: 'join' }, _render)
          .on('presence', { event: 'leave' }, _render)
          .on('broadcast', { event: 'rec-agregado' }, ({ payload }) => {
              if (payload && payload.key !== KEY) {
                  const t = payload.tipo ? (' (' + (TIPO_LABEL[payload.tipo] || payload.tipo) + ')') : '';
                  _toast((payload.nombre || 'Alguien') + ' agregó a recaudaciones' + t);
              }
          })
          .subscribe((status) => {
              // El track SOLO funciona con el canal YA suscrito. Antes se enviaba
              // de inmediato y, si la suscripción no había terminado, la presencia
              // se PERDÍA en silencio (por eso no aparecía nada en las otras apps).
              // Ahora: al confirmarse la suscripción (y en cada reconexión) se
              // (re)marca la presencia pendiente.
              listo = (status === 'SUBSCRIBED');
              if (listo && mio) { try { ch.track(mio); } catch (e) {} }
              if (listo) _render();
          });
        // Sondeo de respaldo vía tabla: lee presencias cada 5s y repinta
        _dbPoll();
        setInterval(_dbPoll, 5000);
    }
    window.recPresIniciar = iniciar;
    window.recPresRender = _render;
    window.recPresEntrar = function (nombre, tipo, socioId) {
        iniciar();
        if (socioId) miSocioId = String(socioId);
        else if (!miSocioId) { try { miSocioId = sessionStorage.getItem('user_socioId') || ''; } catch (e) {} }
        mio = { key: KEY, nombre: nombre || 'Alguien', app: APP, tipo: tipo || '', socioId: miSocioId, enModal: true };
        if (ch && listo) { try { ch.track(mio); } catch (e) {} } // si no está listo, se envía al suscribir
        _dbUp();                                    // respaldo por tabla (siempre)
        clearInterval(hbT); hbT = setInterval(_dbUp, 20000); // latido: mantiene viva la fila
    };
    window.recPresTipo = function (tipo) {
        if (!mio) return;
        mio.tipo = tipo || '';
        if (ch && listo) { try { ch.track(mio); } catch (e) {} }
        _dbUp();
    };
    window.recPresSalir = function () {
        mio = null;
        clearInterval(hbT); hbT = null;
        if (ch && listo) { try { ch.untrack(); } catch (e) {} }
        _dbDel();
    };
    window.recPresAgrego = function (nombre, tipo) {
        iniciar();
        if (ch) { try { ch.send({ type: 'broadcast', event: 'rec-agregado', payload: { key: KEY, nombre: nombre || 'Alguien', tipo: tipo || '', app: APP } }); } catch (e) {} }
    };
})();

// Cliente a la base de socios (donde vive la auditoría de socios-comicion).
// Permite registrar en su historial quién hizo cada cambio desde diario.propi.
const SUPABASE_URL_SOC = 'https://teemahksasdougehrcly.supabase.co';
const SUPABASE_KEY_SOC = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRlZW1haGtzYXNkb3VnZWhyY2x5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODEyOTkwNjIsImV4cCI6MjA5Njg3NTA2Mn0.EIQ7gRcwf3zYgvGESKw3s5lnZMABN_EuNWsrJK3L1zk';
const dbSoc = supabase.createClient(SUPABASE_URL_SOC, SUPABASE_KEY_SOC);

// Registra un evento en la auditoría de socios-comicion (no bloqueante).
function _audit(accion, detalle, datos) {
    try {
        const user = sessionStorage.getItem('user') || '';
        const usuario = user ? ('Diario · ' + user) : 'Diario';
        dbSoc.from('auditoria').insert({
            usuario,
            accion,
            folio: null,
            datos_extra: Object.assign(
                { detalle: detalle || '', id_afectado: '', origen: 'diario.propi' },
                datos || {}
            )
        }).then(({ error }) => { if (error) console.warn('[supabase-api] auditoria error:', error.message); })
          .catch(() => {});
    } catch(e) {}
}

// ── Usuarios diario.propi: socios (por área) + PIN de 4 dígitos en Supabase ──
function _normArea(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim(); }

// Área del login a la que pertenece la ficha de un socio. Las áreas del
// login son Mesas, Maquinas y Boveda; los cambistas («Mesas - Cambistas»)
// son de Mesas. Devuelve '' si no calza con ninguna (p. ej. Gastos Comisión).
window.diarioAreaLogin = function (area) {
    const a = _normArea(area);
    if (a.includes('cambist') || a.includes('mesa')) return 'Mesas';
    if (a.includes('maquina')) return 'Maquinas';
    if (a.includes('boveda'))  return 'Boveda';
    return '';
};

// Devuelve los socios de socios-comicion que pertenecen al área elegida (filtro tolerante)
window.diarioGetSociosByArea = async function(areaSel) {
    const target = _normArea(areaSel);
    try {
        const { data, error } = await dbSoc.from('socios').select('id, nombre, apellido, area, foto_url').order('nombre', { ascending: true });
        if (error || !data) return [];
        return data.filter(s => _normArea(window.diarioAreaLogin(s.area)) === target).map(s => ({ id: s.id, nombre: ((s.nombre || '') + ' ' + (s.apellido || '')).trim(), area: s.area, foto: s.foto_url || '' }));
    } catch(e) { return []; }
};

// ══════════════════════════════════════════════════════════════════════
// NOTIFICACIONES DEL DIARIO
//
// Sirven para enterarse de lo que hace el otro turno sin tener la app abierta,
// y son además la única vía que llega a un reloj inteligente: el reloj no tiene
// navegador donde abrir la app, pero sí espeja las notificaciones del teléfono.
//
// Cada equipo se suscribe con `DIARIO:<socioId>`. Ese prefijo hace dos cosas:
// separa a los usuarios del diario de los del resto del sistema —la tabla
// `push_subscriptions` es compartida con socios-comicion ('ADMIN') y con
// propi.solicitada (el id del socio)— y permite que el servidor EXCLUYA al
// autor, para que nadie reciba el aviso de lo que acaba de hacer él mismo.
// ══════════════════════════════════════════════════════════════════════
const DIARIO_VAPID = 'BFzJrgZgoGMHxdHbqCyiftayb-JINxQNy3ek3h1YRH9yoZQIBp7zfFgr8IG72rLkzRpBsLPY2XVvy5k4G_gA6RI';

function _diarioB64(base64) {
    const pad = '='.repeat((4 - base64.length % 4) % 4);
    const b = (base64 + pad).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(b);
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
}

window.diarioSuscribirPush = async function () {
    try {
        if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
        if (Notification.permission !== 'granted') return;
        const socioId = sessionStorage.getItem('user_socioId');
        if (!socioId) return;                 // sin sesión no hay a quién avisar
        const reg = await navigator.serviceWorker.ready;
        let sub = await reg.pushManager.getSubscription();
        if (!sub) sub = await reg.pushManager.subscribe({
            userVisibleOnly: true, applicationServerKey: _diarioB64(DIARIO_VAPID)
        });
        if (!sub) return;
        const j = sub.toJSON ? sub.toJSON() : sub;
        if (!j.endpoint) return;
        await dbSoc.from('push_subscriptions').upsert({
            id: crypto.randomUUID(),
            socio_id: 'DIARIO:' + String(socioId),
            endpoint: j.endpoint,
            p256dh: (j.keys && j.keys.p256dh) || '',
            auth: (j.keys && j.keys.auth) || '',
            user_agent: navigator.userAgent || ''
        }, { onConflict: 'endpoint' });
    } catch (e) {
        console.warn('[push] no se pudo suscribir:', e.message);
    }
};

// Pide el permiso en la primera interacción, no al cargar: los navegadores
// descartan (y algunos penalizan) los permisos pedidos sin que el usuario
// haya tocado nada.
window.diarioPedirPermisoPush = function () {
    try {
        if (!('Notification' in window)) return;
        if (Notification.permission === 'granted') { window.diarioSuscribirPush(); return; }
        if (Notification.permission === 'default') {
            Notification.requestPermission()
                .then(p => { if (p === 'granted') window.diarioSuscribirPush(); })
                .catch(() => {});
        }
    } catch (e) {}
};

// ══════════════════════════════════════════════════════════════════════
// PUNTOS DE LA NÓMINA (vienen de Gestión de Socios, en socios-comicion)
//
// Son los dos números que allá muestra el panel de socios: "Total Puntos" y
// "Pts Planta". Acá importan porque son el divisor con el que se calcula el
// valor por punto, así que tenerlos al lado permite ver de inmediato si el
// divisor que se escribió corresponde a la nómina de hoy.
//
// ── POR QUÉ ESTO ES UNA COPIA, Y QUÉ PASA SI SE TOCA ──────────────────
// Estas reglas son las MISMAS de socios-comicion. Allá viven en
// `js/constants.js` (reglaPuntosArea, reglaPuntosFechas, aniosPuntosA) y en
// `js/api.js` (procesarSocioDesdeGoogle). Acá están copiadas porque son dos
// despliegues distintos y no comparten archivos.
//
// Copiar tiene un costo y ya se pagó una vez: esta app se quedó con la regla
// VIEJA —dar los puntos el día 15 del mes de ingreso— después de que la
// comisión la corrigiera. A quien entraba el 4 de septiembre, acá le contaba
// puntos desde el 15 de septiembre y allá desde el 15 de octubre, así que los
// paneles mostraban "Total Puntos" y "Pts Planta" distintos. Probado sobre
// todas las fechas de ingreso de un año contra dos años de observación:
// las 365 se separaban en algún momento.
//
// Si mañana cambia la política, hay que cambiar LOS DOS lados. La prueba
// `test_puntos_dos_apps.js` corre las dos implementaciones sobre los mismos
// socios y falla si vuelven a separarse.
//
// La política, tal cual:
//   · PRIMERA ENTREGA — el primer día 15 que cae EN O DESPUÉS de cumplir el
//     primer mes completo de contrato.
//   · RENOVACIÓN ANUAL — el 15 del mes de INGRESO, todos los años.
//   Ejemplos: entra el 4 sep → cumple un mes el 4 oct → primeros puntos el
//   15 oct, sube cada 15 de septiembre. Entra el 23 oct → cumple un mes el
//   23 nov → primeros puntos el 15 dic, sube cada 15 de octubre.
//
// Y los puntos: 4 de base, +2 por año cumplido, hasta el tope del área.
// Bóveda es la única excepción: arranca en 2, con tope 10. Gastos Comisión
// vale 1 punto fijo. Si el socio trae puntaje guardado y es mayor que 0,
// manda ese.
// ══════════════════════════════════════════════════════════════════════

// Copia de areaNormalizada (socios-comicion/js/constants.js). Sin tildes y
// sin espacios: en la base el área venía escrita de varias formas
// ("Bóveda", "Máquinas"), y una comparación exacta no las reconocía.
function _ptsNormArea(a) {
    return String(a || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase().replace(/\s+/g, '').trim();
}

// Copia de reglaPuntosArea.
function _ptsReglaArea(area) {
    const a = _ptsNormArea(area);
    if (a.includes('gastos')) return { base: 1, tope: 1, gastos: true };
    if (a.includes('boveda')) return { base: 2, tope: 10 };
    let tope = 10;
    if (a.includes('mesa')) tope = 20;
    else if (a.includes('maquina')) tope = 12;
    else if (a.includes('tecnico')) tope = 12;
    else if (a.includes('cambista')) tope = 8;
    return { base: 4, tope };
}

// Copia de fechaCumpleUnMes. Si el día no existe en el mes siguiente (31 de
// enero), se toma el último de ese mes y no el 3 de marzo que daría JavaScript.
function _ptsCumpleUnMes(anio, mes0, dia) {
    const ultimo = new Date(anio, mes0 + 2, 0).getDate();
    return new Date(anio, mes0 + 1, Math.min(dia, ultimo));
}

// Copia de primerDia15Desde: el primer día 15 en o después de `d`.
function _ptsPrimerDia15Desde(d) {
    return d.getDate() <= 15
        ? new Date(d.getFullYear(), d.getMonth(), 15)
        : new Date(d.getFullYear(), d.getMonth() + 1, 15);
}

// Copia de reglaPuntosFechas.
function _ptsReglaFechas(fechaIngresoISO) {
    const p = String(fechaIngresoISO || '').substring(0, 10).split('-').map(Number);
    if (p.length !== 3 || !p[0] || !p[1] || !p[2]) return null;
    const anio = p[0], mes0 = p[1] - 1, dia = p[2];
    const primeraEntrega = _ptsPrimerDia15Desde(_ptsCumpleUnMes(anio, mes0, dia));
    let primerAniversario = new Date(anio, mes0, 15);
    while (primerAniversario <= primeraEntrega) {
        primerAniversario = new Date(primerAniversario.getFullYear() + 1, mes0, 15);
    }
    return { primeraEntrega: primeraEntrega, mesAniversario: mes0, anioIngreso: anio,
             primerAniversario: primerAniversario };
}

// Copia de aniosPuntosA: cuántos aumentos anuales lleva a la fecha `hoy`.
function _ptsAniosA(fechaIngresoISO, hoy) {
    const r = _ptsReglaFechas(fechaIngresoISO);
    if (!r) return 0;
    const h = hoy || new Date();
    if (h < r.primerAniversario) return 0;
    let n = h.getFullYear() - r.primerAniversario.getFullYear() + 1;
    if (h.getMonth() < r.mesAniversario ||
        (h.getMonth() === r.mesAniversario && h.getDate() < 15)) n--;
    return Math.max(0, n);
}

// Puntos de UN socio. Es procesarSocioDesdeGoogle (socios-comicion/js/api.js)
// reducido a lo que acá hace falta: los puntos y si ya cuentan.
function _ptsDeSocio(s, hoy) {
    const fechaStr = s.fecha_ingreso;
    if (!fechaStr) return { puntos: 0, visible: false };
    const fechaActual = hoy || new Date();

    // `fecha_inicio_puntos` manda solo cuando DIFIERE de la fecha de ingreso:
    // es la salida manual para los casos que no siguen la regla. Cuando viene
    // igual (o vacía) no es un override, es un eco del ingreso.
    const _hayOverride = !!(s.fecha_inicio_puntos && String(s.fecha_inicio_puntos).trim()
                            && String(s.fecha_inicio_puntos).trim() !== String(fechaStr).trim());
    const _reglaFechas = _ptsReglaFechas(_hayOverride ? String(s.fecha_inicio_puntos).trim() : fechaStr);
    if (!_reglaFechas) return { puntos: 0, visible: false };

    let fechaParaPuntos, mes15, anio15, anios;
    if (_hayOverride) {
        // Override: ese mes, día 15, y de ahí los aniversarios cada año.
        const q = String(s.fecha_inicio_puntos).trim().substring(0, 10).split('-').map(Number);
        anio15 = q[0]; mes15 = q[1] - 1;
        fechaParaPuntos = new Date(anio15, mes15, 15);
        anios = fechaActual.getFullYear() - anio15;
        if (fechaActual.getMonth() < mes15 ||
            (fechaActual.getMonth() === mes15 && fechaActual.getDate() < 15)) anios--;
        if (anios < 0) anios = 0;
    } else {
        fechaParaPuntos = _reglaFechas.primeraEntrega;
        anios = _ptsAniosA(fechaStr, fechaActual);
    }

    // Los puntos recién existen desde la primera entrega.
    const visible = fechaActual >= fechaParaPuntos;
    if (!visible) return { puntos: 0, visible: false };

    const regla = _ptsReglaArea(s.area);
    if (regla.gastos) return { puntos: 1, visible: true };

    // El puntaje guardado manda si es positivo; 0 y null son "sin dato".
    const guardados = Number(s.puntos);
    if (Number.isFinite(guardados) && guardados > 0) return { puntos: guardados, visible: true };
    return { puntos: Math.min(regla.base + anios * 2, regla.tope), visible: true };
}

// Devuelve { total, planta, socios } o null si no se pudo leer.
window.diarioGetPuntosNomina = async function () {
    try {
        const { data, error } = await dbSoc.from('socios')
            .select('contrato, area, puntos, fecha_ingreso, fecha_inicio_puntos')
            .eq('activo', true);
        if (error || !Array.isArray(data)) return null;
        const hoy = new Date();
        let total = 0, planta = 0, socios = 0;
        data.forEach(s => {
            if (!s.fecha_ingreso) return;
            const { puntos, visible } = _ptsDeSocio(s, hoy);
            if (!visible) return;
            socios++;
            total += puntos;
            if (s.contrato === 'Planta') planta += puntos;
        });
        return { total, planta, socios };
    } catch (e) {
        console.warn('[puntos] no se pudieron leer los puntos de la nómina:', e.message);
        return null;
    }
};

// ── PIN de diario.propi — verificación SERVIDOR (Edge Function pin-auth) ──
// El PIN nunca se lee ni se compara en el navegador: la tabla diario_pins está
// cerrada al rol anon. Solo la Edge Function (service_role) la toca.
const PIN_AUTH_URL = SUPABASE_URL_SOC + '/functions/v1/pin-auth';

async function _pinAuth(body) {
    try {
        const res = await fetch(PIN_AUTH_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + SUPABASE_KEY_SOC,
                'apikey': SUPABASE_KEY_SOC
            },
            body: JSON.stringify(body || {})
        });
        return await res.json();
    } catch(e) { return { ok: false, reason: String(e && e.message || e) }; }
}

// ¿El socio ya tiene PIN? Devuelve { hasPin } (nunca el PIN en sí).
window.diarioGetPin = async function(socioId) {
    const r = await _pinAuth({ action: 'diarioStatus', socioId });
    return (r && r.ok) ? { hasPin: !!r.hasPin } : null;
};

// Verifica el PIN contra el servidor. Devuelve { ok, nombre, area } si es correcto.
window.diarioVerifyPin = async function(socioId, pin) {
    const r = await _pinAuth({ action: 'diarioVerify', socioId, pin: String(pin) });
    return r || { ok: false };
};

// Crea el PIN por primera vez (o lo cambia si se envía el PIN actual correcto).
window.diarioSetPin = async function(socioId, nombre, area, pin, currentPin) {
    const r = await _pinAuth({ action: 'diarioSet', socioId, pin: String(pin), nombre: nombre || '', area: area || '', currentPin: currentPin || '' });
    return !!(r && r.ok);
};

// Canal compartido para notificar cambios a todas las apps en tiempo real
const _recBroadcast = dbRec.channel('rec-data-sync');

function recOk(data)  { return { status: 'success', data }; }
function recErr(msg)  { return { status: 'error', message: String(msg) }; }

// Emite evento broadcast para que todas las apps recarguen
function _notificarCambio(tabla = 'recaudaciones') {
    _recBroadcast.send({ type: 'broadcast', event: 'changed', payload: { tabla } }).catch(() => {});
}

async function apiGetRecaudaciones() {
    try {
        const [recRes, divRes] = await Promise.all([
            dbRec.from('recaudaciones').select('*').order('fecha', { ascending: false }),
            dbRec.from('divisores').select('*')
        ]);
        if (recRes.error) throw recRes.error;
        if (divRes.error) throw divRes.error;
        const divisoresPorFecha = {};
        (divRes.data || []).forEach(d => { divisoresPorFecha[d.fecha] = d.valor; });
        const records = (recRes.data || []).map(r => ({
            originalIndex: r.id,
            fecha:  r.fecha,
            tipo:   r.tipo,
            monto:  Number(r.monto),
            divisor: divisoresPorFecha[r.fecha] ? Number(divisoresPorFecha[r.fecha]) : null,
            registrado_por_nombre: r.registrado_por_nombre || null,
            estimado: r.estimado === true      // monto no exacto: se ajusta cuando la comisión actualice el punto
        }));
        return recOk(records);
    } catch(e) { return recErr(e.message); }
}

async function apiGetTotalArqueo() {
    try {
        const [recRes, divRes] = await Promise.all([
            dbRec.from('recaudaciones').select('fecha, tipo, monto'),
            dbRec.from('divisores').select('fecha, valor').order('fecha', { ascending: false })
        ]);
        if (recRes.error) throw recRes.error;
        if (divRes.error) throw divRes.error;
        const datos = recRes.data || [];
        let totalAcumulado = 0;
        const desgloseMap = {};
        datos.forEach(r => {
            const monto = Number(r.monto) || 0;
            totalAcumulado += monto;
            const tipo = r.tipo || 'Sin Tipo';
            if (tipo !== 'Sin Tipo') desgloseMap[tipo] = (desgloseMap[tipo] || 0) + monto;
        });
        const divisores = divRes.data || [];
        let lastDivisorValue = 1.0, lastDivisorDateString = 'N/A', lastDate = new Date(0);
        divisores.forEach(d => {
            const fechaD = new Date(d.fecha);
            if (fechaD > lastDate) { lastDate = fechaD; lastDivisorValue = Number(d.valor) || 1.0; lastDivisorDateString = d.fecha.split('-').reverse().join('-'); }
        });
        let totalLastDivisorDay = 0;
        if (lastDivisorDateString !== 'N/A') {
            const targetFecha = lastDivisorDateString.split('-').reverse().join('-');
            datos.filter(r => r.fecha === targetFecha).forEach(r => { totalLastDivisorDay += Number(r.monto) || 0; });
        }
        const desgloseEsperadoArray = Object.keys(desgloseMap).map(tipo => ({ tipo, monto: Math.round(desgloseMap[tipo]) * 100 }));
        return { totalAcumulado: Math.round(totalAcumulado) * 100, lastDivisor: lastDivisorValue, totalLastDivisorDay: Math.round(totalLastDivisorDay) * 100, lastDivisorDate: lastDivisorDateString, desgloseEsperado: desgloseEsperadoArray };
    } catch(e) { console.error('apiGetTotalArqueo:', e); return { totalAcumulado: 0, lastDivisor: 1.0, totalLastDivisorDay: 0, lastDivisorDate: 'ERROR', desgloseEsperado: [] }; }
}

async function apiGetSaldo() {
    try {
        const { data, error } = await dbRec.from('saldo_fondo').select('*').eq('id', 'main').maybeSingle();
        if (error) throw error;
        return recOk({ fecha: data ? data.fecha : null, monto: data ? data.monto : null });
    } catch(e) { return recErr(e.message); }
}

async function apiGetNotas() {
    try {
        const { data, error } = await dbRec.from('notas_recaudacion').select('*').order('created_at', { ascending: false });
        if (error) throw error;
        const mapped = (data || []).map(n => ({ originalIndex: n.id, fecha: n.created_at, autor: n.autor, mensaje: n.mensaje, pinned: n.pinned || false, reactions: n.reactions || {}, foto_url: n.foto_url || '', destacados: n.destacados || '', destacadosNombres: '' }));
        // Resolver IDs de socios destacados → nombres (para mostrar el badge)
        if (mapped.some(m => m.destacados)) {
            try {
                const { data: socs } = await dbSoc.from('socios').select('id, nombre, apellido');
                const nombreDe = {};
                (socs || []).forEach(s => { nombreDe[s.id] = (s.nombre || '') + (s.apellido ? ' ' + s.apellido.charAt(0) + '.' : ''); });
                mapped.forEach(m => {
                    if (!m.destacados) return;
                    const ids = String(m.destacados).split(',').map(x => x.trim()).filter(Boolean);
                    m.destacadosNombres = ids.map(id => nombreDe[id] || id).join(', ');
                });
            } catch (eN) { /* si falla, se muestra sin nombres */ }
        }
        mapped.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
        return recOk(mapped);
    } catch(e) { return recErr(e.message); }
}

async function apiGetDivisores() {
    try {
        const { data, error } = await dbRec.from('divisores').select('fecha, valor').order('fecha', { ascending: false });
        if (error) throw error;
        const map = {};
        (data || []).forEach(d => { map[d.fecha] = d.valor; });
        return recOk(map);
    } catch(e) { return recErr(e.message); }
}

function _fmtM(v) { return '$' + (Number(v) || 0).toLocaleString('es-CL'); }

// `desglose` es opcional: { billetes: {den: cant}, fichas: {den: cant} }.
// Va en columnas propias, separadas de `billetes` —que es el conteo del
// encargado en la bóveda y el único que se suma al arqueo—. Y las fichas van
// aparte de los billetes porque son otra unidad: en Sala de Juegos la noche
// cuenta fichas, pero a la bóveda llega efectivo.
// ── Una noche se carga POR ÁREA o con un TOTAL GENERAL, nunca las dos ──────────
// «TotalGeneral» es para cuando no se conoce el monto de cada área, solo el total
// de la noche. Mezclarlas en una misma fecha contaría la misma plata dos veces.
// Devuelve el motivo del bloqueo, o null. Si no se puede leer la base, no bloquea.
// Las mismas reglas están en socios-comicion y propi.solicitada.
async function _recConflictoGeneral(fecha, tipo, excluirId) {
    try {
        const { data, error } = await dbRec.from('recaudaciones').select('id, tipo').eq('fecha', fecha);
        if (error || !data) return null;
        const tipos = data.filter(r => String(r.id) !== String(excluirId || '')).map(r => r.tipo);
        const esGen = tipo === 'TotalGeneral';
        if (esGen && tipos.includes('TotalGeneral'))
            return 'Esa noche ya tiene un Total General. Si el monto está mal, edítalo en vez de agregar otro.';
        if (esGen && tipos.length)
            return 'Esa noche ya tiene montos por área. No se puede agregar un Total General: la recaudación se contaría dos veces.';
        if (!esGen && tipos.includes('TotalGeneral'))
            return 'Esa noche está cargada con un Total General. No se pueden agregar montos por área: la recaudación se contaría dos veces. Si quieres cargarla por área, primero borra el Total General.';
        return null;
    } catch (e) { return null; }
}

// ── Monto ESTIMADO (no exacto) ─────────────────────────────────────────
// Una recaudación puede cargarse como «estimada»: se sabe aproximadamente,
// y la comisión la corrige cuando entrega el punto actualizado. Vive en la
// columna `recaudaciones.estimado` (boolean). Si la columna todavía no
// existe en la base, el registro se guarda igual sin la marca y se avisa
// (SIN_COLUMNA_ESTIMADO), para no perder nunca el dato.
const _faltaColEstimado = (e) => !!(e && /estimado/i.test(String(e.message || '')));

async function apiAddRecaudacion(fecha, tipo, monto, desglose, estimado) {
    try {
        const _conf = await _recConflictoGeneral(fecha, tipo || 'Sin Tipo');
        if (_conf) return recErr(_conf);
        // Quién agrega el dato (login nuevo: nombre + área)
        const _nombre  = sessionStorage.getItem('user') || '';
        const _area    = sessionStorage.getItem('user_area') || '';
        const _socioId = sessionStorage.getItem('user_socioId') || '';
        const _porNombre = _nombre ? (_area ? _nombre + ' (' + _area + ')' : _nombre) : null;

        const _bil = desglose && desglose.billetes && Object.keys(desglose.billetes).length ? desglose.billetes : null;
        const _fic = desglose && desglose.fichas   && Object.keys(desglose.fichas).length   ? desglose.fichas   : null;

        const id = crypto.randomUUID();
        const fila = {
            id, fecha, tipo: tipo || 'Sin Tipo', monto: Number(monto),
            registrado_por_id: _socioId || null,
            registrado_por_nombre: _porNombre
        };
        let _avisoEst = null;
        if (estimado) fila.estimado = true;
        if (_bil || _fic) {
            fila.billetes_declarados = _bil;
            fila.fichas_declaradas   = _fic;
            fila.declarado_por       = _porNombre;
            fila.declarado_at        = new Date().toISOString();
        }
        let { error } = await dbRec.from('recaudaciones').insert(fila);
        if (error && fila.estimado && _faltaColEstimado(error)) {
            delete fila.estimado; _avisoEst = 'SIN_COLUMNA_ESTIMADO';
            ({ error } = await dbRec.from('recaudaciones').insert(fila));
        }
        // Si las columnas del desglose no existieran todavía, no se pierde el
        // registro: se reintenta sin ellas y el monto igual queda guardado.
        if (error && error.message && /declarad/.test(error.message)) {
            delete fila.billetes_declarados; delete fila.fichas_declaradas;
            delete fila.declarado_por; delete fila.declarado_at;
            ({ error } = await dbRec.from('recaudaciones').insert(fila));
        }
        // Si las columnas registrado_por_* no existieran, reintentar sin ellas
        if (error && error.message && error.message.includes('registrado_por')) {
            ({ error } = await dbRec.from('recaudaciones').insert({ id, fecha, tipo: tipo || 'Sin Tipo', monto: Number(monto) }));
        }
        if (error) throw error;
        _notificarCambio('recaudaciones');
        // Presencia: avisar a las otras apps que este socio agregó un dato
        if (typeof window.recPresAgrego === 'function') window.recPresAgrego(_nombre, tipo || '');
        _audit('Registrar Recaudación',
            'Fecha: ' + (fecha || '') + ' | Tipo: ' + (tipo || 'Sin Tipo') + ' | Monto: ' + _fmtM(monto)
                + (_porNombre ? ' | Por: ' + _porNombre : ''),
            { tipo: tipo || 'Sin Tipo', fecha: fecha || '', monto: Number(monto) || 0, estimado: !!estimado,
              registrado_por_nombre: _nombre, registrado_por_area: _area, registrado_por_id: _socioId });
        return Object.assign(recOk('Dato agregado.'), _avisoEst ? { aviso: _avisoEst } : {});
    } catch(e) { return recErr(e.message); }
}

async function apiUpdateRecaudacion(id, fecha, tipo, monto, estimado) {
    try {
        // Cambiar tipo o fecha también puede mezclar área y total general.
        const _conf = await _recConflictoGeneral(fecha, tipo || 'Sin Tipo', id);
        if (_conf) return recErr(_conf);
        const cambios = { fecha, tipo, monto: Number(monto) };
        if (typeof estimado === 'boolean') cambios.estimado = estimado;
        let { error } = await dbRec.from('recaudaciones').update(cambios).eq('id', id);
        let _avisoEst = null;
        if (error && 'estimado' in cambios && _faltaColEstimado(error)) {
            delete cambios.estimado; if (estimado) _avisoEst = 'SIN_COLUMNA_ESTIMADO';
            ({ error } = await dbRec.from('recaudaciones').update(cambios).eq('id', id));
        }
        if (error) throw error;
        _notificarCambio('recaudaciones');
        _audit('Actualizar Recaudación',
            'Fecha: ' + (fecha || '') + ' | Tipo: ' + (tipo || '') + ' | Monto: ' + _fmtM(monto) + ' | ID: ' + String(id).slice(0, 8),
            { id, tipo, fecha: fecha || '', monto: Number(monto) || 0, estimado: estimado === true });
        return Object.assign(recOk('Dato actualizado.'), _avisoEst ? { aviso: _avisoEst } : {});
    } catch(e) { return recErr(e.message); }
}

async function apiDeleteRecaudacion(id) {
    try {
        // Capturar detalles antes de borrar para dejarlos en la auditoría
        let prev = null;
        try { const r = await dbRec.from('recaudaciones').select('fecha, tipo, monto').eq('id', id).maybeSingle(); prev = r.data; } catch(e) {}
        const { error } = await dbRec.from('recaudaciones').delete().eq('id', id);
        if (error) throw error;
        _notificarCambio('recaudaciones');
        _audit('Eliminar Recaudación',
            prev ? ('Fecha: ' + (prev.fecha || '') + ' | Tipo: ' + (prev.tipo || '') + ' | Monto: ' + _fmtM(prev.monto)) : ('ID: ' + String(id).slice(0, 8)),
            { id, tipo: prev?.tipo || '', fecha: prev?.fecha || '', monto: Number(prev?.monto) || 0 });
        return recOk('Dato eliminado.');
    } catch(e) { return recErr(e.message); }
}

async function apiUpdateSaldo(fecha, monto) {
    try {
        const { error } = await dbRec.from('saldo_fondo').upsert({ id: 'main', fecha, monto: Number(monto) }, { onConflict: 'id' });
        if (error) throw error;
        _audit('Registrar Saldo Fondo',
            'Fecha: ' + (fecha || '') + ' | Monto: ' + _fmtM(monto),
            { fecha: fecha || '', monto: Number(monto) || 0 });
        return recOk('Saldo actualizado.');
    } catch(e) { return recErr(e.message); }
}

async function apiAddNota(autor, mensaje) {
    try {
        const { error } = await dbRec.from('notas_recaudacion').insert({ id: crypto.randomUUID(), autor: autor || 'Sistema', mensaje });
        if (error) throw error;
        _notificarCambio('notas');
        return recOk('Nota agregada.');
    } catch(e) { return recErr(e.message); }
}

async function apiDeleteNota(id) {
    try {
        const { error } = await dbRec.from('notas_recaudacion').delete().eq('id', id);
        if (error) throw error;
        _notificarCambio('notas');
        return recOk('Nota eliminada.');
    } catch(e) { return recErr(e.message); }
}

async function apiTogglePin(id, pinned) {
    const { error } = await dbRec.from('notas_recaudacion').update({ pinned }).eq('id', id);
    if (error) throw error;
    _notificarCambio('notas');
    return recOk('ok');
}

async function apiToggleReaction(id, emoji, add, user = 'Admin') {
    const { data } = await dbRec.from('notas_recaudacion').select('reactions').eq('id', id).maybeSingle();
    const r = data?.reactions || {};
    const arr = Array.isArray(r[emoji]) ? [...r[emoji]] : [];
    const pos = arr.indexOf(user);
    if (add && pos === -1) arr.push(user);
    else if (!add && pos !== -1) arr.splice(pos, 1);
    if (arr.length === 0) delete r[emoji]; else r[emoji] = arr;
    const { error } = await dbRec.from('notas_recaudacion').update({ reactions: r }).eq('id', id);
    if (error) throw error;
    _notificarCambio('notas');
    return recOk(r);
}

async function apiUpdateDivisor(fecha, divisor) {
    try {
        if (!divisor || Number(divisor) <= 0) {
            const { error } = await dbRec.from('divisores').delete().eq('fecha', fecha);
            if (error) throw error;
        } else {
            // Upsert por fecha: si la fecha ya existe, sobrescribe el valor y conserva el id
            // de la fila (no se pasa id → en INSERT lo genera el default; en UPDATE no cambia).
            const { error } = await dbRec.from('divisores').upsert({ fecha, valor: Number(divisor) }, { onConflict: 'fecha' });
            if (error) throw error;
        }
        _notificarCambio('divisores');
        const _divN = Number(divisor) || 0;
        _audit('Actualizar Divisor',
            'Fecha: ' + (fecha || '') + (_divN > 0 ? ' | Divisor: ' + _divN : ' | Divisor eliminado'),
            { fecha: fecha || '', divisor: _divN });
        return recOk('Divisor actualizado.');
    } catch(e) { return recErr(e.message); }
}

async function apiImportAll(importData) {
    try {
        const recs = importData.recaudaciones || importData.datos || [];
        const notas = importData.notas || importData.notes || [];
        const divisores = importData.divisores || {};
        const valorPunto = importData.valorPunto || importData.saldoInicialGuardado || {};
        await Promise.all([
            dbRec.from('recaudaciones').delete().neq('id', '__never__'),
            dbRec.from('divisores').delete().neq('id', '__never__'),
            dbRec.from('notas_recaudacion').delete().neq('id', '__never__')
        ]);
        const ops = [];
        if (recs.length > 0) ops.push(dbRec.from('recaudaciones').insert(recs.map(d => ({ id: crypto.randomUUID(), fecha: d.fecha, tipo: d.tipo, monto: Number(d.monto) }))));
        if (notas.length > 0) ops.push(dbRec.from('notas_recaudacion').insert(notas.map(n => ({ id: crypto.randomUUID(), created_at: n.fecha, autor: n.autor, mensaje: n.mensaje }))));
        const divEntries = Object.entries(divisores);
        if (divEntries.length > 0) ops.push(dbRec.from('divisores').insert(divEntries.map(([f, v]) => ({ id: crypto.randomUUID(), fecha: f, valor: Number(v) }))));
        if (valorPunto && valorPunto.fecha && valorPunto.monto) ops.push(dbRec.from('saldo_fondo').upsert({ id: 'main', fecha: valorPunto.fecha, monto: Number(valorPunto.monto) }, { onConflict: 'id' }));
        await Promise.all(ops);
        return recOk('Importación exitosa.');
    } catch(e) { return recErr(e.message); }
}

// Snapshot completo del diario a la tabla de respaldos (append-only).
async function apiBackupDiario(origen, creadoPor) {
    try {
        const [recRes, divRes, notasRes, saldoRes] = await Promise.all([
            dbRec.from('recaudaciones').select('*'),
            dbRec.from('divisores').select('*'),
            dbRec.from('notas_recaudacion').select('*'),
            dbRec.from('saldo_fondo').select('*').eq('id', 'main').maybeSingle()
        ]);
        const recs = recRes.data || [];
        const total = recs.reduce((s, r) => s + Number(r.monto || 0), 0);
        const datos = { recaudaciones: recs, divisores: divRes.data || [], notas: notasRes.data || [], saldo: saldoRes.data || null };
        const { error } = await dbRec.from('diario_backups_rec').insert({
            id: crypto.randomUUID(), origen: origen || 'manual',
            creado_por: creadoPor || sessionStorage.getItem('user') || '',
            total_rec: total, n_recaudaciones: recs.length, datos
        });
        if (error) throw error;
        return recOk({ n: recs.length, total });
    } catch(e) { return recErr(e.message); }
}

async function apiUltimoBackup() {
    try {
        const { data } = await dbRec.from('diario_backups_rec')
            .select('created_at').order('created_at', { ascending: false }).limit(1).maybeSingle();
        return recOk({ created_at: data ? data.created_at : null });
    } catch(e) { return recErr(e.message); }
}

async function apiGetBackups() {
    try {
        const { data } = await dbRec.from('diario_backups_rec')
            .select('id, origen, creado_por, total_rec, n_recaudaciones, created_at')
            .order('created_at', { ascending: false }).limit(60);
        return recOk(data || []);
    } catch(e) { return recErr(e.message); }
}

async function apiRestoreBackup(id) {
    try {
        const { data: bk } = await dbRec.from('diario_backups_rec').select('datos').eq('id', id).maybeSingle();
        if (!bk || !bk.datos) return recErr('Copia no encontrada');
        // Respaldo del estado actual antes de restaurar (por si acaso)
        await apiBackupDiario('pre-restore', sessionStorage.getItem('user') || '');
        const d = bk.datos;
        await Promise.all([
            dbRec.from('recaudaciones').delete().neq('id', '__never__'),
            dbRec.from('divisores').delete().neq('id', '__never__'),
            dbRec.from('notas_recaudacion').delete().neq('id', '__never__')
        ]);
        const ops = [];
        if ((d.recaudaciones || []).length) ops.push(dbRec.from('recaudaciones').insert(d.recaudaciones.map(r => Object.assign({ id: r.id || crypto.randomUUID(), fecha: r.fecha, tipo: r.tipo, monto: Number(r.monto), registrado_por_nombre: r.registrado_por_nombre || null, registrado_por_id: r.registrado_por_id || null }, r.estimado === true ? { estimado: true } : {}))));
        if ((d.divisores || []).length) ops.push(dbRec.from('divisores').insert(d.divisores.map(v => ({ id: v.id || crypto.randomUUID(), fecha: v.fecha, valor: Number(v.valor) }))));
        if ((d.notas || []).length) ops.push(dbRec.from('notas_recaudacion').insert(d.notas.map(n => ({ id: n.id || crypto.randomUUID(), created_at: n.created_at, autor: n.autor, mensaje: n.mensaje, foto_url: n.foto_url || null, pinned: n.pinned || false }))));
        if (d.saldo && d.saldo.fecha) ops.push(dbRec.from('saldo_fondo').upsert({ id: 'main', fecha: d.saldo.fecha, monto: Number(d.saldo.monto) }, { onConflict: 'id' }));
        await Promise.all(ops);
        _notificarCambio('recaudaciones');
        _audit('Restaurar Copia', 'Restauró copia con ' + (d.recaudaciones || []).length + ' recaudaciones', {});
        return recOk('Copia restaurada.');
    } catch(e) { return recErr(e.message); }
}

async function apiClearAll() {
    try {
        // Respaldo automático ANTES de borrar (nunca se borra en seco)
        await apiBackupDiario('vaciar', sessionStorage.getItem('user') || '');
        await Promise.all([
            dbRec.from('recaudaciones').delete().neq('id', '__never__'),
            dbRec.from('divisores').delete().neq('id', '__never__'),
            dbRec.from('notas_recaudacion').delete().neq('id', '__never__'),
            dbRec.from('saldo_fondo').upsert({ id: 'main', fecha: null, monto: null }, { onConflict: 'id' })
        ]);
        _audit('Vaciar Todo', 'Se vaciaron todos los datos (se guardó copia de seguridad)', {});
        return recOk('Datos reiniciados.');
    } catch(e) { return recErr(e.message); }
}

async function apiClosePeriod() {
    try {
        const MESES = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
        const now = new Date();
        const day = now.getDate();
        let ini, fin;
        if (day < 15) {
            ini = new Date(now.getFullYear(), now.getMonth() - 1, 15);
            fin = new Date(now.getFullYear(), now.getMonth(), 14);
        } else {
            ini = new Date(now.getFullYear(), now.getMonth(), 15);
            fin = new Date(now.getFullYear(), now.getMonth() + 1, 14);
        }
        const nombrePeriodo = `${ini.getDate()} ${MESES[ini.getMonth()]} - ${fin.getDate()} ${MESES[fin.getMonth()]} ${fin.getFullYear()}`;
        const [recRes, divRes, saldoRes, notasRes] = await Promise.all([
            dbRec.from('recaudaciones').select('*').order('fecha'),
            dbRec.from('divisores').select('*'),
            dbRec.from('saldo_fondo').select('*').eq('id', 'main').maybeSingle(),
            dbRec.from('notas_recaudacion').select('*').order('created_at')
        ]);
        const totalGeneral = (recRes.data || []).reduce((s, r) => s + Number(r.monto), 0);
        const snapshot = { recaudaciones: recRes.data || [], divisores: divRes.data || [], saldo: saldoRes.data || null, notas: notasRes.data || [] };
        const { error: archErr } = await dbRec.from('periodos_archivados_rec')
            .upsert({ id: crypto.randomUUID(), nombre: nombrePeriodo, fecha_inicio: ini.toISOString().split('T')[0], fecha_fin: fin.toISOString().split('T')[0], total_rec: totalGeneral, datos: snapshot }, { onConflict: 'nombre' });
        if (archErr) throw archErr;
        await Promise.all([
            dbRec.from('recaudaciones').delete().neq('id', '__never__'),
            dbRec.from('divisores').delete().neq('id', '__never__'),
            dbRec.from('notas_recaudacion').delete().neq('id', '__never__'),
            dbRec.from('saldo_fondo').upsert({ id: 'main', fecha: null, monto: null }, { onConflict: 'id' })
        ]);
        return recOk({ periodo: nombrePeriodo, totalGeneral });
    } catch(e) { return recErr(e.message); }
}

async function callApiRec(action, payload) {
    switch (action) {
        case 'get':           return apiGetRecaudaciones();
        case 'getTotal':      return apiGetTotalArqueo();
        case 'getSaldo':      return apiGetSaldo();
        case 'getNotes':      return apiGetNotas();
        case 'getDivisores':  return apiGetDivisores();
        case 'add':           return apiAddRecaudacion(payload.fecha, payload.tipo, payload.monto, payload.desglose, payload.estimado === true);
        case 'update':        return apiUpdateRecaudacion(payload.index || payload.id, payload.fecha, payload.tipo, payload.monto, payload.estimado);
        case 'delete':        return apiDeleteRecaudacion(payload.index || payload.id);
        case 'updateSaldo':   return apiUpdateSaldo(payload.fecha, payload.monto);
        case 'addNote':       return apiAddNota(payload.autor, payload.mensaje);
        case 'deleteNote':    return apiDeleteNota(payload.index || payload.id);
        case 'backupDiario':  return apiBackupDiario(payload.origen, payload.creadoPor);
        case 'ultimoBackup':  return apiUltimoBackup();
        case 'getBackups':    return apiGetBackups();
        case 'restoreBackup': return apiRestoreBackup(payload.id);
        case 'togglePin':     return apiTogglePin(payload.id, payload.pinned);
        case 'toggleReaction': return apiToggleReaction(payload.id, payload.emoji, payload.add, payload.user || 'Admin');
        case 'updateDivisor': return apiUpdateDivisor(payload.fecha, payload.divisor);
        case 'importAll':     return apiImportAll(payload.data || payload);
        case 'clearAll':      return apiClearAll();
        case 'closePeriod':   return apiClosePeriod();
        default:
            console.warn('callApiRec: acción desconocida:', action);
            return recErr('Acción no implementada: ' + action);
    }
}

// ── Realtime broadcast: recargar UI cuando otra app cambia datos ───────────────
window.addEventListener('load', () => {
    let _rt = null;
    const _reload = () => { clearTimeout(_rt); _rt = setTimeout(() => { if (typeof window._diarioReload === 'function') window._diarioReload(); }, 500); };

    _recBroadcast
        .on('broadcast', { event: 'changed' }, _reload)
        .subscribe();
});

// ══════════════════════════════════════════════════════════════════════
// PUNTOS ACTUALES DE LOS SOCIOS (referencia para el divisor)
//
// Son los mismos dos números del panel de socios-comicion: «Pts Planta» y
// «Total Puntos». Se suman los puntos de los socios activos cuyos puntos
// ya empezaron a correr (la primera entrega es el primer día 15 después
// de cumplir un mes de contrato, o la fecha de inicio puesta a mano).
// Cambian solos cuando socios-comicion sube o baja puntos.
// Se usan solo como sugerencia junto al divisor: nunca se guardan solos.
// ══════════════════════════════════════════════════════════════════════
function _puntosEmpezaron(s, hoy) {
    let ini = null;
    const fip = String(s.fecha_inicio_puntos || '').substring(0, 10);
    const fin = String(s.fecha_ingreso || '').substring(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(fip) && fip !== fin) {
        const [a, m] = fip.split('-').map(Number);
        ini = new Date(a, m - 1, 15);
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(fin)) {
        const [a, m, d] = fin.split('-').map(Number);
        const ultimo = new Date(a, m + 1, 0).getDate();
        const unMes = new Date(a, m, Math.min(d, ultimo));      // cumple un mes
        ini = unMes.getDate() <= 15 ? new Date(unMes.getFullYear(), unMes.getMonth(), 15)
                                    : new Date(unMes.getFullYear(), unMes.getMonth() + 1, 15);
    }
    return !ini || hoy >= ini;
}
let _puntosSociosCache = null;      // { planta, total, t }
window.puntosSociosActuales = async function () {
    if (_puntosSociosCache && Date.now() - _puntosSociosCache.t < 60000) return _puntosSociosCache;
    try {
        const { data, error } = await dbSoc.from('socios')
            .select('contrato, puntos, activo, puntos_activos, fecha_ingreso, fecha_inicio_puntos');
        if (error || !Array.isArray(data)) return _puntosSociosCache;
        const hoy = new Date();
        const act = data.filter(s => s.activo !== false && s.puntos_activos !== false && _puntosEmpezaron(s, hoy));
        const pts = s => Number(s.puntos) > 0 ? Number(s.puntos) : 0;
        _puntosSociosCache = {
            planta: act.filter(s => s.contrato === 'Planta').reduce((a, s) => a + pts(s), 0),
            total:  act.reduce((a, s) => a + pts(s), 0),
            t: Date.now()
        };
        return _puntosSociosCache;
    } catch (e) { return _puntosSociosCache; }
};

// Part-time que trabajaron una noche: los que tienen esa fecha marcada en
// `dias_pt` (el «Batch PT» de socios-comicion o su propio calendario). Su
// suma va al divisor de esa noche: divisor = planta + PT del día.
let _diasPtCache = null;   // { filas, socios, t }
window.ptDeLaNoche = async function (fecha) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || ''))) return { pts: 0, socios: [] };
    try {
        if (!_diasPtCache || Date.now() - _diasPtCache.t > 60000) {
            const [dp, ss] = await Promise.all([
                dbSoc.from('dias_pt').select('socio_id, dias'),
                dbSoc.from('socios').select('id, nombre, contrato, puntos, activo, puntos_activos, fecha_ingreso, fecha_inicio_puntos').eq('contrato', 'Part-Time')
            ]);
            if (dp.error || ss.error) return { pts: 0, socios: [] };
            _diasPtCache = { filas: dp.data || [], socios: ss.data || [], t: Date.now() };
        }
        const hoy = new Date();
        const conDia = new Set(_diasPtCache.filas.filter(r => (r.dias || []).some(d => String(d).substring(0, 10) === fecha)).map(r => String(r.socio_id)));
        const socios = _diasPtCache.socios.filter(s => conDia.has(String(s.id)) && s.activo !== false && s.puntos_activos !== false && _puntosEmpezaron(s, hoy));
        return { pts: socios.reduce((a, s) => a + (Number(s.puntos) > 0 ? Number(s.puntos) : 0), 0), socios: socios.map(s => ({ nombre: s.nombre, puntos: Number(s.puntos) || 0 })) };
    } catch (e) { return { pts: 0, socios: [] }; }
};
