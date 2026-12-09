import { NextResponse, type NextRequest } from 'next/server'
import { safeEqual } from '@/lib/safeEqual'
import { watchPdfPipeline } from '@/lib/pdfWatch'

export const dynamic = 'force-dynamic'

/**
 * Revisión del generador de PDF (lib/pdfWatch.ts). La llama el propio Worker
 * cada 15 minutos (cloudflare/worker.mjs, «scheduled»), por dentro, sin pasar
 * por internet. Se protege con el mismo secreto que el contenedor, por si
 * alguien la encuentra desde afuera.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.PDF_CONTAINER_SECRET
  const auth = req.headers.get('authorization')
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) return new NextResponse('No encontrado', { status: 404 })
  const result = await watchPdfPipeline()
  console.log('[vigilancia]', JSON.stringify(result))
  return NextResponse.json(result)
}
