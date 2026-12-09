/**
 *   RESEND_API_KEY=re_dummy npx tsx --test lib/pdfWatch.test.ts
 *
 * Vigilancia del generador de PDF: cuándo un pedido pagado cuenta como
 * atascado y cuándo el contenedor cuenta como caído.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stuckOrders, containerHealthy, STUCK_AFTER_MS } from './pdfWatch'

const NOW = Date.parse('2026-12-08T20:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

test('pedido pagado hace más de 30 min sin PDF: atascado; los que ya tienen PDF o fallaron, no', () => {
  const orders = [
    { reference: 'A', paid_at: ago(45) }, // en cola desde el pago
    { reference: 'B', paid_at: ago(45) }, // con PDF
    { reference: 'C', paid_at: ago(45) }, // en fallo: avisa el contenedor
    { reference: 'D', paid_at: ago(45) }, // nunca entró a la cola
    { reference: 'E', paid_at: ago(10) }, // recién pagado
  ]
  const jobs = [
    { order_reference: 'A', status: 'pendiente', updated_at: ago(45) },
    { order_reference: 'B', status: 'pdf_listo', updated_at: ago(40) },
    { order_reference: 'C', status: 'fallo', updated_at: ago(40) },
    { order_reference: 'E', status: 'pendiente', updated_at: ago(10) },
  ]
  const stuck = stuckOrders(orders, jobs, NOW)
  assert.deepEqual(stuck.map(s => [s.reference, s.state]), [['A', 'en cola'], ['D', 'sin entrar a la cola']])
})

test('un «Reintentar» reciente vuelve a dar 30 minutos', () => {
  const orders = [{ reference: 'A', paid_at: ago(600) }]
  assert.equal(stuckOrders(orders, [{ order_reference: 'A', status: 'pendiente', updated_at: ago(5) }], NOW).length, 0)
  assert.equal(stuckOrders(orders, [{ order_reference: 'A', status: 'pendiente', updated_at: ago(31) }], NOW).length, 1)
})

test('generándose hace más de 30 minutos también cuenta (el contenedor se colgó)', () => {
  const stuck = stuckOrders([{ reference: 'A', paid_at: ago(60) }], [{ order_reference: 'A', status: 'generando_pdf', updated_at: ago(35) }], NOW)
  assert.deepEqual(stuck.map(s => s.state), ['generándose'])
  assert.equal(STUCK_AFTER_MS, 30 * 60_000)
})

test('contenedor: solo «ok» con 200 cuenta como vivo', async () => {
  const reply = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch
  assert.deepEqual(await containerHealthy('https://pdf.test', reply(200, 'ok\n')), { ok: true, detail: 'ok' })
  assert.deepEqual(await containerHealthy('https://pdf.test', reply(503, 'not available yet')), { ok: false, detail: 'respondió 503' })
  const down = (async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
  assert.deepEqual(await containerHealthy('https://pdf.test', down), { ok: false, detail: 'no se pudo conectar' })
})
