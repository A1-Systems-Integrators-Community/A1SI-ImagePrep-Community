# Real test image sources

The photographs below are test fixtures only: copies sit in `engine/conformance/fixtures/` (`pixels/`, `cv/`)
and, prefixed `real_`, in `engine/packages/scoring/test/corpus/`. None ships in the app.

## Made by `engine/tools/test-photos.mjs`

`node engine/tools/test-photos.mjs --out <folder>` makes these byte for byte (checked 2026-12-30): it fetches each source,
checks it against a pinned SHA-256, crops and scales it down once to 800 px wide, applies the one change named here, and writes
JPEG quality 85 without metadata. To replace one, change its recipe and record the data that depends on it again (below).

| File                   | Source                                                                                | Change                                                | Stands for                |
| ---------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------- |
| hazy_landscape.jpg     | NPS, "Lamar River Valley"                                                             | contrast lowered toward a pale gray-blue              | a scene seen through haze |
| underexposed.jpg       | NPS, "Gardner River"                                                                  | two and a half stops under                            | shadow recovery           |
| color_cast_warm.jpg    | NPS, "Sleeping Bear Dunes National Seashore" (a white lighthouse)                     | red up, blue down                                     | white balance             |
| overexposed_bright.jpg | NPS, "View from the Platform" (White Sands)                                           | two stops over, clipped                               | highlight recovery        |
| noisy_lowlight.jpg     | NPS, "Fort Yellowstone, Field Officer's Quarters (1909)"                              | three stops under, seeded Gaussian noise of 14 levels | denoising                 |
| faded_vintage.jpg      | NPS, "Wildflowers at Crater Lake"                                                     | saturation to 40%, blacks lifted, a yellow tint       | faded colors              |
| moire_feathers.jpg     | NPS, "Close up of captive great horned owl"                                           | two beating gratings multiplied over the feathers     | moiré removal             |
| vignetted_lens.jpg     | NPS, "Bison at Fort Yellowstone"                                                      | corners darkened with the distance from the center    | vignette correction       |
| portrait_1.jpg         | NASA jsc2003e41874, official portrait of Terrence W. Wilcutt (Robert Markowitz, 2003) | cropped square                                        | a portrait                |
| portrait_2.jpg         | NASA jsc2010e013041, official portrait of Mike Anderson (Robert Markowitz)            | cropped square                                        | a portrait                |
| portrait_3.jpg         | NASA S62-05540, official portrait of John H. Glenn Jr. (1962)                         | cropped square                                        | a portrait                |
| portrait_4.jpg         | NASA S81-34642, portrait of Joe H. Engle (1981)                                       | cropped square                                        | a portrait                |
| portrait_5.jpg         | NASA s85-31767, portrait of Richard Covey (1985)                                      | cropped square                                        | a portrait                |
| group_scene.jpg        | NASA 61a-117-0019, STS 61-A crew portrait aboard Challenger (1985)                    | cropped                                               | a group of eight faces    |

- **NPS** pictures are from the National Park Service's NPGallery. Each one's page credits the photographer below and says
  "Constraints Information: Public domain: Full Granting Rights" (read 2026-12-30). The original file is
  `https://npgallery.nps.gov/GetAsset/<id>/original.jpg`.

| Photograph                                        | Credit on the page          | Page (`https://npgallery.nps.gov/AssetDetail/...`) | SHA-256 of the original                                            |
| ------------------------------------------------- | --------------------------- | -------------------------------------------------- | ------------------------------------------------------------------ |
| Lamar River Valley                                | NPS/Neal Herbert            | `f0fdb9e6-b98e-4a8e-a816-36ceed9e4e38`             | `037d4d8e23340d76668930645fb7541a6f8ccaaec100f74595c38c1abeb48efd` |
| Gardner River                                     | NPS/Neal Herbert            | `022f80e3-1dd8-b71b-0be3-efc882ae0366`             | `500d98f8ed040b143c3190f6418d5cc83d5f2b1d6f2d31d93a5630272f420471` |
| Sleeping Bear Dunes National Seashore             | NPS / Victoria Stauffenberg | `9bc28b6c-9b8f-4b2d-894f-6b593f7a22b4`             | `0c3fa799e925ed75c3a76b5829a6aaa7a8450bb10445996a399c592a546a1549` |
| View from the Platform                            | NPS Photo, Dana Robbins     | `ae38bafa-2cb9-49ac-86fc-c172b07a6b5d`             | `f92dfbcc5cf981d97135432b500aea8251a546fcc649199584080204c1357c4a` |
| Fort Yellowstone, Field Officer's Quarters (1909) | NPS/Neal Herbert            | `9689e488-6774-46f7-b86f-3cc8e956f88d`             | `827948130a8c04cc34f4dd9d2d6fe6dcc9e260b61d290f6269f733cff53b6eb8` |
| Wildflowers at Crater Lake                        | NPS Photo                   | `9ec591e9-1dd8-b71b-0b6e-3366774e060f`             | `26fe8f5401dc363f09671c4f739cbca786795f933139f811771fef1d830b69a4` |
| Close up of captive great horned owl              | NPS/Jim Peaco               | `0d0b662c-b268-435a-b339-7719978b5fc5`             | `4d6b5d5c9317e1e04c36b894b90d44cde464b804d30b60540038b4c74e4515d7` |
| Bison at Fort Yellowstone                         | NPS/Neal Herbert            | `3b2685f9-1495-4be3-87d4-081999934ede`             | `557d626f6ec4bacef88884a276344590d08ac4afc26ab60168cfdc969084f2d5` |

