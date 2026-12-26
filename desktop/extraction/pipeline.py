"""P08 离线提取：一个任务对应一个来源，组内才允许选图及配对。"""

import json
import math
import time
from collections import defaultdict
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

import cv2 as cv
import numpy as np

from . import source
from .finish import correct, fabric, finish, inspect
from .segment import MobileSAM, extract, locate
from .source import Reject, box, scale_box

VERSION = "p08-cpu-1"
STAGES = (
    "decode",
    "screen",
    "torso",
    "face",
    "locate",
    "segment",
    "fabric",
    "geometry",
    "edges",
    "quality",
)
SIDES = ("front", "back")


def validate(job, paths):
    items = job.get("items")
    if (
        not isinstance(items, list)
        or not 1 <= len(items) <= 32
        or len(paths) != len(items)
    ):
        raise Reject("item_count")
    if job.get("face_mode", "auto") not in (*SIDES, "pair", "auto"):
        raise Reject("face_mode")
    for flag in ("smooth_texture", "sharpen"):
        if flag in job and type(job[flag]) is not bool:
            raise Reject("flag")
    if type(job.get("min_long_edge", 0)) is not int or job.get("min_long_edge", 0) < 0:
        raise Reject("min_long_edge")
    for item in items:
        if not isinstance(item, dict) or item.get("side", "unknown") not in (
            *SIDES,
            "unknown",
        ):
            raise Reject("side")
        if item.get("kind", "auto") not in ("auto", "artwork", "photo", "ignore"):
            raise Reject("kind")
        for name in ("asset_id", "group_key"):
            if name in item and (
                not isinstance(item[name], str) or not 0 < len(item[name]) <= 128
            ):
                raise Reject("identity")
        if "panels" in item and item["panels"] not in (
            ["front", "back"],
            ["back", "front"],
        ):
            raise Reject("panels")
        for name in ("region", "body"):
            if name in item:
                rect = item[name]
                if (
                    not isinstance(rect, list)
                    or len(rect) != 4
                    or not all(type(n) is int for n in rect)
                ):
                    raise Reject("rectangle")
        if "quad" in item and np.asarray(item["quad"], dtype=np.float64).shape != (
            4,
            2,
        ):
            raise Reject("invalid_quad")
        if "anchors" in item and (
            not isinstance(item["anchors"], list)
            or np.asarray(item["anchors"], dtype=np.float64).shape
            != (len(item["anchors"]), 4)
        ):
            raise Reject("invalid_anchors")
        if "panels" in item and any(
            k in item for k in ("region", "body", "quad", "anchors", "side")
        ):
            raise Reject("conflicting_panels")
        for flag in ("distorted", "occluded"):
            if flag in item and type(item[flag]) is not bool:
                raise Reject("flag")


def check_rect(rect, size):
    x, y, r, b = rect
    if not (0 <= x < r <= size[0] and 0 <= y < b <= size[1] and min(r - x, b - y) >= 8):
        raise Reject("invalid_rectangle")
    return rect


