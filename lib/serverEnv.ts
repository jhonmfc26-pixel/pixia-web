/**
 * Las variables de entorno tal como las ve el código del servidor.
 *
 * En el Worker de Cloudflare, las NEXT_PUBLIC_* son variables de
 * compilación: Next las escribe dentro del código al compilar, pero solo
 * donde aparecen escritas tal cual (`process.env.NEXT_PUBLIC_X`). En
 * ejecución no están en process.env. Quien revisa la configuración leyendo
 * `env[nombre]` (el admin) las veía como faltantes aunque la web sí las
 * tuviera. Acá se leen una por una, así quedan con el valor compilado.
 */
type Env = Record<string, string | undefined>

export function serverEnv(): Env {
  return {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_WOMPI_PUBLIC_KEY: process.env.NEXT_PUBLIC_WOMPI_PUBLIC_KEY,
    NEXT_PUBLIC_R2_PUBLIC_URL: process.env.NEXT_PUBLIC_R2_PUBLIC_URL,
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  }
}