- **NASA** pictures (<https://images.nasa.gov>) are works of the US federal government, in the public domain. NASA's media
  guidelines ask that they not be used to imply endorsement.

### Pictures made from them

| Files                                                                                    | Made from                        | By                     |
| ---------------------------------------------------------------------------------------- | -------------------------------- | ---------------------- |
| `fixtures/pixels/`: `orient_1` to `orient_8`, `gray`, `p3_tagged`, `la`, `palette_trans` | `hazy_landscape`                 | `record-references.py` |
| `fixtures/cv/`: `hazy`, `moire`, `vignetted`                                             | the photograph each is named for | `record-references.py` |
| `fixtures/cv/`: `noisy`, `speckled`                                                      | `noisy_lowlight`                 | `record-references.py` |
| `fixtures/cv/`: `faded`, `dusty`                                                         | `faded_vintage`                  | `record-references.py` |
| `fixtures/cv/bordered`                                                                   | `color_cast_warm`                | `record-references.py` |
| `conformance/cv/kit/`                                                                    | `fixtures/cv/speckled`           | `record-references.py` |
| `conformance/grain/input` and `upscale/test/fixtures/in-rgb`, `in-rgba`                  | `hazy_landscape`                 | `record-references.py` |
| `fixtures/cv/face_redeye`                                                                | `face_portrait_nasa`             | frozen                 |
| `fixtures/cv/`: `redeye_group`, `redeye_threequarter`                                    | `group_scene`                    | frozen                 |
| `scoring/test/golden/input`                                                              | `portrait_2`                     | frozen                 |

The three-quarter face is the cut `[60:280, 440:580]` (rows, columns) of `group_scene.jpg`.

### The reference output on them

`uv run engine/tools/record-references.py` makes the pictures marked with its name and records the output the engine is compared with
on them: `pixels/expected/`, `cv/expected/`, `cv/kit/`, `grain/expected/`, the `real_` entries of the scoring corpus's
`scores.json`, and the upscaled pictures. `--check` compares instead of writing.

- **It is independent of the engine.** Every step runs in Pillow 13.0.0, OpenCV 5.1.0, scikit-image 0.26.0, NumPy 2.5.5 or
  PyTorch 2.16.0; no engine code takes part, and nothing here is the engine's own output. One rule follows the engine's: where
  pixels tie for the haze's color, the last ones count, because the method leaves that open (`accepted.json`, A-C03).
- **The arithmetic between those calls** (the order of a step's calls, and constants such as a strength's sigma) is this project's, written
  out in the script. Before the script was used it was run on an earlier set of photographs whose reference output had been
  recorded separately, and gave the same samples and the same scores for all of them (the grain, the same distribution).
- **Film grain is random.** Its noise comes from NumPy's generator, not the engine's, and only its distribution is compared.
- **The watermark** is drawn in Pillow's built-in font at 10 px, where the engine draws DejaVu Sans at a size taken from the picture:
  that case shows only that the mark sits in the corner and leaves the rest alone (class V).
- **Pictures with no source named here** (`test-photo.jpg`, the scoring corpus's `syn_` and `fixtures_` files, `scoring/test/golden/input_rgba`, gradients and
  documents) are drawn by this project, not photographs.
- **The other fixtures' output** (gradients, documents, faces, the deconvolution of `portrait_2`) is frozen.

`kit.json`'s `skew_angle_hazy.png` is OpenCV's median line angle on `fixtures/cv/hazy.png`, in degrees: `Canny(gray, 50,
150)`, then `HoughLinesP(edges, 1, pi / 180, 80, minLineLength=100, maxLineGap=10)`, vertical lines left out and angles
past 45 degrees brought back by 90.

## The face

Fetched 2026-11-22. The download was checked against the checksum its source publishes before it was used.

- **File:** face_portrait_nasa.jpg
- **Source:** [Wikimedia Commons: Neil Armstrong pose.jpg](https://commons.wikimedia.org/wiki/File:Neil_Armstrong_pose.jpg) (NASA photo S69-31741, 1969-07-01), original SHA-1 `e75ad508ea394877b0a815109e7696db20de0d01`; resized to 410x512
- **Author:** NASA
- **License:** Public domain (a work of the US federal government; NASA's media guidelines ask that it not be used to imply endorsement)
- **Purpose:** One frontal face for `face_detect` (Haar cascade): one box, at (208, 100), 82x82
