export function audit(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  return [...new Set(rows.flatMap((r) => Object.keys(r || {})))]
    .filter((k) => !/(^id$|_id$|^source_id$)/i.test(k))
    .map((key) => {
      const values = rows
        .map((row) => row?.[key])
        .filter(
          (x) =>
            typeof x === 'number' ||
            (typeof x === 'string' &&
              /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(x.trim())),
        )
        .map(Number)
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
      const count = values.length;
      if (!count) return null;
      return {
        key,
        count,
        excluded: rows.length - count,
        min: values[0],
        median: (values[(count - 1) >> 1] + values[count >> 1]) / 2,
        max: values[count - 1],
      };
    })
    .filter(Boolean);
}
