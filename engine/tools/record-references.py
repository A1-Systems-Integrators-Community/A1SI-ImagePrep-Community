# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
# /// script
# requires-python = "==3.13.*"
# dependencies = [
#   "numpy==2.5.5",
#   "opencv-python-headless==5.1.0.95",
#   "pillow==13.0.0",
#   "scikit-image==0.26.0",
#   "PyWavelets==1.8.0",
#   "scipy==1.18.1",
#   "torch==2.16.0",
# ]
# ///
"""
Makes the test pictures derived from the photographs of `test-photos.mjs`, and records what the engine is compared with
on them. Build and test tooling only: nothing here ships.

    node engine/tools/test-photos.mjs --out <folder>
    uv run engine/tools/record-references.py --photos <folder> --checkpoint <RealESRGAN_x4plus.pth>
    uv run engine/tools/record-references.py --check

The first form writes; `--check` writes nothing and says which files differ from what it would write. Both do only a
part with `--only fixtures,pixels,cv,kit,grain,scores,upscale` or some of these. The checkpoint is the one
`engine/packages/upscale/src/model.ts` pins; without it the case of the real network is left alone. Run
`npm --prefix engine run format` after writing, for the JSON files.

No engine code runs here. Every step is Pillow's, OpenCV's, scikit-image's, NumPy's or PyTorch's own function, at the
versions above, with the arithmetic between them written out, so the data is a reference the engine did not make.
Film grain is random: its cases are compared by their distribution. OpenCV's RGB to HSV differs by a level of
saturation on a few colors between its builds (accepted.json A-P07): the data is recorded on macOS arm64.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageCms, ImageDraw, ImageEnhance, ImageFont, ImageOps
from PIL.Image import Resampling, Transpose
from skimage.filters import threshold_sauvola
from skimage.restoration import denoise_tv_chambolle, denoise_wavelet

ENGINE = Path(__file__).resolve().parent.parent
CHECKPOINT_SHA256 = "4fa0d38905f75ac06eb49a7951b426670021be3018265fd191d2125df9d682f1"

# The photographs with one documented change each (test-photos.mjs)
TRAITS = (
    "hazy_landscape",
    "underexposed",
    "color_cast_warm",
    "overexposed_bright",
    "noisy_lowlight",
    "faded_vintage",
    "moire_feathers",
    "vignetted_lens",
)
IN_PIXELS = ("hazy_landscape", "underexposed", "color_cast_warm", "overexposed_bright")

# The fixtures that come from those photographs: the cases that use another one are not recorded here
DERIVED = {
    *(f"{name}.jpg" for name in IN_PIXELS),
    *(f"orient_{n}.jpg" for n in range(1, 9)),
    *("gray.jpg", "la.png", "palette_trans.png", "p3_tagged.jpg"),
    *(f"cv/{n}.png" for n in ("hazy", "moire", "vignetted", "noisy", "speckled", "faded", "dusty", "bordered")),
    "pixels/color_cast_warm.jpg",
}


def u8(values: np.ndarray) -> np.ndarray:
    """Clipped to 0 to 255 and truncated."""
    return np.clip(values, 0, 255).astype(np.uint8)


def array(im: Image.Image) -> np.ndarray:
    return np.asarray(im)


# ---- Output ----------------------------------------------------------------------------------------------------------


class Output:
    """Writes the files, or, in a check, compares each with the one in the repository (pictures by their samples)."""

    def __init__(self, check: bool) -> None:
        self.check = check
        self.count = 0
        self.differ: list[str] = []

    def _done(self, path: Path, same: bool) -> None:
        self.count += 1
        if not same:
            self.differ.append(str(path))

    def data(self, path: Path, content: bytes) -> None:
        if self.check:
            self._done(path, path.is_file() and path.read_bytes() == content)
        else:
            path.write_bytes(content)
            self._done(path, True)

    def png(self, path: Path, im: Image.Image | np.ndarray) -> None:
        im = im if isinstance(im, Image.Image) else Image.fromarray(im)
        if self.check:
            old = Image.open(path) if path.is_file() else None
            same = old is not None and old.mode == im.mode and np.array_equal(array(old), array(im))
            self._done(path, same)
        else:
            im.info = {k: v for k, v in im.info.items() if k == "transparency"}
            im.save(path, "PNG", optimize=True)
            self._done(path, True)

    def json(self, path: Path, value: object) -> None:
        if self.check:
            self._done(path, json.loads(path.read_text()) == value)
        else:
            path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")
            self._done(path, True)


# ---- The derived pictures --------------------------------------------------------------------------------------------


def jpeg(im: Image.Image, quality: int, **options: object) -> bytes:
    out = io.BytesIO()
    im.save(out, "JPEG", quality=quality, **options)
    return out.getvalue()


def ramp(low: int, high: int, count: int) -> np.ndarray:
    return np.round(np.linspace(low, high, count)).astype(np.uint8)


def with_ramp(im: Image.Image, low: int) -> Image.Image:
    """The picture with an alpha channel that rises from `low` at the left to 255 at the right."""
    out = im.convert("RGBA")
    out.putalpha(Image.fromarray(np.tile(ramp(low, 255, im.width), (im.height, 1))))
    return out


def salt_and_pepper(im: Image.Image) -> Image.Image:
    """2% of the pixels black, then 2% white (seeded)."""
    rng = np.random.default_rng(20261230)
    out = array(im).copy()
    flat = out.reshape(-1, 3)
    for value in (0, 255):
        flat[rng.choice(len(flat), len(flat) // 50, replace=False)] = value
    return Image.fromarray(out)


def dust_and_scratches(im: Image.Image) -> Image.Image:
    """Forty dark specks of 2 x 2 pixels and twelve light scratches one pixel high (seeded)."""
    rng = np.random.default_rng(20261231)
    out = array(im).copy()
    h, w = out.shape[:2]
    for _ in range(40):
        y, x = int(rng.integers(0, h - 2)), int(rng.integers(0, w - 2))
        out[y : y + 2, x : x + 2] = 20
    for _ in range(12):
        length = int(rng.integers(5, 40))
        y, x = int(rng.integers(0, h)), int(rng.integers(0, w - length))
        out[y, x : x + length] = 250
    return Image.fromarray(out)


def make_fixtures(root: Path, photo, out: Output) -> None:
    pixels, cv = root / "conformance/fixtures/pixels", root / "conformance/fixtures/cv"
    corpus = root / "packages/scoring/test/corpus"
    for name in TRAITS:
        out.data(corpus / f"real_{name}.jpg", photo(name))
    for name in IN_PIXELS:
        out.data(pixels / f"{name}.jpg", photo(name))

    def small(name: str, width: int, height: int) -> Image.Image:
        return Image.open(io.BytesIO(photo(name))).convert("RGB").resize((width, height), Resampling.LANCZOS)

    # pixels: one small copy with each EXIF orientation, and in the modes a decoder meets
    copy = small("hazy_landscape", 160, 100)
    for orientation in range(1, 9):
        exif = Image.Exif()
        exif[274] = orientation
        out.data(pixels / f"orient_{orientation}.jpg", jpeg(copy, 92, exif=exif))
    out.data(pixels / "gray.jpg", jpeg(copy.convert("L"), 92))
    la = copy.convert("LA")
    la.putalpha(Image.linear_gradient("L").resize(copy.size))
    out.png(pixels / "la.png", la)
    palette = copy.quantize(64)
    palette.info["transparency"] = 3
    out.png(pixels / "palette_trans.png", palette)
    # Its contrast and color are raised, so that as Display P3 values 1.5% of its pixels lie outside sRGB
    vivid = ImageEnhance.Color(ImageEnhance.Contrast(copy).enhance(1.6)).enhance(1.5)
    profile = (root / "packages/pixels/test/fixtures/icc/display-p3.icc").read_bytes()
    out.data(pixels / "p3_tagged.jpg", jpeg(vivid, 95, icc_profile=profile))

    # cv: small copies, some with a defect drawn on them
    out.png(cv / "hazy.png", small("hazy_landscape", 320, 180))
    for name, source in (("moire", "moire_feathers"), ("vignetted", "vignetted_lens")):
        out.png(cv / f"{name}.png", small(source, 320, 213))
    for name, source in (("noisy", "noisy_lowlight"), ("faded", "faded_vintage")):
        out.png(cv / f"{name}.png", small(source, 320, 213))
    out.png(cv / "speckled.png", salt_and_pepper(small("noisy_lowlight", 240, 160)))
    out.png(cv / "dusty.png", dust_and_scratches(small("faded_vintage", 240, 160)))
    bordered = Image.new("RGB", (271, 171), "white")
    warm = Image.open(io.BytesIO(photo("color_cast_warm"))).convert("RGB")
    bordered.paste(warm.resize((200, 132), Resampling.LANCZOS, reducing_gap=2.0), (30, 17))
    out.png(cv / "bordered.png", bordered)

    # grain and upscale: cuts of the hazy photograph at its own size (the upscaled one has the river, its bank and a bison)
    hazy = Image.open(io.BytesIO(photo("hazy_landscape"))).convert("RGB")
    cut = hazy.crop((300, 155, 500, 295))
    out.png(root / "conformance/grain/input.png", cut)
    alpha = cut.convert("RGBA")
    alpha.putalpha(Image.fromarray(np.tile(np.linspace(40, 255, 200).astype(np.uint8), (140, 1))))
    out.png(root / "conformance/grain/input-rgba.png", alpha)
    upscale = root / "packages/upscale/test/fixtures"
    out.png(upscale / "in-rgb.png", hazy.crop((600, 240, 732, 370)))
    out.png(upscale / "in-rgba.png", with_ramp(hazy.crop((400, 300, 440, 330)), 0))


# ---- The steps of the pixels package ---------------------------------------------------------------------------------

PROFILES: dict[str, bytes] = {}  # the wide-gamut working spaces, by name


def load_profiles(root: Path) -> None:
    icc = root / "packages/pixels/test/fixtures/icc"
    PROFILES["display_p3"] = (icc / "display-p3.icc").read_bytes()
    PROFILES["adobe_rgb"] = (icc / "adobe-rgb-1998-compatible.icc").read_bytes()


def into_space(im: Image.Image, space: str) -> Image.Image:
    """The picture in the job's working space, through its own profile (sRGB when it has none)."""
    icc = im.info.get("icc_profile")
    if im.mode not in ("RGB", "RGBA"):
        clear = im.mode in ("LA", "PA") or "transparency" in im.info
        im = im.convert("RGBA" if clear else "RGB")
    target = PROFILES.get(space)
    if icc == target:  # the same profile, or none for sRGB
        return im

    def profile(data: bytes | None) -> ImageCms.ImageCmsProfile:
        return ImageCms.ImageCmsProfile(io.BytesIO(data) if data else ImageCms.createProfile("sRGB"))

    intent = ImageCms.Intent.RELATIVE_COLORIMETRIC
    return ImageCms.profileToProfile(im, profile(icc), profile(target), intent, im.mode)


