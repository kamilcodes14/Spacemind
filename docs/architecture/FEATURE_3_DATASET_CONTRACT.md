# Feature 3 — dataset inspection contract (initial slice)

Implemented by `src/science/datasets.py`. This module accepts file bytes and returns JSON-serializable metadata. It has no HTTP, database, LLM, URL-fetching, filesystem persistence or code-execution behavior.

## Formats and limits

- CSV: UTF-8 with optional BOM; requires unique, non-empty headers and consistent row widths.
- JSON: non-empty array of scalar-valued objects, or an object with a `rows` array.
- FITS: optional Astropy table reader. Image arrays are not expanded into JSON.

| Limit | Default |
| --- | ---: |
| Upload size | 20 MiB |
| Rows | 100,000 |
| Columns | 256 |
| Cell length | 100,000 characters |
| Preview | 20 rows |

## Output

The versioned response contains filename, detected format, byte count, SHA-256, inspection timestamp, row and column counts, bounded preview, inferred column types, missing-value counts, unique-value counts and numeric min/max/mean/median/sample standard deviation where applicable.

CSV source values remain strings in the preview. Numeric summaries are inferred separately. No values are imputed, no quality filtering is applied, and units/time systems/coordinate frames are not guessed. These are exploratory summaries, not scientific validation.

The caller must enforce ingress limits before reading a request body into memory, authenticate ownership, persist raw bytes in private storage, and store only metadata/object references in the database. The module does not do those tasks.

## Verification

`python -m unittest tests.test_science_datasets -v`

FITS inspection needs Astropy installed; the base dataset tests intentionally use only the Python standard library.
