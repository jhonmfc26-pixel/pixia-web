/**
 * Vigilancia del generador de PDF, desde Cloudflare (cada 15 minutos).
 *
 * El 4 de diciembre de 2026 venció el crédito de prueba de Google Cloud: se
 * apagaron el contenedor y el barrido de Cloud Scheduler, y durante 4 días
 * ningún PDF se generó sin que nadie se enterara. La alerta de fallos la
 * manda el propio contenedor, así que si el contenedor cae, nadie avisa.
 *
 * Esto corre en el Worker de Cloudflare, fuera de Google Cloud, y avisa al
 * equipo si:
 * 1. el contenedor no responde a /health, o
 * 2. hay pedidos pagados cuyo PDF lleva más de 30 minutos sin salir (el
 *    barrido pasa cada 5 minutos y un álbum tarda 1 o 2).
 *
 * Los avisos no se repiten: el del contenedor, como mucho cada 6 horas; el
 * de los pedidos, una vez al día por cada grupo de pedidos atascados.
 */
import { supabaseAdmin } from '@/lib/supabase'
import { sendTeamAlert } from '@/lib/email'

/** Cuánto puede tardar un PDF antes de avisar. */
export const STUCK_AFTER_MS = 30 * 60_000
/** Solo se miran los pedidos pagados en la última semana. */
const LOOKBACK_MS = 7 * 24 * 60 * 60_000
/** El contenedor arranca en frío (sin instancias encendidas): darle tiempo. */
const HEALTH_TIMEOUT_MS = 30_000

export interface WatchOrder { reference: string; paid_at: string | null }
export interface WatchJob { order_reference: string | null; status: string; updated_at: string }
export interface StuckOrder { reference: string; state: string; since: string }

const STATE: Record<string, string> = {
  pendiente: 'en cola',
  error_generacion: 'con error, esperando reintento',
  generando_pdf: 'generándose',
}

/**
 * Pedidos pagados cuyo PDF no ha salido después de `graceMs`. Cuenta desde
 * el último movimiento: el pago o el último cambio del trabajo en la cola
 * (así un «Reintentar» del admin vuelve a dar 30 minutos). Los que ya tienen
 * PDF o están en «fallo» (de esos avisa el contenedor) no cuentan.
 */
export function stuckOrders(orders: WatchOrder[], jobs: WatchJob[], now: number, graceMs = STUCK_AFTER_MS): StuckOrder[] {
  const byRef = new Map(jobs.filter(j => j.order_reference).map(j => [j.order_reference!, j]))
  const stuck: StuckOrder[] = []
  for (const o of orders) {
    if (!o.paid_at) continue
    const job = byRef.get(o.reference)
    if (job && (job.status === 'pdf_listo' || job.status === 'fallo')) continue
    const since = Math.max(Date.parse(o.paid_at), job ? Date.parse(job.updated_at) : 0)
    if (now - since <= graceMs) continue
    stuck.push({
      reference: o.reference,
      state: job ? (STATE[job.status] ?? job.status) : 'sin entrar a la cola',
      since: new Date(since).toISOString(),
    })
  }
  return stuck.sort((a, b) => a.reference.localeCompare(b.reference))
}

/** ¿Responde el contenedor? `ok` exacto en /health. */
export async function containerHealthy(base: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; detail: string }> {
  try {
    const res = await fetchImpl(new URL('/health', base), { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
    const body = (await res.text()).trim()
    if (res.ok && body === 'ok') return { ok: true, detail: 'ok' }
    return { ok: false, detail: `respondió ${res.status}` }
  } catch (err) {
    return { ok: false, detail: err instanceof Error && err.name === 'TimeoutError' ? 'no respondió en 30 segundos' : 'no se pudo conectar' }
  }
}

/** Bloque de 6 horas (UTC) para no repetir el mismo aviso. */
function sixHourBlock(now: number): string {
  const d = new Date(now)
  return `${d.toISOString().slice(0, 10)}-${Math.floor(d.getUTCHours() / 6)}`
}

async function shortHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest).slice(0, 8)).map(b => b.toString(16).padStart(2, '0')).join('')
}

