export interface PaginationValues {
  page?: number | string;
  limit?: number | string;
  total: number | string;
}

export function paginationMeta({ page, limit, total }: PaginationValues) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const safeTotal = Math.max(0, Number(total) || 0);
  return {
    page: safePage,
    limit: safeLimit,
    total: safeTotal,
    totalPages: Math.ceil(safeTotal / safeLimit),
  };
}

export function paginatedResponse<T>(data: T[], values: PaginationValues) {
  return { data, meta: paginationMeta(values) };
}