def color(value: str, space: str) -> tuple[int, ...]:
    """A `#rrggbb` color, which a person gives as sRGB, in the working space."""
    rgb = tuple(int(value[i : i + 2], 16) for i in (1, 3, 5))
    return into_space(Image.new("RGB", (1, 1), rgb), space).getpixel((0, 0))


ORIENTATION = {
    2: Transpose.FLIP_LEFT_RIGHT,
    3: Transpose.ROTATE_180,
    4: Transpose.FLIP_TOP_BOTTOM,
    5: Transpose.TRANSPOSE,
    6: Transpose.ROTATE_270,
    7: Transpose.TRANSVERSE,
    8: Transpose.ROTATE_90,
}
TURNS = {90: Transpose.ROTATE_90, 180: Transpose.ROTATE_180, 270: Transpose.ROTATE_270}


def decode(file: Path, options: dict) -> Image.Image:
    im = Image.open(file)
    orientation = im.getexif().get(274, 1)
    im = into_space(im, options.get("color_profile") or "srgb")
    im = im.transpose(ORIENTATION[orientation]) if orientation in ORIENTATION else im.copy()
    im.info = {}
    return im


def on_lightness(im: Image.Image, fn) -> Image.Image:
    lab = cv2.cvtColor(array(im), cv2.COLOR_RGB2LAB)
    lab[..., 0] = fn(lab[..., 0])
    return Image.fromarray(cv2.cvtColor(lab, cv2.COLOR_LAB2RGB))


KERNELS = {
    "lanczos": Resampling.LANCZOS,
    "bicubic": Resampling.BICUBIC,
    "bilinear": Resampling.BILINEAR,
    "nearest": Resampling.NEAREST,
}


def resize(im: Image.Image, options: dict) -> Image.Image:
    kernel = KERNELS[options.get("resampling") or "lanczos"]
    mode = options.get("resize_mode") or "fit"
    w, h = options.get("target_width") or 0, options.get("target_height") or 0

    def scaled(ratio: float) -> tuple[int, int]:
        return max(1, round(im.width * ratio)), max(1, round(im.height * ratio))

    if mode == "percent":
        return im.resize(scaled(w / 100), kernel)
    one_side = not w or not h
    w = w or max(1, round(im.width * (h / im.height)))
    h = h or max(1, round(im.height * (w / im.width)))
    if mode in ("fit", "fit_down"):
        if not one_side:
            w, h = scaled(min(w / im.width, h / im.height))
        if mode == "fit_down" and w >= im.width and h >= im.height:
            return im
    elif mode == "fill":
        big = im.resize(scaled(max(w / im.width, h / im.height)), kernel)
        left, top = (big.width - w) // 2, (big.height - h) // 2
        return big.crop((left, top, left + w, top + h))
    return im.resize((w, h), kernel)