const bogota = (iso: string) => new Date(iso).toLocaleString('es-CO', { timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short' })

export interface WatchResult { container: string; stuck: string[]; alerts: string[]; error?: string }

export async function watchPdfPipeline(now = Date.now(), fetchImpl: typeof fetch = fetch): Promise<WatchResult> {
  const result: WatchResult = { container: 'sin configurar', stuck: [], alerts: [] }

  // 1. El contenedor.
  const base = process.env.PDF_CONTAINER_URL
  if (base) {
    const health = await containerHealthy(base, fetchImpl)
    result.container = health.detail
    if (!health.ok) {
      await sendTeamAlert('El generador de PDF no responde', [
        `El contenedor del PDF (Google Cloud Run) ${health.detail} al revisarlo desde Cloudflare. Mientras siga así, ningún pedido pagado recibe su PDF.`,
        'Lo más común: la facturación de Google Cloud quedó desactivada (venció un crédito o falló la tarjeta) o falló un despliegue. Revisa console.cloud.google.com/billing y, en la terminal: gcloud run services describe pixia-pdf-render --region us-central1',
        'Cuando vuelva, los pedidos que quedaron en cola se generan solos en el siguiente barrido.',
      ], { dedupeKey: `contenedor/${sixHourBlock(now)}` })
      result.alerts.push('contenedor')
    }
  }

  // 2. Pedidos pagados sin PDF.
  try {
    const { data: orders, error: ordersError } = await supabaseAdmin
      .from('orders')
      .select('reference, paid_at')
      .eq('payment_status', 'approved')
      .gte('paid_at', new Date(now - LOOKBACK_MS).toISOString())
      .lte('paid_at', new Date(now - STUCK_AFTER_MS).toISOString())
    if (ordersError) throw new Error(ordersError.message)
    const refs = (orders ?? []).map(o => o.reference as string)
    let jobs: WatchJob[] = []
    if (refs.length) {
      const { data, error } = await supabaseAdmin
        .from('pdf_generation_jobs')
        .select('order_reference, status, updated_at')
        .in('order_reference', refs)
      if (error) throw new Error(error.message)
      jobs = (data ?? []) as WatchJob[]
    }
    const stuck = stuckOrders((orders ?? []) as WatchOrder[], jobs, now)
    result.stuck = stuck.map(s => s.reference)
    if (stuck.length) {
      const key = await shortHash(result.stuck.join(','))
      await sendTeamAlert(`${stuck.length === 1 ? 'Un pedido pagado lleva' : `${stuck.length} pedidos pagados llevan`} más de 30 minutos sin PDF`, [
        ...stuck.map(s => `${s.reference}: ${s.state} desde ${bogota(s.since)}.`),
        `El generador de PDF ${result.container === 'ok' ? 'responde, así que el problema es otro: revisa que el barrido esté activo (gcloud scheduler jobs list --location us-central1) y los registros (gcloud run services logs read pixia-pdf-render --region us-central1 --limit 50).' : `${result.container}: ver el aviso del contenedor.`}`,
        'Desde /admin puedes abrir cada pedido y darle «Reintentar».',
      ], { dedupeKey: `pdf-atascado/${new Date(now).toISOString().slice(0, 10)}/${key}` })
      result.alerts.push('pedidos')
    }
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err)
    console.error('[vigilancia] No se pudo revisar la cola:', result.error)
    await sendTeamAlert('No se pudo revisar la cola de PDF', [
      'La revisión automática (cada 15 minutos) no pudo leer los pedidos en la base de datos. El detalle queda en los registros del Worker de Cloudflare.',
    ], { dedupeKey: `vigilancia-db/${sixHourBlock(now)}` })
    result.alerts.push('base de datos')
  }

  return result
}
