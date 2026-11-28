import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Queue } from '@flash/shared';
import { confirm, redis } from './redis';

// "fake" = the old synchronous fake payment. "webhook" = pay later, confirmed by a signed webhook.
export const paymentMode = process.env.PAYMENT_MODE === 'webhook' ? 'webhook' : 'fake';
const WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET ?? 'dev-webhook-secret';

type WebhookEvent = {
  event?: string;
  payload?: { payment?: { entity?: { id?: string; order_id?: string } } };
};

// Simulated "create order". A real integration would call Razorpay's Orders API here
// (with receipt = idempotencyKey) and return the order id it gives back.
export async function createPaymentOrder(userId: string, idempotencyKey: string): Promise<string> {
  const orderId = `order_${randomBytes(8).toString('hex')}`;
  await redis.set(`pay:order:${orderId}`, JSON.stringify({ userId, idempotencyKey }), 'EX', 3600);
  return orderId;
}

function validSignature(raw: string, signature: unknown): boolean {
  if (typeof signature !== 'string') return false;
  const expected = createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function webhookRoutes(app: FastifyInstance, opts: { getQueue: () => Promise<Queue> }) {
  // Keep the raw body as a string: the signature covers the exact bytes that were sent.
  // This parser only applies to routes inside this plugin.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    done(null, body);
  });

  app.post('/webhooks/razorpay', async (req, reply) => {
    const raw = req.body as string;
    if (!validSignature(raw, req.headers['x-razorpay-signature'])) {
      return reply.code(400).send({ error: 'bad signature' });
    }

    let evt: WebhookEvent;
    try {
      evt = JSON.parse(raw) as WebhookEvent;
    } catch {
      return reply.code(400).send({ error: 'bad json' });
    }

    // Only a captured payment confirms an order. payment.failed can be followed by a
    // payment.captured (for example a UPI retry), so failure events are ignored here and
    // the reaper frees the stock if the reservation expires.
    if (evt.event !== 'payment.captured') return reply.send({ ignored: evt.event ?? 'unknown' });

    const orderId = evt.payload?.payment?.entity?.order_id;
    if (!orderId) return reply.code(400).send({ error: 'no order_id' });

    const stored = await redis.get(`pay:order:${orderId}`);
    if (!stored) return reply.send({ ignored: 'unknown order' }); // 2xx so the sender does not retry forever
    const { userId, idempotencyKey } = JSON.parse(stored) as { userId: string; idempotencyKey: string };

    // confirm() succeeds only once, so a repeated event is harmless.
    if (!(await confirm(idempotencyKey))) {
      const state = await redis.get(`idem:${idempotencyKey}`);
      if (state !== 'CONFIRMED') {
        console.error('PAID BUT RESERVATION LOST, refund needed', { orderId, idempotencyKey });
      }
      return reply.send({ ok: true, confirmed: false });
    }

    const queue = await opts.getQueue();
    await queue.publish({ userId, idempotencyKey });
    return reply.send({ ok: true, confirmed: true });
  });
}