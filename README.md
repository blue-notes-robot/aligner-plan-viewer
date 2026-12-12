# aligner-plan-viewer

Unofficial 3D viewer and exporter for your own Invisalign treatment plan. Save the plan that
my.invisalign.co.uk shows you, step through the aligner stages in your browser, keep older plans,
and export them as files or as one self-contained web page.

![The viewer showing a synthetic demo plan mid-treatment, side view with attachments and IPR markers](docs/demo.png)

*Screenshot of the built-in synthetic demo plan (made-up teeth, not a real patient).*

Not affiliated with, endorsed by or supported by Align Technology. "Invisalign" is their trademark
and is used here only to say what this works with. It relies on undocumented behaviour of their
site and can stop working at any time.

## Browser extension

Works in Chrome, Brave and Edge. You log in on Invisalign's own site as usual; the extension never
sees your password, and your plans stay in the extension's storage in your browser.

1. Download `aligner-plan-viewer-extension-<version>.zip` from the
   [latest release](https://github.com/blue-notes-robot/aligner-plan-viewer/releases/latest) and unzip it.
   Then open `chrome://extensions`, turn on *Developer mode*, choose *Load unpacked* and pick the unzipped folder.
2. Log in at <https://my.invisalign.co.uk> and press **Save 3D plan** (bottom right).
3. The viewer opens with your plan. The toolbar icon opens the viewer at any time.

In the viewer (bottom left): **Import** adds plans from `.wcc` files, **Export** saves the current
plan as a `.wcc` file, **Export HTML** saves all plans as one web page that opens in any browser
without the extension, **Delete** removes a plan.

Viewer controls: Upper / Both / Lower (single jaws show the biting surfaces), Left / Front / Right,
attachments, IPR markers, bite ramps, tooth numbers (Universal), dark mode, play / scrub through
the aligners (arrow keys and space work too). Links can open a given view:
`?view=front|left|right|upper|lower&stage=<number>&zoom=<factor>`.

To just see what the viewer looks like, download `aligner-plan-viewer-demo.html` from the same release
and open it: it is the viewer with a synthetic demo plan, nothing to install.

To build the extension from source instead: `npm install`, then `python3 tools/build_extension.py`
(output in `dist/extension`).

Only the UK site and the EU viewer host are covered; other regions need their hosts added to
`extension/manifest.json`, `extension/content.js` and `extension/background.js`.

## How it works

The page button asks the site, as the logged-in user, which plan is shared with the account
(`/get_all_treatment_plans`) and registers a viewer session id that it makes up
(`/registerClinkcheckToken`, header `sessid`), the same way the site's own dashboard does. The
extension's background script then downloads the plan package from the viewer host
(`/treatment_plan_video_wcc?url=<asset>&sessid=<id>`), which a normal page may not do because it is
cross-origin. Nothing is sent anywhere else.

The package (`.wcc`) is a zip of OpenCTM (`.ctm`, MG2-compressed) meshes plus JSON, in metres:

| file | meaning |
|---|---|
| `Tooth-<id>.ctm`, `teeth.json` | crown meshes (jaw frame) and per-stage keyframes; a tooth's pose is `R·(v−basis)+basis+position` |
| `jaws.json` | jaw placement (rotation about the jaw's `basis`), lower-jaw articulation per stage, and a `gingivaPlane` per jaw |
| `Attachment-<id>-*.ctm`, `attachments.json` | attachments, posed by their `motion` inside the parent tooth's frame |
| `AnimatedBiteRamp-*.ctm`, `biteRamps.json`, `ctm-index.json` | bite ramps; the mesh is swapped at the listed stages |
| `intervals.json` | IPR (amount in 0.1 mm, stage) |
| `gingiva.ctm`, `gingiva.json` | not a surface: 10 gum-margin points per tooth per stage, in the tooth's frame |

`viewer/wcc.js` reads packages in the browser. The package holds no gum surface, so
`viewer/gums.js` builds one: an original swept surface that follows each tooth's gum-margin points
down to the jaw's base plane and is rebuilt at every stage.

## Without the extension

If you already have a `.wcc` file you can also convert and view it with local files only
(`pip install numpy`):

```sh
python3 tools/convert.py plan.wcc viewer       # -> viewer/data/<plan>/model.json, viewer/exports/<plan>/*.stl
python3 -m http.server 8765 --bind 127.0.0.1 -d viewer    # open http://127.0.0.1:8765
python3 tools/build_standalone.py              # optional: everything in one file, dist/aligner-plan-viewer.html
```

No plan at hand? `python3 tools/make_demo.py viewer` writes a synthetic demo plan (made-up teeth) that
opens at <http://127.0.0.1:8765/#demo>; the screenshots of this project use it.

Each converted package becomes a plan named after the date it was exported (override with
`convert.py <wcc> viewer <name> "<label>"`); with more than one, the viewer shows a picker. The STL
files are in millimetres with the arches in occlusion, teeth only, for the first and last stage.

## Your data

Treatment plans are medical data. `source/`, `viewer/data/`, `viewer/exports/` and `dist/` are
git-ignored so that plans and built files are never committed; an exported HTML or `.wcc` file
contains your whole plan, so share it as carefully as you would the scans themselves.

## Licence

MIT, see [LICENSE](LICENSE). This covers the code in this repository only, not any treatment data or third-party services it talks to.
