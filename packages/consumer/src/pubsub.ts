import { z } from 'zod';

/** Body of a Pub/Sub push request. */
export const pushBodySchema = z.object({
  message: z.object({
    data: z.string().optional(),
    messageId: z.string(),
    publishTime: z.string().optional(),
    attributes: z.record(z.string(), z.string()).optional(),
  }),
  subscription: z.string().optional(),
  deliveryAttempt: z.number().optional(),
});

export type PushBody = z.infer<typeof pushBodySchema>;

export function decodeData(data: string | undefined): string {
  return Buffer.from(data ?? '', 'base64').toString('utf8');
}
