"""Pack the viewer, three.js and every converted plan into ONE html file that
works offline on any device with a browser: dist/aligner-plan-viewer.html

usage: npm install            (once: fetches three.js and esbuild)
       python3 tools/build_standalone.py [out.html] [data_dir]

data_dir defaults to viewer/data; every plan listed in its plans.json is embedded.

The file contains your treatment data: share it like you would share the scans themselves.
"""
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VIEWER = os.path.join(ROOT, "viewer")


def script(tag_attrs, body):
    # "</" would end the script element early; "<\/" means the same inside JS strings and JSON
    return f"<script {tag_attrs}>{body.replace('</', '<' + chr(92) + '/')}</script>"


def main(out=os.path.join(ROOT, "dist", "aligner-plan-viewer.html"), data=os.path.join(VIEWER, "data")):
    esbuild = os.path.join(ROOT, "node_modules", ".bin", "esbuild")
    if not os.path.exists(esbuild):
        sys.exit("run `npm install` in the repo root first")
    js = subprocess.run([esbuild, os.path.join(VIEWER, "app.js"), "--bundle", "--format=esm", "--minify",
                         "--target=es2022", "--log-level=warning"], check=True, capture_output=True, text=True, cwd=ROOT).stdout

    with open(os.path.join(data, "plans.json")) as f:
        plans = json.load(f)
    from build_extension import ERROR_REPORT
    blocks = [ERROR_REPORT, script('type="application/json" id="plans-data"', json.dumps(plans))]
    for p in plans:
        with open(os.path.join(data, p["id"], "model.json")) as f:
            blocks.append(script(f'type="application/json" id="model-{p["id"]}"', f.read()))
    blocks.append(script('type="module"', js))

    with open(os.path.join(VIEWER, "index.html")) as f:
        html = f.read()
    html = re.sub(r"<!--IMPORTMAP-->.*?<!--/IMPORTMAP-->", "", html, flags=re.S)
    html, n = re.subn(r"<!--APP-->.*?<!--/APP-->", lambda _: "\n".join(blocks), html, flags=re.S)
    if n != 1:
        sys.exit("viewer/index.html has no <!--APP--> block")
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with open(out, "w") as f:
        f.write(html)
    print(f"wrote {out}: {len(plans)} plan(s), {os.path.getsize(out) / 1e6:.1f} MB")


if __name__ == "__main__":
    main(*sys.argv[1:3])
