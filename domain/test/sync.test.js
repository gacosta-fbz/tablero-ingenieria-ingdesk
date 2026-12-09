// La copia de domain/ que usa el frontend (frontend/public/js/domain) se
// publica tal cual en Netlify. Esta prueba avisa si alguien cambió
// domain/*.js y olvidó correr `npm run sync:domain`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const origen = path.join(raiz, "domain");
const copia = path.join(raiz, "frontend", "public", "js", "domain");

test("frontend/public/js/domain está sincronizado con domain/ (si falla: npm run sync:domain)", () => {
  assert.ok(existsSync(copia), "falta frontend/public/js/domain — corre npm run sync:domain");
  for (const archivo of readdirSync(origen).filter((f) => f.endsWith(".js"))) {
    const a = readFileSync(path.join(origen, archivo), "utf8");
    const b = existsSync(path.join(copia, archivo)) ? readFileSync(path.join(copia, archivo), "utf8") : null;
    assert.equal(b, a, `${archivo} está desactualizado en el frontend`);
  }
});
