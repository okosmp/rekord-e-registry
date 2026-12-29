#!/usr/bin/env python3
"""Ступень 1: найти номерную табличку на фотографии машины.

Улучшения для снятых под углом табличек:
  - контуры оцениваются по минимальному повёрнутому прямоугольнику
    (minAreaRect), а не только по осевой рамке;
  - угол наклона сохраняется и применяется при вырезке (deskew);
  - вырезаются дополнительные варианты, повёрнутые на ±5/±10/±15 градусов,
    чтобы OCR мог прочитать номер даже при ошибке детектора угла.
"""

import json
import os
import sys
import math

import cv2
import numpy as np

WORK_WIDTH = 1920
MAX_CANDIDATES = 5


def sharpen(img):
    blur = cv2.GaussianBlur(img, (0, 0), 3)
    return cv2.addWeighted(img, 1.6, blur, -0.6, 0)


def mser_boxes(gray):
    boxes = []
    try:
        mser = cv2.MSER_create()
        mser.setDelta(5)
        mser.setMinArea(40)
        mser.setMaxArea(int(gray.size * 0.05))
        regions, _ = mser.detectRegions(gray)
    except Exception:
        return boxes
    raw = []
    for region in regions:
        x, y, w, h = cv2.boundingRect(region.reshape(-1, 1, 2))
        if h < 10 or h > gray.shape[0] * 0.4:
            continue
        if w < 4 or w > h * 0.9:
            continue
        if w < h * 0.1:
            continue
        fill = len(region) / float(max(w * h, 1))
        if fill < 0.18:
            continue
        raw.append([int(x), int(y), int(w), int(h)])
    boxes = []
    for box in sorted(raw, key=lambda b: b[2] * b[3], reverse=True):
        x, y, w, h = box
        dup = False
        for px, py, pw, ph in boxes:
            ix = max(0, min(x + w, px + pw) - max(x, px))
            iy = max(0, min(y + h, py + ph) - max(y, py))
            if ix * iy > 0.55 * min(w * h, pw * ph):
                dup = True
                break
        if not dup:
            boxes.append(box)
    return boxes


class UnionFind:
    def __init__(self, n):
        self.p = list(range(n))

    def find(self, a):
        while self.p[a] != a:
            self.p[a] = self.p[self.p[a]]
            a = self.p[a]
        return a

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.p[rb] = ra


def group_boxes(boxes, img_shape):
    n = len(boxes)
    uf = UnionFind(n)
    for i in range(n):
        ax, ay, aw, ah = boxes[i]
        for j in range(i + 1, n):
            bx, by, bw, bh = boxes[j]
            h = max(ah, bh)
            if min(ah, bh) / float(h) < 0.55:
                continue
            cy1, cy2 = ay + ah / 2.0, by + bh / 2.0
            if abs(cy1 - cy2) > 0.35 * h:
                continue
            gap = max(0, max(ax, bx) - min(ax + aw, bx + bw))
            if gap > 1.7 * h:
                continue
            uf.union(i, j)
    groups = {}
    for i in range(n):
        groups.setdefault(uf.find(i), []).append(boxes[i])
    lines = []
    for members in groups.values():
        if len(members) < 4:
            continue
        members.sort(key=lambda b: b[0])
        run = [members[0]]
        runs = []
        for prev, cur in zip(members, members[1:]):
            h = max(prev[3], cur[3])
            gap = cur[0] - (prev[0] + prev[2])
            ratio = min(prev[3], cur[3]) / float(h)
            same_level = abs((prev[1] + prev[3] / 2.0) - (cur[1] + cur[3] / 2.0)) <= 0.22 * h
            if 0.72 <= ratio and gap <= 0.9 * h and same_level:
                run.append(cur)
            else:
                runs.append(run)
                run = [cur]
        runs.append(run)
        for run in runs:
            for start in range(len(run)):
                for length in range(4, min(9, len(run) - start) + 1):
                    win = run[start:start + length]
                    x0 = min(b[0] for b in win)
                    y0 = min(b[1] for b in win)
                    x1 = max(b[0] + b[2] for b in win)
                    y1 = max(b[1] + b[3] for b in win)
                    w, h = x1 - x0, y1 - y0
                    if h < 10 or w < 40:
                        continue
                    heights = [b[3] for b in win]
                    mean_h = float(np.mean(heights))
                    if mean_h <= 0 or float(np.std(heights)) / mean_h > 0.3:
                        continue
                    if h > 0.32 * img_shape[0] or w > 0.7 * img_shape[1]:
                        continue
                    lines.append({"box": [int(x0), int(y0), int(w), int(h)], "chars": len(win), "source": "mser", "angle": 0.0})
    return lines