def ratio_of(text: str) -> float:
    w, h = text.split(":")
    return int(w) / int(h)


def crop_to_ratio(im: Image.Image, ratio: float) -> Image.Image:
    if im.width / im.height > ratio:
        w, h = max(1, round(im.height * ratio)), im.height
    else:
        w, h = im.width, max(1, round(im.width / ratio))
    left, top = (im.width - w) // 2, (im.height - h) // 2
    return im.crop((left, top, left + w, top + h))


def pad_to_ratio(im: Image.Image, ratio: float, fill: tuple[int, ...]) -> Image.Image:
    own = im.width / im.height
    if abs(own - ratio) < 0.01:
        return im
    size = (im.width, int(im.width / ratio)) if own > ratio else (int(im.height * ratio), im.height)
    out = Image.new(im.mode, size, fill)
    out.paste(im, ((size[0] - im.width) // 2, (size[1] - im.height) // 2))
    return out


def circle_crop(im: Image.Image, background: tuple[int, ...] | None) -> Image.Image:
    side = min(im.size)
    left, top = (im.width - side) // 2, (im.height - side) // 2
    square = im.crop((left, top, left + side, top + side)).convert("RGB")
    offset = np.arange(side, dtype=np.float32) + np.float32(0.5 - side / 2)
    distance = np.sqrt(offset[None] ** 2 + offset[:, None] ** 2)
    coverage = np.clip(np.float32(side / 2 + 0.5) - distance, 0, 1)
    mask = Image.fromarray(np.round(coverage * 255).astype(np.uint8))
    if background:
        out = Image.new("RGB", square.size, background)
        out.paste(square, (0, 0), mask)
        return out
    square.putalpha(mask)
    clear = array(square).copy()
    clear[clear[..., 3] == 0] = 0
    return Image.fromarray(clear)


def add_levels(im: Image.Image, red: float = 0, green: float = 0, blue: float = 0) -> Image.Image:
    return Image.fromarray(u8(array(im).astype(np.float32) + np.float32([red, green, blue])))


def gray_world(im: Image.Image) -> Image.Image:
    a = array(im).astype(np.float32)
    means = a.reshape(-1, 3).mean(0, dtype=np.float64)
    return Image.fromarray(u8(a * (means.mean() / means).astype(np.float32)))


def shadows_highlights(im: Image.Image, shadows: float, highlights: float) -> Image.Image:
    def fn(lightness: np.ndarray) -> np.ndarray:
        value = lightness.astype(np.float32)
        value = value + np.clip((128 - value) / 128, 0, 1) * (shadows / 100) * 50
        value = value + np.clip((value - 128) / 127, 0, 1) * (highlights / 100) * 50
        return u8(value)

    return on_lightness(im, fn)


TONE_CURVES = {
    "s_curve": [(0, 0), (64, 48), (128, 140), (192, 210), (255, 255)],
    "brighten_shadows": [(0, 0), (48, 72), (128, 140), (255, 255)],
    "darken_highlights": [(0, 0), (128, 118), (200, 170), (255, 240)],
    "high_contrast": [(0, 0), (48, 20), (128, 128), (208, 235), (255, 255)],
    "low_contrast": [(0, 30), (128, 128), (255, 225)],
}


def tone_curve(im: Image.Image, name: str) -> Image.Image:
    xs, ys = zip(*TONE_CURVES[name], strict=True)
    table = np.interp(np.arange(256), xs, ys).astype(np.uint8)
    return on_lightness(im, lambda lightness: table[lightness])


def vibrance(im: Image.Image, amount: float) -> Image.Image:
    hsv = cv2.cvtColor(array(im), cv2.COLOR_RGB2HSV)
    s = hsv[..., 1].astype(np.float32)
    hsv[..., 1] = u8(s + (amount / 100) * 80 * (1 - s / 255))
    return Image.fromarray(cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB))


def sharpen(im: Image.Image, factor: float, sigma: float, threshold: float = 0) -> Image.Image:
    """An unsharp mask on the lightness; clarity is the same with a wide blur."""

    def fn(lightness: np.ndarray) -> np.ndarray:
        value = lightness.astype(np.float32)
        detail = value - cv2.GaussianBlur(value, (0, 0), sigma)
        if threshold > 0:
            detail = np.where(np.abs(detail) > threshold, detail, 0)
        return u8(value + detail * factor)

    return on_lightness(im, fn)


def watermark(im: Image.Image, text: str, opacity: float, fill: tuple[int, ...]) -> Image.Image:
    """At the bottom right, in Pillow's built-in font (10 px): the glyphs differ from the engine's (class V)."""
    font = ImageFont.load_default()
    layer = Image.new("RGBA", im.size)
    draw = ImageDraw.Draw(layer)
    left, top, right, bottom = draw.textbbox((0, 0), text, font=font)
    x, y = int(0.95 * im.width - (right - left) * 0.95), int(0.95 * im.height - (bottom - top) * 0.95)
    draw.text((x, y), text, font=font, fill=(*fill, int(opacity * 255)))
    return Image.alpha_composite(im.convert("RGBA"), layer).convert(im.mode)


def run_pixels(im: Image.Image, options: dict) -> Image.Image:
    """The steps of the pixels package in the pipeline's order. Every photograph is RGB: no case sets an alpha aside."""
    get = options.get
    space = get("color_profile") or "srgb"
    if get("rotation_fixed"):
        im = im.transpose(TURNS[get("rotation_fixed")])
    if get("rotation_angle"):
        fill = tuple(get("rotation_fill_color"))
        im = im.rotate(get("rotation_angle"), Resampling.BICUBIC, get("rotation_expand", True), fillcolor=fill)
    if get("flip_horizontal"):
        im = im.transpose(Transpose.FLIP_LEFT_RIGHT)
    if get("crop_mode") == "aspect_ratio":
        im = crop_to_ratio(im, ratio_of(get("crop_aspect_ratio")))
    if get("target_width") or get("target_height"):
        im = resize(im, options)
    if get("circle_crop"):
        flat = (get("output_format") or "jpeg") == "jpeg"
        im = circle_crop(im, color(get("circle_crop_background") or "#ffffff", space) if flat else None)
    if get("border_width"):
        im = ImageOps.expand(im, get("border_width"), color(get("border_color"), space))
    if get("aspect_ratio_pad"):
        fill = color(get("aspect_ratio_pad_color") or "#000000", space)
        im = pad_to_ratio(im, ratio_of(get("aspect_ratio_pad")), fill)
    if get("auto_levels"):
        im = ImageOps.autocontrast(im, cutoff=0.5)
    if get("auto_contrast"):
        im = ImageOps.autocontrast(im, cutoff=0.5, preserve_tone=True)
    if get("auto_white_balance"):
        im = gray_world(im)
    if get("brightness"):
        im = ImageEnhance.Brightness(im).enhance(1 + get("brightness") / 100)
    if get("contrast_adjust"):
        im = ImageEnhance.Contrast(im).enhance(1 + get("contrast_adjust") / 100)
    if get("exposure_ev"):
        im = Image.fromarray(u8(array(im).astype(np.float32) * np.float32(2 ** get("exposure_ev"))))
    if get("gamma"):
        im = im.point([int((i / 255) ** get("gamma") * 255) for i in range(256)] * 3)
    if get("shadows") or get("highlights"):
        im = shadows_highlights(im, get("shadows") or 0, get("highlights") or 0)
    if get("tone_curve_preset"):
        im = tone_curve(im, get("tone_curve_preset"))
    if get("color_temperature"):
        shift = get("color_temperature") / 100 * 30
        im = add_levels(im, red=shift, blue=-shift)
    if get("tint_adjust"):
        im = add_levels(im, green=-(get("tint_adjust") / 100 * 25))
    if get("vibrance"):
        im = vibrance(im, get("vibrance"))
    if get("saturation_adjust"):
        im = ImageEnhance.Color(im).enhance(1 + get("saturation_adjust") / 100)
    if get("histogram_equalization"):
        im = on_lightness(im, cv2.equalizeHist)
    if get("sharpen_amount"):
        im = sharpen(im, get("sharpen_amount") / 100, get("sharpen_radius", 2.0), get("sharpen_threshold", 0))
    if get("clarity"):
        im = sharpen(im, get("clarity") / 100 * 0.8, max(20, min(im.size) * 0.02))
    if get("watermark_text"):
        fill = color(get("watermark_color"), space)
        im = watermark(im, get("watermark_text"), get("watermark_opacity") or 0.5, fill)
    return im


def encode(im: Image.Image, options: dict) -> tuple[bytes, int]:
    """The output file and the quality it took: for a size target, the highest from 30 whose file fits."""
    fmt = options.get("output_format") or "jpeg"
    icc = PROFILES.get(options.get("color_profile") or "srgb")
    extra: dict = {"icc_profile": icc} if icc else {}
    if options.get("dpi"):
        extra["dpi"] = (options["dpi"], options["dpi"])

    def at(quality: int) -> bytes:
        if fmt == "jpeg":
            sampling = {"subsampling": 0} if quality >= 95 else {}
            return jpeg(im, quality, optimize=True, **sampling, **extra)
        out = io.BytesIO()
        im.save(out, "WEBP", quality=quality, method=4, **extra)
        return out.getvalue()

    quality = options.get("quality") or 90
    target = options.get("optimize_target_bytes") if options.get("optimize_file_size") else None
    best = (at(quality), quality)
    if target and len(best[0]) > target:
        low, high = 30, quality - 1
        while low <= high:
            middle = (low + high) // 2
            data = at(middle)
            if len(data) <= target:
                best, low = (data, middle), middle + 1
            else:
                high = middle - 1
    return best


def record_pixels(root: Path, out: Output) -> None:
    load_profiles(root)
    folder = root / "conformance/pixels"
    index = json.loads((folder / "expected/index.json").read_text())
    for case in json.loads((folder / "cases.json").read_text())["cases"]:
        name, options = case["id"], case["options"]
        if case["fixture"] not in DERIVED:
            continue
        im = run_pixels(decode(root / "conformance/fixtures/pixels" / case["fixture"], options), options)
        out.png(folder / f"expected/{name}.png", im)
        index[name]["size"] = list(im.size)
        if case.get("encode"):
            data, quality = encode(im, options)
            out.png(folder / f"expected/{name}.encoded.png", Image.open(io.BytesIO(data)))
            index[name]["encoded"]["bytes"] = len(data)
            index[name]["params"]["format_conversion"]["quality"] = quality
    out.json(folder / "expected/index.json", index)


# ---- The steps of the cv package -------------------------------------------------------------------------------------


def denoise(a: np.ndarray, method: str, strength: float) -> np.ndarray:
    if method == "nlm":
        h = min(20, max(3, 3 + strength * 0.17))
        bgr = cv2.cvtColor(a, cv2.COLOR_RGB2BGR)
        return cv2.cvtColor(cv2.fastNlMeansDenoisingColored(bgr, None, h, h, 7, 21), cv2.COLOR_BGR2RGB)
    if method == "gaussian":
        return cv2.GaussianBlur(a, (0, 0), max(0.5, strength * 0.05 + 0.5))
    if method == "median":
        return cv2.medianBlur(a, min(15, max(3, int(strength / 8) * 2 + 3)))
    unit = a.astype(np.float64) / 255
    if method == "wavelet":
        sigma = max(0.01, strength * 0.002)
        return u8(
            np.clip(denoise_wavelet(unit, sigma, "db1", "soft", method="BayesShrink", channel_axis=-1), 0, 1) * 255
        )
    if method == "tv":
        weight = max(0.01, strength * 0.005)
        return u8(np.clip(denoise_tv_chambolle(unit, weight, channel_axis=-1), 0, 1) * 255)
    # bilateral, and any name that is none of these
    diameter, sigma = min(15, max(5, int(strength / 10) + 5)), min(150, max(10, strength * 1.5))
    return cv2.cvtColor(
        cv2.bilateralFilter(cv2.cvtColor(a, cv2.COLOR_RGB2BGR), diameter, sigma, sigma), cv2.COLOR_BGR2RGB
    )


def dehaze(a: np.ndarray, strength: float) -> np.ndarray:
    """He et al.'s dark channel prior."""
    unit = a.astype(np.float64) / 255
    h, w = a.shape[:2]
    side = max(5, min(h, w) // 50)
    patch = cv2.getStructuringElement(cv2.MORPH_RECT, (side + (side % 2 == 0),) * 2)
    dark = cv2.erode(unit.min(2), patch)
    # Of equally bright pixels the last ones count, as in the engine: the method names no rule, and NumPy's default sort
    # leaves the choice open (accepted.json A-C03)
    brightest = np.argsort(dark.ravel(), kind="stable")[-max(1, h * w // 1000) :]
    air = np.clip(unit.reshape(-1, 3)[brightest].mean(0), 0.1, 1)
    omega = 0.3 + strength / 100 * 0.65
    transmission = np.clip(1 - omega * cv2.erode((unit / air).min(2), patch), 0.1, 1)
    refined = np.maximum(cv2.bilateralFilter(transmission.astype(np.float32), 9, 0.1, 20), 0.1)
    return u8(((unit - air) / refined[..., None] + air) * 255)


def chromatic_aberration(a: np.ndarray, strength: float) -> np.ndarray:
    h, w = a.shape[:2]
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    dx, dy = (x - np.float32(w / 2)) / np.float32(w / 2), (y - np.float32(h / 2)) / np.float32(h / 2)
    radius = np.sqrt(dx * dx + dy * dy)
    scale = strength / 100 * 2
    out = a.copy()
    for channel, factor in ((0, np.float32(-scale)), (2, np.float32(scale * 0.6))):
        shift = factor * radius
        out[..., channel] = cv2.remap(
            a[..., channel], x + dx * shift, y + dy * shift, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT
        )
    return out


def vignette(a: np.ndarray, strength: float) -> np.ndarray:
    h, w = a.shape[:2]
    x, y = np.meshgrid(np.linspace(-1, 1, w), np.linspace(-1, 1, h))
    return u8(a * (1 + strength / 100 * 0.3 * np.sqrt(x**2 + y**2) ** 2)[..., None])


def distortion(a: np.ndarray, k1: float, k2: float) -> np.ndarray:
    if k1 == 0 and k2 == 0:
        return a
    h, w = a.shape[:2]
    camera = np.array([[max(w, h), 0, w / 2], [0, max(w, h), h / 2], [0, 0, 1]], np.float64)
    return cv2.undistort(a, camera, np.array([k1, k2, 0, 0], np.float64))


CROSS = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))


def despeckle(a: np.ndarray, strength: float) -> np.ndarray:
    median = cv2.medianBlur(a, min(7, max(3, int(strength / 20) * 2 + 3)))
    return cv2.morphologyEx(median, cv2.MORPH_OPEN, CROSS) if strength > 30 else median


def dust(a: np.ndarray, radius: int, threshold: float) -> np.ndarray:
    median = cv2.medianBlur(a, min(21, max(3, radius * 2 + 1)))
    far = np.abs(a.astype(np.int16) - median).max(2) > threshold
    return np.where(far[..., None], median, a)


def moire(a: np.ndarray, strength: float) -> np.ndarray:
    """Peaks of the spectrum in a ring around its center are lowered."""
    h, w = a.shape[:2]
    cy, cx = h // 2, w // 2
    y, x = np.ogrid[:h, :w]
    distance = np.sqrt((y - cy) ** 2 + (x - cx) ** 2)
    ring = (distance > min(cy, cx) * 0.05) & (distance < min(cy, cx) * 0.9)
    out = np.empty_like(a)
    for channel in range(3):
        spectrum = np.fft.fftshift(np.fft.fft2(a[..., channel].astype(np.float64)))
        magnitude = np.log1p(np.abs(spectrum))
        above = magnitude - cv2.GaussianBlur(magnitude, (0, 0), 5)
        peaks = (above > above.std() * (2 - strength / 100)) & ring
        mask = cv2.GaussianBlur(np.where(peaks, 1 - strength / 100 * 0.9, 1.0), (0, 0), 2)
        out[..., channel] = u8(np.real(np.fft.ifft2(np.fft.ifftshift(spectrum * mask))))
    return out


def descreen(a: np.ndarray, strength: float) -> np.ndarray:
    share = min(1.0, strength / 100 * 0.8)
    return cv2.addWeighted(a, 1 - share, cv2.GaussianBlur(a, (0, 0), max(0.5, strength * 0.03 + 0.5)), share, 0)


def auto_trim(a: np.ndarray, fuzz: float) -> np.ndarray:
    f = a.astype(np.float32)
    border = np.median(np.stack([f[0, 0], f[0, -1], f[-1, 0], f[-1, -1]]), axis=0)
    ys, xs = np.where(np.sqrt(((f - border) ** 2).sum(2)) > fuzz * 2.55)
    return a[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1] if len(ys) else a


CAST_GAINS = {"warm": [1.05, 1.0, 0.85], "cool": [0.9, 0.95, 1.1]}


def color_cast(a: np.ndarray, target: str) -> np.ndarray:
    if target == "auto":
        return array(gray_world(Image.fromarray(a)))
    return u8(a.astype(np.float32) * np.float32(CAST_GAINS[target]))


def restore_faded(a: np.ndarray, strength: float) -> np.ndarray:
    im = ImageOps.autocontrast(Image.fromarray(a), cutoff=max(0.5, strength * 0.02))
    if strength > 20:
        im = on_lightness(im, cv2.createCLAHE(1.5 + strength / 100 * 2, (8, 8)).apply)
    if strength > 10:
        im = ImageEnhance.Color(im).enhance(1 + strength / 100 * 0.5)
    return array(im)


def binarize(a: np.ndarray, method: str, block: int) -> np.ndarray:
    gray = cv2.cvtColor(a, cv2.COLOR_RGB2GRAY)
    if method == "adaptive":
        block += block % 2 == 0
        kind = cv2.ADAPTIVE_THRESH_GAUSSIAN_C
        return np.dstack([cv2.adaptiveThreshold(gray, 255, kind, cv2.THRESH_BINARY, block, 2)] * 3)
    return np.dstack([((gray > threshold_sauvola(gray, block)) * 255).astype(np.uint8)] * 3)


def skew_angle(a: np.ndarray) -> float:
    """The median angle of the straight lines, in degrees; vertical ones are left out."""
    edges = cv2.Canny(cv2.cvtColor(a, cv2.COLOR_RGB2GRAY), 50, 150)
    lines = cv2.HoughLinesP(edges, 1, np.pi / 180, 80, minLineLength=100, maxLineGap=10)
    angles = []
    for x1, y1, x2, y2 in [] if lines is None else lines.reshape(-1, 4).tolist():
        if abs(x2 - x1) < 1:
            continue
        angle = math.degrees(math.atan2(y2 - y1, x2 - x1))
        angles.append(angle - 90 if angle > 45 else angle + 90 if angle < -45 else angle)
    return float(np.median(angles)) if angles else 0.0


def deskew(im: Image.Image) -> Image.Image:
    angle = skew_angle(array(im))
    if abs(angle) > 15 or abs(angle) < 0.1:
        return im
    return im.rotate(angle, Resampling.BICUBIC, expand=True, fillcolor=(255, 255, 255))


def dewarp(a: np.ndarray, strength: float) -> np.ndarray:
    """A polynomial through the densest row of edges of each vertical strip, made flat."""
    h, w = a.shape[:2]
    edges = cv2.Canny(cv2.cvtColor(a, cv2.COLOR_RGB2GRAY), 50, 150)
    strips = min(20, w // 50)
    width, box = w // strips, np.ones(max(1, h // 20)) / max(1, h // 20)
    xs, ys = [], []
    for i in range(strips):
        rows = edges[:, i * width : (i + 1) * width].sum(1).astype(np.float64)
        if rows.any():
            xs.append(i * width + width // 2)
            ys.append(int(np.argmax(np.convolve(rows, box, "same"))))
    if len(xs) < 4:
        return a
    curve = np.polyval(np.polyfit(xs, ys, 2 if len(xs) < 8 else 3), np.arange(w))
    shift = ((curve - curve.mean()) * (strength / 100)).astype(np.float32)
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    return cv2.remap(a, x, y + shift[None], cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REPLICATE)


CV_STEPS = {
    "denoise_method": lambda a, o: denoise(a, o["denoise_method"], o["denoise_strength"]),
    "dehaze": lambda a, o: dehaze(a, o["dehaze_strength"]),
    "lens_ca_removal": lambda a, o: chromatic_aberration(a, o["lens_ca_strength"]),
    "lens_vignette_correction": lambda a, o: vignette(a, o["lens_vignette_strength"]),
    "lens_distortion_correction": lambda a, o: distortion(a, o["lens_distortion_k1"], o["lens_distortion_k2"]),
    "despeckle": lambda a, o: despeckle(a, o["despeckle_strength"]),
    "dust_scratch_removal": lambda a, o: dust(a, o["dust_scratch_radius"], o["dust_scratch_threshold"]),
    "moire_removal": lambda a, o: moire(a, o["moire_strength"]),
    "descreen": lambda a, o: descreen(a, o["descreen_strength"]),
    "auto_trim": lambda a, o: auto_trim(a, o["auto_trim_fuzz"]),
    "remove_color_cast": lambda a, o: color_cast(a, o["color_cast_target"]),
    "restore_faded": lambda a, o: restore_faded(a, o["restore_faded_strength"]),
    "binarize": lambda a, o: binarize(a, o["binarize_method"], o["binarize_block_size"]),
    "invert_negative": lambda a, _: array(ImageOps.invert(Image.fromarray(a))),
    "deskew": lambda a, _: array(deskew(Image.fromarray(a))),
    "content_dewarp": lambda a, o: dewarp(a, o["content_dewarp_strength"]),
    "red_eye_removal": lambda a, _: a,  # its one case here has no eyes
}


def record_cv(root: Path, out: Output) -> None:
    folder = root / "conformance/cv"
    index = json.loads((folder / "expected/index.json").read_text())
    for case in json.loads((folder / "cases.json").read_text())["cases"]:
        if case["fixture"] not in DERIVED:
            continue
        (step,) = (name for name in CV_STEPS if case["options"].get(name))  # every case has one step
        if step == "red_eye_removal" and case["id"] != "red-eye-none":
            raise SystemExit(f"{case['id']}: red-eye removal is recorded only for a picture without eyes")
        source = array(decode(root / "conformance/fixtures" / case["fixture"], {}))
        result = np.ascontiguousarray(CV_STEPS[step](source, case["options"]))
        out.png(folder / f"expected/{case['id']}.png", result)
        index[case["id"]]["size"] = [result.shape[1], result.shape[0]]
    out.json(folder / "expected/index.json", index)


def record_kit(root: Path, out: Output) -> None:
    """Single OpenCV and scikit-image calls on the corner of `speckled.png`; the pictures hold OpenCV's BGR order."""
    fixtures, folder = root / "conformance/fixtures/cv", root / "conformance/cv"
    bgr = np.ascontiguousarray(array(Image.open(fixtures / "speckled.png"))[:96, :128, ::-1])
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    lab, hsv = cv2.cvtColor(bgr, cv2.COLOR_LBGR2LAB), cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    level, otsu = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    y, x = np.mgrid[0:96, 0:128].astype(np.float32)
    wave = y + (3.3 * np.sin(x / 9.0)).astype(np.float32)
    camera = np.array([[128, 0, 64], [0, 128, 48], [0, 0, 1]], np.float64)
    equalizer = cv2.createCLAHE(3.1, (8, 8))
    gaussian = cv2.ADAPTIVE_THRESH_GAUSSIAN_C
    pictures = {
        "input_bgr": bgr,
        "gray": gray,
        **{f"median_{k}": cv2.medianBlur(bgr, k) for k in (3, 5, 7, 9, 21)},
        "gauss_8u_s2": cv2.GaussianBlur(bgr, (0, 0), 2),
        "gauss_8u_s07": cv2.GaussianBlur(bgr, (0, 0), 0.7),
        "bilateral_9_75": cv2.bilateralFilter(bgr, 9, 75, 75),
        "bilateral_5_10": cv2.bilateralFilter(bgr, 5, 10, 10),
        "nlm_gray_h12": cv2.fastNlMeansDenoising(gray, None, 12, 7, 21),
        "nlm_colored_h10": cv2.fastNlMeansDenoisingColored(bgr, None, 10, 10, 7, 21),
        "lbgr2lab": lab,
        "lab2lbgr": cv2.cvtColor(lab, cv2.COLOR_LAB2LBGR),
        "hsv": hsv,
        "hsv2bgr": cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR),
        # sizes the 8 x 8 grid divides, and does not
        **{
            f"clahe_{h}x{w}": equalizer.apply(np.ascontiguousarray(gray[:h, :w]))
            for h, w in ((96, 128), (93, 128), (96, 125))
        },
        "otsu": otsu,
        "adaptive_11": cv2.adaptiveThreshold(gray, 255, gaussian, cv2.THRESH_BINARY, 11, 2),
        "sauvola_15": ((gray > threshold_sauvola(gray, 15)) * 255).astype(np.uint8),
        "open_ellipse3": cv2.morphologyEx(bgr, cv2.MORPH_OPEN, CROSS),
        "canny": cv2.Canny(gray, 50, 150),
        "dilate3_x3": cv2.dilate(cv2.Canny(gray, 50, 150), None, iterations=3),
        "undistort": cv2.undistort(bgr, camera, np.array([-0.3, 0.1, 0, 0])),
        "remap_lanczos4": cv2.remap(bgr, x, wave, cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REPLICATE),
        "remap_linear_replicate": cv2.remap(gray, x, wave, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE),
    }
    for name, picture in pictures.items():
        out.png(folder / f"kit/{name}.png", picture)
    kit = json.loads((folder / "kit.json").read_text())
    kit["otsu_threshold"] = level
    kit["skew_angle_hazy.png"] = round(skew_angle(array(Image.open(fixtures / "hazy.png"))), 10)
    out.json(folder / "kit.json", kit)


# ---- Film grain ------------------------------------------------------------------------------------------------------


def grain(im: Image.Image, rng: np.random.Generator, intensity: float, size: float, colored: bool) -> Image.Image:
    a = array(im.convert("RGB")).astype(np.float32)
    h, w = a.shape[:2]
    sigma, layers = intensity * 2.55 / 100 * 25, 3 if colored else 1
    if size > 1:
        small = max(1, int(h / size)), max(1, int(w / size))
        planes = [Image.fromarray(u8(rng.normal(0, sigma, small).astype(np.float32) + 128)) for _ in range(layers)]
        noise = np.dstack([array(p.resize((w, h), Resampling.BILINEAR)).astype(np.float32) - 128 for p in planes])
    else:
        noise = rng.normal(0, sigma, (h, w, layers)).astype(np.float32)
    out = Image.fromarray(u8(a + noise))
    if im.mode == "RGBA":
        out.putalpha(im.getchannel("A"))
    return out


def record_grain(root: Path, out: Output) -> None:
    folder = root / "conformance/grain"
    spec = json.loads((folder / "cases.json").read_text())
    for case in spec["cases"]:
        rng = np.random.default_rng(int.from_bytes(hashlib.sha256(spec["seedKey"].encode()).digest()[:8]))
        im = Image.open(folder / case["input"])
        out.png(folder / f"expected/{case['id']}.png", grain(im, rng, case["intensity"], case["size"], case["color"]))


# ---- The AI-detection score of a plain JPEG --------------------------------------------------------------------------

WEIGHTS = {
    "exif_presence": 0.15,
    "jpeg_artifacts": 0.08,
    "noise_uniformity": 0.12,
    "frequency_spectrum": 0.14,
    "color_correlation": 0.12,
    "chromatic_aberration": 0.08,
    "vignetting": 0.06,
    "edge_consistency": 0.10,
    "saturation_distribution": 0.07,
    "jpeg_double_compression": 0.08,
}


def sigmoid(value: float, middle: float, steepness: float, low: float, high: float) -> float:
    """From `low` to `high` as the value passes the middle; a negative steepness falls instead."""
    x = max(-20.0, min(20.0, steepness * (value - middle)))
    return low + (high - low) / (1 + math.exp(-x))


def tiles(a: np.ndarray, statistic) -> np.ndarray:
    h, w = a.shape[0] // 4, a.shape[1] // 4
    return np.array([statistic(a[r * h : (r + 1) * h, c * w : (c + 1) * w]) for r in range(4) for c in range(4)])


def spectrum_peak(gray: np.ndarray) -> float:
    """The largest departure of the radial spectrum from a straight line, in standard deviations."""
    h, w = gray.shape
    half = min(512, h, w) // 2
    middle = gray[h // 2 - half : h // 2 + half, w // 2 - half : w // 2 + half]
    magnitude = np.log1p(np.abs(np.fft.fftshift(np.fft.fft2(middle))))
    y, x = np.ogrid[: 2 * half, : 2 * half]
    radius = np.sqrt((y - half) ** 2 + (x - half) ** 2).astype(int)
    inside = radius < half
    totals = np.bincount(radius[inside], magnitude[inside], half)
    profile = (totals / np.maximum(np.bincount(radius[inside], minlength=half), 1))[3:-2]
    at = np.arange(len(profile))
    rest = profile - np.polyval(np.polyfit(at, profile, 1), at)
    return float(np.abs(rest).max() / (rest.std() + 1e-8))


def fringe(rgb: np.ndarray) -> float:
    """How far the blue edges are from the red ones where red has its strongest tenth."""
    red, blue = np.abs(np.diff(rgb[..., 0], axis=1)), np.abs(np.diff(rgb[..., 2], axis=1))
    strong = red > np.percentile(red, 90)
    return float(np.abs(red[strong] - blue[strong]).mean()) if strong.sum() >= 10 else 0.0


def recompression(im: Image.Image) -> float:
    original = array(im).astype(np.float64)
    errors = []
    for quality in range(60, 100, 5):
        again = array(Image.open(io.BytesIO(jpeg(im, quality)))).astype(np.float64)
        errors.append(np.sqrt(((again - original) ** 2).mean()))
    turns = int((np.diff(np.sign(np.diff(errors))) != 0).sum())
    lowest = int(np.argmin(errors))
    dip = 0.0
    if 1 <= lowest <= len(errors) - 2:
        dip = (errors[lowest - 1] + errors[lowest + 1]) / 2 - errors[lowest]
    return float(turns * 0.15 + dip / (np.mean(errors) + 1e-8) * 5)


def score(data: bytes) -> dict:
    im = Image.open(io.BytesIO(data))
    if im.format != "JPEG" or im.mode != "RGB" or im.info.get("exif") or im.info.get("icc_profile"):
        raise ValueError("only an RGB JPEG with no EXIF block and no profile is scored here")
    rgb, gray = array(im).astype(np.float64), array(im.convert("L")).astype(np.float64)
    h, w = gray.shape
    step = np.abs(np.diff(gray, axis=1))[1:-1]
    block = np.arange(w - 1) % 8 == 7
    noise = tiles(np.abs(gray[1:, :-1] - gray[:-1, :-1]) + np.abs(gray[:-1, 1:] - gray[:-1, :-1]), lambda t: t.std())
    related = np.corrcoef((rgb[1:, :-1] - rgb[:-1, :-1]).reshape(-1, 3).T)
    m = min(h, w) // 6
    center = np.s_[h // 4 : h - h // 4, w // 4 : w - w // 4]
    around = np.mean([fringe(rgb[:m]), fringe(rgb[-m:]), fringe(rgb[:, :m]), fringe(rgb[:, -m:])])
    corners = np.mean([gray[:m, :m].mean(), gray[:m, -m:].mean(), gray[-m:, :m].mean(), gray[-m:, -m:].mean()])
    laplacian = np.abs(gray[2:, 1:-1] + gray[:-2, 1:-1] + gray[1:-1, 2:] + gray[1:-1, :-2] - 4 * gray[1:-1, 1:-1])
    sharp = tiles(laplacian, lambda t: np.percentile(t, 95))
    top, bottom = rgb.max(2) / 255, rgb.min(2) / 255
    saturation = np.where(top > 0, (top - bottom) / (top + 1e-8), 0)
    z = (saturation - saturation.mean()) / saturation.std()
    raw = {
        "exif_presence": 0.9,  # a JPEG with no EXIF block
        "jpeg_artifacts": sigmoid(step[:, block].mean() / step[:, ~block].mean(), 1.05, -15, 0.1, 0.8),
        "noise_uniformity": sigmoid(noise.std() / noise.mean(), 0.25, -8, 0.1, 0.8),
        "frequency_spectrum": sigmoid(spectrum_peak(gray), 4, 1, 0.15, 0.85),
        "color_correlation": sigmoid(np.abs(related[[0, 0, 1], [1, 2, 2]]).mean(), 0.75, 10, 0.1, 0.9),
        "chromatic_aberration": sigmoid(around / (fringe(rgb[center]) + 1e-8), 1, -6, 0.1, 0.85),
        "vignetting": sigmoid(1 - corners / gray[center].mean(), 0.04, -50, 0.1, 0.85),
        "edge_consistency": sigmoid(sharp.std() / sharp.mean(), 0.22, -12, 0.1, 0.85),
        "saturation_distribution": min(
            1.0,
            0.1
            + sigmoid(saturation.mean(), 0.3, 8, 0, 0.3)
            + sigmoid((z**3).mean(), 0.5, -3, 0, 0.3)
            + sigmoid((z**4).mean() - 3, 0, -2, 0, 0.3),
        ),
        "jpeg_double_compression": sigmoid(recompression(im), 0.4, -5, 0.1, 0.8),
    }
    tests = {name: round(float(raw[name]), 4) for name in sorted(raw)}
    return {"score": round(sum(tests[name] * weight for name, weight in WEIGHTS.items()), 4), "tests": tests}


def record_scores(root: Path, out: Output) -> None:
    folder = root / "packages/scoring/test/corpus"
    scores = json.loads((folder / "scores.json").read_text())
    for name in sorted(scores):
        if name.startswith("real_"):
            scores[name] = score((folder / name).read_bytes())
    out.json(folder / "scores.json", scores)


# ---- Real-ESRGAN's network in PyTorch --------------------------------------------------------------------------------


def network(checkpoint: Path, features: int, growth: int, blocks: int):
    """RRDBNet (Wang et al., ESRGAN), with the names of the published checkpoint's weights."""
    import torch
    from torch import nn
    from torch.nn import functional

    def conv(inputs: int, outputs: int) -> nn.Conv2d:
        return nn.Conv2d(inputs, outputs, 3, 1, 1)

    def leaky(x):
        return functional.leaky_relu(x, 0.2)

    class Dense(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            for i in range(5):
                self.add_module(f"conv{i + 1}", conv(features + i * growth, growth if i < 4 else features))

        def forward(self, x):
            seen = [x]
            for i in range(1, 5):
                seen.append(leaky(getattr(self, f"conv{i}")(torch.cat(seen, 1))))
            return self.conv5(torch.cat(seen, 1)) * 0.2 + x

    class Block(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.rdb1, self.rdb2, self.rdb3 = Dense(), Dense(), Dense()

        def forward(self, x):
            return self.rdb3(self.rdb2(self.rdb1(x))) * 0.2 + x

    class Network(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.conv_first = conv(3, features)
            self.body = nn.Sequential(*[Block() for _ in range(blocks)])
            for name in ("conv_body", "conv_up1", "conv_up2", "conv_hr"):
                self.add_module(name, conv(features, features))
            self.conv_last = conv(features, 3)

        def forward(self, x):
            x = self.conv_first(x)
            x = x + self.conv_body(self.body(x))
            for up in (self.conv_up1, self.conv_up2):
                x = leaky(up(functional.interpolate(x, scale_factor=2, mode="nearest")))
            return self.conv_last(leaky(self.conv_hr(x)))

    model = Network()
    model.load_state_dict(torch.load(checkpoint, weights_only=True)["params_ema"])
    model.eval()

    @torch.no_grad()
    def run(rgb: np.ndarray) -> np.ndarray:
        x = torch.from_numpy(rgb.astype(np.float32) / 255).permute(2, 0, 1)[None]
        y = model(x).clamp(0, 1)[0].permute(1, 2, 0).numpy()
        return np.round(y * 255).astype(np.uint8)

    return run


def enlarge(run, im: Image.Image, scale: int) -> Image.Image:
    """Tiles of 128 px read with 10 px of their neighbors; a factor under 4 is the x4 picture reduced."""
    rgb = array(im.convert("RGB"))
    h, w = rgb.shape[:2]
    big = np.zeros((h * 4, w * 4, 3), np.uint8)
    for y in range(0, h, 128):
        for x in range(0, w, 128):
            top, left = max(y - 10, 0), max(x - 10, 0)
            tile = run(rgb[top : y + 138, left : x + 138])
            y1, x1 = min(y + 128, h), min(x + 128, w)
            big[y * 4 : y1 * 4, x * 4 : x1 * 4] = tile[(y - top) * 4 : (y1 - top) * 4, (x - left) * 4 : (x1 - left) * 4]
    out, size = Image.fromarray(big), (w * scale, h * scale)
    if scale != 4:
        out = out.resize(size, Resampling.LANCZOS)
    if im.mode == "RGBA":
        out.putalpha(im.getchannel("A").resize(size, Resampling.LANCZOS))
    return out


def record_upscale(root: Path, checkpoint: Path | None, out: Output) -> None:
    folder = root / "packages/upscale/test/fixtures"
    shape = json.loads((folder / "reference.json").read_text())["tiny"]
    rgb, rgba = Image.open(folder / "in-rgb.png"), Image.open(folder / "in-rgba.png")
    tiny = network(folder / "tiny.pth", shape["num_feat"], shape["num_grow_ch"], shape["num_block"])
    out.png(folder / "tiny-rgb-x4.png", enlarge(tiny, rgb, 4))
    out.png(folder / "tiny-rgb-x3.png", enlarge(tiny, rgb, 3))
    out.png(folder / "tiny-rgba-x2.png", enlarge(tiny, rgba, 2))
    if checkpoint is None:
        print("no --checkpoint: real-rgb-x4.png is left alone")
        return
    if hashlib.sha256(checkpoint.read_bytes()).hexdigest() != CHECKPOINT_SHA256:
        raise SystemExit(f"{checkpoint} is not the pinned checkpoint")
    out.png(folder / "real-rgb-x4.png", enlarge(network(checkpoint, 64, 32, 23), rgb, 4))


# ---- The command -----------------------------------------------------------------------------------------------------


def main() -> int:
    parser = argparse.ArgumentParser(description="Record the reference data made from the test photographs.")
    parser.add_argument("--photos", type=Path, help="the output of test-photos.mjs (default: the committed files)")
    parser.add_argument("--checkpoint", type=Path, help="RealESRGAN_x4plus.pth")
    parser.add_argument("--check", action="store_true", help="compare, write nothing")
    parser.add_argument("--root", type=Path, default=ENGINE, help="the engine folder (default: this one)")
    everything = "fixtures,pixels,cv,kit,grain,scores,upscale"
    parser.add_argument("--only", default=everything, help=f"some of {everything}")
    args = parser.parse_args()
    cv2.setNumThreads(1)
    root, out = args.root.resolve(), Output(args.check)

    def photo(name: str) -> bytes:
        if args.photos:
            return (args.photos / f"{name}.jpg").read_bytes()
        return (root / f"packages/scoring/test/corpus/real_{name}.jpg").read_bytes()

    parts = {
        "fixtures": lambda: make_fixtures(root, photo, out),
        "pixels": lambda: record_pixels(root, out),
        "cv": lambda: record_cv(root, out),
        "kit": lambda: record_kit(root, out),
        "grain": lambda: record_grain(root, out),
        "scores": lambda: record_scores(root, out),
        "upscale": lambda: record_upscale(root, args.checkpoint, out),
    }
    wanted = args.only.split(",")
    if unknown := set(wanted) - set(parts):
        parser.error(f"unknown: {', '.join(sorted(unknown))}")
    for name, record in parts.items():  # the fixtures first: the rest is recorded from them
        if name in wanted:
            record()
    if not args.check:
        print(f"{out.count} files written")
        return 0
    print(f"{out.count - len(out.differ)} of {out.count} files are what this makes")
    for path in out.differ:
        print(f"differs: {path}")
    return 1 if out.differ else 0


if __name__ == "__main__":
    sys.exit(main())