def prepare(path, item, idx, mode):
    if item.get("kind") == "ignore":
        raise Reject("excluded")
    image, alpha, meta = source.read(path)
    w, h = meta["image_size"]
    if min(w, h) < 16:
        raise Reject("too_small")
    artwork = item.get("kind") == "artwork" or (
        item.get("kind", "auto") == "auto"
        and alpha is not None
        and np.mean(alpha == 0) > 0.015
    )
    if artwork and (alpha is None or alpha.max() == 0 or alpha.min() == 255):
        raise Reject("invalid_transparency")
    if artwork and item.get("panels"):
        raise Reject("separate_artwork_faces")
    preview = source.resized(image, 824)
    split = (
        source.panel_split(preview) if not artwork and "region" not in item else None
    )
    side = item.get("side", "unknown")
    if side == "unknown" and mode in SIDES:
        side = mode
    panels = [([0, 0, w, h], side)]
    if split:
        cut = round(split * w / preview.shape[1])
        roles = item.get("panels", ["unknown", "unknown"])
        panels = [([0, 0, cut, h], roles[0]), ([cut, 0, w, h], roles[1])]
    elif item.get("panels"):
        raise Reject("panel_boundary")
    rows = []
    for panel, role in panels:
        left, top, right, bottom = panel
        crop = image[top:bottom, left:right]
        if min(crop.shape[:2]) < 16:
            raise Reject("too_small")
        small = source.resized(crop, 824)
        metrics = source.measure(small)
        row = dict(
            index=idx,
            asset_id=item.get("asset_id", str(idx + 1)),
            side=role,
            panel=panel,
            kind="artwork" if artwork else "photo",
            quality=metrics,
            **meta,
        )
        if artwork:
            row.update(body=None, region=box(alpha > 0), side_hint="unknown")
        else:
            base = source.cloth_color(small)
            body = source.torso(small, base)

            def original(
                rect, src=small.shape[1::-1], dst=crop.shape[1::-1], dx=left, dy=top
            ):
                x, y, r, b = scale_box(rect, src, dst)
                return [x + dx, y + dy, r + dx, b + dy]

            row.update(
                body=original(body) if body else None,
                side_hint=source.neck_hint(small, body),
                cloth=base.tolist(),
            )
            if "body" in item:
                row["body"] = check_rect(item["body"], [w, h])
            if "region" in item:
                row["region"] = check_rect(item["region"], [w, h])
            else:
                try:
                    row["region"] = original(locate(small, base, body))
                except Reject as error:
                    row.update(reject=str(error))
                    rows.append(row)
                    continue
        x, y, r, b = row["region"]
        row["rank"] = round(
            math.log1p((r - x) * (b - y))
            + 0.45 * math.log1p(metrics["sharpness"])
            - metrics["clipped"] * 2
            + int(artwork) * 20,
            3,
        )
        rows.append(row)
    return rows


def placement(image_size, extent):
    image_width, image_height = image_size
    i, j, k, l = extent
    if not (0 <= i < k <= image_width and 0 <= j < l <= image_height):
        return None
    return {
        "coordinate_space": "image_normalized",
        "normalized_quad": [
            {"x": i / image_width, "y": j / image_height},
            {"x": k / image_width, "y": j / image_height},
            {"x": k / image_width, "y": l / image_height},
            {"x": i / image_width, "y": l / image_height},
        ],
        "rotation_deg": 0,
    }


def process(row, path, item, job, model):
    image, alpha, _ = source.read(path, row["sha256"])
    warnings = []
    if row["kind"] == "artwork":
        if item.get("kind") != "artwork":
            warnings.append("unconfirmed_artwork")
        crop = [0, 0, *row["image_size"]]
        rgba = np.dstack([image, alpha])
        separation = {"method": "passthrough"}
        texture = {"smooth": False}
        geometry = {"method": "identity"}
    else:
        left, top, right, bottom = row["panel"]
        x, y, r, b = row["region"]
        rgba, crop, separation, warnings = extract(
            image[top:bottom, left:right],
            [x - left, y - top, r - left, b - top],
            np.float32(row["cloth"]),
            model,
        )
        crop = [v + offset for v, offset in zip(crop, [left, top, left, top])]
        if (
            "body" not in item
            and separation["garment"] is not None
            and row["panel"] == [0, 0, *row["image_size"]]
        ):
            row["body"] = separation["garment"]
        texture = fabric(image, crop, job.get("smooth_texture") is True)
        if texture["periodicity"] > 0.13:
            warnings.append("fabric_texture")
        if item.get("occluded"):
            warnings.append("occluded")
        if item.get("distorted") and not (item.get("quad") or item.get("anchors")):
            warnings.append("missing_geometry")
        if item.get("region"):
            warnings.append("manual_region")
        if item.get("quad") or item.get("anchors"):
            warnings.append("guided_geometry")
        if item.get("quad"):
            quad = np.array(item["quad"], np.float32) - crop[:2]
        else:
            quad = None
        rgba, geometry = correct(rgba, quad, item.get("anchors"))
        rgba = finish(rgba, texture["smooth"], job.get("sharpen") is True)
    measures, issues = inspect(rgba, job.get("min_long_edge", 0))
    warnings.extend(issues)
    i, j, k, l = box(rgba[:, :, 3] > 8)
    if geometry["method"] == "identity":
        extent = [crop[0] + i, crop[1] + j, crop[0] + k, crop[1] + l]
    else:
        extent = crop
    pos = None if row["kind"] == "artwork" else placement(row["image_size"], extent)
    if row["kind"] == "photo" and pos is None:
        warnings.append("body_unresolved")
    if row["side"] == "unknown" or row.get("inferred_side"):
        warnings.append("unconfirmed_side")
    if row["quality"]["clipped"] > 0.7 and row["kind"] == "photo":
        warnings.append("exposure")
    return rgba, {
        "crop": crop,
        "content_box": extent,
        "source_placement": pos,
        "geometry": geometry,
        "texture": texture,
        "segmentation": separation,
        "metrics": measures,
        "issues": warnings,
    }