def _minarea_angle(contour):
    if len(contour) < 5:
        return 0.0
    rect = cv2.minAreaRect(contour)
    (cx, cy), (rw, rh), angle = rect
    if rw < rh:
        angle = angle + 90.0
        rw, rh = rh, rw
    # angle is rotation of long side from horizontal; clamp
    if angle > 45:
        angle -= 90
    if angle < -45:
        angle += 90
    return float(angle)


def bright_boxes(img_bgr):
    hsv = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2HSV)
    hch, sch, vch = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    white = ((vch > 110) & (sch < 80)).astype(np.uint8) * 255
    yellow = ((vch > 110) & (sch > 80) & (hch >= 15) & (hch <= 42)).astype(np.uint8) * 255
    out = []
    for mask in (white, yellow):
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (9, 9)))
        mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)))
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for c in contours:
            x, y, w, h = cv2.boundingRect(c)
            if w < 70 or h < 18:
                continue
            aspect = w / float(h)
            # minAreaRect для снятой под углом таблички
            rect = cv2.minAreaRect(c)
            (cx, cy), (rw, rh), ang_cv = rect
            if rw < rh:
                rw, rh = rh, rw
            rot_aspect = max(rw, rh) / max(min(rw, rh), 1.0)
            if not (2.0 <= rot_aspect <= 7.5):
                continue
            if w * h > img_bgr.shape[0] * img_bgr.shape[1] * 0.2:
                continue
            # Угол наклона длинной стороны (для deskew).
            (cx, cy), (rw0, rh0), ang0 = rect
            if rw0 < rh0:
                ang = ang0 + 90.0
            else:
                ang = ang0
            if ang > 45: ang -= 90
            if ang < -45: ang += 90
            # Точки минимального прямоугольника (work-координаты) для точного кропа.
            pts = cv2.boxPoints(rect).tolist()
            out.append({"box": [int(x), int(y), int(w), int(h)], "chars": 8, "source": "bright", "angle": float(ang), "pts": pts, "rect_size": [float(rw), float(rh)]})
    return out


def bright_score(gray, line, char_boxes):
    x, y, w, h = line["box"]
    crop = gray[y:y + h, x:x + w]
    if crop.size == 0 or h < 18 or w < 60:
        return 0.0
    if w * h > gray.shape[0] * gray.shape[1] * 0.09 or h > gray.shape[0] * 0.3:
        return 0.0
    inside = []
    for bx, by, bw, bh in char_boxes:
        cx, cy = bx + bw / 2.0, by + bh / 2.0
        if x <= cx <= x + w and y <= cy <= y + h:
            inside.append((bx, by, bw, bh))
    if len(inside) < 4:
        return 0.0
    heights = [b[3] for b in inside]
    median_h = float(np.median(heights))
    if median_h <= 0:
        return 0.0
    row = [b for b in inside if 0.55 * median_h <= b[3] <= 1.7 * median_h]
    if len(row) < 4:
        return 0.0
    centers = [b[1] + b[3] / 2.0 for b in row]
    if float(np.std(centers)) > 0.28 * median_h:
        return 0.0
    row.sort(key=lambda b: b[0])
    coverage = sum(b[2] for b in row) / float(w)
    if coverage < 0.25:
        return 0.0
    mean = float(crop.mean())
    dark = float((crop < 95).mean())
    if not (0.05 <= dark <= 0.6):
        return 0.0
    bw_ring = max(2, int(min(w, h) * 0.12))
    ring = np.concatenate([
        crop[:bw_ring, :].ravel(), crop[-bw_ring:, :].ravel(),
        crop[:, :bw_ring].ravel(), crop[:, -bw_ring:].ravel(),
    ])
    if float(ring.mean()) < 105:
        return 0.0
    aspect = w / float(h)
    score = 6.0 + min(len(row), 8) * 0.55
    score += 1.5 if 2.4 <= aspect <= 6.2 else 0.2
    score += min(float(crop.std()) / 32.0, 1.2)
    score += min(coverage, 0.75) * 1.6
    score += 0.6 if mean > 140 else 0.0
    return score


def hint_score(gray, line):
    x, y, w, h = line["box"]
    if h < 16 or w < 55:
        return 0.0
    crop = gray[y:y + h, x:x + w]
    if crop.size == 0:
        return 0.0
    aspect = w / float(h)
    if aspect < 1.6 or aspect > 7.5:
        return 0.0
    score = 6.2 + min(float(crop.std()) / 30.0, 1.4)
    score += 1.0 if 2.2 <= aspect <= 6.5 else 0.0
    score += 0.4 if float(crop.mean()) > 95 else 0.0
    return score


