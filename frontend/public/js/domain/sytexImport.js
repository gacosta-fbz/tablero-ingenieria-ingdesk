// Lógica para interpretar el export CSV de Sytex y decidir qué escribir en
// `formularios/{codigo}` sin borrar lo que ya existe (ver docs/DATA-MODEL.md §2.1).

export const ESTADOS_SYTEX = Object.freeze({
  ENVIADO: "Enviado",
  APROBADO: "Aprobado",
  CANCELADO: "Cancelado",
});

/**
 * Deriva la familia de auditoría a partir del nombre de la Plantilla.
 * Confirmado con el usuario: solo dos familias, "Instalaciones" y
 * "Mantenimientos", según el prefijo "Ops - X - ..." de la plantilla.
 *
 * @param {string} plantilla
 * @returns {"Instalaciones"|"Mantenimientos"|null}
 */
export function derivarFamilia(plantilla) {
  if (!plantilla) return null;
  const texto = plantilla.toLowerCase();
  if (texto.includes("instalaciones")) return "Instalaciones";
  if (texto.includes("mantenimientos")) return "Mantenimientos";
  return null;
}

/**
 * Parser de CSV minimalista pero correcto frente a RFC 4180: soporta campos
 * entre comillas dobles con comas y saltos de línea embebidos, y comillas
 * escapadas como "".
 *
 * @param {string} texto contenido completo del CSV
 * @returns {string[][]} filas de celdas (incluye la fila de encabezado en [0])
 */
export function parsearCSV(texto) {
  const filas = [];
  let fila = [];
  let celda = "";
  let dentroDeComillas = false;
  // Normalizar fin de línea para no depender del SO del export.
  const s = texto.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (dentroDeComillas) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          celda += '"';
          i++;
        } else {
          dentroDeComillas = false;
        }
      } else {
        celda += c;
      }
    } else if (c === '"') {
      dentroDeComillas = true;
    } else if (c === ",") {
      fila.push(celda);
      celda = "";
    } else if (c === "\n") {
      fila.push(celda);
      filas.push(fila);
      fila = [];
      celda = "";
    } else {
      celda += c;
    }
  }
  // última celda/fila si el archivo no termina en salto de línea
  if (celda.length > 0 || fila.length > 0) {
    fila.push(celda);
    filas.push(fila);
  }
  return filas.filter((f) => !(f.length === 1 && f[0] === ""));
}

/**
 * Convierte las filas crudas del CSV (con encabezado) en objetos usando los
 * nombres de columna de Sytex que nos interesan.
 *
 * @param {string[][]} filas salida de parsearCSV
 * @returns {Array<Record<string,string>>}
 */
export function filasACampos(filas) {
  if (filas.length === 0) return [];
  const encabezado = filas[0];
  return filas.slice(1).map((fila) => {
    const obj = {};
    encabezado.forEach((nombreCol, idx) => {
      obj[nombreCol] = fila[idx] ?? "";
    });
    return obj;
  });
}

/**
 * Convierte una fecha de Sytex a milisegundos epoch. Acepta, en este orden:
 *
 * 1. ISO 8601 con zona horaria explícita (`2026-08-11T03:00:00.000Z` o con
 *    offset `+00:00`).
 * 2. ISO 8601 "fecha y hora" SIN zona (`2026-08-11T03:00:00`) — lo que
 *    produce xlsxCliente.js al leer una celda de fecha real de Excel.
 * 3. Solo fecha (`2026-08-11`) — medianoche.
 * 4. `DD/MM/AAAA[ HH:mm[:ss]]` (locale es-CO), por si llega un CSV.
 *
 * Las fechas sin zona (2, 3 y 4) son la hora de pared con la que Sytex
 * exporta, y se interpretan en `zonaHoraria` (por defecto Colombia). Antes se
 * tomaban como UTC, lo que corría las horas 5 h: las duraciones salían
 * bien, pero no "hoy", las horas mostradas ni la comparación con el reloj
 * real (atrasos, pausas).
 *
 * @param {string|null|undefined} valor
 * @param {string} [zonaHoraria] zona IANA en la que exporta Sytex
 * @returns {number|null} ms epoch, o null si viene vacío o no se pudo parsear
 */
