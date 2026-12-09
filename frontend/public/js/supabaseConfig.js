// Reemplazar con los valores reales de tu proyecto Supabase:
// Supabase → ⚙️ Project Settings → API → "Project URL" y "anon public" key.
// No es un secreto (es público en cualquier app web de Supabase); lo que
// protege los datos son las políticas RLS (ver supabase/migrations/*.sql),
// no esto. NUNCA pongas aquí la "service_role" key.
export const supabaseConfig = {
  url: "REEMPLAZAR",
  anonKey: "REEMPLAZAR",
};
