"""Writes the real-format datasets used by the browser scenarios (CSV, JSON, XLSX, FITS + invalid files)."""
import json, sys, textwrap
from io import BytesIO
from pathlib import Path
import numpy as np, openpyxl
from astropy.io import fits
from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas as pdf_canvas
out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(7)
t = np.sort(rng.uniform(0, 40, 2500)); P, t0, dur, depth = 3.5, 1.2, 0.12, 0.01
ph = ((t - t0 + P / 2) % P) - P / 2
f = 1 + rng.normal(0, 0.002, t.size); f[np.abs(ph) < dur / 2] -= depth
e = np.full(t.size, 0.002)
rows = list(zip(t.tolist(), f.tolist(), e.tolist()))
(out / "lc.csv").write_text("time,flux,flux_err\n" + "\n".join(",".join(map(repr, r)) for r in rows))
(out / "lc.json").write_text(json.dumps([{"time": a, "flux": b, "flux_err": c} for a, b, c in rows]))
wb = openpyxl.Workbook(); ws = wb.active; ws.append(["time", "flux", "flux_err"]); [ws.append(r) for r in rows]; wb.save(out / "lc.xlsx")
cols = [fits.Column(name="TIME", format="D", array=t), fits.Column(name="PDCSAP_FLUX", format="D", array=f),
        fits.Column(name="PDCSAP_FLUX_ERR", format="D", array=e), fits.Column(name="QUALITY", format="J", array=np.zeros(t.size, "i4"))]
fits.HDUList([fits.PrimaryHDU(), fits.BinTableHDU.from_columns(cols, name="LIGHTCURVE")]).writeto(out / "lc.fits", overwrite=True)
# Spectrum: H-alpha emission at z=0.03, FWHM 6 A, continuum 10 + 0.002*(lam-centre), noise 0.15
lam = np.arange(6000.0, 7400.0, 1.0); centre = 6562.8 * 1.03; sig = 6 / (2 * np.sqrt(2 * np.log(2)))
fl = 10 + 0.002 * (lam - centre) + 3 * np.exp(-0.5 * ((lam - centre) / sig) ** 2) + np.random.default_rng(5).normal(0, 0.15, lam.size)
srows = list(zip(lam.tolist(), fl.tolist(), [0.15] * lam.size))
(out / "spectrum.csv").write_text("wavelength,flux,flux_err\n" + "\n".join(",".join(map(repr, r)) for r in srows))
(out / "spectrum.json").write_text(json.dumps([{"wavelength": a, "flux": b, "flux_err": c} for a, b, c in srows]))
wb = openpyxl.Workbook(); ws = wb.active; ws.append(["Wavelength", "Flux", "Flux_Err"]); [ws.append(r) for r in srows]; wb.save(out / "spectrum.xlsx")
sc = [fits.Column(name="WAVE", format="D", array=lam), fits.Column(name="FLUX", format="D", array=fl), fits.Column(name="ERR", format="D", array=np.full(lam.size, 0.15))]
fits.HDUList([fits.PrimaryHDU(), fits.BinTableHDU.from_columns(sc, name="SPEC")]).writeto(out / "spectrum.fits", overwrite=True)
# A small Gaia-like CSV lets the HR-diagram recipe run without an external archive or mocked Python runtime.
with (out / "gaia.csv").open("w") as fh:
    fh.write("source_id,parallax,parallax_over_error,phot_g_mean_mag,bp_rp\n")
    for i in range(60):
        colour = "nan" if i == 7 else repr(0.3 + i * 0.03)
        fh.write(f"{1000+i},{2+i*0.1},{20+i},{9+i*0.1},{colour}\n")
(out / "corrupt.xlsx").write_bytes(b"PK\x03\x04 not really a workbook")
(out / "headeronly.csv").write_text("time,flux\n")
(out / "empty.csv").write_bytes(b"")
(out / "malware.exe").write_bytes(b"MZ")
(out / "bad").mkdir(exist_ok=True)
(out / "bad" / "lc.csv").write_text("time,flux\n")  # same name as lc.csv, but invalid
(out / "bad" / "lc.xlsx").write_bytes(b"PK\x03\x04 not really a workbook")
# Real text-based and image-only PDFs exercise PDF.js and the shipped Tesseract worker/model.
text_pdf = pdf_canvas.Canvas(str(out / "text.pdf"), pagesize=(612, 792))
text_pdf.drawString(
    72,
    720,
    "Orbital period: 92.56 minutes from a measured repeated transit signal.",
)
text_pdf.save()
image = Image.new("RGB", (1200, 1600), "white")
draw = ImageDraw.Draw(image)
font = ImageFont.load_default(size=52)
draw.text((90, 300), "SCANNED ASTRONOMY RESULTS", fill="black", font=font)
draw.text((90, 430), "Orbital period: 92.56 minutes", fill="black", font=font)
scan = BytesIO()
image.save(scan, format="PNG")
scanned_pdf = pdf_canvas.Canvas(str(out / "scanned.pdf"), pagesize=(612, 792))
scanned_pdf.drawImage(ImageReader(BytesIO(scan.getvalue())), 0, 0, width=612, height=792)
scanned_pdf.save()
# Render the shared evidence fixture with real line wrapping and page boundaries.
if "--dossier" in sys.argv:
    dossier = pdf_canvas.Canvas(str(out / "dossier.pdf"), pagesize=(750, 792))
    for page in json.load(sys.stdin):
        y = 710
        dossier.setFont("Helvetica", 10)
        for paragraph in page.splitlines():
            for line in textwrap.wrap(paragraph, 110):
                dossier.drawString(40, y, line)
                y -= 18
        dossier.showPage()
    dossier.save()
print("fixtures written", sorted(p.name for p in out.iterdir()))
