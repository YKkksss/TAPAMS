"""来源规范化、选图及衣身估计。像素矩形统一使用左闭右开边界。"""

from hashlib import sha256
from io import BytesIO
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image, ImageCms, ImageOps

MAX_BYTES = 32 * 1024 * 1024
MAX_PIXELS = 20_000_000


class Reject(ValueError):
    """只向调用方返回预定义原因码。"""


def read(path, expected=None):
    path = Path(path)
    if not path.is_file() or path.stat().st_size > MAX_BYTES:
        raise Reject("invalid_file_size")
    with path.open("rb") as f:
        raw = f.read(MAX_BYTES + 1)
    digest = sha256(raw).hexdigest()
    if expected and expected != digest:
        raise Reject("source_changed")
    if len(raw) > MAX_BYTES:
        raise Reject("invalid_file_size")
    try:
        with Image.open(BytesIO(raw), formats=("PNG", "JPEG", "WEBP")) as image:
            if image.width * image.height > MAX_PIXELS or max(image.size) > 10000:
                raise Reject("pixel_budget")
            if getattr(image, "n_frames", 1) != 1:
                raise Reject("animated")
            orientation = image.getexif().get(274, 1)
            img = ImageOps.exif_transpose(image)
            alpha = (
                np.asarray(img.convert("RGBA").getchannel("A"))
                if (img.has_transparency_data)
                else None
            )
            profile = img.info.get("icc_profile")
            if profile:
                img = ImageCms.profileToProfile(
                    img if img.mode in ("RGB", "CMYK", "L") else img.convert("RGB"),
                    ImageCms.ImageCmsProfile(BytesIO(profile)),
                    ImageCms.createProfile("sRGB"),
                    outputMode="RGB",
                )
            elif img.mode == "CMYK":
                raise Reject("missing_cmyk_profile")
            bgr = cv.cvtColor(np.asarray(img.convert("RGB")), cv.COLOR_RGB2BGR)
    except Reject:
        raise
    except (
        OSError,
        ValueError,
        SyntaxError,
        ImageCms.PyCMSError,
        Image.DecompressionBombError,
        OverflowError,
    ) as exc:
        raise Reject("decode_error") from exc
    return (
        bgr,
        alpha,
        {
            "sha256": digest,
            "orientation": orientation,
            "image_size": list(bgr.shape[1::-1]),
        },
    )


def box(mask, pad=0):
    x, y, w, h = cv.boundingRect(mask.astype(np.uint8))
    if not w or not h:
        raise Reject("empty_mask")
    return [
        max(0, x - pad),
        max(0, y - pad),
        min(mask.shape[1], x + w + pad),
        min(mask.shape[0], y + h + pad),
    ]


def resized(im, limit):
    ratio = min(1.0, limit / max(im.shape[:2]))
    if ratio == 1:
        return im
    return cv.resize(im, None, fx=ratio, fy=ratio, interpolation=cv.INTER_AREA)


def scale_box(rect, source, target):
    return [round(p * target[i % 2] / source[i % 2]) for i, p in enumerate(rect)]


def measure(im):
    gray = cv.cvtColor(resized(im, 512), cv.COLOR_BGR2GRAY)
    dct = cv.dct(cv.resize(gray, (32, 32)).astype(np.float32))[:8, :8]
    phash = np.packbits(dct > np.median(dct)).tobytes().hex()
    return {
        "sharpness": round(float(cv.Laplacian(gray, cv.CV_32F).var()), 2),
        "clipped": round(float(np.mean((gray < 4) | (gray > 251))), 4),
        "phash": phash,
    }


