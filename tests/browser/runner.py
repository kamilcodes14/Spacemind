"""Executes one Mission Lab script exactly like the worker does: fresh globals, stdout capture, result_rows, figures."""
import ast, base64, contextlib, io, json, math, sys, traceback
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
job = json.load(sys.stdin)
buf = io.StringIO()
error = None
value = None
ns = {}
try:
    with contextlib.redirect_stdout(buf):
        tree = ast.parse(job["code"], "<mission-lab>")
        last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None  # Pyodide returns the last expression
        exec(compile(tree, "<mission-lab>", "exec"), ns)
        if last is not None: value = eval(compile(ast.Expression(last.value), "<mission-lab>", "eval"), ns)
except BaseException:
    error = "".join(traceback.format_exception_only(*sys.exc_info()[:2])).strip()
def clean(v):
    if isinstance(v, float) and not math.isfinite(v): return None
    return v
rows = ns.get("result_rows")
if rows is not None:
    rows = [{k: clean(v) for k, v in r.items()} for r in rows]
figs = []
for n in plt.get_fignums()[:4]:
    b = io.BytesIO(); plt.figure(n).savefig(b, format="png", dpi=100, bbox_inches="tight"); figs.append(base64.b64encode(b.getvalue()).decode())
plt.close("all")
json.dump({"stdout": buf.getvalue(), "error": error, "rows": rows, "figures": figs, "value": value if isinstance(value, str) else None}, sys.stdout)
