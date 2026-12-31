// Convert archive typography to readable plain text. Never interpret HTML.
export function archiveText(value) {
  if (typeof value !== 'string') return '';
  let s = value.replace(/<\/?(?:mml:)?mrow\b[^>]*>/gi, '');
  for (let i = 0; i < 5; i++) {
    const next = s.replace(
      /<(?:mml:)?m(sup|sub)\b[^>]*>\s*(<(?:mml:)?m(?:n|i|o|text)\b[^>]*>[^<]*<\/[^>]+>)\s*([\s\S]*?)<\/(?:mml:)?m\1>/gi,
      (_, op, base, arg) =>
        base + (op.toLowerCase() === 'sup' ? '^' : '_') + '(' + arg + ')',
    );
    if (next === s) break;
    s = next;
  }
  return s
    .replace(
      /<(sup|sub)\b[^>]*>([^<]*)<\/\1>/gi,
      (_, op, v) => (op.toLowerCase() === 'sup' ? '^' : '_') + '(' + v + ')',
    )
    .replace(/<(?:mml:)?mspace\b[^>]*>/gi, ' ')
    .replace(
      /<\/?(?:mml:)?(?:math|m[a-z]+|sup|sub|i|b|em|strong|span|a|italic|subscript|superscript)\b[^>]*>/gi,
      '',
    )
    .replace(/<\/?(?:p|br|div)\b[^>]*>/gi, ' ')
    .replace(
      /&(amp|lt|gt|nbsp|quot|apos);/gi,
      (_, k) =>
        ({ amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', apos: "'" })[
          k.toLowerCase()
        ],
    )
    .replace(/\^\(([-+]?\d+)\)/g, '^$1')
    .replace(/_\((.)\)/gu, '_$1')
    .replace(/\s+/g, ' ')
    .trim();
}
