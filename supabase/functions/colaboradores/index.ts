// Única función de servidor (Edge Function) de todo el proyecto. Todo lo
// demás (importar Sytex, tareas de auditoría, Interventoría) son funciones
// de Postgres (ver supabase/migrations/*.sql) porque son operaciones
// puramente de base de datos. Esta sí necesita una Edge Function porque
// crear una cuenta de acceso (Supabase Auth) requiere la API de
// administración, que no se puede llamar desde SQL.
//
// Cómo desplegar: Supabase → Edge Functions → "Deploy a new function" →
// nombre "colaboradores" → pega este archivo completo. No hace falta
// configurar nada más: SUPABASE_URL, SUPABASE_ANON_KEY y
// SUPABASE_SERVICE_ROLE_KEY ya están disponibles automáticamente dentro de
// toda Edge Function del proyecto.
//
// Requiere las migraciones 0003 (permiso_coordinador_interventoria) y 0004
// (permiso_apoyo_auditoria, correo_sytex).
//
// El cliente llama a esto con `supabase.functions.invoke("colaboradores", {...})`
// (ver frontend/public/js/api.js). El SDK reenvía automáticamente el token
// de quien inició sesión en el encabezado Authorization.
//
// Acciones: crear | actualizar | set_activo | reenviar_invitacion

import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

