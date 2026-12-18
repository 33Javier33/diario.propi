document.addEventListener('DOMContentLoaded', () => {

    // ── Service Worker (registro simple, sin banner ni recargas) ──
    // La app se actualiza sola de forma silenciosa al reabrir. No muestra nada.
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('sw.js').catch(err => console.log('Fallo registro SW:', err));
    }

    let datos = [], notes = [], divisores = {}, editIndex = -1, minimizado = true, sortOrder = 'desc', currentPanel = 'agregarPanel', currentUser = '';

    function escHtml(s) {
        return String(s == null ? '' : s)
            .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
            .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    }

    // ══════════════════════════════════════════════════════════════════════
    // LA FECHA SE QUEDA DONDE LA DEJARON
    //
    // Al guardar un dato el formulario se limpia, y la fecha volvía a HOY.
    // Quien está cargando varios días atrasados tenía que moverla de nuevo
    // en cada registro. Ahora se recuerda la última que se eligió y el campo
    // vuelve a ella.
    //
    // Va en sessionStorage a propósito: dura lo que dura la app abierta. Al
    // volver a entrar mañana lo correcto es que diga hoy otra vez, no el día
    // que se estuvo corrigiendo ayer.
    //
    // Y el "hoy" se arma con la fecha LOCAL. `toISOString()` da la fecha en
    // UTC, que en Chile va 3 o 4 horas adelante: a partir de las 20:00 o
    // 21:00 el campo aparecía con el día siguiente. En un casino, que trabaja
    // de noche, eso es casi todos los turnos.
    // ══════════════════════════════════════════════════════════════════════
    const FECHA_SS = 'diarioFechaPegajosa:';

    function hoyISO() {
        const d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
             + '-' + String(d.getDate()).padStart(2, '0');
    }

    function fechaRecordada(id) {
        try { return sessionStorage.getItem(FECHA_SS + id) || ''; } catch (e) { return ''; }
    }

    // Deja el campo en la última fecha elegida en esta sesión, o en hoy.
    function fechaPegajosaPoner(id) {
        const el = document.getElementById(id);
        if (!el) return;
        el.value = fechaRecordada(id) || hoyISO();
    }

    // Engancha el campo una sola vez y lo deja puesto.
    function fechaPegajosaEnganchar(id) {
        const el = document.getElementById(id);
        if (!el) return;
        if (el.dataset.pegajosa !== '1') {
            el.dataset.pegajosa = '1';
            el.addEventListener('change', () => {
                try { sessionStorage.setItem(FECHA_SS + id, el.value || ''); } catch (e) {}
            });
        }
        fechaPegajosaPoner(id);
    }

    // ══════════════════════════════════════════════════════════════════════
    // NOTAS CON FORMATO
    //
    // Las notas se escriben en socios-comicion con un editor que permite
    // negrita, cursiva, subrayado, alineación y listas, y se guardan como
    // HTML. Acá se mostraban con escHtml(), así que en vez del texto con
    // formato salían las etiquetas en crudo:
    //     <div style="text-align:center"><b>Aviso</b> <u>importante</u></div>
    //
    // Ahora se pintan como corresponde, pero SANEADAS: solo sobreviven estas
    // etiquetas y estos estilos, y todo lo demás se convierte en texto. Sin
    // ese filtro, cualquier cosa pegada en el editor desde otra página
    // entraría tal cual y podría ejecutar código en esta app.
    //
    // Las notas viejas son texto plano y siguen mostrándose igual que antes.
    // Es el mismo criterio que ya usa propi.solicitada con estas notas.
    // ══════════════════════════════════════════════════════════════════════
    const _NOTA_TAGS_OK = ['B','STRONG','I','EM','U','BR','P','DIV','SPAN','UL','OL','LI','A'];
    const _NOTA_CSS_OK  = ['text-align','font-weight','font-style','text-decoration'];

    function notaTraeFormato(txt) {
        return /<(b|strong|i|em|u|br|p|div|span|ul|ol|li|a)\b[^>]*>/i.test(String(txt || ''));
    }

    function sanearNota(html) {
        if (!html) return '';
        let doc;
        try { doc = new DOMParser().parseFromString('<div id="r">' + html + '</div>', 'text/html'); }
        catch (e) { return escHtml(html); }
        const raiz = doc.getElementById('r');
        if (!raiz) return escHtml(html);
        (function limpiar(nodo) {
            [...nodo.childNodes].forEach(h => {
                if (h.nodeType === 3) return;                     // texto: se deja
                if (h.nodeType !== 1) { h.remove(); return; }     // comentarios y demás: fuera
                if (!_NOTA_TAGS_OK.includes(h.tagName)) {
                    // Etiqueta no permitida: se conserva su texto, no la etiqueta.
                    limpiar(h);
                    while (h.firstChild) nodo.insertBefore(h.firstChild, h);
                    h.remove();
                    return;
                }
                [...h.attributes].forEach(a => {
                    const n = a.name.toLowerCase();
                    if (n === 'style') return;
                    if (n === 'href' && h.tagName === 'A') return;
                    h.removeAttribute(a.name);
                });
                if (h.hasAttribute('style')) {
                    const keep = _NOTA_CSS_OK
                        .map(p => { const v = h.style.getPropertyValue(p); return v ? p + ':' + v : ''; })
                        .filter(Boolean).join(';');
                    if (keep) h.setAttribute('style', keep); else h.removeAttribute('style');
                }
                if (h.tagName === 'A') {
                    const href = (h.getAttribute('href') || '').trim();
                    // Solo http/https: `javascript:` y `data:` quedan fuera.
                    if (!/^https?:\/\//i.test(href)) {
                        while (h.firstChild) nodo.insertBefore(h.firstChild, h);
                        h.remove();
                        return;
                    }
                    h.setAttribute('target', '_blank');
                    h.setAttribute('rel', 'noopener noreferrer');
                }
                limpiar(h);
            });
        })(raiz);
        return raiz.innerHTML;
    }

    // Una nota lista para pintar: con formato si lo trae, si no como siempre.
    function notaHTML(txt) {
        return notaTraeFormato(txt) ? sanearNota(txt) : escHtml(txt || '');
    }

    // ── Inactividad (15 minutos, también en segundo plano / fuera de pestaña) ──
    // Se usa un timestamp de última actividad (hora real): así el cierre funciona
    // aunque el SO congele los timers al dejar la app en segundo plano — al volver
    // se verifica el tiempo transcurrido real y se cierra si pasaron 15 min.
    const INACTIVIDAD_MS = 15 * 60 * 1000;
    let _inactivTimeout = null;
    let _ultimaActividad = Date.now();

    function cerrarSesion(porInactividad = false) {
        clearTimeout(_inactivTimeout);
        try { if (typeof window.recPresSalir === 'function') window.recPresSalir(); } catch (e) {}
        sessionStorage.clear();
        if (porInactividad) showToast('Sesión cerrada por inactividad (15 min)', 'danger');
        setTimeout(() => location.reload(), porInactividad ? 1500 : 0);
    }

    function resetearInactividad() {
        if (!sessionStorage.getItem('user')) return;
        _ultimaActividad = Date.now();
        clearTimeout(_inactivTimeout);
        _inactivTimeout = setTimeout(() => cerrarSesion(true), INACTIVIDAD_MS);
    }

    function _chequearInactividad() {
        if (!sessionStorage.getItem('user')) return;
        if (Date.now() - _ultimaActividad >= INACTIVIDAD_MS) cerrarSesion(true);
    }

    function iniciarWatchdogInactividad() {
        ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click'].forEach(ev =>
            document.addEventListener(ev, resetearInactividad, { passive: true }));
        // Al volver a primer plano (o a la pestaña) verificar el tiempo real transcurrido
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') _chequearInactividad();
        });
        window.addEventListener('focus', _chequearInactividad);
        resetearInactividad();
    }

    // --- TOAST ---
    function showToast(msg, type = 'success') {
        const container = document.getElementById('toast-container');
        const toast = document.createElement('div');
        toast.className = 'toast';
        toast.innerHTML = `<i class="fas ${type === 'success' ? 'fa-check-circle' : 'fa-circle-xmark'}" style="color:${type === 'success' ? 'var(--secondary)' : 'var(--danger)'}"></i> ${escHtml(msg)}`;
        container.appendChild(toast);
        setTimeout(() => { toast.style.opacity = '0'; setTimeout(() => toast.remove(), 400); }, 3000);
    }

    // --- CONFIRM MODAL ---
    function customConfirm(title, msg) {
        return new Promise((resolve) => {
            const modal = document.getElementById('confirmModal');
            document.getElementById('confirmTitle').textContent = title;
            document.getElementById('confirmMsg').textContent = msg;
            modal.style.display = 'flex';
            document.getElementById('confirmBtnYes').onclick = () => { modal.style.display = 'none'; resolve(true); };
            document.getElementById('confirmBtnNo').onclick  = () => { modal.style.display = 'none'; resolve(false); };
        });
    }

    // Confirmación de acción peligrosa: muestra una advertencia y exige el PIN
    // del socio que tiene la sesión iniciada. Devuelve true solo si el PIN es correcto.
    function pedirPinPeligro(titulo, msgHtml) {
        return new Promise((resolve) => {
            const modal = document.getElementById('pinDangerModal');
            document.getElementById('pinDangerTitle').textContent = titulo;
            document.getElementById('pinDangerMsg').innerHTML = msgHtml;
            const input = document.getElementById('pinDangerInput');
            const err = document.getElementById('pinDangerError');
            input.value = ''; err.textContent = '';
            modal.style.display = 'flex';
            setTimeout(() => input.focus(), 120);
            const socioId = sessionStorage.getItem('user_socioId') || '';
            const cerrar = (val) => {
                modal.style.display = 'none';
                document.getElementById('pinDangerYes').onclick = null;
                document.getElementById('pinDangerNo').onclick = null;
                input.onkeydown = null;
                resolve(val);
            };
            const intentar = async () => {
                const pin = (input.value || '').trim();
                if (!/^\d{4}$/.test(pin)) { err.textContent = 'El PIN debe ser de 4 dígitos'; return; }
                const rec = (typeof window.diarioGetPin === 'function') ? await window.diarioGetPin(socioId) : null;
                if (!rec || !rec.pin) { err.textContent = 'No se encontró tu PIN. Vuelve a iniciar sesión.'; return; }
                if (pin !== rec.pin) { err.textContent = 'PIN incorrecto'; input.value = ''; return; }
                cerrar(true);
            };
            document.getElementById('pinDangerNo').onclick = () => cerrar(false);
            document.getElementById('pinDangerYes').onclick = intentar;
            input.onkeydown = (e) => { if (e.key === 'Enter') intentar(); };
        });
    }

    // --- PANEL SWITCHING ---
    function switchPanel(targetId) {
        currentPanel = targetId;
        document.querySelectorAll('.content-panel').forEach(p => p.classList.remove('active'));
        document.querySelectorAll('.menu-link, .bottom-nav-link').forEach(l => l.classList.remove('active-link'));
        document.getElementById(targetId).classList.add('active');
        document.querySelectorAll(`[data-target="${targetId}"]`).forEach(l => l.classList.add('active-link'));
        if (targetId === 'notasPanel') {
            localStorage.setItem('lastNote', Date.now());
            localStorage.setItem('_rec_last_seen', Date.now());
            checkNotesInd();
        }
        // Presencia: estar DENTRO de diario.propi ya es estar en recaudaciones
        // (toda la app es el diario de recaudación). No se quita la presencia al
        // cambiar de panel — solo se actualiza el tipo cuando está en "Agregar".
        try {
            if (typeof window.recPresEntrar === 'function') {
                const _rt = (targetId === 'agregarPanel') ? document.querySelector('input[name="tipo"]:checked') : null;
                window.recPresEntrar(sessionStorage.getItem('user') || 'Alguien', _rt ? _rt.value : '', sessionStorage.getItem('user_socioId') || '');
            }
        } catch (e) {}
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    document.querySelectorAll('.menu-link, .bottom-nav-link').forEach(link => {
        link.addEventListener('click', (e) => {
            e.preventDefault();
            switchPanel(link.dataset.target);
        });
    });

    // Presencia: al cambiar el tipo en el formulario Agregar, avisar el tipo en curso
    document.querySelectorAll('input[name="tipo"]').forEach(r => {
        r.addEventListener('change', () => {
            if (currentPanel === 'agregarPanel' && typeof window.recPresTipo === 'function') window.recPresTipo(r.value);
        });
    });

    // --- FAB BUTTONS ---
    const btnUp = document.getElementById('btnScrollUp');
    const btnNotesFab = document.getElementById('btnNotesFab');
    window.onscroll = () => { btnUp.style.display = (window.scrollY > 400) ? 'flex' : 'none'; };
    btnUp.onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
    btnNotesFab.onclick = () => switchPanel('notasPanel');

    // --- CONTEXTUAL HELP TIPS ---
    const HELP_TIPS = {
        valorPunto: {
            title: 'Total Valor por Punto',
            content: `Es la suma acumulada de todos los <strong>Resultados de Noche</strong> del historial.<br><br>
                Cada resultado se obtiene dividiendo el <em>Total Noche</em> de un día entre la cantidad de personas o puntos que ingresaste para ese día.`
        },
        categorias: {
            title: 'Categorías de Recaudación',
            content: `Selecciona el tipo de ingreso que estás registrando:<br><br>
                <strong>TarjetaMDA</strong> — Ingresos por pago con tarjeta.<br>
                <strong>EfectivoMDA</strong> — Ingresos en efectivo.<br>
                <strong>SalaDeJuegos</strong> — Recaudación de la sala de juegos.<br>
                <strong>Boveda</strong> — Fondos de bóveda o caja fuerte.<br>
                <strong>Total General</strong> — Cuando no sabes cuánto fue cada área, solo el total de la noche. Una noche va <b>por área o con total general</b>, no las dos: si no, la plata se contaría dos veces.<br><br>
                El <strong>divisor</strong> es opcional al guardar, pero es importante: sin él no se calcula el valor del punto de esa noche. Si no lo sabes, lo agregas después en el Historial.<br><br>
                Si cuentas por denominación, el tipo decide qué se cuenta:
                <strong>Sala de Juegos son fichas</strong> (de $1.000.000 a $500) y
                los otros tres son billetes y monedas.`
        },
        desglose: {
            title: '🧮 Contar por denominación',
            content: `Anota cuántos billetes o fichas hay de cada uno, en vez de escribir el monto.<br><br>
                El <strong>monto se calcula solo</strong> con la suma, así que no puede quedar un número
                que no cuadre con lo que hay en el sobre.<br><br>
                Y lo que cuentes <strong>viaja a socios-comicion</strong>: al verificar, las cantidades
                llegan ya puestas y el encargado solo revisa y confirma.<br><br>
                <strong>Enter</strong> salta a la denominación siguiente, para contar sin soltar el teclado.<br><br>
                Es opcional: si no marcas la casilla, el monto se escribe como siempre.`
        },
        divisor: {
            title: 'Cantidad de Personas / Puntos',
            content: `Ingresa cuántas personas o puntos participan en la distribución de esa noche.<br><br>
                El sistema divide el <strong>Total Noche</strong> entre este número y muestra el resultado en <strong>Resultado Noche</strong>.<br><br>
                El valor que ingresas aquí se guarda automáticamente en la nube.`
        },
        vaciarTodo: {
            title: '⚠️ Acción Irreversible',
            content: `Este botón elimina <strong>absolutamente todos los datos</strong> del sistema: registros, notas y divisores guardados.<br><br>
                Antes de continuar, asegúrate de haber descargado un <strong>Backup</strong> con el botón "Exportar Backup" para conservar una copia de seguridad.`
        },
        cerrarPeriodo: {
            title: 'Guardar Período',
            content: `Archiva todos los datos del período actual en Supabase y limpia los registros activos para comenzar el siguiente período en limpio.<br><br>
                Los períodos van del <strong>día 15 de un mes al 14 del siguiente</strong>. Usa este botón cuando termines el ciclo.`
        }
    };

    window.showHelpTip = (key) => {
        const tip = HELP_TIPS[key];
        document.getElementById('helpTipTitle').textContent = tip.title;
        document.getElementById('helpTipContent').innerHTML = tip.content;
        document.getElementById('helpTipModal').style.display = 'flex';
    };

    // --- LOADER ---
    const showLoad = (s, msg = 'Sincronizando...') => {
        document.getElementById('loaderMsg').textContent = msg;
        document.getElementById('globalLoader').style.display = s ? 'flex' : 'none';
    };

    // --- FORMATTERS ---
    // Los puntos son SIEMPRE separadores de miles (1.000 · 10.000 · 100.000),
    // nunca decimales. Se usa el formato chileno: el español de España no le
    // pone punto a los números de 4 cifras y mostraba «5000» o «$6945».
    const fmtMiles = (n) => Math.round(Number(n) || 0).toLocaleString('es-CL');
    const numDePuntos = (txt) => { const v = String(txt == null ? '' : txt).replace(/\D/g, ''); return v ? parseInt(v, 10) : 0; };
    window.fmtMiles = fmtMiles; window.numDePuntos = numDePuntos;
    const formatearMonto = (input) => {
        let v = input.value.replace(/\D/g, '');
        input.value = v ? parseInt(v, 10).toLocaleString('es-CL') : '';
    };
    window.formatearMonto = formatearMonto;

    const fNum = (n) => `$${fmtMiles(n)}`;
    const fFec = (f) => {
        const d = new Date(f + 'T12:00:00');
        return d.toLocaleDateString('es-ES', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
    };

    // --- API: Supabase via callApiRec() ---
    async function api(params) {
        return callApiRec(params.action, params);
    }

    async function post(data) {
        return callApiRec(data.action, data);
    }

    // ══════════════════════════════════════════════════════════════════════
    // TEMAS: claro (el de siempre) · oscuro · negro
    //
    // Los mismos nombres y colores que propi.solicitada, para que elegir el
    // mismo tema deje las dos apps iguales. El tema queda guardado en ESTE
    // dispositivo, así que cada persona puede tener el suyo.
    //
    // Negro se aplica encima de Oscuro (las dos clases juntas): reutiliza todo
    // su juego de colores y solo empuja los fondos a negro puro.
    // ══════════════════════════════════════════════════════════════════════
    const TEMAS = ['claro', 'oscuro', 'negro'];
    const TEMA_COLOR = { claro: '#f8fafc', oscuro: '#0f172a', negro: '#000000' };
    const TEMA_KEY = 'diario_tema';

    function temaGuardado() {
        try { const t = localStorage.getItem(TEMA_KEY); if (TEMAS.includes(t)) return t; } catch (e) {}
        return 'claro';
    }

    window.aplicarTema = function (nombre) {
        if (!TEMAS.includes(nombre)) nombre = 'claro';
        const oscuro = (nombre === 'oscuro' || nombre === 'negro');
        document.body.classList.toggle('dark-mode', oscuro);
        document.body.classList.toggle('tema-negro', nombre === 'negro');
        // Las clases provisorias del <head> ya cumplieron: desde acá manda el body
        document.documentElement.classList.remove('pre-oscuro', 'pre-negro');
        try { localStorage.setItem(TEMA_KEY, nombre); } catch (e) {}
        // Barra del navegador / del sistema, para que no quede blanca en oscuro
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', TEMA_COLOR[nombre]);
        document.querySelectorAll('.tema-opt').forEach(b => {
            b.classList.toggle('activo', b.getAttribute('data-tema') === nombre);
        });
    };

    function initTemas() {
        aplicarTema(temaGuardado());
        const picker = document.getElementById('temaPicker');
        const btn = document.getElementById('btnTema');
        if (btn && picker) {
            btn.onclick = (e) => { e.stopPropagation(); picker.classList.toggle('abierto'); };
            picker.querySelectorAll('.tema-opt').forEach(b => {
                b.onclick = (e) => {
                    e.stopPropagation();
                    aplicarTema(b.getAttribute('data-tema'));
                    picker.classList.remove('abierto');
                };
            });
            // Tocar en cualquier otra parte lo cierra
            document.addEventListener('click', () => picker.classList.remove('abierto'));
        }
    }
    initTemas();

    // ── Quién tiene la sesión abierta ──────────────────────────────────
    // Se pinta en los dos lugares desde acá: la barra lateral (computador) y
    // la franja de arriba (celular). Antes solo existía la de la barra
    // lateral, que en el celular no se muestra: no había forma de saber quién
    // había quedado dentro si no cerró sesión.
    function pintarSesionActiva(displayName) {
        const nombre = String(displayName || sessionStorage.getItem('user') || '').trim();
        const area   = String(sessionStorage.getItem('user_area') || '').trim();
        const desdeMs = Number(sessionStorage.getItem('user_desde')) || 0;

        const foto = String(sessionStorage.getItem('user_foto') || '').trim();

        // La foto es chica —cabe en la franja sin empujar nada— y al tocarla se
        // abre en grande con el mismo visor que ya usan las fotos de las notas.
        const avatar = (px) => foto
            ? '<img src="' + foto.replace(/"/g, '&quot;') + '"'
              + ' onclick="verFotoGrande(\'' + foto.replace(/'/g, '%27') + '\')"'
              + ' title="Ver la foto en grande"'
              + ' style="width:' + px + 'px;height:' + px + 'px;border-radius:50%;object-fit:cover;'
              + 'flex-shrink:0;cursor:zoom-in;border:1.5px solid currentColor;vertical-align:middle;">'
            : '';

        const badge = document.getElementById('activeUserBadge');
        if (badge) {
            const txt = 'SESIÓN: ' + nombre.toUpperCase() + (area ? ' · ' + area.toUpperCase() : '');
            badge.innerHTML = foto
                ? '<span style="display:flex;align-items:center;gap:8px;justify-content:center;">'
                  + avatar(26) + '<span>' + txt + '</span></span>'
                : txt;
        }

        const elFoto = document.getElementById('ses-foto');
        if (elFoto) elFoto.innerHTML = avatar(22);

        const elN = document.getElementById('ses-nombre');
        const elA = document.getElementById('ses-area');
        const elD = document.getElementById('ses-desde');
        if (elN) elN.textContent = nombre || '—';
        if (elA) elA.textContent = area ? ' · ' + area : '';
        if (elD && desdeMs) {
            const d = new Date(desdeMs);
            const p = n => String(n).padStart(2, '0');
            const horas = Math.floor((Date.now() - desdeMs) / 3600000);
            // Pasadas 3 horas se avisa: lo más probable es que quedó abierta.
            elD.textContent = 'desde ' + p(d.getHours()) + ':' + p(d.getMinutes())
                            + (horas >= 3 ? '  ·  ' + horas + ' h abierta' : '');
        }
    }
    // Se refresca cada minuto para que el "X h abierta" no se quede pegado.
    setInterval(() => { if (sessionStorage.getItem('user')) pintarSesionActiva(); }, 60000);

    // ── Puntos de la nómina (Total Puntos / Pts Planta de socios-comicion) ──
    // Son el divisor con que se calcula el valor por punto, así que se muestran
    // pegados a él y también en el Historial, donde se revisan los días.
    // Se leen una vez por carga: la nómina cambia de mes en mes, no de minuto
    // en minuto, y si falla la lectura simplemente no se muestra nada.
    let _puntosNomina = null;
    async function cargarPuntosNomina() {
        if (typeof diarioGetPuntosNomina !== 'function') return;
        const p = await diarioGetPuntosNomina();
        if (!p) return;
        _puntosNomina = p;
        pintarPuntosNomina();
    }

    function pintarPuntosNomina() {
        if (!_puntosNomina) return;
        const { total, planta } = _puntosNomina;
        const html = `<span>Pts Planta <b>${planta}</b></span><span>Total Puntos <b>${total}</b></span>`;
        ['vp-menu-puntos', 'vp-sticky-puntos', 'vp-card-puntos', 'vp-hist-puntos'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.innerHTML = html;
        });
    }

    async function cargar(loader = true) {
        if (loader) showLoad(true);
        try {
            const [d, n, div] = await Promise.all([
                api({ action: 'get' }),
                api({ action: 'getNotes' }),
                api({ action: 'getDivisores' })
            ]);
            datos = d.data || [];
            notes = n.data || [];
            divisores = div.data || {};
            render();
            // El campo del divisor del formulario trae el de esa noche si ya existe.
            if (typeof window._pintarDivisorNuevo === 'function') window._pintarDivisorNuevo();
            if (typeof window._pintarPuntosDivisor === 'function') window._pintarPuntosDivisor();
            if (typeof window._calcRefrescar === 'function') window._calcRefrescar();
            checkNotesInd();
        } finally {
            if (loader) showLoad(false);
        }
        // Va aparte del Promise.all: si la base de socios no responde, el diario
        // tiene que cargar igual. Solo se pierde el dato de los puntos.
        cargarPuntosNomina();
    }

    // --- AUTO-SYNC NOTES (every 30s) ---
    setInterval(async () => {
        if (document.visibilityState === 'visible' && currentUser) {
            const nRes = await api({ action: 'getNotes' });
            if (nRes.status === 'success') {
                const oldLen = notes.length;
                notes = nRes.data;
                if (notes.length > oldLen && currentPanel !== 'notasPanel') {
                    showToast('Mensaje nuevo de ' + (notes[0].autor || 'Sistema'));
                }
                checkNotesInd();
                if (currentPanel === 'notasPanel') renderNotes();
            }
        }
    }, 30000);

    // --- NOTE INDICATORS ---
    function checkNotesInd() {
        const last = parseInt(localStorage.getItem('lastNote')) || 0;
        const hasNew = notes.some(n => new Date(n.fecha).getTime() > last);
        document.getElementById('ind-notas').style.display = hasNew ? 'block' : 'none';
        document.getElementById('ind-notas-bottom').style.display = hasNew ? 'block' : 'none';
        document.getElementById('btnNotesFab').style.display = (hasNew && currentPanel !== 'notasPanel') ? 'flex' : 'none';
    }

    // --- RENDER HISTORIAL ---
    // ── DÍAS SIN RECAUDACIÓN ────────────────────────────────────────────
    // Mismo criterio que socios-comicion y propi.solicitada: se revisan los
    // días entre el más antiguo con datos y AYER (hoy todavía se está
    // trabajando), como mucho los últimos 45. Acá importa más que en las otras
    // dos, porque esta es la app donde se ingresa la recaudación.
    function _diasSinIngreso(fechasConDatos) {
        const set = new Set(fechasConDatos);
        const keys = [...set].sort();
        if (!keys.length) return [];   // sin datos cargados no se avisa nada
        const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
        const ayer = new Date(hoy); ayer.setDate(ayer.getDate() - 1);
        // Ventana de 45 días hacia atrás, NO solo el período actual: un día sin
        // recaudación de un período cerrado igual hay que saberlo. Nunca antes
        // del primer día cargado, que puede no haber venido en la consulta.
        let cur = new Date(keys[0] + 'T00:00:00');
        const tope = new Date(ayer); tope.setDate(tope.getDate() - 45);
        if (cur < tope) cur = tope;
        if (cur > ayer) return [];
        const faltan = [];
        for (let d = new Date(cur); d <= ayer; d.setDate(d.getDate() + 1)) {
            const k = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
            if (!set.has(k)) faltan.push(k);
        }
        return faltan;
    }

    function _pintarDiasFaltantes(fechasConDatos) {
        const faltan = _diasSinIngreso(fechasConDatos);
        const html = faltan.length ? (function () {
            const chips = faltan.map(k => {
                const d = new Date(k + 'T12:00:00');
                let txt = k;
                try {
                    txt = d.toLocaleDateString('es-CL', { weekday: 'short', day: '2-digit', month: '2-digit' }).replace(/\./g, '');
                    txt = txt.charAt(0).toUpperCase() + txt.slice(1);
                } catch (e) {}
                return '<span style="display:inline-block;background:#fde68a;color:#7c2d12;font-size:0.72rem;font-weight:800;'
                    + 'padding:3px 10px;border-radius:20px;margin:4px 4px 0 0;white-space:nowrap;">' + txt + '</span>';
            }).join('');
            const n = faltan.length;
            let _dia1 = faltan[0];
            try {
                const d1 = new Date(faltan[0] + 'T12:00:00');
                _dia1 = d1.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' });
                _dia1 = _dia1.charAt(0).toUpperCase() + _dia1.slice(1);
            } catch (e) {}
            const titulo = n === 1
                ? 'Falta agregar la recaudación del ' + _dia1
                : 'Faltan agregar ' + n + ' días de recaudación';
            return '<div style="background:#fef3c7;border:1.5px solid #f59e0b;border-radius:12px;padding:12px 14px;'
                + 'box-shadow:0 1px 6px rgba(120,80,0,0.14);">'
                + '<div style="display:flex;align-items:center;gap:8px;">'
                +   '<span style="font-size:1.05rem;">📅</span>'
                +   '<b style="font-size:0.86rem;color:#7c2d12;">'
                +     titulo + '</b>'
                + '</div>'
                + '<div style="margin-top:4px;">' + chips + '</div>'
                + '<div style="font-size:0.72rem;color:#92400e;margin-top:8px;line-height:1.45;">'
                +   'Si tienes los montos de esos días, ingrésalos. Al terminar el turno consulta los que falten.'
                + '</div>'
                + '</div>';
        })() : '';
        ['diaFaltanteAviso', 'diaFaltanteAvisoHist'].forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.innerHTML = html;
            el.style.display = html ? 'block' : 'none';
        });
    }

    // ── Vista mosaico del historial ─────────────────────────────────────
    // Los días uno al lado del otro, para comparar montos sin bajar tanto.
    // Encendida por defecto en pantalla ancha; apagarla queda a un clic y se
    // recuerda. El contenedor se repuebla en cada render, así que la vista se
    // vuelve a aplicar al final de render().
    const HIST_VISTA_KEY = 'diario_hist_mosaico';

    function hist_vistaMosaico() {
        try { return localStorage.getItem(HIST_VISTA_KEY) !== '0'; } catch (e) { return true; }
    }

    function hist_aplicarVista() {
        const cont = document.getElementById('tablaContainer');
        const btn = document.getElementById('histVistaBtn');
        const on = hist_vistaMosaico();
        if (cont) cont.classList.toggle('mosaico', on);
        if (btn) {
            // innerHTML y no textContent: el botón lleva icono, y asignar
            // texto plano se lo borraba al primer clic.
            btn.innerHTML = on
                ? '<i class="fas fa-table-columns"></i> Dos columnas'
                : '<i class="fas fa-bars"></i> Una columna';
            btn.title = on ? 'Volver a una sola columna' : 'Ver los días en dos columnas';
        }
    }

    function hist_toggleVista() {
        try { localStorage.setItem(HIST_VISTA_KEY, hist_vistaMosaico() ? '0' : '1'); } catch (e) {}
        hist_aplicarVista();
    }
    window.hist_toggleVista = hist_toggleVista;

    // NO REDIBUJAR MIENTRAS SE ESCRIBE.
    //
    // El Historial se reconstruye entero cuando otra app cambia datos. Si en ese
    // momento se estaba escribiendo un divisor, el campo se borraba y perdía el
    // foco (el mismo problema que tenía socios-comicion). Mientras haya un campo
    // del Historial en uso, el redibujo espera a que se suelte.
    let _renderPendiente = false;
    function _editandoEnHistorial() {
        const c = document.getElementById('tablaContainer');
        const a = document.activeElement;
        return !!(c && a && c.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName));
    }
    function _renderAlSoltar() {
        if (_renderPendiente) return;
        const c = document.getElementById('tablaContainer');
        if (!c) return;
        _renderPendiente = true;
        const alSalir = () => setTimeout(() => {
            if (_editandoEnHistorial()) return;
            c.removeEventListener('focusout', alSalir);
            _renderPendiente = false;
            render();
        }, 300);
        c.addEventListener('focusout', alSalir);
    }

    function render() {
        if (_editandoEnHistorial()) { _renderAlSoltar(); return; }
        const totalRec = datos.reduce((s, d) => s + d.monto, 0);
        document.getElementById('tot-rec').textContent = fNum(totalRec);

        const grouped = datos.reduce((acc, d) => {
            (acc[d.fecha] = acc[d.fecha] || []).push(d);
            return acc;
        }, {});
        const sorted = Object.keys(grouped).sort((a, b) =>
            sortOrder === 'desc' ? new Date(b) - new Date(a) : new Date(a) - new Date(b)
        );

        // El aviso se calcula con TODAS las fechas con datos, no con las filtradas.
        _pintarDiasFaltantes(Object.keys(grouped).map(f => String(f).substring(0, 10)));

        // Noches con algún monto ESTIMADO: se listan arriba para que se ajusten
        // cuando la comisión entregue el punto actualizado.
        const _avEst = document.getElementById('avisoEstimados');
        if (_avEst) {
            const noches = [...new Set(datos.filter(d => d.estimado).map(d => String(d.fecha).substring(0, 10)))].sort();
            _avEst.innerHTML = noches.length
                ? `<div class="aviso-estimados">≈ <b>${noches.length === 1 ? 'Hay 1 noche' : 'Hay ' + noches.length + ' noches'} con monto estimado</b> (no exacto): ${noches.map(f => fFec(f)).join(' · ')}.<br>`
                  + `<small>Cuando la comisión entregue el punto actualizado, edita el monto (✏️) y desmarca «estimado». Mientras tanto el valor del punto de esas noches es aproximado.</small></div>`
                : '';
        }

        let totDiv = 0;
        const container = document.getElementById('tablaContainer');
        container.innerHTML = '';

        sorted.forEach((fecha, i) => {
            const diaTot = grouped[fecha].reduce((s, d) => s + d.monto, 0);
            const divVal = divisores[fecha] || 0;
            const resDiv = divVal > 0 ? diaTot / divVal : 0;
            totDiv += resDiv;

            const filtroVal = document.getElementById('filtro').value;
            if (filtroVal && !fecha.includes(filtroVal)) return;
            if (minimizado && i > 0 && !filtroVal) return;

            const rows = grouped[fecha].map(d => `
                <tr>
                    <td style="font-weight:700; color:var(--primary)">${escHtml(d.tipo)}${d.estimado ? '<span class="badge-estimado" title="Monto no exacto: se ajusta cuando la comisión actualice el punto">≈ estimado</span>' : ''}${d.registrado_por_nombre ? `<br><small style="font-size:0.68em;color:#7f8c8d;font-weight:500">👤 ${escHtml(d.registrado_por_nombre)}</small>` : ''}</td>
                    <td><strong>${d.estimado ? '≈ ' : ''}${fNum(d.monto)}</strong></td>
                    <td style="text-align:right">
                        <button onclick="abrirEd('${d.originalIndex}')" class="btn btn-outline btn-sm"><i class="fas fa-pencil"></i></button>
                        <button onclick="borrar('${d.originalIndex}')" class="btn btn-danger btn-sm"><i class="fas fa-trash"></i></button>
                    </td>
                </tr>`).join('');

            container.innerHTML += `
                <div class="day-group">
                    <div class="day-header">
                        <strong>${fFec(fecha)}</strong>
                        <button onclick="copyRep('${fecha}')" class="btn btn-outline btn-sm"><i class="fas fa-copy"></i> Copiar</button>
                    </div>
                    <div class="table-res"><table><tbody>${rows}</tbody></table></div>
                    <div class="day-footer">
                        <div class="footer-row">
                            <div>
                                <span style="font-size:0.75rem; color:var(--text-muted); font-weight:800;">TOTAL NOCHE</span>
                                <br><strong>${grouped[fecha].some(d => d.estimado) ? '≈ ' : ''}${fNum(diaTot)}</strong>
                            </div>
                            <div class="divisor-box">
                                <span style="font-size:0.8rem; font-weight:700; display:flex; align-items:center; gap:5px;">
                                    Cant. Pers. Ptos.
                                    <button class="help-tip-btn" onclick="showHelpTip('divisor')">?</button>
                                </span>
                                <input type="tel" inputmode="numeric" class="divisor-input" value="${divVal ? fmtMiles(divVal) : ''}" oninput="formatearMonto(this)" onchange="updDiv('${fecha}', this.value)">
                            </div>
                            <div style="text-align:right">
                                <span style="font-size:0.75rem; color:var(--secondary); font-weight:800;">RESULTADO NOCHE</span>
                                <br><strong style="color:var(--secondary); font-size:1.2rem">${fNum(resDiv)}</strong>
                            </div>
                        </div>
                    </div>
                </div>`;
        });

        // El valor por punto se muestra en tres lugares: la tarjeta de arriba,
        // el menú lateral (escritorio) y la franja fija (celular).
        const _vp = fNum(totDiv);
        ['tot-div', 'vp-menu-valor', 'vp-sticky-valor'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.textContent = _vp;
        });
        hist_aplicarVista();   // el contenedor se repuebla en cada render
        renderNotes();
    }

    // --- LIGHTBOX: ver foto de una nota en grande ---
    window.verFotoGrande = function(url){
        if(!url) return;
        let o = document.getElementById('fotoGrandeOverlay');
        if(!o){
            o = document.createElement('div');
            o.id = 'fotoGrandeOverlay';
            o.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.9);display:none;align-items:center;justify-content:center;padding:24px;flex-direction:column;gap:16px;';
            o.onclick = () => { o.style.display = 'none'; };
            o.innerHTML = '<img id="fotoGrandeImg" style="max-width:100%;max-height:85vh;border-radius:16px;object-fit:contain;box-shadow:0 20px 60px rgba(0,0,0,0.5)"><button style="background:rgba(255,255,255,0.15);color:#fff;border:none;border-radius:50%;width:44px;height:44px;font-size:1.3rem;cursor:pointer">✕</button>';
            document.body.appendChild(o);
        }
        o.querySelector('#fotoGrandeImg').src = url;
        o.style.display = 'flex';
    };

    // --- RENDER NOTES ---
    function renderNotes() {
        const lastSeen = parseInt(localStorage.getItem('_rec_last_seen')) || 0;
        const myRx = JSON.parse(localStorage.getItem('_rec_my_reactions') || '{}');
        const EMOJIS = ['👍','❤️','😂'];
        const sorted = [...notes].sort((a,b) => (b.pinned?1:0)-(a.pinned?1:0) || new Date(b.fecha)-new Date(a.fecha));
        document.getElementById('notesContainer').innerHTML = sorted.map(n => {
            const isNew = lastSeen > 0 && new Date(n.fecha).getTime() > lastSeen;
            const border = n.pinned ? '#f59e0b' : isNew ? '#3b82f6' : 'var(--primary)';
            // El fondo de la nota fijada y el de la nueva salen de styles.css
            // (clases `es-fijada` / `es-nueva`) y no de un color escrito acá:
            // escritos acá eran claros fijos, y en tema oscuro la tarjeta
            // quedaba blanca con el texto claro encima, ilegible.
            const clase = n.pinned ? ' es-fijada' : isNew ? ' es-nueva' : '';
            const rxBtns = EMOJIS.map(e => {
                const arr = Array.isArray((n.reactions||{})[e]) ? (n.reactions||{})[e] : [];
                const cnt = arr.length;
                const mine = myRx[n.originalIndex]?.[e];
                const names = arr.filter(u => u !== 'Admin').join(', ') || arr.join(', ');
                return `<button onclick="_notaReaccion('${n.originalIndex}','${e}')" title="${names}" class="nota-rx${mine?' mia':''}">${e}${cnt?' '+cnt:''}</button>`;
            }).join('');
            return `
            <div class="card note-card${clase}" style="border-left:4px solid ${border};margin-bottom:10px;padding:12px 14px">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:6px">
                    <div style="display:flex;flex-wrap:wrap;align-items:center;gap:4px">
                        ${n.pinned?'<span style="background:#f59e0b;color:#fff;font-size:0.68em;font-weight:700;padding:1px 7px;border-radius:20px">📌 FIJADA</span>':''}
                        ${isNew?'<span style="background:#3b82f6;color:#fff;font-size:0.68em;font-weight:700;padding:1px 7px;border-radius:20px">NUEVO</span>':''}
                        <span class="nota-meta">Por <b>${escHtml(n.autor||'?')}</b> — ${escHtml(new Date(n.fecha).toLocaleString())}</span>
                    </div>
                    <div style="display:flex;gap:4px;flex-shrink:0">
                        <button onclick="_notaPin('${n.originalIndex}',${!n.pinned})" title="${n.pinned?'Desfijar':'Fijar'}" style="background:none;border:1px solid #e2e8f0;border-radius:6px;padding:2px 7px;cursor:pointer;font-size:0.85em">${n.pinned?'📌':'📍'}</button>
                        <button onclick="borrarNota('${n.originalIndex}')" style="background:none;border:1px solid #fee2e2;color:#ef4444;border-radius:6px;padding:2px 7px;cursor:pointer;font-size:0.85em">🗑️</button>
                    </div>
                </div>
                <!-- pre-wrap solo en las notas de texto plano: respeta sus saltos de
                     línea. En las que traen formato, el HTML ya trae sus propios
                     párrafos y el pre-wrap agregaría líneas en blanco de más. -->
                <div style="font-size:1rem;line-height:1.6;margin-bottom:10px;${notaTraeFormato(n.mensaje) ? '' : 'white-space:pre-wrap'}">${notaHTML(n.mensaje)}</div>
                ${n.destacadosNombres ? `<div style="display:inline-flex;align-items:center;gap:5px;background:#fef3c7;border:1px solid #fde68a;border-radius:20px;padding:3px 11px;font-size:0.74em;color:#92400e;font-weight:700;margin-bottom:10px;">⭐ Destacado para: ${escHtml(n.destacadosNombres)}</div>` : ''}
                ${n.foto_url ? `<img src="${escHtml(n.foto_url)}" onclick="verFotoGrande('${(n.foto_url+'').replace(/'/g,'%27')}')" style="max-width:200px;max-height:220px;border-radius:10px;margin-bottom:10px;object-fit:cover;cursor:zoom-in;display:block;border:1px solid var(--border,#e2e8f0)">` : ''}
                <div style="display:flex;gap:6px;flex-wrap:wrap">${rxBtns}</div>
            </div>`;
        }).join('') || '<p style="text-align:center;color:var(--text-muted)">Sin notas guardadas.</p>';
    }

    // --- COPY REPORT ---
    window.copyRep = (fecha) => {
        const ds = datos.filter(x => x.fecha === fecha);
        const total = ds.reduce((s, d) => s + d.monto, 0);
        const div = divisores[fecha] || 0;
        const res = div > 0 ? total / div : null;

        let txt = `📊 REPORTE: ${fFec(fecha)}\n--------------------------------\n`;
        ds.forEach(x => txt += `• ${x.tipo}: ${fNum(x.monto)}\n`);
        txt += `--------------------------------\n`;
        txt += `💰 TOTAL DÍA: ${fNum(total)}\n`;
        txt += `✅ RESULTADO NOCHE: ${res !== null ? fNum(res) : '— (sin divisor)'}`;

        navigator.clipboard.writeText(txt).then(() => showToast('Reporte copiado'));
    };

    // --- DELETE NOTE ---
    window.borrarNota = async (idx) => {
        if (await customConfirm('¿Eliminar nota?', '¿Borrar este mensaje para siempre?')) {
            showLoad(true, 'Borrando...');
            await post({ action: 'deleteNote', index: idx });
            showToast('Nota eliminada');
            await cargar();
        }
    };

    // --- PIN NOTE ---
    window._notaPin = async (id, pinned) => {
        // Un solo pin a la vez — desfijar el resto primero
        if (pinned) {
            const others = notes.filter(n => n.pinned && n.originalIndex !== id);
            for (const o of others) {
                await post({ action: 'togglePin', id: o.originalIndex, pinned: false });
                o.pinned = false;
            }
        }
        // Respuesta local inmediata
        const nota = notes.find(n => n.originalIndex === id);
        if (nota) nota.pinned = pinned;
        renderNotes();
        await post({ action: 'togglePin', id, pinned });
    };

    // --- REACTION ON NOTE ---
    window._notaReaccion = async (id, emoji) => {
        const myRx = JSON.parse(localStorage.getItem('_rec_my_reactions') || '{}');
        const nota = notes.find(n => n.originalIndex === id);
        if (!nota) return;
        if (!nota.reactions) nota.reactions = {};
        const arr = Array.isArray(nota.reactions[emoji]) ? [...nota.reactions[emoji]] : [];
        const pos = arr.indexOf('Admin');
        const adding = pos === -1;
        if (adding) arr.push('Admin'); else arr.splice(pos, 1);
        if (arr.length === 0) delete nota.reactions[emoji]; else nota.reactions[emoji] = arr;
        // Mantener localStorage para highlight visual
        if (!myRx[id]) myRx[id] = {};
        if (adding) myRx[id][emoji] = true; else delete myRx[id][emoji];
        localStorage.setItem('_rec_my_reactions', JSON.stringify(myRx));
        renderNotes();
        // Persistir en Supabase
        post({ action: 'toggleReaction', id, emoji, user: 'Admin', add: adding }).catch(()=>{});
    };

    // --- UPDATE DIVISOR ---
    window.updDiv = async (fecha, val) => {
        val = numDePuntos(val);              // «1.036» son mil treinta y seis, no 1,036
        divisores[fecha] = val;
        render();
        await post({ action: 'updateDivisor', fecha, divisor: val });
    };

    // --- HISTORIAL CONTROLS ---
    document.getElementById('btnSortDesc').onclick = () => { sortOrder = 'desc'; render(); };
    document.getElementById('btnSortAsc').onclick  = () => { sortOrder = 'asc';  render(); };
    document.getElementById('btnMin').onclick      = () => { minimizado = !minimizado; render(); };
    document.getElementById('filtro').oninput      = render;

    // --- NEW NOTE ---
    document.getElementById('btnNota').onclick = async () => {
        const msg = document.getElementById('notaMsg').value.trim();
        if (!msg) return;
        showLoad(true, 'Enviando...');
        await post({ action: 'addNote', autor: currentUser, mensaje: msg });
        document.getElementById('notaMsg').value = '';
        showToast('Mensaje publicado');
        await cargar();
    };

    // Conteo por denominación (opcional) — ver desglose.js
    if (typeof desg_enganchar === 'function') desg_enganchar();

    // --- DIVISOR EN «NUEVO REGISTRO» ---
    // Si la noche elegida ya tiene divisor, se trae al campo. El aviso de que
    // es importante se ve solo mientras el campo está vacío.
    function _pintarDivisorNuevo(forzar) {
        const inp = document.getElementById('divisorNuevo');
        const av  = document.getElementById('divisorAviso');
        if (!inp) return;
        const f = document.getElementById('fecha').value;
        const conocido = Number(divisores[f]) > 0 ? fmtMiles(divisores[f]) : '';
        if (forzar || !inp.value) inp.value = conocido;
        if (av) av.classList.toggle('oculto', numDePuntos(inp.value) > 0);
    }
    window._pintarDivisorNuevo = _pintarDivisorNuevo;

    // Pts Planta / Total Puntos de hoy: texto de ayuda del divisor y botones
    // para rellenarlo. Son solo una referencia: el socio decide.
    async function _pintarPuntosDivisor() {
        const inp = document.getElementById('divisorNuevo');
        const caja = document.getElementById('divisorPuntos');
        if (!inp || !caja || typeof window.puntosSociosActuales !== 'function') return;
        const p = await window.puntosSociosActuales();
        if (!p || !(p.total > 0)) return;            // sin datos: queda el «Ej: 52»
        inp.placeholder = 'Pts Planta ' + fmtMiles(p.planta) + ' · Total Puntos ' + fmtMiles(p.total);
        caja.querySelector('[data-campo="planta"] b').textContent = fmtMiles(p.planta);
        caja.querySelector('[data-campo="total"] b').textContent = fmtMiles(p.total);
        caja.dataset.planta = fmtMiles(p.planta); caja.dataset.total = fmtMiles(p.total);
        caja.hidden = false;
        // Tercer botón: planta + los part-time que trabajaron ESA noche.
        const bPt = caja.querySelector('[data-campo="conpt"]'), quien = document.getElementById('divisorPtQuienes');
        const fecha = (document.getElementById('fecha') || {}).value;
        const pt = (typeof window.ptDeLaNoche === 'function') ? await window.ptDeLaNoche(fecha) : { pts: 0, socios: [] };
        if (bPt) {
            if (pt.pts > 0) {
                bPt.querySelector('b').textContent = fmtMiles(p.planta + pt.pts);
                caja.dataset.conpt = fmtMiles(p.planta + pt.pts);
                bPt.hidden = false;
                if (quien) { quien.textContent = 'Part-time esa noche: ' + pt.socios.map(s => s.nombre + ' (' + s.puntos + ')').join(', ') + ' → ' + fmtMiles(p.planta) + ' + ' + pt.pts; quien.hidden = false; }
            } else {
                bPt.hidden = true; delete caja.dataset.conpt;
                if (quien) quien.hidden = true;
            }
        }
    }
    window._pintarPuntosDivisor = _pintarPuntosDivisor;
    (function () {
        const caja = document.getElementById('divisorPuntos');
        if (!caja) return;
        caja.addEventListener('click', (e) => {
            const b = e.target.closest('.divisor-pt');
            if (!b) return;
            const v = caja.dataset[b.dataset.campo];
            const inp = document.getElementById('divisorNuevo');
            if (!v || !inp) return;
            inp.value = v;
            _pintarDivisorNuevo();
        });
        _pintarPuntosDivisor();
    })();
    (function () {
        const inp = document.getElementById('divisorNuevo');
        if (inp) inp.addEventListener('input', () => { formatearMonto(inp); _pintarDivisorNuevo(); });
        const f = document.getElementById('fecha');
        if (f) f.addEventListener('change', () => { _pintarDivisorNuevo(true); _pintarPuntosDivisor(); });
        // Nota del Total General: se muestra al elegirlo.
        document.querySelectorAll('input[name="tipo"]').forEach(r => r.addEventListener('change', () => {
            const nota = document.getElementById('tipoGeneralNota');
            const sel = document.querySelector('input[name="tipo"]:checked');
            if (nota) nota.style.display = (sel && sel.value === 'TotalGeneral') ? 'block' : 'none';
        }));
    })();

    // ══════════════════════════════════════════════════════════════════
    // CALCULAR DATO FALTANTE
    //
    // El «Total Valor por Punto» es el acumulado de los resultados de cada
    // noche (total de la noche ÷ divisor). Si informan ese número y uno o
    // más montos de la noche no se saben:
    //   resultado de la noche = VP informado − VP acumulado hasta la noche anterior
    //   total de la noche     = resultado × divisor
    //   lo que falta          = total de la noche − montos conocidos
    // Si falta UN monto, sale exacto (salvo el redondeo del VP). Si faltan
    // dos, sale lo que suman entre los dos. Si faltan todos, sale el total
    // de la noche (se puede cargar como Total General).
    // ══════════════════════════════════════════════════════════════════
    const CALC_AREAS = ['TarjetaMDA', 'EfectivoMDA', 'SalaDeJuegos'];
    const CALC_LABEL = { TarjetaMDA: 'TarjetaMDA', EfectivoMDA: 'EfectivoMDA', SalaDeJuegos: 'SalaDeJuegos', Boveda: 'Bóveda' };

    // Todos los números van con puntos de miles; el punto nunca es decimal.
    const _calcNum = (txt) => (String(txt || '').replace(/\D/g, '') ? numDePuntos(txt) : null);

    // Acumulado del historial ANTES de la noche elegida.
    function _calcVPAnterior(fecha) {
        const porDia = {};
        datos.forEach(d => { const f = String(d.fecha).substring(0, 10); porDia[f] = (porDia[f] || 0) + (Number(d.monto) || 0); });
        let vp = 0; const sinDiv = []; let noches = 0;
        Object.keys(porDia).filter(f => f < fecha).sort().forEach(f => {
            const div = Number(divisores[f]) || 0;
            if (div > 0) { vp += porDia[f] / div; noches++; } else sinDiv.push(f);
        });
        return { vp, sinDiv, noches };
    }

    function _calcPrellenar() {
        const f = document.getElementById('calcFecha').value;
        const delDia = datos.filter(d => String(d.fecha).substring(0, 10) === f);
        CALC_AREAS.concat(['Boveda']).forEach(tipo => {
            const el = document.getElementById('calcM-' + tipo);
            const suma = delDia.filter(d => d.tipo === tipo).reduce((s, d) => s + (Number(d.monto) || 0), 0);
            el.value = suma ? fmtMiles(suma) : '';
        });
        const dv = Number(divisores[f]) || 0;
        document.getElementById('calcDivisor').value = dv > 0 ? fmtMiles(dv) : '';
        const cargado = document.getElementById('calcCargado');
        const tg = delDia.filter(d => d.tipo === 'TotalGeneral').reduce((s, d) => s + (Number(d.monto) || 0), 0);
        cargado.innerHTML = tg
            ? '<span class="calc-warn">Esa noche ya está cargada con un Total General de ' + fNum(tg) + '.</span>'
            : (delDia.length ? 'Los montos que ya están en el historial para esa noche se pusieron solos.' : '');
    }

    function calcActualizar() {
        const out = document.getElementById('calcResultado');
        const fecha = document.getElementById('calcFecha').value;
        const vpTxt = document.getElementById('calcVP').value;
        const vp = _calcNum(vpTxt);
        const manual = document.getElementById('calcVPAntManualChk').checked;
        const antTxt = document.getElementById('calcVPAntManual').value;
        const auto = fecha ? _calcVPAnterior(fecha) : { vp: 0, sinDiv: [], noches: 0 };
        const vpAnt = manual ? _calcNum(antTxt) : auto.vp;
        const div = numDePuntos(document.getElementById('calcDivisor').value);

        // Nota con el acumulado anterior que se está usando
        const notaAnt = document.getElementById('calcVPAnt');
        if (!fecha) notaAnt.innerHTML = '';
        else if (manual) notaAnt.innerHTML = 'Se usa el valor que escribas abajo como acumulado hasta la noche anterior.';
        else notaAnt.innerHTML = 'Acumulado del historial <b>hasta la noche anterior</b>: <b>' + fNum(auto.vp) + '</b>'
            + ' <small>(' + auto.noches + ' noche' + (auto.noches === 1 ? '' : 's') + ')</small>'
            + (auto.sinDiv.length ? '<br><span class="calc-warn">⚠ ' + auto.sinDiv.length + ' noche(s) anterior(es) sin divisor (' + auto.sinDiv.map(fFec).join(', ') + '): no suman al acumulado y el cálculo saldría mal. Agrega su divisor en el Historial, o usa el valor del informe de ayer.</span>' : '');

        const caja = (cls, html) => { out.innerHTML = '<div class="calc-caja ' + cls + '">' + html + '</div>'; };
        if (!fecha || vp === null || !div || vpAnt === null) {
            const falta = [!fecha && 'la noche', vp === null && 'el Total Valor por Punto', vpAnt === null && 'el acumulado anterior', !div && 'el divisor'].filter(Boolean);
            caja('', '<span style="color:var(--text-muted)">Para calcular falta: ' + falta.join(', ') + '.</span>');
            return;
        }
        const resNoche = vp - vpAnt;
        if (resNoche <= 0) {
            caja('error', '❌ El Total Valor por Punto informado (' + fNum(vp) + ') tiene que ser <b>mayor</b> que el acumulado hasta la noche anterior (' + fNum(vpAnt) + '). Revisa el número o la noche elegida.');
            return;
        }
        const totalNoche = Math.round(resNoche * div);
        // Margen por redondeo: el VP viene en pesos enteros (±0,5 por número).
        const redondeos = 1 + (manual ? 1 : 0);
        const margen = Math.round(0.5 * redondeos * div);

        const conocidos = {}, faltan = [];
        CALC_AREAS.forEach(tipo => {
            const v = _calcNum(document.getElementById('calcM-' + tipo).value);
            if (v === null) faltan.push(tipo); else conocidos[tipo] = v;
        });
        const bov = _calcNum(document.getElementById('calcM-Boveda').value) || 0;
        const sumaConocida = Object.values(conocidos).reduce((s, v) => s + v, 0) + bov;
        const falta = totalNoche - sumaConocida;

        let html = '<div class="calc-fila"><span>Resultado de la noche (VP de esa noche)</span><b>' + fNum(resNoche) + '</b></div>'
                 + '<div class="calc-fila"><span>Total de la noche (resultado × ' + fmtMiles(div) + ')</span><b>' + fNum(totalNoche) + '</b></div>'
                 + (sumaConocida ? '<div class="calc-fila"><span>Montos que tienes</span><b>− ' + fNum(sumaConocida) + '</b></div>' : '');
        const pieMargen = margen ? '<div class="calc-margen">Aproximado: como el Total Valor por Punto viene redondeado, el resultado puede variar en ± ' + fNum(margen) + '.</div>' : '';

        if (faltan.length && falta < -margen) {
            caja('error', html + '<div style="margin-top:8px">❌ No cuadra: los montos que tienes ya suman más que el total calculado. Revisa el Total Valor por Punto, el divisor o las noches anteriores del historial.</div>' + pieMargen);
            return;
        }
        if (faltan.length && falta <= margen) {
            caja('aviso', html + '<div style="margin-top:8px">⚠ Lo que falta (' + faltan.map(x => CALC_LABEL[x]).join(' y ') + ') sale ≈ <b>$0</b>: según el Total Valor por Punto, esa noche no habría tenido recaudación ahí. Revisa que los montos y el divisor estén bien.</div>' + pieMargen);
            return;
        }
        if (faltan.length === 0) {
            const dif = falta;
            caja(Math.abs(dif) <= margen ? 'ok' : 'aviso', html
                + '<div style="margin-top:8px">' + (Math.abs(dif) <= margen
                    ? '✅ Los tres montos cuadran con el Total Valor por Punto informado.'
                    : '⚠ Los montos que tienes no cuadran con el Total Valor por Punto: hay una diferencia de <b>' + fNum(Math.abs(dif)) + '</b> (' + (dif > 0 ? 'faltan' : 'sobran') + '). Deja en blanco el que no estés seguro para calcularlo.') + '</div>' + pieMargen);
            return;
        }
        if (faltan.length === 1) {
            const tipo = faltan[0];
            caja('ok', html + '<div style="margin-top:10px">Falta <b>' + CALC_LABEL[tipo] + '</b>:</div>'
                + '<div class="calc-grande">≈ ' + fNum(falta) + '</div>' + pieMargen
                + '<button type="button" class="btn btn-primary" onclick="calcLlevar(\'' + tipo + '\',' + falta + ')"><i class="fas fa-arrow-right"></i> Llevar a Nuevo Registro como ' + CALC_LABEL[tipo] + '</button>');
            return;
        }
        const yaHayEnNoche = datos.some(d => String(d.fecha).substring(0, 10) === fecha);
        if (faltan.length === CALC_AREAS.length && !sumaConocida && !yaHayEnNoche) {
            caja('ok', html + '<div style="margin-top:10px">No tienes ningún monto: este es el <b>total de la noche</b> (todas las áreas):</div>'
                + '<div class="calc-grande">≈ ' + fNum(totalNoche) + '</div>' + pieMargen
                + '<button type="button" class="btn btn-primary" onclick="calcLlevar(\'TotalGeneral\',' + totalNoche + ')"><i class="fas fa-arrow-right"></i> Llevar a Nuevo Registro como Total General</button>'
                + '<div class="calc-margen">Si después te pasan el monto de cada área, borra el Total General y carga las áreas.</div>');
            return;
        }
        caja('aviso', html + '<div style="margin-top:10px">Faltan <b>' + faltan.map(x => CALC_LABEL[x]).join(' y ') + '</b>. Entre ' + (faltan.length === 2 ? 'los dos' : 'todos') + ' suman:</div>'
            + '<div class="calc-grande">≈ ' + fNum(falta) + '</div>' + pieMargen
            + '<div class="calc-margen">Con un solo Total Valor por Punto no se puede saber cuánto es cada uno. Cuando te pasen uno de ellos, escríbelo arriba y se calcula el otro.</div>');
    }
    window.calcActualizar = calcActualizar;

    // Lleva el monto calculado al formulario de Nuevo Registro: ahí se revisa
    // y se guarda con las validaciones de siempre (nada se guarda solo).
    window.calcLlevar = function (tipo, monto) {
        const f = document.getElementById('calcFecha').value;
        const div = document.getElementById('calcDivisor').value;
        const radio = document.querySelector('input[name="tipo"][value="' + tipo + '"]');
        if (radio) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); }
        const fe = document.getElementById('fecha');
        fe.value = f; fe.dispatchEvent(new Event('change', { bubbles: true }));
        const m = document.getElementById('monto');
        m.value = String(Math.round(monto)); formatearMonto(m);
        const dn = document.getElementById('divisorNuevo');
        if (dn && div && !dn.value) { dn.value = div; _pintarDivisorNuevo(); }
        switchPanel('agregarPanel');
        if (typeof showToast === 'function') showToast('Revisa el monto calculado y guarda el registro', 'info');
        try { document.getElementById('agregarForm').scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
    };

    (function () {
        const fe = document.getElementById('calcFecha');
        if (!fe) return;
        const hoy = new Date();
        const ayer = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - 1);   // la noche que se informa suele ser la de ayer
        fe.value = ayer.getFullYear() + '-' + String(ayer.getMonth() + 1).padStart(2, '0') + '-' + String(ayer.getDate()).padStart(2, '0');
        fe.addEventListener('change', () => { _calcPrellenar(); calcActualizar(); });
        ['calcVP', 'calcVPAntManual', 'calcDivisor'].forEach(id => { const el = document.getElementById(id); el.addEventListener('input', () => { formatearMonto(el); calcActualizar(); }); });
        document.getElementById('calcVPAntManualChk').addEventListener('change', (e) => {
            document.getElementById('calcVPAntManual').style.display = e.target.checked ? 'block' : 'none';
            calcActualizar();
        });
        document.querySelectorAll('.calc-monto').forEach(el => el.addEventListener('input', () => { formatearMonto(el); calcActualizar(); }));
        const caja = document.getElementById('calcDivPuntos');
        caja.addEventListener('click', (e) => {
            const b = e.target.closest('.divisor-pt'); if (!b) return;
            const v = caja.dataset[b.dataset.campo]; if (!v) return;
            document.getElementById('calcDivisor').value = v; calcActualizar();
        });
        _calcPrellenar(); calcActualizar();
    })();
    // Cuando llegan datos nuevos se rehace (sin pisar lo que se esté escribiendo).
    window._calcRefrescar = function () {
        const panel = document.getElementById('calcularPanel');
        const a = document.activeElement;
        if (panel && a && panel.contains(a)) { calcActualizar(); return; }
        _calcPrellenar(); calcActualizar();
        const caja = document.getElementById('calcDivPuntos');
        if (caja && typeof window.puntosSociosActuales === 'function') window.puntosSociosActuales().then(p => {
            if (!p || !(p.total > 0)) return;
            caja.querySelector('[data-campo="planta"] b').textContent = fmtMiles(p.planta);
            caja.querySelector('[data-campo="total"] b').textContent = fmtMiles(p.total);
            caja.dataset.planta = fmtMiles(p.planta); caja.dataset.total = fmtMiles(p.total); caja.hidden = false;
        });
    };

    // --- ADD RECORD ---
    document.getElementById('agregarForm').onsubmit = async (e) => {
        e.preventDefault();
        const tipo = document.querySelector('input[name="tipo"]:checked').value;
        const fecha = document.getElementById('fecha').value;
        // Divisor: opcional, pero con aviso. Si la noche ya tiene uno, no se
        // pregunta nada.
        const divisor = numDePuntos(document.getElementById('divisorNuevo').value);
        const yaTieneDiv = Number(divisores[fecha]) > 0;
        if (!divisor && !yaTieneDiv && !(await customConfirm(
            '⚠️ Falta el divisor',
            'No agregaste el divisor de esta noche. Es importante: sin él no se calcula el valor del punto. '
            + 'Puedes agregarlo después en el Historial. ¿Guardar igual sin divisor?'))) return;

        showLoad(true, 'Guardando...');
        const desglose = (typeof desg_paraGuardar === 'function') ? desg_paraGuardar() : null;
        const res = await post({
            action: 'add', tipo, fecha,
            monto: numDePuntos(document.getElementById('monto').value),
            desglose,
            estimado: !!(document.getElementById('montoEstimado') || {}).checked
        });
        // Antes no se miraba la respuesta: si la base lo rechazaba (por ejemplo,
        // al mezclar áreas con un Total General), igual se limpiaba el formulario
        // y decía «Dato registrado».
        if (!res || res.status !== 'success') {
            showLoad(false);
            showToast((res && res.message) || 'No se pudo guardar', 'error');
            return;
        }
        if (divisor && Number(divisores[fecha]) !== divisor) {
            divisores[fecha] = divisor;
            await post({ action: 'updateDivisor', fecha, divisor });
        }
        document.getElementById('agregarForm').reset();
        // reset() vacía el campo; se vuelve a poner la fecha que se venía
        // usando, no hoy — cargar diez datos de otro día no debe costar diez
        // viajes al calendario.
        fechaPegajosaPoner('fecha');
        _pintarDivisorNuevo();
        // reset() desmarca la casilla pero no cierra el panel ni limpia la grilla
        if (typeof desg_alternar === 'function') desg_alternar();
        if (res.aviso === 'SIN_COLUMNA_ESTIMADO') showToast('Guardado, pero SIN la marca de estimado: falta activar esa opción en la base (ver README)', 'error');
        else showToast(desglose ? 'Registrado con el conteo — llega listo a la verificación' : 'Dato registrado');
        await cargar();
    };

    // --- EDIT RECORD ---
    window.abrirEd = (idx) => {
        editIndex = idx;
        const d = datos.find(x => x.originalIndex === idx);
        document.getElementById('edTipo').value  = d.tipo;
        document.getElementById('edFecha').value = d.fecha;
        document.getElementById('edMonto').value = fmtMiles(d.monto);
        const _est = document.getElementById('edEstimado'); if (_est) _est.checked = !!d.estimado;
        document.getElementById('editModal').style.display = 'flex';
    };

    document.getElementById('btnSaveEd').onclick = async () => {
        showLoad(true, 'Actualizando...');
        const res = await post({
            action: 'update', index: editIndex,
            tipo:  document.getElementById('edTipo').value,
            fecha: document.getElementById('edFecha').value,
            monto: numDePuntos(document.getElementById('edMonto').value),
            estimado: !!(document.getElementById('edEstimado') || {}).checked
        });
        if (!res || res.status !== 'success') {
            showLoad(false);
            showToast((res && res.message) || 'No se pudo actualizar', 'error');
            return;
        }
        document.getElementById('editModal').style.display = 'none';
        if (res.aviso === 'SIN_COLUMNA_ESTIMADO') showToast('Actualizado, pero SIN la marca de estimado: falta activar esa opción en la base', 'error');
        else showToast('Actualizado con éxito');
        await cargar();
    };

    // --- DELETE RECORD ---
    window.borrar = async (idx) => {
        if (await customConfirm('¿Eliminar registro?', 'Esta acción no se puede deshacer.')) {
            showLoad(true, 'Borrando...');
            await post({ action: 'delete', index: idx });
            showToast('Borrado');
            await cargar();
        }
    };

    // --- EXPORT BACKUP ---
    document.getElementById('btnExport').onclick = () => {
        const blob = new Blob([JSON.stringify({ datos, notes, divisores }, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `backup_${currentUser}_${new Date().toLocaleDateString()}.json`;
        a.click();
        showToast('Backup generado');
    };

    // --- IMPORT JSON BACKUP ---
    document.getElementById('btnImportTrigger').onclick = () => document.getElementById('jsonInput').click();
    document.getElementById('jsonInput').onchange = (e) => {
        const reader = new FileReader();
        reader.onload = async (ev) => {
            const content = JSON.parse(ev.target.result);
            if (await customConfirm('¿Restaurar backup?', 'Se reemplazarán todos los datos actuales con los del backup.')) {
                showLoad(true, 'Restaurando...');
                await post({ action: 'importAll', data: content });
                showToast('Restauración completa');
                await cargar();
            }
        };
        reader.readAsText(e.target.files[0]);
    };

    // --- CLEAR ALL (protegido con PIN + advertencia) ---
    document.getElementById('btnLimpiar').onclick = async () => {
        const advertencia = `
            <div style="background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.28);border-radius:10px;padding:12px;text-align:left;">
                <b style="color:var(--danger);">Vas a borrar TODAS las recaudaciones, divisores y notas del período actual.</b>
                <br><br>El diario quedará <b>en blanco para todos los socios</b>. Se guardará una <b>copia de seguridad</b> automática antes de borrar (podrás restaurarla desde “Copias de seguridad”).
                <br><br>Si solo quieres cerrar el mes, usa <b>“Guardar Período”</b> en su lugar.
            </div>`;
        const ok = await pedirPinPeligro('Vaciar Todo', advertencia);
        if (!ok) return;
        showLoad(true, 'Respaldando y vaciando...');
        await post({ action: 'clearAll' });
        showToast('Datos vaciados — se guardó una copia de seguridad');
        await cargar();
    };

    // --- COPIAS DE SEGURIDAD (listar y restaurar con un clic) ---
    document.getElementById('btnRestaurarCopia').onclick = async () => {
        const modal = document.getElementById('backupsModal');
        const list = document.getElementById('backupsList');
        list.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:16px;">Cargando...</div>';
        modal.style.display = 'flex';
        try {
            const res = await post({ action: 'getBackups' });
            const backups = (res && res.data) || [];
            if (!backups.length) { list.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:16px;">Aún no hay copias guardadas.</div>'; return; }
            const fmtM = v => '$' + (Number(v) || 0).toLocaleString('es-CL');
            const _org = o => ({ auto: '🕒 Automática', vaciar: '🗑️ Antes de vaciar', manual: '✍️ Manual', 'pre-restore': '↩️ Antes de restaurar' }[o] || o);
            list.innerHTML = backups.map(b => `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;border:1px solid var(--border);border-radius:10px;padding:10px;margin-bottom:8px;">
                    <div style="min-width:0;">
                        <div style="font-weight:700;font-size:0.85rem;">${_org(b.origen)} · ${fmtM(b.total_rec)}</div>
                        <div style="font-size:0.72rem;color:var(--text-muted);">${new Date(b.created_at).toLocaleString('es-CL')} · ${b.n_recaudaciones} registros${b.creado_por ? (' · ' + b.creado_por) : ''}</div>
                    </div>
                    <button onclick="_restaurarCopia('${b.id}')" class="btn btn-outline btn-sm" style="flex-shrink:0;color:var(--primary);">Restaurar</button>
                </div>`).join('');
        } catch (e) { list.innerHTML = '<div style="text-align:center;color:var(--danger);padding:16px;">Error al cargar copias.</div>'; }
    };
    window._restaurarCopia = async (id) => {
        if (!(await customConfirm('Restaurar copia', '¿Reemplazar los datos actuales con esta copia? Se guardará una copia del estado actual antes de restaurar.'))) return;
        document.getElementById('backupsModal').style.display = 'none';
        showLoad(true, 'Restaurando copia...');
        try {
            const res = await post({ action: 'restoreBackup', id });
            if (res && res.status === 'success') { showToast('Copia restaurada ✓'); await cargar(); }
            else { showLoad(false); showToast((res && res.message) || 'Error al restaurar', 'danger'); }
        } catch (e) { showLoad(false); showToast('Error de conexión', 'danger'); }
    };

    // --- BACKUP AUTOMÁTICO DIARIO ---
    async function _autoBackupDiario() {
        try {
            const hoy = new Date().toISOString().slice(0, 10);
            if (localStorage.getItem('diario_last_backup_day') === hoy) return; // ya se aseguró hoy en este dispositivo
            const res = await post({ action: 'ultimoBackup' });
            const last = (res && res.data && res.data.created_at) ? String(res.data.created_at).slice(0, 10) : null;
            if (last === hoy) { localStorage.setItem('diario_last_backup_day', hoy); return; } // ya hay copia de hoy
            await post({ action: 'backupDiario', origen: 'auto' });
            localStorage.setItem('diario_last_backup_day', hoy);
        } catch (e) {}
    }
    window._autoBackupDiario = _autoBackupDiario;

    // --- CLOSE PERIOD ---
    function getPeriodo() {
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
        return `${ini.getDate()} ${MESES[ini.getMonth()]} - ${fin.getDate()} ${MESES[fin.getMonth()]} ${fin.getFullYear()}`;
    }

    document.getElementById('btnCerrarPeriodo').onclick = async () => {
        const periodo = getPeriodo();
        if (await customConfirm(
            'Guardar Período',
            `¿Archivar el período "${periodo}"?\n\nSe guardará en Supabase y se limpiarán los registros activos para comenzar el siguiente período.`
        )) {
            showLoad(true, 'Archivando período...');
            try {
                const res = await post({ action: 'closePeriod' });
                if (res.status === 'success') {
                    showToast(`Período "${res.data.periodo}" archivado con éxito`);
                    await cargar();
                } else {
                    showLoad(false);
                    showToast(res.message || 'Error al cerrar período', 'danger');
                }
            } catch (e) {
                showLoad(false);
                showToast('Error de conexión', 'danger');
            }
        }
    };

    // --- LOGOUT ---
    document.getElementById('logoutBtn').onclick = () => cerrarSesion(false);
    document.getElementById('logoutBtnMobile').onclick = () => cerrarSesion(false);

    // --- LOGIN (área → socio → PIN de 4 dígitos guardado en Supabase) ---
    function _diarioEntrarApp(displayName) {
        // El interruptor de la huella se pinta en cualquier camino de entrada:
        // con PIN, con la sesión restaurada o con la huella misma.
        setTimeout(() => { if (typeof bioPintarAjuste === 'function') bioPintarAjuste(); }, 0);
        // El campo del PIN se vacía y deja de ser `type="password"` mientras se
        // usa la app. Si queda con valor, el gestor de contraseñas del navegador
        // lo re-evalúa ante cualquier cambio de la página y sale a preguntar
        // "¿Actualizar la contraseña?" en cada acción. Vuelve a ser contraseña
        // al cerrar sesión, que es cuando de verdad se usa.
        const _pin = document.getElementById('password');
        if (_pin) { _pin.value = ''; _pin.type = 'text'; }
        document.getElementById('loginOverlay').style.display = 'none';
        document.getElementById('mainContent').style.display = 'flex';
        document.body.classList.add('loggedin');
        pintarSesionActiva(displayName);
        fechaPegajosaEnganchar('fecha');
        cargar();
        iniciarWatchdogInactividad();
        // Avisos del otro turno. El permiso se pide en el primer toque dentro de
        // la app, no acá: pedirlo apenas entra es lo que hace que la gente lo
        // rechace de reflejo, y un permiso rechazado no se puede volver a pedir.
        try {
            if (Notification.permission === 'granted') { window.diarioSuscribirPush(); }
            else if (Notification.permission === 'default') {
                document.addEventListener('click', function _pedirUnaVez() {
                    window.diarioPedirPermisoPush();
                    document.removeEventListener('click', _pedirUnaVez);
                }, { once: true });
            }
        } catch (e) {}
        // Presencia en recaudación: empezar a escuchar y, si el panel activo es
        // "Agregar" (el de inicio), marcar que este socio está en recaudaciones.
        try {
            if (typeof window.recPresIniciar === 'function') window.recPresIniciar();
            // Al entrar a diario YA cuenta como estar en recaudaciones (sea cual sea el panel)
            if (typeof window.recPresEntrar === 'function') {
                const _rt = document.querySelector('input[name="tipo"]:checked');
                window.recPresEntrar(sessionStorage.getItem('user') || String(displayName || 'Alguien'),
                    (currentPanel === 'agregarPanel' && _rt) ? _rt.value : '',
                    sessionStorage.getItem('user_socioId') || '');
            }
        } catch (e) {}
        // Respaldo automático diario (una copia por día, en segundo plano)
        setTimeout(() => { if (typeof _autoBackupDiario === 'function') _autoBackupDiario(); }, 3000);
    }

    const _selArea = document.getElementById('loginArea');
    const _selUser = document.getElementById('username');
    const _hintEl  = document.getElementById('loginHint');
    function _setHint(msg, color) {
        if (!_hintEl) return;
        _hintEl.textContent = msg || '';
        _hintEl.style.color = color || '#666';
        _hintEl.style.display = msg ? 'block' : 'none';
    }

    // Al elegir el área → cargar los socios de esa área desde socios-comicion
    if (_selArea) _selArea.onchange = async () => {
        _selUser.innerHTML = '<option value="" disabled selected>Cargando...</option>';
        _selUser.disabled = true;
        _setHint('', '');
        document.getElementById('password').value = '';
        const socios = (typeof window.diarioGetSociosByArea === 'function')
            ? await window.diarioGetSociosByArea(_selArea.value) : [];
        if (!socios.length) {
            _selUser.innerHTML = '<option value="" disabled selected>Sin socios en esta área</option>';
            _selUser.disabled = true;
            return;
        }
        _selUser.innerHTML = '<option value="" disabled selected>2. Elegir tu nombre...</option>'
            + socios.map(s => `<option value="${s.id}" data-nombre="${(s.nombre || '').replace(/"/g, '&quot;')}" data-foto="${(s.foto || '').replace(/"/g, '&quot;')}">${s.nombre}</option>`).join('');
        _selUser.disabled = false;
        if (typeof favPintarBoton === 'function') favPintarBoton();
    };

    // Al elegir el socio → indicar si ya tiene PIN o si es su primera vez
    if (_selUser) _selUser.onchange = async () => {
        if (!_selUser.value) return;
        const rec = (typeof window.diarioGetPin === 'function') ? await window.diarioGetPin(_selUser.value) : null;
        if (rec && rec.hasPin) _setHint('🔒 Ingresa tu PIN de 4 dígitos', '#1a6fa0');
        else _setHint('🆕 Primera vez: crea tu PIN de 4 dígitos (quedará guardado)', '#b45309');
        if (typeof favPintarBoton === 'function') favPintarBoton();
    };

    // Entrada por QR primero: si la URL trae un código válido, deja puestos el
    // área y el nombre de ESE socio. Si no hay código o no sirve, se cae al
    // atajo guardado, que hace lo mismo con el último socio que entró acá.
    setTimeout(async () => {
        let porQR = false;
        try {
            if (typeof qrIntentarEntradaDiario === 'function') porQR = await qrIntentarEntradaDiario();
        } catch (e) { console.warn('[QR] ', e && e.message); }
        if (!porQR && typeof favAplicar === 'function') favAplicar();
        if (typeof bioPintarLogin === 'function') bioPintarLogin();
    }, 0);

    document.getElementById('loginForm').onsubmit = async (e) => {
        e.preventDefault();
        const area    = _selArea ? _selArea.value : '';
        const socioId = _selUser ? _selUser.value : '';
        const pin     = (document.getElementById('password').value || '').trim();
        const nombre  = (_selUser && _selUser.selectedOptions[0])
            ? (_selUser.selectedOptions[0].dataset.nombre || _selUser.selectedOptions[0].textContent) : '';

        if (!area)    { showToast('Elige el área', 'danger'); return; }
        if (!socioId) { showToast('Elige tu nombre', 'danger'); return; }
        if (!/^\d{4}$/.test(pin)) { showToast('El PIN debe ser de 4 dígitos', 'danger'); return; }

        const rec = (typeof window.diarioGetPin === 'function') ? await window.diarioGetPin(socioId) : null;
        if (rec && rec.hasPin) {
            // Verificación en el servidor: el PIN nunca se compara en el navegador
            const v = (typeof window.diarioVerifyPin === 'function') ? await window.diarioVerifyPin(socioId, pin) : { ok: false };
            if (!v || !v.ok) { showToast('PIN incorrecto', 'danger'); return; }
        } else {
            // Primera vez: crear el PIN del usuario
            const ok = (typeof window.diarioSetPin === 'function') ? await window.diarioSetPin(socioId, nombre, area, pin) : false;
            if (!ok) { showToast('No se pudo crear el PIN, reintenta', 'danger'); return; }
            showToast('PIN creado ✓', 'success');
        }

        currentUser = nombre || socioId;
        sessionStorage.setItem('user', currentUser);
        sessionStorage.setItem('user_area', area);
        sessionStorage.setItem('user_socioId', socioId);
        // Hora de entrada: la franja muestra "desde HH:MM" para que se note
        // cuando una sesión lleva horas abierta sin que nadie la cerrara.
        sessionStorage.setItem('user_desde', String(Date.now()));
        sessionStorage.setItem('user_foto',
            (_selUser && _selUser.selectedOptions[0] && _selUser.selectedOptions[0].dataset.foto) || '');
        // Registrar el ingreso (login) en la auditoría de socios-comicion
        if (typeof _audit === 'function') {
            _audit('Acceso', 'Ingreso a diario.propi · Área: ' + area,
                { metodo: 'pin_diario', area: area, socio_id: socioId, app: 'diario.propi' });
        }
        _diarioEntrarApp(currentUser);
        if (typeof bioPintarAjuste === 'function') bioPintarAjuste();
    };

    // --- TOGGLE PASSWORD ---
    document.getElementById('toggleLoginPassword').onclick = function () {
        const p = document.getElementById('password');
        p.type = p.type === 'password' ? 'text' : 'password';
        this.classList.toggle('fa-eye');
        this.classList.toggle('fa-eye-slash');
    };

    // --- AYUDA DEL NUEVO LOGIN ---
    window.showLoginHelp = function () {
        const m = document.getElementById('loginHelpModal');
        if (m) m.style.display = 'flex';
    };
    window.closeLoginHelp = function () {
        const m = document.getElementById('loginHelpModal');
        if (m) m.style.display = 'none';
    };

    // Entrar con huella: deja la sesión igual que el ingreso con PIN. No se
    // repite la verificación contra el servidor —la huella no es el PIN—, y
    // por eso solo se puede activar después de haber entrado con el PIN bueno
    // en ESTE dispositivo. Queda anotado en la auditoría como tal.
    window.bioAbrirSesion = function (g) {
        currentUser = g.nombre || g.socioId;
        sessionStorage.setItem('user', currentUser);
        sessionStorage.setItem('user_area', g.area || '');
        sessionStorage.setItem('user_socioId', g.socioId);
        sessionStorage.setItem('user_desde', String(Date.now()));
        sessionStorage.setItem('user_foto', g.foto || '');
        if (typeof _audit === 'function') {
            _audit('Acceso', 'Ingreso a diario.propi con huella · Área: ' + (g.area || ''),
                { metodo: 'huella_diario', area: g.area || '', socio_id: g.socioId, app: 'diario.propi' });
        }
        _diarioEntrarApp(currentUser);
    };

    // --- AUTO-LOGIN FROM SESSION ---
    // Si ya inició sesión en esta sesión del navegador, restaurar directo (sin re-pedir PIN).
    const savedUser = sessionStorage.getItem('user');
    if (savedUser && savedUser !== 'mesas' && savedUser !== 'maquinas') {
        currentUser = savedUser;
        _diarioEntrarApp(currentUser);
    } else if (savedUser) {
        // Sesión antigua (esquema viejo) → limpiar para forzar login nuevo con PIN
        sessionStorage.removeItem('user');
    }

    // Mostrar la explicación del nuevo login UNA vez por dispositivo (tras actualizar),
    // solo si quedó en la pantalla de ingreso (no si ya hay sesión activa).
    if (!document.body.classList.contains('loggedin') && !localStorage.getItem('diario_login_help_v2')) {
        localStorage.setItem('diario_login_help_v2', '1');
        setTimeout(() => { try { window.showLoginHelp(); } catch(e) {} }, 500);
    }

    // Exponer cargar globalmente para Supabase Realtime
    window._diarioReload = () => cargar(true);
});

// ══════════════════════════════════════════════════════════════════════
// ACCESO DIRECTO EN EL LOGIN
//
// El ingreso son tres pasos: área → nombre → PIN. Los dos primeros son
// siempre los mismos para cada persona, así que se guardan EN ESTE
// dispositivo y quedan puestos al abrir: solo hay que escribir el PIN.
//
// El PIN NO se guarda nunca. Esto acorta el camino hasta el usuario, no
// la autenticación: un teléfono es personal pero puede prestarse.
// ══════════════════════════════════════════════════════════════════════
const FAV_KEY = 'diario_acceso_directo';
function favLeer()   { try { return JSON.parse(localStorage.getItem(FAV_KEY) || 'null'); } catch (e) { return null; } }
function favBorrar() { try { localStorage.removeItem(FAV_KEY); } catch (e) {} }
function favGuardar(area, id, nombre) {
    try { localStorage.setItem(FAV_KEY, JSON.stringify({ area, id, nombre })); } catch (e) {}
}

// Muestra ☆ / ★ según si el socio elegido ahora es el recordado.
function favPintarBoton() {
    const btn = document.getElementById('btnFavorito');
    const selU = document.getElementById('username');
    if (!btn || !selU) return;
    if (!selU.value) { btn.style.display = 'none'; return; }
    const f = favLeer();
    const esEste = f && f.id === selU.value;
    btn.style.display = 'block';
    btn.textContent = esEste ? '★ Recordado en este dispositivo — tocá para quitar'
                             : '☆ Recordarme en este dispositivo';
    btn.style.color = esEste ? 'var(--primary)' : 'var(--text-muted)';
    btn.style.borderStyle = esEste ? 'solid' : 'dashed';
}

function favAlternar() {
    const selA = document.getElementById('loginArea');
    const selU = document.getElementById('username');
    if (!selU || !selU.value) return;
    const f = favLeer();
    if (f && f.id === selU.value) {
        favBorrar();
        if (typeof showToast === 'function') showToast('Acceso directo quitado', 'info');
    } else {
        const op = selU.selectedOptions[0];
        favGuardar(selA.value, selU.value, (op && (op.dataset.nombre || op.textContent)) || '');
        if (typeof showToast === 'function') showToast('★ Listo: al abrir quedarás elegido', 'success');
    }
    favPintarBoton();
    favPintarTarjeta();
}

function favPintarTarjeta() {
    const cont = document.getElementById('accesoDirecto');
    if (!cont) return;
    const f = favLeer();
    if (!f || !f.id) { cont.style.display = 'none'; cont.innerHTML = ''; return; }
    cont.style.display = 'block';
    cont.innerHTML = `
        <div style="display:flex; align-items:center; gap:10px; border:1px solid var(--primary); border-radius:12px; padding:10px 12px; background:rgba(26,111,160,0.07);">
            <span style="font-size:1.1rem;">★</span>
            <div style="flex:1; min-width:0; text-align:left;">
                <div style="font-size:0.68rem; font-weight:800; letter-spacing:0.08em; color:var(--primary);">ACCESO DIRECTO</div>
                <div style="font-weight:800; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${(f.nombre || 'Mi usuario')}</div>
                <div style="font-size:0.74rem; color:var(--text-muted);">${(f.area || '')} · solo falta tu PIN</div>
            </div>
            <button type="button" onclick="favQuitarDesdeTarjeta()" title="Quitar" style="background:none; border:1px solid var(--border); border-radius:8px; width:28px; height:28px; cursor:pointer; color:var(--text-muted); flex-shrink:0;">✕</button>
        </div>`;
}
function favQuitarDesdeTarjeta() {
    favBorrar(); favPintarTarjeta(); favPintarBoton();
    if (typeof showToast === 'function') showToast('Acceso directo quitado', 'info');
}

// Al abrir el login: deja área y nombre puestos y el cursor en el PIN.
async function favAplicar() {
    const f = favLeer();
    favPintarTarjeta();
    if (!f || !f.id) return;
    const selA = document.getElementById('loginArea');
    const selU = document.getElementById('username');
    if (!selA || !selU) return;
    // Áreas que ya no existen en el login: Cambistas pasó a Mesas.
    // Técnicos se quitó; ese atajo se deja como está y el socio elige a mano.
    if (f.area === 'Cambistas') { f.area = 'Mesas'; favGuardar(f.area, f.id, f.nombre || ''); favPintarTarjeta(); }
    if (![...selA.options].some(o => o.value && o.value === f.area)) { favPintarBoton(); return; }
    selA.value = f.area;
    if (selA.onchange) await selA.onchange();          // carga los socios del área
    // Ojo: si la lista NO llegó a cargar (sin red, Supabase lento), el select
    // queda sin socios. Borrar el atajo en ese caso sería destruir la
    // preferencia por una falla pasajera, así que solo se limpia cuando la
    // lista SÍ cargó y aun así el socio no está.
    const opciones = [...selU.options].filter(o => o.value);
    if (!opciones.length) { favPintarBoton(); return; }   // no cargó: se deja como está
    if (!opciones.some(o => o.value === f.id)) {
        favBorrar(); favPintarTarjeta();
        if (typeof showToast === 'function') showToast('Ese socio ya no está en el área guardada', 'warning');
        return;
    }
    selU.value = f.id;
    if (selU.onchange) await selU.onchange();          // muestra el aviso de PIN
    favPintarBoton();
    const pin = document.getElementById('password');
    if (pin) pin.focus();
}
