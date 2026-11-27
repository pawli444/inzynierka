import { z } from 'zod';
import { api } from './http';

export const adminUserRole = z.enum(['CLIENT', 'ADMIN', 'COURIER']);
const adminUser = z.object({
  id: z.uuid(),
  email: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  role: adminUserRole,
  emailVerified: z.boolean(),
  isActive: z.boolean(),
});
export type AdminUser = z.infer<typeof adminUser>;
export async function getAdminUsers(
  params: { page: number; role?: string; isActive?: string; limit?: number },
  signal?: AbortSignal,
) {
  return z
    .object({
      data: z.array(adminUser),
      meta: z.object({ totalPages: z.int().nonnegative(), total: z.int().nonnegative() }),
    })
    .parse((await api.get('/admin/users', { params, signal })).data);
}
export async function updateAdminUser({ id, isActive }: { id: string; isActive: boolean }) {
  return adminUser.parse((await api.patch(`/admin/users/${id}`, { isActive })).data.data);
}
