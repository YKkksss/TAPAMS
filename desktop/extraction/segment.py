"""小图定位，原图精修。模型仅在本地显式启用后加载。"""

from hashlib import sha256
from typing import ClassVar

import cv2 as cv
import numpy as np

from .source import Reject, box


def disk(radius):
    return cv.getStructuringElement(cv.MORPH_ELLIPSE, (2 * radius + 1, 2 * radius + 1))


def locate(im, base, body):
    h, w = im.shape[:2]
    x, y, r, b = body or [0, 0, w, h]
    diff = np.max(abs(im.astype(np.float32) - base), axis=2)
    high = cv.absdiff(im, cv.GaussianBlur(im, (9, 9), 1.6)).max(axis=2)
    density = cv.boxFilter(((high > 24) & (diff > 48)).astype(np.float32), -1, (21, 21))
    # 对平铺纯色图还要保留缺少高频细节的大色块。
    yy, xx = np.ogrid[:h, :w]
    inside = (
        (xx > max(0.17 * w, x))
        & (xx < min(0.83 * w, r))
        & (yy > max(0.22 * h, y))
        & (yy < min(0.80 * h, b))
    )
    seeds = (density > 0.077) & inside
    _, labels, stats, _ = cv.connectedComponentsWithStats(
        cv.dilate(seeds.astype(np.uint8), disk(10))
    )
    center = np.exp(-4 * ((xx / w - 0.5) ** 2 + (yy / h - 0.48) ** 2))
    scores = np.bincount(labels.ravel(), weights=(density * center * inside).ravel())
    scores[0] = 0
    if scores.max() > 0:
        region = seeds & (labels == scores.argmax())
        # 找到主印花后，纳入周围同列的分散文字和细线。
        i, j, k, l = box(region, 5)
        nearby = (
            (xx >= i) & (xx < k) & (yy > j - 0.09 * h) & (yy < l + 0.09 * h) & inside
        )
        marks = (diff > 88) & (high > 27) & nearby if base.mean() < 130 else region
        if base.mean() < 130:
            marks &= (im.max(2) > base.max() + 45) | (np.ptp(im, axis=2) > 70)
        return box(region | marks, 12)
    _n, labels, stats, _ = cv.connectedComponentsWithStats(
        ((diff > 45) & inside).astype(np.uint8)
    )
    areas = [
        (int(s[4]), i)
        for i, s in enumerate(stats[1:], 1)
        if 12 < s[4] < 0.32 * h * w
        and s[0] > x
        and s[1] > y
        and s[0] + s[2] < r
        and s[1] + s[3] < b
    ]
    if not areas:
        raise Reject("no_print")
    return box(labels == max(areas)[1], 8)


class MobileSAM:
    # 固定本地已验证的导出组合，不加载任意 ONNX 或远程权重。
    hashes: ClassVar[dict[str, str]] = {
        "mobile_sam.encoder.onnx": "20deef402855b31222b528f52b04807e41ebe47216ac0e39a0729f43491a0209",
        "sam_vit_h_4b8939.decoder.onnx": "22cf85e35d14182f4b4712364264c06b22edbef63f065189586f080ef4e2f325",
    }

    def __init__(self, directory, threads):
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")

        def load(name):
            model = (directory / name).read_bytes()
            if sha256(model).hexdigest() != self.hashes[name]:
                raise Reject("model_hash")
            return ort.InferenceSession(
                model, sess_options=options, providers=["CPUExecutionProvider"]
            )

        self.encoder, self.decoder = map(load, self.hashes)

    def encode(self, im):
        h, w = im.shape[:2]
        scale = 1024 / max(h, w)
        resized = cv.resize(im, None, fx=scale, fy=scale)
        canvas = np.zeros((1024, 1024, 3), np.float32)
        canvas[: resized.shape[0], : resized.shape[1]] = resized[:, :, ::-1]
        return self.encoder.run(None, {"input_image": canvas})[0]

    def predict(self, embedding, shape, rect):
        h, w = shape[:2]
        scale = 1024 / max(w, h)
        _, quality, low = self.decoder.run(
            None,
            {
                "image_embeddings": embedding,
                "point_coords": np.array(rect, np.float32).reshape(1, 2, 2) * scale,
                "point_labels": np.array([[2, 3]], np.float32),
                "mask_input": np.zeros((1, 1, 256, 256), np.float32),
                "has_mask_input": np.zeros(1, np.float32),
                "orig_im_size": np.array([1024, 1024], np.float32),
            },
        )
        # 从方形低分辨率输出直接映射至原图，避免创建超宽的正方形缓冲。
        ratio = 256 / max(w, h)
        affine = np.array(
            [[ratio, 0, (ratio - 1) / 2], [0, ratio, (ratio - 1) / 2]], np.float32
        )
        logits = cv.warpAffine(
            low[0, 0],
            affine,
            (w, h),
            flags=cv.INTER_LINEAR | cv.WARP_INVERSE_MAP,
            borderMode=cv.BORDER_REPLICATE,
        )
        return np.clip(logits / 3 + 0.5, 0, 1), round(float(quality[0, 0]), 3)


