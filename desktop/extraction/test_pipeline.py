"""仅用合成样本验证，不读客户文件。"""

import hashlib
import json
import tempfile
import unittest
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image

from . import pipeline, source
from .finish import correct, fabric, finish
from .source import Reject


def sample(alpha=False):
    if alpha:
        x = np.zeros((200, 220, 4), np.uint8)
        cv.circle(x, (110, 100), 80, (110, 75, 220, 255), -1)
        cv.circle(x, (110, 100), 20, (0, 0, 0, 0), -1)
        return x
    img = np.full((480, 360, 3), 245, np.uint8)
    cv.rectangle(img, (55, 50), (305, 435), (170, 116, 80), -1)
    cv.circle(img, (180, 210), 66, (252, 252, 252), -1)
    cv.circle(img, (180, 210), 22, (170, 116, 80), -1)
    return img


class TestExtraction(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.out = self.root / "results"
        self.photo = self.write("图", sample())
        self.art = self.write("logo", sample(True))

    def write(self, name, image):
        path = self.root / (name + ".png")
        path.write_bytes(cv.imencode(".png", image)[1].tobytes())
        return path

    def job(self, paths, items, **kwargs):
        pipeline.execute(dict(items=items, **kwargs), paths, self.out)
        return json.loads((self.out / "report.json").read_text(encoding="utf8"))

    def test_extract_ring(self):
        g = self.job([self.photo], [{"side": "front"}])["groups"][0]
        row = g["inputs"][0]
        self.assertEqual(g["selected"], ["01-front"])
        self.assertIsNotNone(row["source_placement"])
        placement = row["source_placement"]
        self.assertEqual(placement["coordinate_space"], "image_normalized")
        self.assertEqual(len(placement["normalized_quad"]), 4)
        points = placement["normalized_quad"]
        self.assertLess(points[0]["x"], points[1]["x"])
        self.assertLess(points[0]["y"], points[2]["y"])
        for point in points:
            self.assertGreaterEqual(point["x"], 0)
            self.assertLessEqual(point["x"], 1)
            self.assertGreaterEqual(point["y"], 0)
            self.assertLessEqual(point["y"], 1)
        mask = np.asarray(Image.open(self.out / "01-front" / "mask.png"))
        x, y, r, b = row["crop"]
        actual = np.zeros((480, 360), bool)
        actual[y:b, x:r] = mask > 128
        truth = sample()[:, :, 0] == 252
        self.assertGreater((actual & truth).sum() / (actual | truth).sum(), 0.95)
        self.assertFalse(actual[210, 180])
        for name in ("light", "dark", "location", "print"):
            self.assertTrue((self.out / "01-front" / (name + ".png")).exists())

    def test_clear_passthrough(self):
        group = self.job([self.art], [{"side": "back", "kind": "artwork"}])["groups"][0]
        self.assertEqual(group["status"], "candidate")
        row = group["inputs"][0]
        self.assertIsNone(row["source_placement"])
        x, y, r, b = row["crop"]
        path = self.out / "01-back" / "print.png"
        self.assertEqual(
            hashlib.sha256(path.read_bytes()).hexdigest(), row["png_sha256"]
        )
        np.testing.assert_array_equal(
            np.asarray(Image.open(path)), np.asarray(Image.open(self.art))[y:b, x:r]
        )

    def test_group_boundaries(self):
        items = [
            {"group_key": k, "side": s, "kind": "artwork"}
            for k, s in (("a", "front"), ("b", "back"), ("c", "back"), ("c", "front"))
        ]
        groups = self.job([self.art] * 4, items, face_mode="pair")["groups"]
        self.assertEqual(
            [g["status"] for g in groups], ["review", "review", "candidate"]
        )
        self.assertEqual(set(groups[2]["selected"]), {"03-front", "03-back"})

    def test_auto_transparency_requires_confirmation(self):
        group = self.job([self.art], [{"side": "front"}])["groups"][0]
        self.assertIn("unconfirmed_artwork", group["reasons"])
        self.assertEqual(group["status"], "review")

    def test_auto_preserves_failed_face(self):
        bad = self.root / "bad.jpg"
        bad.write_bytes(b"bad")
        group = self.job(
            [self.art, bad],
            [
                {"group_key": "a", "side": "front", "kind": "artwork"},
                {"group_key": "a", "side": "back"},
            ],
        )["groups"][0]
        self.assertEqual(group["status"], "review")
        self.assertIn("missing_face", group["reasons"])

    def test_unknown_does_not_pair(self):
        g = self.job(
            [self.photo, self.art], [{"group_key": "a"}] * 2, face_mode="pair"
        )["groups"][0]
        self.assertIn("missing_face", g["reasons"])
        self.assertIn("unconfirmed_side", g["reasons"])

    def test_duplicate_and_rank(self):
        item = {"group_key": "a", "side": "back"}
        g = self.job(
            [self.photo, self.art, self.art], [item, *[dict(item, kind="artwork")] * 2]
        )["groups"][0]
        self.assertEqual(g["inputs"][2]["reject"], "duplicate")
        self.assertIn("directory", g["inputs"][1])
        self.assertNotIn("elapsed_ms", g["inputs"][0])

    def test_retry(self):
        damaged = cv.resize(
            sample(), None, fx=1.5, fy=1.5, interpolation=cv.INTER_NEAREST
        )
        g = self.job(
            [self.write("large", damaged), self.photo],
            [
                {"side": "front", "group_key": "a", "occluded": True},
                {"side": "front", "group_key": "a"},
            ],
        )["groups"][0]
        self.assertIn("occluded", g["inputs"][0].get("issues", []), g)
        self.assertIn("directory", g["inputs"][1])

    def test_rejects(self):
        bad = self.root / "bad.png"
        bad.write_bytes(b"wrong")
        empty = self.write("blank", np.zeros((100, 100, 4), np.uint8))
        data = self.job(
            [bad, empty, self.art], [{}, {}, {"side": "front"}], min_long_edge=3000
        )
        self.assertEqual(len(data["excluded"]), 2)
        self.assertIn("low_resolution", data["groups"][0]["reasons"])

    def test_flat_and_animated(self):
        flat = self.write("flat", np.full((200, 200, 3), 123, np.uint8))
        ani = self.root / "ani.png"
        Image.new("RGB", (64, 64)).save(
            ani, save_all=True, append_images=[Image.new("RGB", (64, 64), "white")]
        )
        data = self.job([flat, ani], [{}, {}])
        self.assertEqual(data["groups"][0]["status"], "failed")
        self.assertEqual(data["excluded"][0]["reason"], "animated")

    def test_orientation(self):
        path = self.root / "orientation.jpg"
        exif = Image.Exif()
        exif[274] = 6
        Image.new("RGB", (200, 120)).save(path, exif=exif)
        self.assertEqual(source.read(path)[2]["image_size"], [120, 200])
        with self.assertRaises(Reject):
            source.read(path, "changed")

    def test_panels(self):
        joined = np.hstack([sample(), np.full((480, 40, 3), 245, np.uint8), sample()])
        g = self.job(
            [self.write("panels", joined)],
            [{"panels": ["back", "front"]}],
            face_mode="pair",
        )["groups"][0]
        self.assertEqual(len(g["selected"]), 2)
        self.assertLess(g["inputs"][0]["crop"][2], g["inputs"][1]["crop"][0])

    def test_geometry(self):
        im = sample(True)
        warped, info = correct(im, [[0, 0], [201, 14], [219, 199], [2, 196]])
        self.assertEqual(info["method"], "perspective")
        self.assertEqual(warped.shape[2], 4)
        moved, info = correct(im, anchors=[[64, 100, 75, 100]])
        self.assertFalse(np.array_equal(moved, im))
        with self.assertRaises(Reject):
            correct(im, anchors=[[80, 100, 170, 100]])
        with self.assertRaises(Reject):
            correct(im, [[0, 0], [0, 100], [100, 100], [100, 0]])

    def test_texture(self):
        img = np.full((256, 256, 3), 120, np.uint8)
        img[::4] = 180
        self.assertTrue(fabric(img, [64, 64, 192, 192], True)["smooth"])
        im = sample(True)
        np.testing.assert_array_equal(
            finish(im.copy(), True, True)[:, :, 3], im[:, :, 3]
        )

    def test_no_overwrite(self):
        self.out.mkdir()
        with self.assertRaises(FileExistsError):
            self.job([self.art], [{}])

    def test_multi_view(self):
        ref = np.random.default_rng(40).integers(0, 255, (220, 260, 3), np.uint8)
        shifted = cv.warpAffine(ref, np.float32([[1, 0, 4], [0, 1, 7]]), (260, 220))
        match = source.register(ref, shifted)
        self.assertGreater(match["inliers"], 30)
        self.assertLess(match["difference"], 0.25)
        self.assertIsNone(source.register(ref, np.zeros_like(ref)))

    def test_auto_rectangle(self):
        rect = np.zeros((160, 240, 4), np.uint8)
        cv.fillConvexPoly(
            rect,
            cv.boxPoints(((120, 80), (222, 130), 4)).astype(np.int32),
            (23, 145, 214, 255),
        )
        corrected, info = correct(rect)
        self.assertEqual(info["method"], "auto_rectangle")
        self.assertTrue((corrected[:, :, 3] == 255).mean() > 0.85)

    def test_bad_request(self):
        for item in (
            {"side": "left"},
            {"group_key": "../x", "kind": "bad"},
            {"region": [1, 2]},
        ):
            with self.assertRaises(Reject):
                self.job([self.photo], [item])
        self.assertFalse(self.out.exists())
