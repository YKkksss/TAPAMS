"""确定性清理及几何校正。原物料始终只读，记录每次逆映射。"""

import cv2 as cv
import numpy as np

from .source import Reject, box, resized


def fabric(image, region, enabled):
    """根据印花外围的衣料估计周期纹理，只在明确允许时轻度平滑。"""
    _h, _w = image.shape[:2]
    x, y, r, b = region
    stripes = [
        image[y:b, max(0, x - 64) : x],
        image[y:b, r : r + 64],
        image[max(0, y - 64) : y, x:r],
    ]
    scores = []
    for stripe in stripes:
        if min(stripe.shape[:2]) < 24:
            continue
        gray = cv.cvtColor(stripe, cv.COLOR_BGR2GRAY).astype(np.float32)
        axis = int(gray.shape[0] > gray.shape[1])
        if axis:
            gray = gray.T
        signal = gray - cv.GaussianBlur(gray, (15, 15), 3)
        if signal.std() < 4:
            continue
        power = (np.abs(np.fft.rfft(signal, axis=1)) ** 2).mean(0)
        scores.append(
            float(power[max(2, len(power) // 8) :].max() / max(1, power.sum()))
        )
    strength = round(max(scores, default=0.0), 4)
    return {"periodicity": strength, "smooth": bool(enabled and strength > 0.13)}


def quad_auto(a):
    """仅校正四条边证据清晰的轻度倾斜矩形印花。"""
    contours = cv.findContours(
        (a > 128).astype(np.uint8), cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE
    )[0]
    if not contours:
        return None
    c = max(contours, key=cv.contourArea)
    q = cv.approxPolyDP(c, 0.012 * cv.arcLength(c, True), True)
    if len(q) != 4 or not cv.isContourConvex(q) or cv.contourArea(q) < 0.69 * a.size:
        return None
    q = q.reshape(4, 2).astype(np.float32)
    q = np.roll(q, -q.sum(1).argmin(), axis=0)
    if q[1, 0] < q[3, 0]:
        q = q[[0, 3, 2, 1]]
    degrees = abs(np.degrees(np.arctan2(*(q[1] - q[0])[::-1])))
    if (
        not 1.5 < degrees < 12
        or min(np.linalg.norm(np.roll(q, -1, axis=0) - q, axis=1)) < 50
    ):
        return None
    return q


def correct(rgba, quad=None, anchors=None, auto=True):
    """四角和局部位移均基于裁片。局部校正仅接受有对应依据的稀疏控制点。"""
    h, w = rgba.shape[:2]
    info = {"method": "identity"}
    if quad is not None:
        q = np.asarray(quad, np.float32)
    else:
        q = quad_auto(rgba[:, :, 3]) if auto and not anchors else None
    if q is None and not anchors:
        return rgba, info
    if q is not None and anchors:
        raise Reject("conflicting_geometry")
    linear = rgba.astype(np.float32)
    linear[:, :, :3] *= linear[:, :, 3:4] / 255
    if q is not None:
        if (
            q.shape != (4, 2)
            or not np.isfinite(q).all()
            or np.any(q < 0)
            or np.any(q > [w - 1, h - 1])
            or not cv.isContourConvex(q)
            or cv.contourArea(q, oriented=True) < 0.25 * w * h
        ):
            raise Reject("invalid_quad")
        widths = np.linalg.norm(np.roll(q, -1, axis=0) - q, axis=1)
        tw, th = np.maximum(2, np.rint(widths.reshape(2, 2).mean(0)).astype(int) + 1)
        dst = np.float32([[0, 0], [tw - 1, 0], [tw - 1, th - 1], [0, th - 1]])
        matrix = cv.getPerspectiveTransform(q, dst)
        corners = cv.perspectiveTransform(
            np.float32([[[0, 0], [w, 0], [w, h], [0, h]]]), matrix
        )[0]
        if not cv.isContourConvex(corners) or not np.isfinite(corners).all():
            raise Reject("unstable_geometry")
        matrix[:2] -= (np.floor(corners.min(0)) - 2)[:, None] * matrix[2:]
        ow, oh = np.ceil(np.ptp(corners, axis=0)) + 5
        if ow > 2 * w or oh > 2 * h or ow * oh > 5_500_000:
            raise Reject("unstable_geometry")
        linear = cv.warpPerspective(linear, matrix, (int(ow), int(oh)))
        info = {
            "method": "perspective" if quad is not None else "auto_rectangle",
            "inverse": np.linalg.inv(matrix).tolist(),
        }
    else:
        # 反向薄板样条，四角锁定，避免在没有依据的位置外推形变。
        p = np.asarray(anchors, np.float64)
        if (
            p.ndim != 2
            or p.shape[1] != 4
            or not 1 <= len(p) <= 24
            or not np.isfinite(p).all()
            or np.any(p < 0)
            or np.any(p > [w - 1, h - 1, w - 1, h - 1])
            or np.max(abs(p[:, 2:] - p[:, :2])) > 0.12 * min(w, h)
        ):
            raise Reject("invalid_anchors")
        unit = max(w, h)
        target = (
            np.vstack((p[:, 2:], [[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]]))
            / unit
        )
        offset = np.vstack((p[:, :2] - p[:, 2:], np.zeros((4, 2))))

        def radial(d):
            return d * np.log(d + 1e-12)

        k = radial(((target[:, None] - target[None]) ** 2).sum(2))
        poly = np.column_stack((np.ones(len(target)), target))
        system = np.block([[k, poly], [poly.T, np.zeros((3, 3))]])
        if np.linalg.cond(system) > 1e9:
            raise Reject("unstable_geometry")
        coeff = np.linalg.solve(system, np.vstack((offset, np.zeros((3, 2)))))
        yy, xx = np.mgrid[:h, :w].astype(np.float32)
        uv = np.dstack((xx, yy))
        grid = uv / unit
        uv += coeff[-3] + grid @ coeff[-2:]
        for point, weight in zip(target, coeff):
            uv += (
                radial(((grid - point.astype(np.float32)) ** 2).sum(2))[:, :, None]
                * weight
            )
        dx = np.diff(uv, axis=1)[:-1]
        dy = np.diff(uv, axis=0)[:, :-1]
        if np.min(dx[:, :, 0] * dy[:, :, 1] - dx[:, :, 1] * dy[:, :, 0]) < 0.25:
            raise Reject("folded_map")
        linear = cv.remap(linear, uv, None, cv.INTER_LINEAR)
        info = {"method": "tps", "anchors": anchors}
    linear[:, :, :3] *= 255 / np.maximum(linear[:, :, 3:4], 1)
    result = np.clip(np.rint(linear), 0, 255).astype(np.uint8)
    x, y, r, b = box(result[:, :, 3] > 4, 2)
    info["offset"] = [x, y]
    return result[y:b, x:r].copy(), info


def finish(rgba, smooth, sharpen):
    a = rgba[:, :, 3]
    rgb = rgba[:, :, :3].copy()
    if smooth:
        rgb = cv.bilateralFilter(rgb, 5, 22, 2)
    if sharpen:
        rgb = cv.addWeighted(rgb, 1.20, cv.GaussianBlur(rgb, (5, 5), 0.9), -0.20, 0)
    # 不跨透明边界滤色，避免引入黑边。
    inside = cv.erode(a, np.ones((5, 5), np.uint8)) > 248
    rgba[inside, :3] = rgb[inside]
    rgba[a == 0, :3] = 0
    return rgba


def inspect(rgba, min_edge):
    h, w = rgba.shape[:2]
    a = rgba[:, :, 3]
    if a.max() == 0 or a.min() == 255:
        raise Reject("invalid_transparency")
    flags = []
    gray = cv.cvtColor(resized(rgba, 768), cv.COLOR_BGRA2GRAY)
    detail = float(cv.Laplacian(gray, cv.CV_32F).var())
    n, _, stats, _ = cv.connectedComponentsWithStats((a > 48).astype(np.uint8))
    if n <= 1:
        raise Reject("almost_transparent")
    if n > 90 and (stats[1:, 4] < 8).mean() > 0.5:
        flags.append("speckle")
    if min(w, h) < 96 or (min_edge and max(h, w) < min_edge):
        flags.append("low_resolution")
    if detail < 14:
        flags.append("blur")
    if np.mean((a > 0) & (a < 220)) > 0.36:
        flags.append("uncertain_edges")
    return {
        "size": [w, h],
        "components": n - 1,
        "sharpness": round(detail, 2),
        "alpha_fraction": round(float(a.mean() / 255), 4),
    }, flags