// El tablero vive en otro dominio (Netlify), así que el navegador primero
// manda una petición OPTIONS ("preflight") y solo hace el POST real si la
// respuesta trae estos encabezados. Sin esto, toda llamada desde el
// tablero falla con un error de CORS antes de llegar al código de abajo.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const FAMILIAS = ["Instalaciones", "Mantenimientos"];

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function filaPermisos(permisos: Record<string, unknown> | undefined) {
  return {
    permiso_auditor: !!permisos?.auditor,
    permiso_coordinador_auditoria: !!permisos?.coordinadorAuditoria,
    permiso_interventoria: !!permisos?.interventoria,
    permiso_coordinador_interventoria: !!permisos?.coordinadorInterventoria,
    permiso_apoyo_auditoria: !!permisos?.apoyoAuditoria,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405);

  try {
    // 1) ¿Quién llama? Un cliente "como el usuario" (lleva su token, NO la
    // llave de servicio) para preguntarle a Supabase Auth quién es.
    const authHeader = req.headers.get("Authorization") ?? "";
    const clienteComoUsuario = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: errorUsuario } = await clienteComoUsuario.auth.getUser();
    if (errorUsuario || !user) return json({ error: "No hay una sesión válida." }, 401);

    // 2) Cliente con la llave de servicio — solo se usa DESPUÉS de validar
    // el permiso, y nunca se expone al navegador.
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

    const { data: solicitante, error: errorSolicitante } = await admin
      .from("colaboradores")
      .select("activo, permiso_coordinador_auditoria, permiso_coordinador_interventoria")
      .eq("id", user.id)
      .single();
    const esCoordinador = !!solicitante?.activo &&
      (solicitante.permiso_coordinador_auditoria || solicitante.permiso_coordinador_interventoria);
    if (errorSolicitante || !esCoordinador) {
      return json({ error: "Solo un coordinador puede gestionar colaboradores." }, 403);
    }

    const cuerpo = await req.json();

    if (cuerpo.accion === "crear") {
      const { nombre, correo, pais, ciudadProvincia, familiaAuditoria, correoSytex, permisos } = cuerpo;
      if (!nombre || !correo || !pais || !ciudadProvincia) {
        return json({ error: "Completa nombre, correo, país y ciudad." }, 400);
      }
      if (familiaAuditoria && !FAMILIAS.includes(familiaAuditoria)) {
        return json({ error: "Familia de auditoría inválida." }, 400);
      }
      if (permisos?.auditor && !familiaAuditoria) {
        return json({ error: "Un auditor necesita una familia (Instalaciones o Mantenimientos)." }, 400);
      }

      // Crea la cuenta Y envía el correo de invitación en un solo paso.
      // La persona entra al enlace del correo y el frontend le muestra un
      // formulario para definir su propia contraseña (ver main.js).
      const correoNormalizado = String(correo).trim().toLowerCase();
      const { data: invitado, error: errorInvitar } = await admin.auth.admin.inviteUserByEmail(correoNormalizado);
      if (errorInvitar) {
        return json({ error: "No se pudo crear la cuenta de acceso: " + errorInvitar.message }, 400);
      }

      const { error: errorFicha } = await admin.from("colaboradores").insert({
        id: invitado.user.id,
        nombre: String(nombre).trim(),
        correo: correoNormalizado,
        pais: String(pais).trim(),
        ciudad_provincia: String(ciudadProvincia).trim(),
        familia_auditoria: familiaAuditoria || null,
        correo_sytex: correoSytex ? String(correoSytex).trim().toLowerCase() : null,
        ...filaPermisos(permisos),
      });
      if (errorFicha) {
        // Deshace la cuenta de Auth para que se pueda reintentar con el mismo correo.
        await admin.auth.admin.deleteUser(invitado.user.id).catch(() => {});
        return json({ error: "No se pudo guardar la ficha del colaborador: " + errorFicha.message }, 500);
      }

      return json({ uid: invitado.user.id });
    }

    if (cuerpo.accion === "actualizar") {
      const { uid, nombre, pais, ciudadProvincia, familiaAuditoria, correoSytex, permisos } = cuerpo;
      if (!uid || !nombre || !pais || !ciudadProvincia) return json({ error: "Faltan datos." }, 400);
      if (familiaAuditoria && !FAMILIAS.includes(familiaAuditoria)) {
        return json({ error: "Familia de auditoría inválida." }, 400);
      }
      if (permisos?.auditor && !familiaAuditoria) {
        return json({ error: "Un auditor necesita una familia (Instalaciones o Mantenimientos)." }, 400);
      }
      const nuevos = filaPermisos(permisos);
      // Evita que alguien se quite a sí mismo el acceso de coordinador por error.
      if (uid === user.id && !nuevos.permiso_coordinador_auditoria && !nuevos.permiso_coordinador_interventoria) {
        return json({ error: "No puedes quitarte a ti mismo el permiso de coordinador." }, 400);
      }
      const { error } = await admin
        .from("colaboradores")
        .update({
          nombre: String(nombre).trim(),
          pais: String(pais).trim(),
          ciudad_provincia: String(ciudadProvincia).trim(),
          familia_auditoria: familiaAuditoria || null,
          correo_sytex: correoSytex ? String(correoSytex).trim().toLowerCase() : null,
          ...nuevos,
          actualizado_en: new Date().toISOString(),
        })
        .eq("id", uid);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true });
    }

    if (cuerpo.accion === "set_activo") {
      const { uid, activo } = cuerpo;
      if (!uid || typeof activo !== "boolean") return json({ error: "Faltan datos." }, 400);
      if (uid === user.id && !activo) return json({ error: "No puedes desactivarte a ti mismo." }, 400);

      const { error } = await admin
        .from("colaboradores")
        .update({ activo, actualizado_en: new Date().toISOString() })
        .eq("id", uid);
      if (error) return json({ error: error.message }, 500);

      return json({ ok: true });
    }

    if (cuerpo.accion === "reenviar_invitacion") {
      const { uid } = cuerpo;
      const { data: ficha } = await admin.from("colaboradores").select("correo").eq("id", uid).single();
      if (!ficha) return json({ error: "Colaborador no encontrado." }, 404);
      // Para alguien que ya aceptó la invitación, inviteUserByEmail falla;
      // en ese caso se le manda un correo para restablecer la contraseña.
      const { error: errorInvitar } = await admin.auth.admin.inviteUserByEmail(ficha.correo);
      if (errorInvitar) {
        const { error: errorRecuperar } = await clienteComoUsuario.auth.resetPasswordForEmail(ficha.correo);
        if (errorRecuperar) return json({ error: errorRecuperar.message }, 400);
        return json({ ok: true, tipo: "recuperacion" });
      }
      return json({ ok: true, tipo: "invitacion" });
    }

    return json({ error: "Acción desconocida." }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Error inesperado." }, 500);
  }
});