def contour_lines(gray):
    grad = cv2.Sobel(gray, cv2.CV_8U, 1, 0, ksize=3)
    _, bw = cv2.threshold(grad, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (17, 3))
    closed = cv2.morphologyEx(bw, cv2.MORPH_CLOSE, kernel, iterations=2)
    contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    out = []
    for c in contours:
        x, y, w, h = cv2.boundingRect(c)
        if h < 18 or w < 70:
            continue
        aspect = w / float(h)
        if aspect < 2.0 or aspect > 7.5:
            continue
        if w * h < gray.size * 0.002 or w * h > gray.size * 0.25:
            continue
        ang = _minarea_angle(c)
        out.append({"box": [int(x), int(y), int(w), int(h)], "chars": 0, "source": "contour", "angle": ang})
    return out


def plate_color(img_bgr, box):
    x, y, w, h = box
    pad = max(2, int(h * 0.15))
    crop = img_bgr[max(0, y - pad):y + h + pad, max(0, x - pad):x + w + pad]
    if crop.size == 0:
        return "other"
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    hch, sch, vch = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    bright = vch > 105
    if bright.mean() < 0.35:
        return "dark"
    hue = hch[bright]
    sat = sch[bright]
    low = hue[(sat < 55) & (hue >= 0)]
    if low.size >= max(10, bright.sum() * 0.5):
        return "white"
    yellow = ((hue >= 15) & (hue <= 42) & (sat > 70)).mean()
    blue = ((hue >= 90) & (hue <= 135) & (sat > 70)).mean()
    if yellow > 0.35:
        return "yellow"
    if blue > 0.35:
        return "blue"
    return "other"


def score_line(gray, line):
    x, y, w, h = line["box"]
    crop = gray[y:y + h, x:x + w]
    if crop.size == 0:
        return 0.0
    aspect = w / float(h)
    if aspect < 1.8 or aspect > 7.2:
        return 0.0
    if w < 55:
        return 0.0
    mean = float(crop.mean())
    std = float(crop.std())
    dark = float((crop < mean - 18).mean())
    score = 1.2
    score += min(line["chars"], 9) * 0.35
    score += 1.2 if 2.3 <= aspect <= 6.2 else 0.3
    score += min(std / 30.0, 1.4) * 0.7
    score += 0.8 if 0.08 <= dark <= 0.55 else 0.0
    score += 0.5 if mean > 85 else -0.5
    score += min(w / 120.0, 1.2)
    score += 1.0 if line["source"] == "mser" else 0.0
    return score


def dedupe(items):
    out = []
    for item in sorted(items, key=lambda it: it["score"], reverse=True):
        x, y, w, h = item["box"]
        keep = True
        for prev in out:
            px, py, pw, ph = prev["box"]
            ix = max(0, min(x + w, px + pw) - max(x, px))
            iy = max(0, min(y + h, py + ph) - max(y, py))
            inter = ix * iy
            if inter > 0.5 * min(w * h, pw * ph):
                keep = False
                break
        if keep:
            out.append(item)
    return out