export function parsearFechaSytex(valor, zonaHoraria = ZONA_SYTEX_POR_DEFECTO) {
  if (valor == null) return null;
  const texto = String(valor).trim();
  if (texto === "") return null;

  const conZonaExplicita = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
  if (conZonaExplicita.test(texto)) {
    const ms = Date.parse(texto);
    if (!Number.isNaN(ms)) return ms;
  }

  const isoSinZona = texto.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/);
  if (isoSinZona) {
    const [, yyyy, mm, dd, hh, min, ss] = isoSinZona.map(Number);
    return horaDePared(yyyy, mm, dd, hh, min, ss, zonaHoraria);
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
    const [yyyy, mm, dd] = texto.split("-").map(Number);
    return horaDePared(yyyy, mm, dd, 0, 0, 0, zonaHoraria);
  }

  const ddmmaaaa = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (ddmmaaaa) {
    const [, dd, mm, yyyy, hh = "0", min = "0", ss = "0"] = ddmmaaaa;
    return horaDePared(Number(yyyy), Number(mm), Number(dd), Number(hh), Number(min), Number(ss), zonaHoraria);
  }

  const generico = Date.parse(texto);
  return Number.isNaN(generico) ? null : generico;
}

export const ZONA_SYTEX_POR_DEFECTO = "America/Bogota";

/** Diferencia (ms) entre la hora de pared en `zona` y UTC en el instante `ms`. */
function desfaseZona(ms, zona) {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zona, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(ms)).filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)])
  );
  return Date.UTC(partes.year, partes.month - 1, partes.day, partes.hour, partes.minute, partes.second) - ms;
}

/** Instante (ms epoch) en que en `zona` el reloj marca esa fecha y hora. */
export function horaDePared(yyyy, mm, dd, hh, min, ss, zona = ZONA_SYTEX_POR_DEFECTO) {
  const comoUtc = Date.UTC(yyyy, mm - 1, dd, hh, min, ss);
  let ms = comoUtc - desfaseZona(comoUtc, zona);
  ms = comoUtc - desfaseZona(ms, zona); // segunda pasada por si hay cambio de horario de por medio
  return ms;
}

/**
 * Decide qué hacer con una fila del export frente al documento existente
 * (o null si es nuevo). Es una función pura: no toca la base de datos, solo
 * calcula el "patch" a aplicar.
 *
 * Las fechas se comparan ya parseadas a ms epoch, así que da igual que el
 * export de un día formatee la fecha distinto al anterior: lo que importa
 * es si el instante cambió.
 *
 * @param {object|null} existente documento actual de `formularios/{codigo}`
 *        (con enviadoEl/aprobadoEl/canceladoEl ya en ms epoch o null)
 * @param {Record<string,string>} fila objeto de una fila del CSV (claves = columnas de Sytex)
 * @returns {{accion: "crear"|"actualizar"|"sin_cambios", patch?: object}}
 */
export function planearUpsert(existente, fila) {
  const codigo = fila["Código"];
  const plantilla = fila["Plantilla"] || "";
  const nuevo = {
    codigo,
    plantilla,
    familia: derivarFamilia(plantilla),
    proyecto: fila["Proyecto"] || "",
    tarea: fila["Tarea"] || "",
    estadoSytex: fila["Estado"] || "",
    enviadoEl: parsearFechaSytex(fila["Enviado el"]),
    aprobadoEl: parsearFechaSytex(fila["Aprobado el"]),
    canceladoEl: parsearFechaSytex(fila["Cancelado el"]),
    revisadoPor: fila["Revisado por"] || null,
    aprobadoPor: fila["Aprobado por"] || null,
  };

  if (!existente) {
    return { accion: "crear", patch: nuevo };
  }

  const camposComparables = [
    "estadoSytex",
    "enviadoEl",
    "aprobadoEl",
    "canceladoEl",
    "revisadoPor",
    "aprobadoPor",
  ];
  const patch = {};
  let huboCambio = false;
  for (const campo of camposComparables) {
    if ((existente[campo] ?? null) !== (nuevo[campo] ?? null)) {
      patch[campo] = nuevo[campo];
      huboCambio = true;
    }
  }

  if (!huboCambio) {
    return { accion: "sin_cambios" };
  }
  return { accion: "actualizar", patch };
}
