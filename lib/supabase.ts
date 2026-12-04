import { createClient, type SupabaseClient } from '@supabase/supabase-js'

let client: SupabaseClient | null = null

/**
 * El cliente se crea la primera vez que se usa, no al cargar el módulo.
 * Al compilar (Next recorre las rutas para leer su configuración) los
 * secretos del Worker todavía no existen: solo están al atender peticiones.
 */
function admin(): SupabaseClient {
  if (client) return client
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error('Faltan variables de Supabase: NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY')
  }
  client = createClient(supabaseUrl, supabaseServiceKey, { auth: { persistSession: false } })
  return client
}

/**
 * Cliente Supabase con SERVICE ROLE (acceso total, solo backend).
 * Bypassea RLS. NO usar en frontend.
 */
export const supabaseAdmin: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, prop) {
    const c = admin()
    const value = Reflect.get(c, prop, c)
    return typeof value === 'function' ? value.bind(c) : value
  },
})

