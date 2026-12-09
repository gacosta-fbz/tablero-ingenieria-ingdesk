// Copia domain/ (lógica de negocio compartida, sin dependencias externas)
// hacia frontend/public/js/domain, porque los archivos estáticos servidos
// por Netlify no pueden referenciar nada fuera de la carpeta publicada.
//
// Uso: npm run sync:domain
//      (o: node scripts/sync-domain.mjs <carpeta-destino-relativa-a-la-raiz>)
//
// No edites a mano el contenido de ninguna carpeta `domain/` que no sea la
// de la raíz del repo — son generadas. Se excluyen los tests.
import { cpSync, rmSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const raiz = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const origen = path.join(raiz, "domain");

const destinoArg = process.argv[2];
if (!destinoArg) {
  console.error("Uso: node scripts/sync-domain.mjs <carpeta-destino-relativa-a-la-raiz>");
  process.exit(1);
}
const destino = path.join(raiz, destinoArg);

if (existsSync(destino)) {
  rmSync(destino, { recursive: true, force: true });
}

cpSync(origen, destino, {
  recursive: true,
  filter: (src) => !src.includes(`${path.sep}test${path.sep}`) && !src.endsWith(`${path.sep}test`),
});

console.log(`domain/ copiado a ${destino}`);
