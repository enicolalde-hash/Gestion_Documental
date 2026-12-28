(function () {
  let usuariosMysqlCache = [];
  let tsCacheUsuarios = 0;
  let ultimoUsuarioRenderPanel = null;
  let ultimoRolRenderPanel = null;

  const CACHE_TTL_MS = 45000;
  const FETCH_TIMEOUT_MS = 10000;

  function obtenerUrlBackendLocal() {
    try {
      if (
        typeof window.obtenerUrlBaseBackend === 'function' &&
        window.obtenerUrlBaseBackend !== obtenerUrlBackendLocal
      ) {
        const u = window.obtenerUrlBaseBackend();
        if (u && String(u).trim()) return String(u).trim().replace(/\/+$/, '');
      }
    } catch (_) {}

    if (typeof window.URL_BACKEND === 'string' && window.URL_BACKEND.trim()) {
      return window.URL_BACKEND.trim().replace(/\/+$/, '');
    }

    if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
      return window.location.origin;
    }

    return '';
  }

  if (typeof window.obtenerUrlBaseBackend !== 'function') {
    window.obtenerUrlBaseBackend = obtenerUrlBackendLocal;
  }

  function obtenerInstanciaSeguridad() {
    return window.SeguridadCentral || window.seguridadCentral || null;
  }

  function obtenerSesionActivaLocal() {
    const seg = obtenerInstanciaSeguridad();
    if (seg) {
      if (typeof seg.obtenerSesion === 'function') {
        const s = seg.obtenerSesion();
        if (s) return s;
      }
      if (seg.sesionActual) return seg.sesionActual;
      if (seg.sesion) return seg.sesion;
    }
    if (window.GestorPermisos && typeof window.GestorPermisos.obtenerSesion === 'function') {
      const s = window.GestorPermisos.obtenerSesion();
      if (s) return s;
    }
    return window.__SESION_ACTIVA__ || null;
  }

  function esAdminSeguro() {
    if (window.GestorPermisos && typeof window.GestorPermisos.esAdmin === 'function') {
      return Boolean(window.GestorPermisos.esAdmin());
    }
    const seg = obtenerInstanciaSeguridad();
    if (seg && typeof seg.tieneRol === 'function') {
      return Boolean(seg.tieneRol('administrador'));
    }
    if (typeof esAdminActual === 'function') {
      return Boolean(esAdminActual());
    }
    const sesion = obtenerSesionActivaLocal();
    return (
      String(sesion?.rol || sesion?.role || '')
        .trim()
        .toLowerCase() === 'administrador'
    );
  }

  function obtenerHeadersAuth(extraHeaders = {}) {
    const headers = { ...extraHeaders };
    const seg = obtenerInstanciaSeguridad();
    const sesion = obtenerSesionActivaLocal();
    const token =
      (seg && typeof seg.obtenerToken === 'function' ? seg.obtenerToken() : '') ||
      sesion?.token ||
      sesion?.accessToken ||
      seg?.token ||
      '';
    if (token && !headers.Authorization) {
      headers.Authorization = `Bearer ${String(token).trim()}`;
    }
    return headers;
  }

  async function fetchConTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        credentials: 'include',
        ...options,
        headers: obtenerHeadersAuth(options.headers || {}),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  function normalizarFilaMysql(u) {
    const nombreUsuario = u.usuario_cedula ?? u.usuario ?? u.user ?? u.username ?? u.nombre ?? '';
    const passUsuario = u.contrasena ?? u.clave ?? u.password ?? '';
    return {
      id: u.id ?? u.id_usuario ?? null,
      usuario_cedula: nombreUsuario,
      usuario: nombreUsuario,
      correo: u.correo ?? u.email ?? '',
      contrasena: passUsuario,
      clave: passUsuario,
      rol: u.rol ?? u.role ?? 'usuario',
      activo: u.activo ?? 1,
      contadorSi: parseInt(u.contador_si ?? u.contadorSi ?? 0, 10) || 0,
    };
  }

  function invalidarCacheUsuarios() {
    usuariosMysqlCache = [];
    tsCacheUsuarios = 0;
  }

  async function cargarUsuariosDesdeMysql({ forzarRed = false } = {}) {
    if (!forzarRed && usuariosMysqlCache.length > 0 && Date.now() - tsCacheUsuarios < CACHE_TTL_MS) {
      return usuariosMysqlCache;
    }

    const baseUrl = obtenerUrlBackendLocal();

    try {
      const resp = await fetchConTimeout(`${baseUrl}/api/usuarios`, { method: 'GET' });
      if (!resp.ok) {
        console.error(`❌ Error HTTP ${resp.status} al cargar usuarios desde MySQL.`);
        return [];
      }
      const data = await resp.json();
      const lista = Array.isArray(data)
        ? data
        : Array.isArray(data.usuarios)
          ? data.usuarios
          : Array.isArray(data.data)
            ? data.data
            : [];

      usuariosMysqlCache = lista.map(normalizarFilaMysql).filter((u) => u.usuario);
      tsCacheUsuarios = Date.now();
      return usuariosMysqlCache;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        console.warn('⏱ Tiempo de espera agotado al consultar usuarios en MySQL.');
      } else {
        console.error('❌ Error de conexión al cargar usuarios desde MySQL:', err);
      }
      return [];
    }
  }

  async function enviarUsuarioMysql(metodo, payload, id = null) {
    const baseUrl = obtenerUrlBackendLocal();
    const rutaBase = `${baseUrl}/api/usuarios`;
    const url = id !== null && id !== undefined && id !== '' ? `${rutaBase}/${id}` : rutaBase;

    try {
      const resp = await fetchConTimeout(url, {
        method: metodo,
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error(`Error HTTP ${resp.status} al guardar la cuenta`);
        return { ok: false, motivo: data.mensaje || `Error HTTP ${resp.status}` };
      }
      return { ok: true, data };
    } catch (err) {
      const motivo =
        err && err.name === 'AbortError'
          ? 'Tiempo de espera agotado con el servidor.'
          : err.message || 'No se pudo conectar con el servidor/MySQL.';
      console.error(`❌ [${metodo} ${url}] Fallo de conexión a MySQL/backend:`, err);
      return { ok: false, motivo };
    }
  }

  function actualizarPantallaContadores(forzarPanel = false) {
    const st = window.IndexamientoStorage;
    const usuarioActual =
      st && typeof st.obtenerClaveUsuarioActual === 'function' ? st.obtenerClaveUsuarioActual() : '';
    const spanSi = document.getElementById('contadorSi');
    const esAdmin = esAdminSeguro();

    if (typeof procesarEventosBorradoReportes === 'function') {
      procesarEventosBorradoReportes();
    }
    if (typeof renderizarContadorSiCuarto === 'function') {
      renderizarContadorSiCuarto(usuarioActual);
    }
    if (spanSi && st && typeof st.obtenerContadorSiCuarto === 'function') {
      spanSi.innerText = st.obtenerContadorSiCuarto(usuarioActual);
    }

    let panelAdmin = document.getElementById('panelContadoresUsuariosAdmin');
    if (!esAdmin) {
      if (panelAdmin) panelAdmin.remove();
      ultimoUsuarioRenderPanel = usuarioActual;
      ultimoRolRenderPanel = false;
      return;
    }

    const destinoAdmin = document.getElementById('contenedorAdminLateral');
    const anchor = destinoAdmin || (spanSi ? spanSi.parentElement : null);
    if (!anchor) return;

    if (
      !forzarPanel &&
      panelAdmin &&
      ultimoUsuarioRenderPanel === usuarioActual &&
      ultimoRolRenderPanel === esAdmin
    ) {
      if (destinoAdmin && panelAdmin.parentElement !== destinoAdmin) {
        destinoAdmin.appendChild(panelAdmin);
      }
      return;
    }

    ultimoUsuarioRenderPanel = usuarioActual;
    ultimoRolRenderPanel = esAdmin;

    if (!panelAdmin) {
      panelAdmin = document.createElement('div');
      panelAdmin.id = 'panelContadoresUsuariosAdmin';
      panelAdmin.className = 'admin-panel-box';
      anchor.appendChild(panelAdmin);
    } else if (panelAdmin.parentElement !== anchor) {
      anchor.appendChild(panelAdmin);
    }

    panelAdmin.innerHTML = window.gdHTML(
      `
            <div class="admin-panel-title">Administración (MySQL)</div>
            <div class="admin-panel-actions">
                <button type="button" id="btnAbrirGestorUsuariosAdmin" class="admin-btn-primary">Pestaña Usuarios</button>
            </div>
        `,
      panelAdmin.tagName,
    );

    const btnGestor = document.getElementById('btnAbrirGestorUsuariosAdmin');
    if (btnGestor) {
      btnGestor.onclick = () => window.abrirPestanaUnicaUsuariosAdmin();
    }
  }

  window.abrirPestanaUnicaUsuariosAdmin = async function (forzarRecarga = false) {
    if (!esAdminSeguro()) {
      alert('⚠ Acceso denegado: solo el administrador puede gestionar usuarios.');
      return;
    }

    const lista = await cargarUsuariosDesdeMysql({ forzarRed: forzarRecarga });

    let modal = document.getElementById('pestanaUnicaUsuariosGestor');
    if (modal) modal.remove();

    modal = document.createElement('div');
    modal.id = 'pestanaUnicaUsuariosGestor';
    modal.className = 'admin-modal-backdrop';

    const itemsHtml =
      lista
        .map(
          (u, idx) => `
            <div class="admin-user-row">
                <input type="text" readonly data-edit-user="${idx}" placeholder="Usuario" class="admin-input-row" />
                <input type="password" autocomplete="new-password" data-edit-pass="${idx}" placeholder="Clave nueva (15 o más)" class="admin-input-row" />
                <button type="button" data-save-idx="${idx}" class="admin-btn-save">Guardar</button>
                <button type="button" data-del-idx="${idx}" class="admin-btn-delete">${Number(u.activo) ? 'Desactivar' : 'Activar'}</button>
            </div>
        `,
        )
        .join('') || `<p class="admin-empty-text">No hay usuarios en MySQL o no hubo conexión.</p>`;

    modal.innerHTML = window.gdHTML(
      `
            <div class="admin-modal-card">
                <div class="admin-modal-header">
                    <h3 class="admin-modal-title">Administración de usuarios</h3>
                    <button type="button" id="btnCerrarPestanaUsuarios" class="admin-btn-close">Cerrar</button>
                </div>
                <div id="gdFormUsuarios">
                <div class="gd-cupo">Administradores activos <b>${lista.filter(u => u.rol === 'administrador' && Number(u.activo)).length} de 3</b></div>
                <div class="admin-create-grid">
                    <input type="text" id="nuevoUsuarioNombre" placeholder="Nombre de usuario" class="admin-input-dark" />
                    <input type="password" id="nuevoUsuarioClave" placeholder="Clave inicial (15 o más)" class="admin-input-dark" />
                    <select id="nuevoUsuarioRol" class="admin-input-dark">
                        <option value="usuario">usuario</option>
                        <option value="lector">lector</option>
                        <option value="administrador">administrador</option>
                    </select>
                    <button type="button" id="btnCrearUsuarioAdmin" class="admin-btn-create">Crear</button>
                </div>
                <label class="gd-revalidar" hidden>Tu contraseña de administrador
                    <input type="password" id="gdClaveAdmin" autocomplete="current-password" class="admin-input-dark" />
                </label>
                <p id="gdAvisoAlta" role="status"></p>
                <div class="admin-list-scroll">${itemsHtml}</div>
                </div>
                <div id="gdAltaQr" hidden>
                  <h4>Vincular autenticador de <strong></strong></h4>
                  <p>La persona que usará esta cuenta debe escanear el QR con su autenticador. El QR vence en 5 minutos. Evita compartirlo o guardarlo.</p>
                  <canvas aria-label="Código QR privado para vincular la cuenta"></canvas>
                  <label for="gdCodigoAlta">Código del teléfono de la cuenta nueva</label>
                  <input id="gdCodigoAlta" type="text" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="off" />
                  <p role="alert"></p>
                  <div><button id="gdCancelarAlta" type="button" class="admin-btn-close">Cancelar</button>
                  <button id="gdConfirmarAlta" type="button" class="admin-btn-create">Confirmar y crear</button></div>
                </div>
            </div>
        `,
      modal.tagName,
    );

    document.body.appendChild(modal);

    modal.querySelectorAll('[data-edit-user]').forEach((input, i) => {
      input.value = lista[i].usuario_cedula;
      input.title = lista[i].rol;
    });
    const crear = modal.querySelector('#btnCrearUsuarioAdmin');
    const rolNuevo = modal.querySelector('#nuevoUsuarioRol');
    const claveActual = modal.querySelector('#gdClaveAdmin');
    const mensaje = modal.querySelector('#gdAvisoAlta');
    const vista = modal.querySelector('#gdFormUsuarios');
    const panel = modal.querySelector('#gdAltaQr');
    const codigo = modal.querySelector('#gdCodigoAlta');
    const confirmar = modal.querySelector('#gdConfirmarAlta');
    const cancelar = modal.querySelector('#gdCancelarAlta');
    const cerrar = modal.querySelector('#btnCerrarPestanaUsuarios');
    const activos = lista.filter((u) => Number(u.activo) && u.rol === 'administrador').length;
    let ticket = '';
    let timer;
    function actualizarRol() {
      const admin = rolNuevo.value === 'administrador';
      const lleno = admin && activos >= 3;
      mensaje.textContent = lleno
        ? 'Ya hay tres administradores activos. Desactiva una cuenta que no se utilice o elige otro rol.'
        : admin ? 'La persona nueva debe tener su teléfono a mano para escanear el QR.' : '';
      claveActual.parentElement.hidden = !admin || lleno;
      claveActual.value = '';
      crear.textContent = admin ? 'Generar QR' : 'Crear';
      crear.disabled = lleno;
    }
    rolNuevo.onchange = actualizarRol;
    actualizarRol();

    function limpiarAlta(anular) {
      clearTimeout(timer);
      const anterior = ticket;
      ticket = '';
      codigo.value = '';
      panel.hidden = true;
      vista.hidden = false;
      panel.querySelector('canvas').width = 1;
      if (anular && anterior) {
        fetchConTimeout('/api/usuarios/alta/cancelar', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket: anterior }),
        }).catch(() => {});
      }
    }
    cerrar.onclick = () => { limpiarAlta(true); modal.remove(); };
    cancelar.onclick = () => { limpiarAlta(true); actualizarRol(); crear.focus(); };

    function mostrarQR(data) {
      const canvas = panel.querySelector('canvas');
      const n = data.qr.length;
      const escala = 5;
      canvas.width = canvas.height = (n + 8) * escala;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'black';
      data.qr.forEach((fila, y) => {
        for (let x = 0; x < n; x++)
          if (fila[x] === '1') ctx.fillRect((x + 4) * escala, (y + 4) * escala, escala, escala);
      });
      ticket = data.ticket;
      panel.querySelector('strong').textContent = data.usuario;
      panel.querySelector('[role="alert"]').textContent = '';
      vista.hidden = true;
      panel.hidden = false;
      codigo.focus();
      timer = setTimeout(() => {
        limpiarAlta(true);
        mensaje.textContent = 'El QR venció. Genera uno nuevo para continuar.';
      }, 300000);
    }
    async function terminar(alta) {
      limpiarAlta(false);
      invalidarCacheUsuarios();
      modal.remove();
      await window.abrirPestanaUnicaUsuariosAdmin(true);
      alert(alta ? 'Administrador creado. Para ingresar espera al siguiente código y cambia la clave inicial.'
        : 'Usuario creado. Deberá cambiar su clave al ingresar.');
    }

    confirmar.onclick = async () => {
      const aviso = panel.querySelector('[role="alert"]');
      if (!ticket || confirmar.disabled) return;
      if (!/^\d{6}$/.test(codigo.value.trim())) {
        aviso.textContent = 'Ingresa los seis dígitos de la aplicación.';
        return;
      }
      confirmar.disabled = cancelar.disabled = cerrar.disabled = true;
      try {
        const r = await fetchConTimeout('/api/usuarios/alta/confirmar', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket, codigo: codigo.value.trim() }),
        });
        const datos = await r.json();
        if (r.status === 201) return terminar(true);
        if (r.status === 422) {
          aviso.textContent = datos.mensaje;
          codigo.value = '';
          codigo.focus();
        } else {
          limpiarAlta(true);
          mensaje.textContent = datos.mensaje || 'No se pudo confirmar el alta.';
        }
      } catch {
        aviso.textContent = 'No se recibió respuesta. Revisa la lista de usuarios antes de repetir el alta.';
      } finally {
        confirmar.disabled = cancelar.disabled = cerrar.disabled = false;
      }
    };
    codigo.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); confirmar.click(); }
    };
    crear.onclick = async () => {
      if (crear.disabled || !esAdminSeguro()) return;
      const usuario = modal.querySelector('#nuevoUsuarioNombre').value.trim();
      const clave = modal.querySelector('#nuevoUsuarioClave');
      const rol = rolNuevo.value;
      if (!usuario || !clave.value) {
        mensaje.textContent = 'Ingresa el usuario y su contraseña inicial.';
        return;
      }
      if (rol === 'administrador' && !claveActual.value) {
        mensaje.textContent = 'Confirma tu contraseña de administrador para generar el QR.';
        claveActual.focus();
        return;
      }
      crear.disabled = cerrar.disabled = rolNuevo.disabled = true;
      try {
        const payload = { usuario_cedula: usuario, contrasena: clave.value, rol, activo: 1 };
        if (rol === 'administrador') payload.claveAdmin = claveActual.value;
        const result = await enviarUsuarioMysql('POST', payload);
        if (!result.ok) {
          mensaje.textContent = result.motivo;
          return;
        }
        clave.value = '';
        if (result.data.status === 'pendiente') mostrarQR(result.data);
        else await terminar(false);
      } finally {
        claveActual.value = '';
        crear.disabled = cerrar.disabled = rolNuevo.disabled = false;
      }
    };

    modal.querySelectorAll('[data-save-idx]').forEach((btn) => {
      btn.onclick = async () => {
        if (!esAdminSeguro()) {
          return alert('⚠ Solo el administrador puede editar usuarios.');
        }
        const idx = parseInt(btn.getAttribute('data-save-idx'), 10);
        const item = usuariosMysqlCache[idx];
        if (!item) return;

        if (!item.id) {
          return alert('⚠ El usuario no tiene ID en MySQL.');
        }

        const uInput = modal.querySelector(`[data-edit-user="${idx}"]`);
        const pInput = modal.querySelector(`[data-edit-pass="${idx}"]`);
        const usuario_cedula = (uInput?.value || '').trim();
        const contrasena = pInput?.value || '';

        if (!usuario_cedula) return alert('El nombre de usuario no puede ir vacío.');
        if (!contrasena) return alert('La contraseña no puede ir vacía.');

        const viejoNombre = item.usuario_cedula || item.usuario;
        const payload = {
          usuario_cedula,
          correo: item.correo || `${usuario_cedula.toLowerCase().replace(/\s+/g, '')}@gestor.local`,
          contrasena,
          rol: item.rol || 'usuario',
          activo: item.activo ?? 1,
        };

        const resPut = await enviarUsuarioMysql('PUT', payload, item.id);
        if (!resPut.ok) {
          return alert(`⚠ No se pudo guardar en MySQL (${resPut.motivo}).`);
        }

        const sesionActual = obtenerSesionActivaLocal();
        if (sesionActual && (sesionActual.user === viejoNombre || sesionActual.usuario === viejoNombre)) {
          sesionActual.user = usuario_cedula;
          sesionActual.usuario = usuario_cedula;
          window.__SESION_ACTIVA__ = sesionActual;
          const seg = obtenerInstanciaSeguridad();
          if (seg && seg.sesionActual) {
            seg.sesionActual.user = usuario_cedula;
            seg.sesionActual.usuario = usuario_cedula;
          }
          window.dispatchEvent(
            new CustomEvent('seguridad:sesion-actualizada', {
              detail: { sesion: sesionActual },
            }),
          );
        }

        invalidarCacheUsuarios();
        modal.remove();
        actualizarPantallaContadores(true);
        await window.abrirPestanaUnicaUsuariosAdmin(true);
        alert('✔ Contraseña y usuario guardados en MySQL.');
      };
    });

    modal.querySelectorAll('[data-del-idx]').forEach((btn) => {
      btn.onclick = async () => {
        if (!esAdminSeguro()) {
          return alert('⚠ Solo el administrador puede eliminar usuarios.');
        }
        const idx = parseInt(btn.getAttribute('data-del-idx'), 10);
        const item = usuariosMysqlCache[idx];
        if (!item || !item.id) return;

        if (!confirm((Number(item.activo) ? '¿Desactivar ' : '¿Activar ') + item.usuario_cedula + '?')) return;

        const resDel = Number(item.activo)
          ? await enviarUsuarioMysql('DELETE', {}, item.id)
          : await enviarUsuarioMysql(
              'PUT',
              { usuario_cedula: item.usuario_cedula, rol: item.rol, activo: 1 },
              item.id,
            );
        if (!resDel.ok) {
          return alert(`⚠ No se pudo cambiar el estado (${resDel.motivo}).`);
        }

        invalidarCacheUsuarios();
        modal.remove();
        await window.abrirPestanaUnicaUsuariosAdmin(true);
        alert('✔ Estado actualizado.');
      };
    });
  };

  const inicializarPanelAdmin = () => {
    actualizarPantallaContadores(true);
    if (esAdminSeguro()) {
      cargarUsuariosDesdeMysql({ forzarRed: false });
    }
  };

  window.addEventListener('seguridad:sesion-actualizada', inicializarPanelAdmin);
  window.addEventListener('seguridad:listo', inicializarPanelAdmin);

  document.addEventListener('DOMContentLoaded', () => {
    const seg = obtenerInstanciaSeguridad();
    if (seg && typeof seg.esperarSesion === 'function') {
      seg.esperarSesion().finally(inicializarPanelAdmin);
    } else {
      inicializarPanelAdmin();
    }
  });

  window.addEventListener('pageshow', () => {
    actualizarPantallaContadores(false);
  });
})();
