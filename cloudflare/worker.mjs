// Punto de entrada del Worker de Pixia: la web de OpenNext (fetch) más una
// tarea programada (scheduled) que revisa el generador de PDF cada 15
// minutos. Ver lib/pdfWatch.ts.
//
// La tarea llama a la ruta /api/cron/vigilancia del mismo Worker por dentro
// (sin pasar por internet ni por Cloudflare Access), así usa el mismo código
// y la misma configuración que la web.
import handler from '../.open-next/worker.js'

export default {
  fetch: handler.fetch,

  async scheduled(controller, env, ctx) {
    const req = new Request('https://pixiaa.com/api/cron/vigilancia', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.PDF_CONTAINER_SECRET ?? ''}` },
    })
    ctx.waitUntil(
      handler.fetch(req, env, ctx).then(async (res) => {
        if (!res.ok) console.error('[vigilancia] respondió', res.status, await res.text())
      }),
    )
  },
}

// Clases que OpenNext exporta (no se usan en Pixia, pero wrangler las espera
// si algún día se activa la caché de OpenNext).
export { DOQueueHandler, DOShardedTagCache, BucketCachePurge } from '../.open-next/worker.js'