def _rotate_image(img, angle):
    if abs(angle) < 0.5:
        return img
    h, w = img.shape[:2]
    center = (w / 2.0, h / 2.0)
    M = cv2.getRotationMatrix2D(center, angle, 1.0)
    cos = abs(M[0, 0])
    sin = abs(M[0, 1])
    new_w = int(h * sin + w * cos)
    new_h = int(h * cos + w * sin)
    M[0, 2] += (new_w - w) / 2.0
    M[1, 2] += (new_h - h) / 2.0
    return cv2.warpAffine(img, M, (new_w, new_h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


def _warp_quad(img, pts):
    """Вырезает повёрнутый прямоугольник (4 точки) в горизонтальный кроп."""
    pts = np.array(pts, dtype=np.float32)
    # Сортируем углы: верх-лево, верх-право, низ-право, низ-лево.
    s = pts.sum(axis=1)
    diff = np.diff(pts, axis=1)
    tl = pts[np.argmin(s)]
    br = pts[np.argmax(s)]
    tr = pts[np.argmin(diff)]
    bl = pts[np.argmax(diff)]
    w1 = np.linalg.norm(tr - tl)
    w2 = np.linalg.norm(br - bl)
    h1 = np.linalg.norm(bl - tl)
    h2 = np.linalg.norm(br - tr)
    W = int(max(w1, w2))
    H = int(max(h1, h2))
    if W < 40 or H < 12:
        return None
    # Длинная сторона горизонтальна.
    if H > W:
        W, H = H, W
    dst = np.array([[0, 0], [W - 1, 0], [W - 1, H - 1], [0, H - 1]], dtype=np.float32)
    src = np.array([tl, tr, br, bl], dtype=np.float32)
    M = cv2.getPerspectiveTransform(src, dst)
    warped = cv2.warpPerspective(img, M, (W, H), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    return warped


def crop_variants(img, box, outdir, prefix, angle=0.0, pts=None):
    # Если есть 4 точки минимального прямоугольника — вырезаем повёрнутую табличку напрямую.
    if pts:
        warped = _warp_quad(img, pts)
        if warped is not None and warped.size > 0:
            # Дальше обрабатываем как обычный кроп (без повторного поворота).
            gray0 = cv2.cvtColor(warped, cv2.COLOR_BGR2GRAY) if warped.ndim == 3 else warped
            # Запас вокруг таблички: без него детектор часто срезает крайние символы
            # (первую букву и код региона).
            py0, px0 = int(gray0.shape[0] * 0.12), int(gray0.shape[1] * 0.05)
            gray0 = cv2.copyMakeBorder(gray0, py0, py0, px0, px0, cv2.BORDER_CONSTANT, value=255)
            extra = {}
            g = cv2.resize(gray0, (max(480, gray0.shape[1] * 3), int(gray0.shape[0] * max(480, gray0.shape[1] * 3) / gray0.shape[1])), interpolation=cv2.INTER_CUBIC)
            g = cv2.createCLAHE(clipLimit=2.4, tileGridSize=(8, 8)).apply(g)
            g = sharpen(g)
            normal = os.path.join(outdir, prefix + "_plate.png")
            cv2.imwrite(normal, g)
            _, binary = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
            binary = cv2.medianBlur(binary, 3)
            bin_path = os.path.join(outdir, prefix + "_plate_bin.png")
            cv2.imwrite(bin_path, binary)
            return normal, bin_path, extra
    x, y, w, h = box
    pad_x, pad_y = int(w * 0.06), int(h * 0.18)
    H, W = img.shape[:2]
    x0, y0 = max(0, x - pad_x), max(0, y - pad_y)
    x1, y1 = min(W, x + w + pad_x), min(H, y + h + pad_y)
    part = img[y0:y1, x0:x1]
    if part.size == 0:
        return None, None, {}
    gray0 = cv2.cvtColor(part, cv2.COLOR_BGR2GRAY) if part.ndim == 3 else part
    extra = {}
    # Оригинал (без поворота) — базовый вариант, сохраняет прежнее поведение.
    g = cv2.resize(gray0, (max(480, gray0.shape[1] * 3), int(gray0.shape[0] * max(480, gray0.shape[1] * 3) / gray0.shape[1])), interpolation=cv2.INTER_CUBIC)
    g = cv2.createCLAHE(clipLimit=2.4, tileGridSize=(8, 8)).apply(g)
    g = sharpen(g)
    normal = os.path.join(outdir, prefix + "_plate.png")
    cv2.imwrite(normal, g)
    _, binary = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    binary = cv2.medianBlur(binary, 3)
    bin_path = os.path.join(outdir, prefix + "_plate_bin.png")
    cv2.imwrite(bin_path, binary)
    # Deskew-вариант при заметном наклоне.
    if abs(angle) >= 3.0:
        dg = _rotate_image(gray0, -angle)
        dg = cv2.resize(dg, (max(480, dg.shape[1] * 3), int(dg.shape[0] * max(480, dg.shape[1] * 3) / dg.shape[1])), interpolation=cv2.INTER_CUBIC)
        dg = cv2.createCLAHE(clipLimit=2.4, tileGridSize=(8, 8)).apply(dg)
        dg = sharpen(dg)
        dk = os.path.join(outdir, prefix + "_deskew.png")
        cv2.imwrite(dk, dg)
        _, dbin = cv2.threshold(dg, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        dbin = cv2.medianBlur(dbin, 3)
        dkbin = os.path.join(outdir, prefix + "_deskew_bin.png")
        cv2.imwrite(dkbin, dbin)
        extra['deskew'] = dk
        extra['deskew_bin'] = dkbin
    # Дополнительные варианты поворота ±5/±10/±15 градусов — на случай
    # ошибки детектора угла. Дают OCR больше шансов прочитать номер.
    for delta in (5, 10, 15):
        for sign in (-1, 1):
            rot = _rotate_image(gray0, sign * delta)
            rot = cv2.resize(rot, (max(480, rot.shape[1] * 3), int(rot.shape[0] * max(480, rot.shape[1] * 3) / rot.shape[1])), interpolation=cv2.INTER_CUBIC)
            rot = cv2.createCLAHE(clipLimit=2.4, tileGridSize=(8, 8)).apply(rot)
            rot = sharpen(rot)
            rpath = os.path.join(outdir, prefix + f"_rot{sign * delta}.png")
            cv2.imwrite(rpath, rot)
            extra[f'rot{sign * delta}'] = rpath
    return normal, bin_path, extra


def main():
    outdir, inp = sys.argv[1], sys.argv[2]
    os.makedirs(outdir, exist_ok=True)
    with open(inp, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    if isinstance(data, dict):
        paths = data.get("images") or []
        hints = data.get("hints") or {}
    else:
        paths = data or []
        hints = {}
    report = []
    for idx, src in enumerate(paths):
        try:
            img = cv2.imread(src, cv2.IMREAD_COLOR)
        except Exception:
            img = None
        if img is None or img.shape[0] < 90 or img.shape[1] < 140:
            report.append({"src": src, "verdict": "unreadable", "sharpness": 0, "candidates": []})
            continue
        H, W = img.shape[:2]
        scale = min(1.0, WORK_WIDTH / float(W))
        work = cv2.resize(img, (int(W * scale), int(H * scale)), interpolation=cv2.INTER_AREA) if scale < 1.0 else img
        gray = cv2.cvtColor(work, cv2.COLOR_BGR2GRAY)
        gray = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)
        sharpness = float(cv2.Laplacian(cv2.cvtColor(work, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var())

        char_boxes = mser_boxes(gray)
        lines = group_boxes(char_boxes, gray.shape) + contour_lines(gray)
        bright = bright_boxes(work)
        for hb in hints.get(src, []):
            x0, y0, x1, y1 = [int(v * scale) for v in hb]
            w_box, h_box = x1 - x0, y1 - y0
            if w_box < 40 or h_box < 12:
                continue
            lines.append({"box": [x0, y0, w_box, h_box], "chars": 0, "source": "hint", "angle": 0.0})
        scored = []
        for line in lines:
            score = score_line(gray, line)
            if score <= 0:
                continue
            # Штраф за кандидатов в верхней полосе кадра: там обычно водяной знак
            # (avto-nomer.ru и т.п.), а не номер. Номер почти всегда ниже середины.
            _x, _y, _w, _h = line["box"]
            _cy = (_y + _h / 2.0) / float(gray.shape[0])
            if _cy < 0.15:
                score -= 4.0
            elif _cy < 0.30:
                score -= 1.5
            if score <= 0:
                continue
            line["score"] = round(score, 2)
            scored.append(line)
        for line in bright:
            score = bright_score(gray, line, char_boxes)
            if score <= 0:
                continue
            _x, _y, _w, _h = line["box"]
            _cy = (_y + _h / 2.0) / float(gray.shape[0])
            if _cy < 0.15:
                score -= 4.0
            elif _cy < 0.30:
                score -= 1.5
            if score <= 0:
                continue
            line["score"] = round(score, 2)
            scored.append(line)
        for line in lines:
            if line["source"] != "hint":
                continue
            score = hint_score(gray, line)
            if score <= 0:
                continue
            line["score"] = round(score, 2)
            scored.append(line)
        scored = dedupe(scored)[:MAX_CANDIDATES]

        candidates = []
        for i, line in enumerate(scored):
            bx, by, bw, bh = line["box"]
            if scale < 1.0:
                bx, by, bw, bh = int(bx / scale), int(by / scale), int(bw / scale), int(bh / scale)
            ang = float(line.get("angle", 0.0))
            pts = line.get("pts")
            if pts and scale < 1.0:
                pts = [[p[0] / scale, p[1] / scale] for p in pts]
            normal, binary, extra = crop_variants(img, [bx, by, bw, bh], outdir, "c%d_%d" % (idx, i), angle=ang, pts=pts)
            if not normal:
                continue
            cand = {
                "box": [bx, by, bw, bh],
                "score": line["score"],
                "chars": line["chars"],
                "source": line["source"],
                "aspect": round(bw / float(max(bh, 1)), 2),
                "color": plate_color(img, [bx, by, bw, bh]),
                "crop": normal,
                "crop_bin": binary,
                "angle": ang,
            }
            for k, v in extra.items():
                cand["crop_" + k] = v
            candidates.append(cand)
        verdict = "plate" if candidates and candidates[0]["score"] >= 5.0 else "no-plate"
        report.append({
            "src": src,
            "width": W,
            "height": H,
            "sharpness": round(sharpness, 1),
            "verdict": verdict,
            "candidates": candidates,
        })
    print(json.dumps({"images": report}, ensure_ascii=False))


if __name__ == "__main__":
    main()
