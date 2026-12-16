export type LabelPoint = { code: string; x: number; y: number };

/** Nur vollständige, eindeutige Codes im Plan. Raumzahlen dürfen keine Türen erzeugen. */
export function uniqueLabels(labels: LabelPoint[]) {
  const hits = new Map<string, LabelPoint | null>();
  for (const point of labels) {
    const code = point.code.trim().toUpperCase();
    if (!code || code.length > 60 || !/[A-Z]/.test(code) || !/\d/.test(code)) continue;
    if (hits.has(code) || !(point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)) hits.set(code, null);
    else hits.set(code, { ...point, code });
  }
  return [...hits.values()].filter((p): p is LabelPoint => p !== null);
}
