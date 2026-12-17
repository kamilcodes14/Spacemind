// Python source shared by the data-driven Mission Lab recipes (light curve, transit, spectrum).
// It reads the four supported upload formats into plain 1-D float columns with lower-case names.
// Nothing here fabricates data: unreadable or empty files raise a ValueError that the lab shows verbatim.
export const UPLOAD_EXTENSIONS = ['csv', 'json', 'xlsx', 'fits', 'fit'];
export const DATA_FILENAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}\.(csv|json|xlsx|fits?)$/i;
export const LOADER_PY = `import os, json
import numpy as np
_MISSING = ('', 'nan', 'na', 'n/a', 'null', 'none')
def _as_float(values):
    out = []
    for v in values:
        if v is None or (isinstance(v, str) and v.strip().lower() in _MISSING): out.append(np.nan)
        elif isinstance(v, bool): raise ValueError('boolean')
        else: out.append(float(v))
    return np.array(out, float)
def _columns(header, rows):
    cols = {}
    for j, raw in enumerate(header):
        name = str(raw).strip().lower().replace(' ', '_') if raw is not None else ''
        if not name or name in cols: continue
        try: cols[name] = _as_float([r[j] if j < len(r) else None for r in rows])
        except (ValueError, TypeError): continue
    return cols
def load_table(path):
    ext = os.path.splitext(path)[1].lower()
    if not os.path.isfile(path): raise FileNotFoundError('Upload ' + os.path.basename(path) + ' first.')
    if os.path.getsize(path) == 0: raise ValueError(os.path.basename(path) + ' is empty.')
    try:
        if ext == '.csv':
            import csv
            with open(path, newline='', encoding='utf-8-sig') as fh:
                rows = [r for r in csv.reader(fh) if any(c.strip() for c in r) and not r[0].lstrip().startswith('#')]
            if len(rows) < 2: raise ValueError('CSV needs a header row and at least one data row.')
            cols = _columns(rows[0], rows[1:])
        elif ext == '.json':
            with open(path, encoding='utf-8') as fh: obj = json.load(fh)
            if isinstance(obj, list) and obj and all(isinstance(r, dict) for r in obj):
                header = list(dict.fromkeys(k for r in obj for k in r))
                cols = _columns(header, [[r.get(k) for k in header] for r in obj])
            elif isinstance(obj, dict) and obj and all(isinstance(v, list) for v in obj.values()):
                header = list(obj); n = max(len(v) for v in obj.values())
                cols = _columns(header, [[obj[k][i] if i < len(obj[k]) else None for k in header] for i in range(n)])
            else: raise ValueError('JSON must be a list of records or an object of equal-length column lists.')
        elif ext == '.xlsx':
            try:
                from python_calamine import CalamineWorkbook  # bundled with Pyodide
            except ImportError:
                CalamineWorkbook = None
            if CalamineWorkbook is not None:
                rows = [list(r) for r in CalamineWorkbook.from_path(path).get_sheet_by_index(0).to_python() if any(c not in (None, '') for c in r)]
            else:
                import openpyxl
                wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
                try: rows = [list(r) for r in wb.worksheets[0].iter_rows(values_only=True) if any(c not in (None, '') for c in r)]
                finally: wb.close()
            if len(rows) < 2: raise ValueError('The first worksheet needs a header row and at least one data row.')
            cols = _columns(rows[0], rows[1:])
        elif ext in ('.fits', '.fit'):
            from astropy.io import fits
            cols = {}
            with fits.open(path, memmap=False) as hdul:
                for hdu in hdul:
                    if isinstance(hdu, (fits.BinTableHDU, fits.TableHDU)) and hdu.data is not None and len(hdu.data):
                        for name in hdu.columns.names:
                            arr = np.asarray(hdu.data[name])
                            if arr.ndim == 1 and arr.dtype.kind in 'iuf': cols[name.lower()] = arr.astype(float)
                        if cols: break
            if not cols: raise ValueError('No one-dimensional numeric table extension was found in this FITS file.')
        else: raise ValueError('Unsupported file type ' + ext + '. Use CSV, JSON, XLSX or FITS.')
    except FileNotFoundError: raise
    except (json.JSONDecodeError, UnicodeDecodeError) as e: raise ValueError('Could not read ' + os.path.basename(path) + ' as ' + ext[1:].upper() + ': ' + str(e)) from e
    except ValueError: raise
    except Exception as e: raise ValueError('Could not read ' + os.path.basename(path) + ' as ' + ext[1:].upper() + ': ' + str(e)) from e
    if not cols: raise ValueError('No numeric columns were found in ' + os.path.basename(path) + '.')
    return cols
def pick(cols, names):
    return next((n for n in names if n in cols), None)
`;
