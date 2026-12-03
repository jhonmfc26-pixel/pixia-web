import { NextRequest, NextResponse } from 'next/server'
import { sendTeamAlert } from '@/lib/email'
import { validateWebhookSignature, fetchTransactionStatus } from '@/lib/wompi'
import { applyVerifiedTransaction } from '@/lib/paymentSync'

export const runtime = 'edge'

export async function POST(req: NextRequest) {
  let payload: {
    event?: string
    data?: { transaction?: {
      id?: string
      reference?: string
      status?: string
      amount_in_cents?: number
      payment_method_type?: string
      finalized_at?: string
    } }
    timestamp?: number
    signature?: { checksum?: string; properties?: string[] }
    environment?: string
  }

  try {
    payload = await req.json()
  } catch (err) {
    console.error('[webhook] Payload inválido:', err)
    return NextResponse.json({ error: 'Payload inválido' }, { status: 400 })
  }

  // 1. Validar firma HMAC
  const isValid = await validateWebhookSignature({
    signature: payload.signature,
    timestamp: payload.timestamp,
    data: payload.data as Record<string, unknown> | undefined,
  })

  if (!isValid) {
    console.error('[webhook] Firma inválida - posible webhook falso')
    // O un aviso falso, o WOMPI_EVENTS_SECRET no coincide con el de Wompi (y
    // ningún pago se confirmaría por aquí). Como mucho un aviso por hora.
    await sendTeamAlert('Aviso de Wompi con firma inválida', [
      'Llegó al webhook un aviso de pago con la firma inválida y se rechazó.',
      'Si es un aviso falso, no hay que hacer nada. Si sigue pasando con pagos reales, revisa que WOMPI_EVENTS_SECRET sea el «Secreto de eventos» del panel de Wompi (mismo ambiente: sandbox o producción).',
    ], { dedupeKey: `firma/${hourKey()}` })
    return NextResponse.json({ error: 'Firma inválida' }, { status: 401 })
  }

  // 2. Solo procesar transaction.updated
  if (payload.event !== 'transaction.updated') {
    console.log('[webhook] Evento ignorado:', payload.event)
    return NextResponse.json({ received: true }, { status: 200 })
  }

  const transaction = payload.data?.transaction
  if (!transaction?.reference || !transaction?.id || !transaction?.status) {
    console.error('[webhook] Datos de transacción incompletos')
    return NextResponse.json({ error: 'Datos incompletos' }, { status: 400 })
  }

  // 3. Verificar status real con la API de Wompi (defense in depth)
  const verified = await fetchTransactionStatus(transaction.id)
  if (!verified) {
    console.error('[webhook] No se pudo verificar transacción con Wompi:', transaction.id)
    // Wompi caído, o la llave privada / WOMPI_API_URL mal puestas. Wompi
    // reintenta y el barrido también, pero si dura, ningún pago se confirma.
    await sendTeamAlert('No se pudo consultar un pago en Wompi', [
      // Mismo texto en toda la hora: Resend rechaza la misma clave con otro contenido.
      'La API de Wompi no respondió al verificar un aviso de pago (el detalle queda en los logs del servidor).',
      'Si pasa una vez, Wompi y el barrido lo reintentan solos. Si se repite, revisa WOMPI_PRIVATE_KEY y WOMPI_API_URL en /admin/lanzamiento y el estado de Wompi.',
    ], { dedupeKey: `wompi-api/${hourKey()}` })
    return NextResponse.json({ error: 'No se pudo verificar' }, { status: 502 })
  }

  // 4. Validar que el reference coincide
  if (verified.reference !== transaction.reference) {
    console.error('[webhook] Reference mismatch:', {
      payload: transaction.reference,
      api: verified.reference,
    })
    await sendTeamAlert('Aviso de Wompi con referencia cambiada', [
      `Un aviso con firma válida dice que la transacción ${transaction.id} es del pedido ${transaction.reference}, pero Wompi la tiene a nombre de ${verified.reference}. Se rechazó.`,
      'No debería pasar nunca: revísalo en el panel de Wompi.',
    ], { dedupeKey: `referencia/${transaction.id}` })
    return NextResponse.json({ error: 'Reference mismatch' }, { status: 400 })
  }

  // 5. Aplicar al pedido (misma lógica que la página de confirmación y el barrido).
  const result = await applyVerifiedTransaction(verified)
  return NextResponse.json(result.body, { status: result.status })
}

/** Una clave por hora: el mismo aviso se manda como mucho una vez por hora. */
function hourKey(): string {
  return new Date().toISOString().slice(0, 13)
}
