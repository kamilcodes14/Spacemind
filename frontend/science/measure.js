import { LOADER_PY, DATA_FILENAME } from './loaders.js';
export const models = {
  parallax: {
    title: 'Parallax → distance',
    fields: ['Parallax (mas)'],
    defaults: [7.5],
    powers: [-1],
    constant: 1000,
    units: 'pc',
    formula: 'd = 1000 / ϖ',
    note: 'Direct inversion. Low signal-to-noise, priors and parallax zero points can materially change the distance.',
  },
  radius: {
    title: 'Transit → planet radius',
    fields: ['Depth (ppm)', 'Star radius (R☉)'],
    defaults: [10000, 1],
    powers: [0.5, 1],
    constant: 0.001,
    units: 'R☉',
    formula: 'Rp = R★ √(depth / 10⁶)',
    note: 'Assumes a uniform, unblended stellar disk and a full non-grazing transit.',
  },
  axis: {
    title: 'Period → orbital size',
    fields: ['Period (days)', 'System mass (M☉)'],
    defaults: [365.25, 1],
    powers: [2 / 3, 1 / 3],
    constant: 365.25 ** (-2 / 3),
    units: 'AU',
    formula: 'a ≈ [(P / 365.25)² M]⅓',
    note: 'Approximate Kepler relation for an isolated two-body system.',
  },
  luminosity: {
    title: 'Stellar luminosity',
    fields: ['Star radius (R☉)', 'Effective temperature (K)'],
    defaults: [1, 5772],
    powers: [2, 4],
    constant: 5772 ** -4,
    units: 'L☉',
    formula: 'L / L☉ = R² (T / 5772)⁴',
    note: 'Bolometric luminosity using the solar effective temperature reference.',
  },
};
export function calculate(key, x, s) {
  const m = models[key];
  if (
    !m ||
    x.length !== m.powers.length ||
    s.length !== x.length ||
    x.some((v) => !Number.isFinite(v) || v <= 0) ||
    s.some((v) => !Number.isFinite(v) || v < 0) ||
    (key === 'radius' && x[0] >= 1e6)
  )
    throw Error(
      'Use positive finite inputs, depth below one million ppm, and nonnegative uncertainties.',
    );
  const value = m.powers.reduce((y, n, i) => y * x[i] ** n, m.constant);
  const sigma =
    value * Math.hypot(...m.powers.map((n, i) => (n * s[i]) / x[i]));
  if (!(value > 0) || !Number.isFinite(value + sigma))
    throw Error('Values outside calculation range.');
  return {
    model: m.title,
    formula: m.formula,
    fields: m.fields,
    inputs: x,
    errors: s,
    value,
    sigma,
    units: m.units,
    note: m.note,
    approximation:
      'First-order independent errors. Zero means treated as exact.',
    warning: s.some((v, i) => v >= 0.1 * x[i])
      ? 'Large relative error. Check the full uncertainty distribution.'
      : '',
  };
}
export function calculator(host, { el, button, download }) {
  const choice = el('select'),
    box = el('div');
  choice.setAttribute('aria-label', 'Calculation');
  for (const [key, m] of Object.entries(models))
    choice.add(new Option(m.title, key));
  host.append(choice, box);
  function change() {
    const m = models[choice.value],
      out = el('p', 'science-status'),
      save = button('Export calculation', () =>
        download(read(), 'calculation.json'),
      );
    box.replaceChildren(el('p', 'science-note', m.formula + ' · ' + m.note));
    const fields = m.fields.map((text, i) => {
      const pair = el('div', 'science-fields');
      box.append(pair);
      return [text, '1σ · ' + text].map((title, j) => {
        const label = el('label', null, title),
          input = el('input');
        input.type = 'number';
        input.min = 0;
        input.step = 'any';
        input.value = m.defaults[i] * (j ? 0.01 : 1);
        input.oninput = show;
        label.append(input);
        pair.append(label);
        return input;
      });
    });
    function read() {
      return calculate(
        choice.value,
        ...[0, 1].map((j) => fields.map((pair) => pair[j].valueAsNumber)),
      );
    }
    function show() {
      try {
        const r = read();
        out.textContent =
          Number(r.value.toPrecision(7)) +
          ' ± ' +
          Number(r.sigma.toPrecision(3)) +
          ' ' +
          r.units +
          ' · ' +
          r.warning;
        save.disabled = false;
      } catch (e) {
        out.textContent = e.message;
        save.disabled = true;
      }
    }
    box.append(
      out,
      el(
        'p',
        'science-note',
        'First-order independent 1σ errors. Zero treats an input as exact.',
      ),
      save,
    );
    show();
  }
  choice.onchange = change;
  change();
}
export function profileCode(name) {
  if (!DATA_FILENAME.test(name))
    throw Error('Use a simple CSV, JSON, XLSX or FITS filename.');
  return (
    LOADER_PY +
    `
import matplotlib.pyplot as plt
columns=load_table(${JSON.stringify('/work/' + name)})
result_rows=[]
figure,axes=plt.subplots(2,2,figsize=(9,6),layout='constrained')
for axis in axes.flat: axis.set_visible(False)
for label,column in columns.items():
    if label=='id' or label.endswith('_id'): continue
    good=column[np.isfinite(column)]
    if not len(good):
        print(label,'no finite measurements')
        continue
    q=np.percentile(good,[25,50,75])
    summary=dict(column=label,finite=len(good),excluded=len(column)-len(good),median=float(q[1]),iqr=float(q[2]-q[0]),mean=float(np.mean(good)),sample_sd=float(np.std(good,ddof=1)) if len(good)>1 else None)
    if len(result_rows)<4:
        axis=axes.flat[len(result_rows)];axis.set_visible(True)
        axis.hist(good,bins=min(40,max(1,int(np.sqrt(len(good))))))
        axis.set_title(label[:30],parse_math=False);axis.set_ylabel('Count')
    result_rows.append(summary)
    print(summary)
if not result_rows: raise ValueError('No usable finite measurement columns.')
print('First four measurement distributions. Input units preserved. No quality flags applied.')
`
  );
}
