/** Only return paths inside the app. Preserve OAuth query parameters verbatim. */
export function loginTarget(next: string | null) {
  if (!next || !next.startsWith('/') || next.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(next)) return '/';
  return next;
}

export function accountScope(userId: string, tenantId: string) {
  return encodeURIComponent(userId) + ':' + encodeURIComponent(tenantId);
}
