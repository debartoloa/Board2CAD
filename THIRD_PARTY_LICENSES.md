# Third-Party Licenses

Board2CAD carica via CDN le seguenti librerie open source senza includerne i sorgenti nel repository (ad eccezione dei font Open Source in `assets/fonts/`).

## openscad-wasm (`0.0.4`)
- **Origine:** `https://cdn.jsdelivr.net/npm/openscad-wasm@0.0.4/openscad.js`
- **Licenza:** GNU General Public License v2.0 (`GPL-2.0`)
- **Uso:** Compilazione lato client del codice OpenSCAD (`.scad`) in mesh STL dentro il Web Worker (`js/workers/openscad.worker.js`), con fallback automatico offline sul motore JS AST/BSP CSG.

## Three.js (`0.164.1`)
- **Origine:** `https://cdn.jsdelivr.net/npm/three@0.164.1/build/three.module.js` e `examples/jsm/controls/OrbitControls.js`
- **Licenza:** **MIT License**
- **Uso:** Rendering WebGL 3D interattivo (Z-up, ACES Filmic, luci studio 5-punti, `EdgesGeometry`, `OrbitControls`) in `js/components/viewer3d.js`.

## JSZip (`3.10.1`)
- **Origine:** `https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm`
- **Licenza:** Dual license `MIT` / `GPLv3` (utilizzata sotto **MIT License**)
- **Uso:** Generazione archivi `.zip` e pacchetti `.3mf` lato client.

## Liberation Fonts (`2.1.5`)
- **Origine:** `https://github.com/liberationfonts/liberation-fonts` (`assets/fonts/*.ttf` + `assets/fonts/OFL-LICENSE.txt`)
- **Licenza:** **SIL Open Font License 1.1 (`OFL-1.1`)**
- **Uso:** Montati nel filesystem virtuale Emscripten (`/fonts` + `fonts.conf`) in `js/workers/openscad.worker.js` per il supporto nativo del nodo OpenSCAD `text()`.
