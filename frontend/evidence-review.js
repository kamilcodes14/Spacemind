// The review set belongs to this tab. Only explicitly selected excerpts are included.
export const review = [];
export const normalize = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
export const doiOf = (s) =>
  normalize(s)
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '')
    .replace(/^doi:\s*/, '');
export function identity(p) {
  return (
    doiOf(p.doi) ||
    normalize(p.arxiv_id).replace(/v\d+$/, '') ||
    normalize(p.url) ||
    normalize(p.title)
  );
}
export function locate(text, phrase) {
  const needle = normalize(phrase);
  if (needle.length < 3) throw Error('Enter at least three characters.');
  return String(text || '')
    .split(/(?<=[.?!])\s+|\n+/)
    .filter((s) => normalize(s).includes(needle))
    .slice(0, 4);
}
export function checkRecord(p, record) {
  const title = record?.title?.[0];
  if (!title || !record?.DOI || !doiOf(p.doi))
    throw Error('Incomplete registration metadata.');
  if (doiOf(record.DOI) !== doiOf(p.doi))
    return 'DOI mismatch. Inspect the publisher record.';
  return normalize(title) === normalize(p.title)
    ? 'DOI and title match Crossref.'
    : 'DOI found, title differs. Check versions and formatting.';
}
export async function verify(p, fetcher = fetch) {
  const doi = doiOf(p.doi);
  if (!/^10\.\d{4,9}\/\S{1,240}$/.test(doi))
    throw Error('No valid DOI to look up.');
  const res = await fetcher(
    'https://api.crossref.org/works/' + encodeURIComponent(doi),
    {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(12000),
    },
  );
  if (!res.ok)
    throw Error(
      res.status === 429
        ? 'Crossref rate limit. Try later.'
        : res.status === 404
          ? 'No Crossref record. The DOI may use another registry.'
          : 'Crossref unavailable (' + res.status + ').',
    );
  const record = (await res.json()).message;
  return {
    status: checkRecord(p, record),
    title: record.title[0],
    checked: new Date().toISOString(),
  };
}
export function addToReview(p, source) {
  const id = identity(p);
  if (!id) throw Error('No paper identifier or title.');
  if (review.some((x) => identity(x) === id))
    return 'Already in Evidence review';
  if (review.length >= 6)
    throw Error('Remove a paper in Evidence review first (six maximum).');
  const { title, year, doi, authors, url, arxiv_id, snippet } = p;
  review.push({ title, year, doi, authors, url, arxiv_id, snippet, source });
  return 'Added to Evidence review';
}
export function renderReview(host, ui) {
  const { el, button, link } = ui;
  host.replaceChildren(el('h3', 'Evidence review'));
  host.style.overflowWrap = 'anywhere';
  host.append(
    el(
      'p',
      'Add up to six papers from Discover or My papers → Read extracted text. This tab keeps the selection until refresh. A metadata match checks citation identity only. Read the full paper before relying on a claim.',
      'notice',
    ),
  );
  if (!review.length) return;
  const input = el('input'),
    body = el('div');
  input.placeholder = 'Find an exact phrase in these excerpts';
  input.setAttribute('aria-label', 'Evidence phrase');
  input.maxLength = 150;
  host.append(input, body);
  function draw() {
    body.replaceChildren();
    for (const p of review) {
      const card = el('article', null, 'resource-card');
      card.append(
        link(p.url, p.title || 'Open source'),
        el(
          'p',
          [p.source, p.year, (p.authors || []).join(', '), p.doi, p.arxiv_id]
            .filter(Boolean)
            .join(' · '),
          'source-meta',
        ),
      );
      if (input.value.trim().length >= 3) {
        const quotes = locate(p.snippet, input.value);
        card.append(
          el(
            'p',
            quotes.length
              ? 'Matching passages'
              : p.snippet
                ? 'No exact phrase in this excerpt.'
                : 'Excerpt unavailable.',
          ),
        );
        for (const q of quotes) card.append(el('blockquote', q));
      } else card.append(el('p', p.snippet || 'Excerpt unavailable.'));
      const result = el('p');
      const show = () => {
        if (p.registration)
          result.textContent = [
            p.registration.status,
            p.registration.title,
            p.registration.checked,
          ].join(' · ');
      };
      show();
      if (p.doi)
        card.append(
          button('Check DOI with Crossref', async () => {
            result.textContent = 'Checking metadata…';
            try {
              p.registration = await verify(p);
              show();
            } catch (e) {
              result.textContent = 'Unverified · ' + e.message;
            }
          }),
          result,
        );
      card.append(
        button('Remove', () => {
          const i = review.indexOf(p);
          if (i >= 0) review.splice(i, 1);
          renderReview(host, ui);
        }),
      );
      body.append(card);
    }
  }
  input.oninput = draw;
  draw();
}
