// One-time transition to SHA-256 inside the trusted database maintenance environment.
// query(sql, params) runs a bound D1 query and returns its D1Result. Never log rows or parameters.
export async function migrateTokenHashes(query) {
  const counts = {};
  for (const [table, column] of [['sessions', 'id'], ['invites', 'token'], ['password_resets', 'token']]) {
    counts[table] = 0;
    for (;;) {
      const { results } = await query(`SELECT ${column} AS value FROM ${table} WHERE length(${column}) = 43 LIMIT 32`);
      if (!results.length) break;
      const params = [];
      for (const { value } of results) {
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
        const digest = Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
        params.push(value, digest);
      }
      const cases = results.map(() => 'WHEN ? THEN ?').join(' ');
      const updated = await query(
        `UPDATE ${table} SET ${column} = CASE ${column} ${cases} ELSE ${column} END WHERE ${column} IN (${results.map(() => '?').join(',')})`,
        [...params, ...results.map(row => row.value)],
      );
      counts[table] += updated.meta.changes;
      if (!updated.meta.changes) throw new Error('Migration made no progress');
    }
  }
  return counts;
}
