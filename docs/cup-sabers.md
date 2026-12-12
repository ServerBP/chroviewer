# Speed Cup Saber and SABA Cup Saber

Choose either saber in ChroViewer's cosmetics picker or in the BeatKhana dynamic
overlay editor's ChroViewer saber picker. URL parameters, saved settings, shared
links and per-player multiview or replay compositor settings all use the same IDs.

| Saber           | Creator   | Query parameter    | Setting                |
| --------------- | --------- | ------------------ | ---------------------- |
| Speed Cup Saber | Xanadu    | `?saber=speed-cup` | `saberModel=speed-cup` |
| SABA Cup Saber  | patsanmck | `?saber=saba-cup`  | `saberModel=saba-cup`  |

## Assets and effects

The GLBs retain the active renderers, indexed geometry, normals, UVs and material
slots from both hands. The exporter bakes the grip-relative Unity transforms and
adjusts winding for the coordinate conversion and the Speed Cup gears' negative
scale. The SABA Cup model and trail retain the source 7 mm forward offset.

- **Speed Cup** has 14 mesh parts per hand. The hilt uses the bundle's unlit and
  directional materials. The wave accents retain their UV phase, colors, frequency
  and speed, and use replay song time. The blade and wave accents follow each
  player's saber colors. The Fire Trail uses the original soft mask and lightning
  displacement textures, including the bundle's horizontal displacement factor.
- **SABA Cup** has five mesh renderers and six material slots per hand, including
  the two hilt surfaces, white blade core and floating logo. The translucent blade
  and emissive hilt accents follow each player's saber colors. The razor trail
  retains the original RGBA texture and alpha blend.

Both trails preserve the source hands' colors, grip-relative endpoints and native
history length. Speed Cup covers 0.80450–1.00450 m with 16 legacy frames. SABA Cup
covers 0.72700–1.00700 m with five legacy frames. ChroViewer converts these lengths
using [SabersCore's legacy timing](https://github.com/qqrz997/SabersCore/blob/main/SabersCore/Utilities/Common/TrailUtils.cs)
when the general duration is at its default value. Other duration values and the
viewer's trail controls still apply.

The materials port the Unity shader effects to WebGL and use ChroViewer's fog and
bloom pipeline. SABA Cup's trail uses the source's standard alpha-blended shader
variant with depth testing. Unity's optional soft-particle variant uses a scene
depth buffer to fade intersections.

## Re-export

The original bundles are in `public/sabers/source/`. Install `UnityPy==1.25.4` and run:

```sh
python scripts/assets/export-cup-sabers.py
```

The exporter regenerates both GLBs and all three trail textures, and prints mesh
counts and trail endpoints. The GLB material metadata retains the source shader
names, floats and colors.
