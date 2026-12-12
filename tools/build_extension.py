"""Build the browser extension into dist/extension (load it via chrome://extensions > Developer
mode > Load unpacked).

usage: npm install            (once)
       python3 tools/build_extension.py
"""
import os
import re
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "dist", "extension")
# exported pages show script errors on screen instead of staying on "Loading model"
ERROR_REPORT = """<script>
addEventListener('error', function (e) { document.getElementById('status').textContent = 'Could not start the viewer: ' + (e.message || 'script error'); });
addEventListener('unhandledrejection', function (e) { document.getElementById('status').textContent = 'Could not start the viewer: ' + (e.reason && e.reason.message || e.reason); });
</script>
"""


def main():
    esbuild = os.path.join(ROOT, "node_modules", ".bin", "esbuild")
    if not os.path.exists(esbuild):
        sys.exit("run `npm install` in the repo root first")
    shutil.rmtree(OUT, ignore_errors=True)
    os.makedirs(OUT)
    # standalone-app.js is the viewer that "Export HTML" embeds into the exported page
    for entry, out in (("viewer.js", "viewer.js"), ("background.js", "background.js"), ("standalone.js", "standalone-app.js")):
        subprocess.run([esbuild, os.path.join(ROOT, "extension", entry), "--bundle", "--format=esm", "--minify",
                        "--target=es2022", "--log-level=warning", f"--outfile={os.path.join(OUT, out)}"], check=True, cwd=ROOT)
    for name in ("manifest.json", "content.js"):
        shutil.copy(os.path.join(ROOT, "extension", name), OUT)
    # licences travel with the built extension: ours and those of the bundled libraries
    shutil.copy(os.path.join(ROOT, "LICENSE"), OUT)
    with open(os.path.join(OUT, "THIRD-PARTY-LICENSES.txt"), "w") as f:
        for lib, lic in (("three", "LICENSE"), ("fflate", "LICENSE"), ("js-lzma", "LICENSE.txt")):
            with open(os.path.join(ROOT, "node_modules", lib, lic)) as src:
                f.write(f"===== {lib} =====\n{src.read().strip()}\n\n")
    with open(os.path.join(ROOT, "viewer", "index.html")) as f:
        html = f.read()
    # extension pages may not use inline or remote scripts: one bundled module instead
    html = re.sub(r"<!--IMPORTMAP-->.*?<!--/IMPORTMAP-->", "", html, flags=re.S)
    if len(re.findall(r"<!--APP-->.*?<!--/APP-->", html, flags=re.S)) != 1:
        sys.exit("viewer/index.html has no <!--APP--> block")
    for name, block in (("index.html", '<script type="module" src="viewer.js"></script>'), ("standalone.html", ERROR_REPORT + "<!--DATA-->")):
        with open(os.path.join(OUT, name), "w") as f:
            f.write(re.sub(r"<!--APP-->.*?<!--/APP-->", lambda _: block, html, flags=re.S))
    print("built", OUT)


if __name__ == "__main__":
    main()
