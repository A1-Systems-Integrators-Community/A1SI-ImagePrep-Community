# Real test image sources

The photographs below are test fixtures only: copies sit in `engine/conformance/fixtures/` (`pixels/`, `cv/`)
and, prefixed `real_`, in `engine/packages/scoring/test/corpus/`. None ships in the app.

## Made by `engine/tools/test-photos.mjs`

`node engine/tools/test-photos.mjs --out <folder>` makes these byte for byte (checked 2026-12-26): it fetches each source,
checks it against a pinned SHA-256, crops and scales it once to 800 px wide, applies the one change named here, and writes
JPEG quality 85 without metadata. To replace one, change its recipe and record the data that depends on it again.

| File                   | Source                                                                                | Change                                                | Stands for                |
| ---------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------- |
| hazy_landscape.jpg     | Kodak `kodim16`                                                                       | contrast lowered towards a pale grey-blue             | a scene seen through haze |
| underexposed.jpg       | Kodak `kodim13`                                                                       | two and a half stops under                            | shadow recovery           |
| color_cast_warm.jpg    | Kodak `kodim21`                                                                       | red up, blue down                                     | white balance             |
| overexposed_bright.jpg | Kodak `kodim20`                                                                       | two stops over, clipped                               | highlight recovery        |
| noisy_lowlight.jpg     | Kodak `kodim08`                                                                       | three stops under, seeded Gaussian noise of 14 levels | denoising                 |
| faded_vintage.jpg      | Kodak `kodim03`                                                                       | saturation to 40%, blacks lifted, a yellow tint       | faded colours             |
| moire_feathers.jpg     | Kodak `kodim23`                                                                       | two beating gratings multiplied over the feathers     | moiré removal             |
| vignetted_lens.jpg     | Kodak `kodim07`                                                                       | corners darkened with the distance from the centre    | vignette correction       |
| portrait_1.jpg         | NASA jsc2003e41874, official portrait of Terrence W. Wilcutt (Robert Markowitz, 2003) | cropped square                                        | a portrait                |
| portrait_2.jpg         | NASA jsc2010e013041, official portrait of Mike Anderson (Robert Markowitz)            | cropped square                                        | a portrait                |
| portrait_3.jpg         | NASA S62-05540, official portrait of John H. Glenn Jr. (1962)                         | cropped square                                        | a portrait                |
| portrait_4.jpg         | NASA S81-34642, portrait of Joe H. Engle (1981)                                       | cropped square                                        | a portrait                |
| portrait_5.jpg         | NASA s85-31767, portrait of Richard Covey (1985)                                      | cropped square                                        | a portrait                |
| group_scene.jpg        | NASA 61a-117-0019, STS 61-A crew portrait aboard Challenger (1985)                    | cropped                                               | a group of eight faces    |

- **NASA** pictures (<https://images.nasa.gov>) are works of the US federal government, in the public domain. NASA's media
  guidelines ask that they not be used to imply endorsement.
- **Kodak:** the Kodak Lossless True Color Image Suite, from <https://r0k.us/graphics/kodak/>. That page says: "It is my
  understanding they have been released by the Eastman Kodak Company for unrestricted usage." It is the site owner's
  statement; no licence text from Kodak was found. The maintainer accepted these pictures for this repository
  (2026-12-27). The suite is a standard test set for image compression.

### Pictures made from them

These carry their source's terms too. The reference outputs in the `expected/`, `kit/` and `golden/` folders were
recorded from them, and are frozen.

| Files                                                                                    | Made from                        |
| ---------------------------------------------------------------------------------------- | -------------------------------- |
| `fixtures/pixels/`: `orient_1` to `orient_8`, `grey`, `p3_tagged`, `la`, `palette_trans` | `hazy_landscape`                 |
| `fixtures/cv/`: `hazy`, `moire`, `vignetted`                                             | the photograph each is named for |
| `fixtures/cv/`: `noisy`, `speckled`                                                      | `noisy_lowlight`                 |
| `fixtures/cv/`: `faded`, `dusty`                                                         | `faded_vintage`                  |
| `fixtures/cv/bordered`                                                                   | `color_cast_warm`                |
| `fixtures/cv/face_redeye`                                                                | `face_portrait_nasa`             |
| `fixtures/cv/`: `redeye_group`, `redeye_threequarter`                                    | `group_scene`                    |
| `conformance/grain/input` and `upscale/test/fixtures/in-rgb`, `in-rgba`                  | `hazy_landscape`                 |
| `scoring/test/golden/input`                                                              | `portrait_2`                     |

The three-quarter face is the cut `[60:280, 440:580]` (rows, columns) of `group_scene.jpg`.

`kit.json`'s `skew_angle_hazy.png` is OpenCV's median line angle on `fixtures/cv/hazy.png`, in degrees: `Canny(grey, 50,
150)`, then `HoughLinesP(edges, 1, pi / 180, 80, minLineLength=100, maxLineGap=10)`, vertical lines left out and angles
past 45 degrees brought back by 90.

## The face

Fetched 2026-11-22. The download was checked against the checksum its source publishes before it was used.

- **File:** face_portrait_nasa.jpg
- **Source:** [Wikimedia Commons: Neil Armstrong pose.jpg](https://commons.wikimedia.org/wiki/File:Neil_Armstrong_pose.jpg) (NASA photo S69-31741, 1969-07-01), original SHA-1 `e75ad508ea394877b0a815109e7696db20de0d01`; resized to 410x512
- **Author:** NASA
- **Licence:** Public domain (a work of the US federal government; NASA's media guidelines ask that it not be used to imply endorsement)
- **Purpose:** One frontal face for `face_detect` (Haar cascade): one box, at (208, 100), 82x82
