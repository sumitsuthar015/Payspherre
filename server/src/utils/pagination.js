// Reusable page/limit pagination helpers with backward-compatible response headers.
export function parsePagination(query = {}, { defaultLimit = 50, maxLimit = 100 } = {}) {
  const rawPage = Number(query.page);
  const rawLimit = Number(query.limit);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(maxLimit, rawLimit) : defaultLimit;
  return { page, limit, skip: (page - 1) * limit };
}

export function setPaginationHeaders(res, { page, limit, total, count }) {
  const hasMore = typeof total === 'number' ? page * limit < total : count === limit;
  res.setHeader('X-Page', String(page));
  res.setHeader('X-Limit', String(limit));
  if (typeof total === 'number') res.setHeader('X-Total-Count', String(total));
  res.setHeader('X-Has-More', hasMore ? 'true' : 'false');
}
