import { z } from 'zod';
import { api } from './http';

export const notificationStatus = z.enum([
  'QUEUED',
  'SENDING',
  'SENT',
  'FAILED',
  'SKIPPED',
  'DEAD_LETTER',
]);
export type NotificationStatus = z.infer<typeof notificationStatus>;
const notification = z.object({
  id: z.uuid(),
  recipient: z.string(),
  subject: z.string(),
  transport: z.string(),
  status: notificationStatus,
  failureCode: z.string().nullable(),
  attempts: z.int().nonnegative(),
  nextAttemptAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
const path = '/admin/notifications';

export async function getAdminNotifications(
  page: number,
  status: NotificationStatus | undefined,
  signal?: AbortSignal,
) {
  return z
    .object({
      data: z.array(notification),
      meta: z.object({ limit: z.int().positive(), total: z.int().nonnegative() }),
    })
    .parse((await api.get(path, { params: { page, status }, signal })).data);
}

export async function retryNotification(id: string) {
  return z
    .object({ id: z.uuid(), status: z.literal('QUEUED') })
    .parse((await api.post(`${path}/${id}/retry`, {})).data.data);
}
