// Parseo del export de Sytex (.xlsx) directamente en el navegador, usando
// SheetJS desde CDN. Solo las filas que cambiaron (ya calculado aquí, con
// domain/sytexImport.js#planearUpsert) viajan después a la función de
// Postgres `importar_sytex_lote` — ver frontend/public/js/api.js.
const SHEETJS_VERSION = "0.18.5";

let xlsxModuloPromesa = null;
function cargarXLSX() {
  if (!xlsxModuloPromesa) {
    xlsxModuloPromesa = import(`https://cdn.jsdelivr.net/npm/xlsx@${SHEETJS_VERSION}/+esm`);
  }
  return xlsxModuloPromesa;
}

/**
 * Lee un archivo .xlsx y devuelve filas crudas (array de arrays, con el
 * encabezado en la posición 0) — el mismo formato que produce
 * `domain/sytexImport.js#parsearCSV`, para poder pasarlo tal cual a
 * `filasACampos`.
 *
 * Las celdas de fecha reales de Excel se formatean como ISO "sin zona"
 * (`AAAA-MM-DDTHH:mm:ss`), que es justo el formato que
 * `parsearFechaSytex` sabe interpretar de forma explícita (ver el
 * comentario de esa función en domain/sytexImport.js).
 *
 * @param {File} archivo
 * @returns {Promise<string[][]>}
 */
export async function filasDesdeXlsx(archivo) {
  const XLSX = await cargarXLSX();
  const buffer = await archivo.arrayBuffer();
  const libro = XLSX.read(buffer, { type: "array", cellDates: true });
  const primeraHoja = libro.Sheets[libro.SheetNames[0]];
  const filas = XLSX.utils.sheet_to_json(primeraHoja, {
    header: 1,
    raw: false,
    defval: "",
    dateNF: 'yyyy-mm-dd"T"hh:mm:ss',
  });
  // sheet_to_json puede devolver filas más cortas que el encabezado cuando
  // las últimas celdas de una fila están vacías; normalizamos a string.
  return filas
    .filter((fila) => Array.isArray(fila) && fila.some((c) => String(c ?? "").trim() !== ""))
    .map((fila) => fila.map((c) => String(c ?? "")));
}