def save(path, rgba, row, original):
    path.mkdir()

    def png(name, pixels):
        success, buf = cv.imencode(".png", pixels)
        if not success:
            raise Reject("png_encode")
        (path / name).write_bytes(buf)
        return sha256(buf).hexdigest()

    row["png_sha256"] = png("print.png", rgba)
    png("mask.png", rgba[:, :, 3])
    small = source.resized(rgba, 1000)
    a = small[:, :, 3:4].astype(np.float32) / 255
    for bg, shade in (("dark", 28), ("light", 250)):
        png(
            bg + ".png", np.rint(small[:, :, :3] * a + shade * (1 - a)).astype(np.uint8)
        )
    if row["kind"] == "photo":
        ref = source.resized(source.read(original, row["sha256"])[0], 1024).copy()
        for rectangle, color in (
            (row["body"], (0, 180, 255)),
            (row["content_box"], (70, 245, 110)),
        ):
            if rectangle:
                x, y, r, b = scale_box(rectangle, row["image_size"], ref.shape[1::-1])
                cv.rectangle(ref, (x, y), (r - 1, b - 1), color, 2)
        png("location.png", ref)
        target = source.resized(source.read(original, row["sha256"])[0], 1024).copy()
        x, y, r, b = scale_box(row["crop"], row["image_size"], target.shape[1::-1])
        if r > x and b > y:
            tile = cv.resize(rgba, (r - x, b - y))
            mask = tile[:, :, 3:4].astype(np.float32) / 255
            target[y:b, x:r] = np.rint(
                tile[:, :, :3] * mask + np.float32(row["cloth"]) * (1 - mask)
            )
            png("overlay.png", target)


def candidates(rows):
    """精确重复跳过。近似图只降低优先级，不能据此认定同一款或同一面。"""
    seen = set()
    hashes = []
    unique = []
    for row in sorted(rows, key=lambda r: -r.get("rank", 0)):
        if "reject" in row:
            continue
        key = (row["sha256"], tuple(row["panel"]))
        if key in seen:
            row["reject"] = "duplicate"
            continue
        seen.add(key)
        digest = int(row["quality"]["phash"], 16)
        row["similar"] = any((digest ^ prev).bit_count() <= 3 for prev in hashes)
        hashes.append(digest)
        unique.append(row)
    return sorted(unique, key=lambda r: r["similar"])