def panel_split(im):
    """只有两个大轮廓之间存在完整背景带时才建议分割，不猜左右的面别。"""
    h, w = im.shape[:2]
    if w < 1.12 * h:
        return None
    bg = np.median(np.vstack([im[0], im[-1], im[:, 0], im[:, -1]]), axis=0)
    cols = (np.abs(im.astype(np.float32) - bg).max(2) > 28).mean(0)
    gaps = np.flatnonzero(cols < 0.025)
    for band in np.split(gaps, np.where(np.diff(gaps) > 1)[0] + 1):
        if len(band) < max(4, w * 0.015):
            continue
        mid = int(band[len(band) // 2])
        if 0.3 * w < mid < 0.7 * w and min(cols[:mid].mean(), cols[mid:].mean()) > 0.23:
            return mid


def cloth_color(im):
    h, w = im.shape[:2]
    core = im[
        int(0.30 * h) : int(0.64 * h) : 2, int(0.24 * w) : int(0.76 * w) : 2
    ].reshape(-1, 3)
    bins = (core.astype(np.int32) // 16) @ np.array([256, 16, 1], np.int32)
    return np.median(core[bins == np.bincount(bins).argmax()], axis=0).astype(
        np.float32
    )


def torso(im, color):
    """从布色支持区估计躯干，不把不可靠的全幅框当作测量值。"""
    h, w = im.shape[:2]
    delta = im.astype(np.float32) - color
    cloth = ((np.abs(delta.mean(2)) < 63) & (np.ptp(delta, axis=2) < 42)).astype(
        np.uint8
    )
    cloth = cv.morphologyEx(cloth, cv.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    border = np.vstack((im[0], im[-1], im[:, 0], im[:, -1])).astype(np.float32)
    background = np.median(border, axis=0)
    contrast = float(np.abs(color - background).max())
    if (np.abs(border - background).max(1) < 12).mean() > 0.75 and contrast > 22:
        foreground = np.abs(im.astype(np.float32) - background).max(2) > min(
            25, contrast * 0.55
        )
        cloth &= foreground.astype(np.uint8)
        cloth = cv.morphologyEx(cloth, cv.MORPH_OPEN, np.ones((5, 5), np.uint8))
    elif cloth.mean() > 0.94:
        return None
    if cloth.mean() < 0.08:
        return None
    contours = cv.findContours(cloth, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)[0]
    best = max(contours, key=cv.contourArea)
    if cv.contourArea(best) < 0.13 * h * w:
        return None
    region = np.zeros_like(cloth)
    cv.drawContours(region, [best], -1, 1, cv.FILLED)
    x0, y0, x1, y1 = box(region)
    if x1 - x0 < w * 0.28 or y1 - y0 < h * 0.32:
        return None
    if y0 == 0 and y1 == h and (x0 == 0 or x1 == w):
        return None
    rows = region[y0 + int((y1 - y0) * 0.36) : y0 + int((y1 - y0) * 0.84)]
    cols = np.flatnonzero(rows.mean(0) > 0.64)
    if len(cols) < w * 0.25:
        return None
    left, right = int(cols[0]), int(cols[-1]) + 1
    if left == 0 and right == w and y0 == 0 and y1 == h:
        return None
    return [left, y0, right, y1]


def neck_hint(im, body):
    # 领口深浅只提供候选提示，不能作为自动成套授权。
    if not body:
        return "unknown"
    x, y, r, b = body
    crop = im[y:b, x:r]
    h, w = crop.shape[:2]
    roi = cv.cvtColor(crop[: max(1, h // 4)], cv.COLOR_BGR2GRAY)
    edges = cv.Canny(roi, 60, 150)
    ys, xs = np.nonzero(edges)
    center = ys[(xs > w * 0.39) & (xs < w * 0.61)]
    sides = ys[
        ((xs > w * 0.22) & (xs < w * 0.32)) | ((xs > w * 0.68) & (xs < w * 0.78))
    ]
    if min(len(center), len(sides)) < 10:
        return "unknown"
    depth = (np.median(center) - np.median(sides)) / h
    if depth > 0.07:
        return "front"
    # 无清楚领口时避免把平面图、长发遮挡和外套全部猜成背面。
    return (
        "back"
        if abs(depth) < 0.018 and y > h * 0.08 and np.median(center) < h * 0.06
        else "unknown"
    )


def register(first, second):
    """同面候选配准，仅记录几何一致性和遮挡疑点，绝不以外图补画。"""
    orb = cv.ORB_create(nfeatures=800, edgeThreshold=10)
    a, b = [
        cv.cvtColor(resized(img, 640), cv.COLOR_BGR2GRAY) for img in (first, second)
    ]
    p, u = orb.detectAndCompute(a, None)
    q, v = orb.detectAndCompute(b, None)
    if min(len(p), len(q)) < 16:
        return None
    matches = cv.BFMatcher(cv.NORM_HAMMING).knnMatch(u, v, k=2)
    good = [m for m, n in matches if m.distance < 0.74 * n.distance]
    if len(good) < 12:
        return None
    src = np.float32([p[m.queryIdx].pt for m in good])
    dst = np.float32([q[m.trainIdx].pt for m in good])
    transform, valid = cv.findHomography(src, dst, cv.RANSAC, 3)
    if transform is None or valid.sum() < 10 or valid.mean() < 0.55:
        return None
    extent = cv.contourArea(cv.convexHull(src[valid.ravel() > 0])) / a.size
    if extent < 0.08:
        return None
    h, w = a.shape
    corners = cv.perspectiveTransform(
        np.float32([[[0, 0], [w, 0], [w, h], [0, h]]]), transform
    )[0]
    if (
        not cv.isContourConvex(corners)
        or not 0.25 < cv.contourArea(corners, oriented=True) / b.size < 4
    ):
        return None
    aligned = cv.warpPerspective(
        b, transform, (w, h), flags=cv.WARP_INVERSE_MAP | cv.INTER_LINEAR
    )
    changed = (cv.absdiff(a, aligned) > 55) & (aligned > 0)
    return {
        "inliers": int(valid.sum()),
        "difference": round(float(changed.mean()), 3),
        "src_size": [w, h],
        "dst_size": list(b.shape[::-1]),
        "matrix": transform.tolist(),
    }