def separate(crop, base):
    """局部布料色估计、连通域过滤、半透明边缘去色。"""
    f = crop.astype(np.float32)
    valid = (np.max(abs(f - base), axis=2) < 29).astype(np.float32)
    weight = cv.boxFilter(valid, -1, (47, 47))
    bg = (cv.boxFilter(f * valid[:, :, None], -1, (47, 47)) + base * 0.035) / (
        weight[:, :, None] + 0.035
    )
    delta = f - bg
    contrast = np.max(abs(delta), axis=2)
    strong = contrast > 40
    if base.mean() < 130:
        strong &= (delta.max(axis=2) > 35) | (np.ptp(delta, axis=2) > 60)
    count, labels, stats, _ = cv.connectedComponentsWithStats(strong.astype(np.uint8))
    peaks = np.zeros(count, np.float32)
    np.maximum.at(peaks, labels, contrast)
    keep = (stats[:, 4] >= 3) & ((peaks > 67) | (stats[:, 4] < 120))
    keep[0] = False
    mask = keep[labels].astype(np.uint8)
    a = np.clip((contrast - 11) / 53, 0, 1) * cv.dilate(mask, disk(1))
    a = np.maximum(a, cv.erode(mask, disk(1)))
    clean = np.clip(bg + delta / np.maximum(a[:, :, None], 0.38), 0, 255).astype(
        np.uint8
    )
    return clean, a


def extract(im, detection, base, model):
    h, w = im.shape[:2]
    x, y, r, b = detection
    if (r - x) * (b - y) > 5_000_000:
        raise Reject("region_budget")
    soft, score = None, None
    garment = None
    if model:
        embedding = model.encode(im)
        soft, score = model.predict(embedding, im.shape, detection)
        # 同一图的第二个提示框仅解码，用于校验上衣的范围。
        body, body_score = model.predict(
            embedding, im.shape, [0.08 * w, 0.09 * h, 0.92 * w, 0.86 * h]
        )
        if body_score > 0.84 and 0.19 < (body > 0.5).mean() < 0.87:
            bound = box(body > 0.5)
            if bound[0] < x and bound[1] < y and bound[2] > r and bound[3] > b:
                garment = bound
        del body
    margin = min(65, max(w, h) // 14)
    x, y, r, b = (
        max(0, x - margin),
        max(0, y - margin),
        min(w, r + margin),
        min(h, b + margin),
    )
    if (r - x) * (b - y) > 5_500_000:
        raise Reject("region_budget")
    crop = im[y:b, x:r]
    clean, a = separate(crop, base)
    info = {"method": "color", "model_score": score, "garment": garment}
    warnings = []
    i, j, k, l = detection
    # 框外衣袖、衣领等不能作为覆盖率的分母。
    a[: j - y] = 0
    a[l - y :] = 0
    a[:, : i - x] = 0
    a[:, k - x :] = 0
    if soft is None and np.count_nonzero(a > 0.5) > 0.56 * (k - i) * (l - j):
        warnings.append("complex_background")
    if soft is not None:
        soft = soft[y:b, x:r]
        mask = (soft > 0.5).astype(np.uint8)
        density = float(a[mask > 0].mean()) if mask.any() else 0
        cover = float(mask[a > 0.8].mean()) if (a > 0.8).any() else 0
        info.update(density=round(density, 3), coverage=round(cover, 3))
        if (
            score > 0.84
            and density > 0.68
            and cover > 0.40
            and 0.015 < mask.mean() < 0.92
        ):
            # 实心图案保留浅色内部，不能把毛线与底色相似的部分抠空。
            clean = crop
            # 恢复模型外缘附近的独立深色细线。拒绝延伸到远处的衣袖。
            # 只补连到两个分离主体的深色桥接笔画，避免整圈带回衣料。
            _count, parts, stats, _ = cv.connectedComponentsWithStats(mask)
            if (stats[1:, 4] > mask.sum() * 0.012).sum() > 1:
                ink = ((a > 0.75) & (crop.max(2) < base.max() * 0.62)).astype(np.uint8)
                color = cv.connectedComponents(ink)[1]
                touches = np.zeros(int(color.max()) + 1, np.uint8)
                for part in (np.flatnonzero(stats[1:, 4] > mask.sum() * 0.012) + 1)[:8]:
                    touches[np.unique(color[parts == part])] += 1
                touches[0] = 0
                bridge = (touches[color] > 1) & (cv.dilate(mask, disk(18)) > 0)
                soft = np.maximum(soft, a * bridge)
            a = soft
            if cover < 0.70:
                warnings.append("complex_background")
            info["method"] = "solid"
        elif score > 0.78 and cover > 0.40:
            dist = cv.distanceTransform(1 - mask, cv.DIST_L2, 3)
            a *= dist < max(6, (0.02 if base.mean() > 130 else 0.06) * (k - i))
            # 连续细线伸向图案外缘，可能有吊绳或饰物遮挡。
            if np.count_nonzero((dist > 6) & (a > 0.4)) > max(15, mask.sum() * 0.008):
                warnings.append("possible_occlusion")
            if cover < 0.80:
                warnings.append("mask_disagreement")
            info["method"] = "detail"
        else:
            warnings.append("mask_disagreement")
    if np.mean(a > 0.5) < 0.003 or np.mean(a > 0.5) > 0.96:
        raise Reject("mask_extent")
    u, v, p, q = box(a > 0.03, 2)
    if u == 0 or v == 0 or p == a.shape[1] or q == a.shape[0]:
        warnings.append("possible_clipping")
    out = np.dstack((clean[v:q, u:p], np.rint(a[v:q, u:p] * 255).astype(np.uint8)))
    return out, [x + u, y + v, x + p, y + q], info, warnings