def choose(rows, paths, job, model, folder):
    best = None
    ordered = candidates(rows)
    for row in ordered:
        idx = row["index"]
        begin = time.perf_counter()
        try:
            rgba, details = process(row, paths[idx], job["items"][idx], job, model)
            row.update(details)
            penalty = len(set(details["issues"]) - {"unconfirmed_side"})
            if best is None or penalty < best[0]:
                best = (penalty, row, rgba)
            if not penalty:
                break
        except Reject as exc:
            row["reject"] = str(exc)
        finally:
            row["elapsed_ms"] = round((time.perf_counter() - begin) * 1000, 1)
    if best is None:
        return None
    _, row, rgba = best

    def patch(candidate):
        src = source.read(paths[candidate["index"]], candidate["sha256"])[0]
        x, y, r, b = candidate["region"]
        return src[y:b, x:r].copy()

    if row["kind"] == "photo":
        alternate = next(
            (
                other
                for other in ordered
                if other is not row
                and other["kind"] == "photo"
                and not other.get("reject")
            ),
            None,
        )
        if alternate:
            match = source.register(patch(row), patch(alternate))
            if match:
                row["registration"] = {"other": alternate["index"], **match}
                if match["difference"] > 0.32:
                    row["issues"].append("view_difference")
            else:
                row["issues"].append("unverified_alternate")
    save(folder, rgba, row, paths[row["index"]])
    row["directory"] = folder.name
    return row


def execute(job, paths, output, models=None, threads=2):
    validate(job, paths)
    if output.exists():
        raise FileExistsError(output)
    start = time.perf_counter()
    groups = defaultdict(list)
    expected_faces = defaultdict(set)
    excluded = []
    mode = job.get("face_mode", "auto")
    for idx, (path, item) in enumerate(zip(paths, job["items"])):
        key = (
            ("explicit", item["group_key"]) if "group_key" in item else ("single", idx)
        )
        # 解码失败也不能抹掉来源明确声明的印面。
        if item.get("kind") != "ignore":
            expected_faces[key].update(item.get("panels", [item.get("side")]))
        try:
            rows = prepare(path, item, idx, mode)
        except Reject as exc:
            excluded.append({"index": idx, "reason": str(exc)})
            continue
        groups[key].extend(rows)
    need_model = any(
        r["kind"] == "photo" and "reject" not in r
        for rows in groups.values()
        for r in rows
    )
    model = MobileSAM(models, threads) if models is not None and need_model else None
    report = {
        "version": VERSION,
        "stages": STAGES,
        "face_mode": mode,
        "groups": [],
        "excluded": excluded,
        "engine": "mobile_sam_cpu" if model else "rules",
        "threads": threads,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".p08-", dir=output.parent) as tmp:
        staging = Path(tmp) / "results"
        staging.mkdir()
        for num, ((kind, key), rows) in enumerate(groups.items(), 1):
            selections = []
            buckets = defaultdict(list)
            # 仅同组、恰好两张且面别提示互补时形成预配对，仍需人工确认。
            if (
                mode == "pair"
                and len(rows) == 2
                and all(r["side"] == "unknown" for r in rows)
                and {r["side_hint"] for r in rows} == set(SIDES)
            ):
                for row in rows:
                    row["side"] = row["side_hint"]
                    row["inferred_side"] = True
            for row in rows:
                side = row["side"]
                if mode in SIDES and side in SIDES and side != mode:
                    row["reject"] = "other_side"
                elif side in SIDES:
                    buckets[side].append(row)
                else:
                    buckets["unknown-" + str(len(buckets) + 1)].append(row)
            for label, items in buckets.items():
                chosen = choose(items, paths, job, model, staging / f"{num:02}-{label}")
                if chosen:
                    selections.append(chosen)
            reasons = sorted({flag for row in selections for flag in row["issues"]})
            if not selections:
                reasons.append("no_candidate")
            sides = {row["side"] for row in selections}
            required = set(SIDES) if mode == "pair" else {mode}
            if mode == "auto":
                required = expected_faces[(kind, key)].intersection(SIDES)
            if not required <= sides:
                reasons.append("missing_face")
            if any("reject" in r and r["side"] == "unknown" for r in rows):
                reasons.append("unresolved_input")
            status = (
                "failed" if not selections else "review" if reasons else "candidate"
            )
            report["groups"].append(
                {
                    "group_key": key if kind == "explicit" else None,
                    "status": status,
                    "reasons": reasons,
                    "selected": [s["directory"] for s in selections],
                    "inputs": rows,
                }
            )
        report["elapsed_ms"] = round((time.perf_counter() - start) * 1000, 2)
        (staging / "report.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8"
        )
        staging.rename(output)
    return report
