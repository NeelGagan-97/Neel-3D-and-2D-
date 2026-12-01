#!/usr/bin/env python3
"""
BlueSpace Local, API-Free Intelligent Architectural Conversion Engine.

Uses strictly local open-source libraries and tools:
- OpenCV (cv2) + NumPy for raster architectural wall, thickness, door swing, window & staircase recognition
- Tesseract OCR (pytesseract) for room names and dimension text extraction
- PyMuPDF (fitz) for single-page & multi-page PDF vector/text extraction and rendering
- Shapely for geometric reconstruction, wall snapping, polygonization, and room footprints
- ezdxf for native DXF vector parsing, unit detection, and CAD export
- Pillow + pillow-heif for JPG, PNG, BMP, TIFF (multi-page), WEBP, GIF (frame 0), HEIC/HEIF
- svgpathtools + ElementTree for native SVG vector parsing
- Native ISO-10303-21 STEP parser for IFC architectural BIM files
- Native HPGL parser (+ hp2xx fallback) for PLT/HPGL vector plot files
- Ghostscript (gs) for EPS/PS vector conversion
- GDAL (ogr2ogr) for MicroStation DGN conversion

Zero external cloud inference or paid AI APIs.
"""

from __future__ import annotations

import base64
import io
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
import xml.etree.ElementTree as ET

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageOps

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
    HAS_PILLOW_HEIF = True
except Exception:
    HAS_PILLOW_HEIF = False

try:
    import fitz  # PyMuPDF

    HAS_PYMUPDF = True
except Exception:
    HAS_PYMUPDF = False

try:
    import pytesseract
    from pytesseract import Output as TessOutput

    HAS_TESSERACT = bool(shutil.which("tesseract"))
except Exception:
    HAS_TESSERACT = False

try:
    import ezdxf

    HAS_EZDXF = True
except Exception:
    HAS_EZDXF = False

try:
    from shapely.geometry import LineString, MultiLineString, Point, Polygon, box as shapely_box
    from shapely.ops import linemerge, polygonize, unary_union

    HAS_SHAPELY = True
except Exception:
    HAS_SHAPELY = False

try:
    from svgpathtools import parse_path as parse_svg_path

    HAS_SVGPATHTOOLS = True
except Exception:
    HAS_SVGPATHTOOLS = False


GS_BIN = shutil.which("gs")
CONVERT_BIN = shutil.which("convert")
HP2XX_BIN = shutil.which("hp2xx")
OGR2OGR_BIN = shutil.which("ogr2ogr")
DWG2DXF_BIN = shutil.which("dwg2dxf") or shutil.which("ODAFileConverter")


FORMAT_MAP: Dict[str, Tuple[str, str]] = {
    ".jpg": ("JPEG", "image"),
    ".jpeg": ("JPEG", "image"),
    ".png": ("PNG", "image"),
    ".bmp": ("BMP", "image"),
    ".tif": ("TIFF", "image"),
    ".tiff": ("TIFF", "image"),
    ".webp": ("WEBP", "image"),
    ".gif": ("GIF", "image"),
    ".heic": ("HEIC", "image"),
    ".heif": ("HEIF", "image"),
    ".pdf": ("PDF", "document"),
    ".svg": ("SVG", "document"),
    ".eps": ("EPS", "document"),
    ".ps": ("PS", "document"),
    ".dxf": ("DXF", "cad"),
    ".dwg": ("DWG", "cad"),
    ".dwf": ("DWF", "cad"),
    ".dwfx": ("DWF", "cad"),
    ".dgn": ("DGN", "cad"),
    ".plt": ("PLT/HPGL", "cad"),
    ".hpgl": ("PLT/HPGL", "cad"),
    ".hpg": ("PLT/HPGL", "cad"),
    ".ifc": ("IFC", "bim"),
    ".rvt": ("RVT", "bim"),
}

ROOM_KEYWORD_RULES: List[Tuple[str, str]] = [
    (r"\b(master\s*bed(?:room)?|m\.?\s*bed|mbr)\b", "master-bedroom"),
    (r"\b(guest\s*bed(?:room)?)\b", "guest-bedroom"),
    (r"\b(bed\s*room|bedroom|bed\s*\d*|br\s*\d*)\b", "bedroom"),
    (r"\b(kitchen|kitch|pantry|kitchenette)\b", "kitchen"),
    (r"\b(common\s*bath|c\.?\s*bath|common\s*toilet|c\.?\s*toilet)\b", "common-bathroom"),
    (r"\b(attached\s*toilet|att\.?\s*toilet|bath(?:room)?|toilet|wash\s*room|w\.?c\.?|lavatory|powder\s*room|ensuite|restroom)\b", "bathroom"),
    (r"\b(living\s*[/&]\s*dining|living(?:\s*room)?|lounge|drawing\s*room|family\s*room|great\s*room)\b", "living"),
    (r"\b(dining(?:\s*room)?|dinning)\b", "dining"),
    (r"\b(hall|foyer|entry|entrance|lobby|vestibule|corridor|passage|hallway)\b", "hall"),
    (r"\b(balcony|terrace|veranda|verandah|deck|patio|porch|sit\s*out|open\s*terrace)\b", "balcony"),
    (r"\b(study|office|home\s*office|work\s*space|den|library)\b", "study"),
    (r"\b(car\s*park(?:ing)?|parking|portico|garage|carport)\b", "utility"),
    (r"\b(utility|laundry|wash\s*area|wash|service|ots|duct)\b", "utility"),
    (r"\b(store(?:\s*room)?|storage|closet|walk[- ]?in|wardrobe|dress(?:ing)?)\b", "store"),
    (r"\b(pooja(?:\s*room)?|puja(?:\s*room)?|prayer(?:\s*room)?|mandir)\b", "pooja"),
]

STAIR_KEYWORD_RE = re.compile(r"\b(stair(?:case|s|well)?|steps?|up\s*\d*|dn\s*\d*|down)\b", re.I)

FT_TO_M = 0.3048
IN_TO_M = 0.0254


def clamp01(val: float) -> float:
    if not math.isfinite(val):
        return 0.0
    return max(0.0, min(1.0, float(val)))


def round4(val: float) -> float:
    return round(float(val), 4)


def round2(val: float) -> float:
    return round(float(val), 2)


def classify_room_type(label: str) -> str:
    txt = label.strip().lower()
    for pat, rtype in ROOM_KEYWORD_RULES:
        if re.search(pat, txt, re.I):
            return rtype
    return "custom"


def is_room_name_text(text: str) -> bool:
    txt = text.strip()
    if len(txt) < 2 or len(txt) > 48:
        return False
    for pat, _ in ROOM_KEYWORD_RULES:
        if re.search(pat, txt, re.I):
            return True
    return False


def parse_dimension_to_meters(text: str, default_unit: str = "m") -> Optional[Tuple[float, str, str]]:
    """
    Parses architectural dimension text in feet-inches, feet, inches, mm, cm, or meters.
    Returns (meters, unit_detected, clean_label) or None.
    """
    raw = text.strip()
    if not raw or len(raw) > 48:
        return None
    normalized = (
        raw.replace("’", "'")
        .replace("‘", "'")
        .replace("′", "'")
        .replace("”", '"')
        .replace("“", '"')
        .replace("″", '"')
        .replace("×", "x")
    )

    # Feet and inches e.g. 12'-6", 12' 6", 12'6"
    m = re.search(r"(\d+(?:\.\d+)?)\s*'\s*[-]?\s*(\d+(?:\.\d+)?)\s*\"?", normalized)
    if m:
        ft = float(m.group(1))
        inch = float(m.group(2))
        if 0 <= inch < 12 and 0.5 <= ft <= 500:
            meters = ft * FT_TO_M + inch * IN_TO_M
            return (round4(meters), "ft", f"{m.group(1)}'-{m.group(2)}\"")

    # Feet only e.g. 14', 14.5 ft, 14 FT
    m = re.search(r"\b(\d+(?:\.\d+)?)\s*(?:'|ft\.?|feet)\b", normalized, re.I)
    if m:
        ft = float(m.group(1))
        if 0.5 <= ft <= 500:
            return (round4(ft * FT_TO_M), "ft", m.group(0).strip())

    # Inches only e.g. 36", 36 in
    m = re.search(r"\b(\d+(?:\.\d+)?)\s*(?:\"|in\.?|inch(?:es)?)\b", normalized, re.I)
    if m:
        inch = float(m.group(1))
        if 2 <= inch <= 6000:
            return (round4(inch * IN_TO_M), "in", m.group(0).strip())

    # Millimetres e.g. 3500mm, 3500 mm
    m = re.search(r"\b(\d{3,6}(?:\.\d+)?)\s*mm\b", normalized, re.I)
    if m:
        mm = float(m.group(1))
        if 100 <= mm <= 500000:
            return (round4(mm / 1000.0), "mm", f"{m.group(1)} mm")

    # Centimetres e.g. 350cm
    m = re.search(r"\b(\d{2,5}(?:\.\d+)?)\s*cm\b", normalized, re.I)
    if m:
        cm = float(m.group(1))
        if 10 <= cm <= 50000:
            return (round4(cm / 100.0), "cm", f"{m.group(1)} cm")

    # Metres e.g. 4.20m, 4.2 m
    m = re.search(r"\b(\d+(?:\.\d+)?)\s*m(?:tr|eters?)?\b", normalized, re.I)
    if m and not re.search(r"\bmm\b", normalized, re.I):
        val = float(m.group(1))
        if 0.3 <= val <= 300:
            return (round4(val), "m", f"{m.group(1)} m")

    # Bare 4-digit CAD millimetre dimension (e.g. "3600", "4500") when default_unit == 'mm' or architectural range
    m = re.fullmatch(r"(\d{4,5})", normalized)
    if m:
        mm = float(m.group(1))
        if 600 <= mm <= 60000:
            return (round4(mm / 1000.0), "mm", f"{int(mm)} mm")

    return None


def parse_room_size_pair(text: str, default_unit: str = "m") -> Optional[Tuple[float, float, str]]:
    """Parses room dimensions like 12'x14', 12'-6" x 10'-0", 10'0" X 11'6", 3.6m x 4.2m, 3600 x 4200."""
    norm = (
        text.replace("’", "'")
        .replace("‘", "'")
        .replace("′", "'")
        .replace("”", '"')
        .replace("“", '"')
        .replace("″", '"')
        .replace("×", "x")
        .replace("X", "x")
        .replace("*", "x")
    )
    # Match an embedded pair inside a larger label string (e.g. "BEDROOM 12'-0\" x 10'-6\"")
    m_pair = re.search(
        r"(\d+(?:\.\d+)?\s*(?:'\s*[-]?\s*\d+(?:\.\d+)?\s*\"?|'|ft\.?|m|cm|mm)?)\s*x\s*(\d+(?:\.\d+)?\s*(?:'\s*[-]?\s*\d+(?:\.\d+)?\s*\"?|'|ft\.?|m|cm|mm)?)",
        norm,
        re.I,
    )
    if not m_pair:
        return None
    p1, p2 = m_pair.group(1).strip(), m_pair.group(2).strip()
    d1 = parse_dimension_to_meters(p1, default_unit)
    d2 = parse_dimension_to_meters(p2, default_unit)
    if d1 and d2:
        return (d1[0], d2[0], d1[1])
    # Try bare decimal numbers like 3.5 x 4.2 or 12 x 10
    m1 = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*", p1)
    m2 = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*", p2)
    if m1 and m2:
        v1, v2 = float(m1.group(1)), float(m2.group(1))
        if default_unit == "ft" and 3 <= v1 <= 120 and 3 <= v2 <= 120:
            return (round4(v1 * FT_TO_M), round4(v2 * FT_TO_M), "ft")
        if 1.0 <= v1 <= 40.0 and 1.0 <= v2 <= 40.0:
            return (round4(v1), round4(v2), "m")
    return None


def detect_file_format(file_path: str, original_name: str) -> Dict[str, Any]:
    """Detects format using both magic bytes and file extension."""
    ext = Path(original_name).suffix.lower()
    with open(file_path, "rb") as f:
        head = f.read(512)

    detected_fmt = None
    category = None
    detail = ""

    # Magic-byte checks first
    if head.startswith(b"%PDF-"):
        detected_fmt, category = "PDF", "document"
    elif head.startswith(b"\x89PNG\r\n\x1a\n"):
        detected_fmt, category = "PNG", "image"
    elif head.startswith(b"\xff\xd8\xff"):
        detected_fmt, category = "JPEG", "image"
    elif head.startswith(b"BM"):
        detected_fmt, category = "BMP", "image"
    elif head.startswith((b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+")):
        detected_fmt, category = "TIFF", "image"
    elif head.startswith(b"RIFF") and head[8:12] == b"WEBP":
        detected_fmt, category = "WEBP", "image"
    elif head.startswith((b"GIF87a", b"GIF89a")):
        detected_fmt, category = "GIF", "image"
    elif len(head) >= 12 and head[4:8] == b"ftyp" and any(
        brand in head[8:28] for brand in (b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1", b"heif")
    ):
        detected_fmt = "HEIC" if ext != ".heif" else "HEIF"
        category = "image"
    elif head.startswith(b"%!PS-Adobe") or head.startswith(b"\xc5\xd0\xd3\xc6"):
        if b"EPSF" in head or ext == ".eps" or head.startswith(b"\xc5\xd0\xd3\xc6"):
            detected_fmt, category = "EPS", "document"
        else:
            detected_fmt, category = "PS", "document"
    elif head.startswith(b"AC10"):
        ver = head[:6].decode("ascii", errors="ignore")
        detected_fmt, category, detail = "DWG", "cad", ver
    elif head.startswith(b"ISO-10303-21;") or b"FILE_SCHEMA(('IFC" in head.upper() or b"ISO-10303-21" in head[:64]:
        detected_fmt, category = "IFC", "bim"
    elif head.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        if ext == ".rvt":
            detected_fmt, category, detail = "RVT", "bim", "Autodesk Revit OLE2/CFB"
        elif ext == ".dgn":
            detected_fmt, category, detail = "DGN", "cad", "MicroStation DGN v8"
    elif head.startswith(b"(DWF V"):
        detected_fmt, category, detail = "DWF", "cad", head[:16].decode("ascii", errors="ignore")
    elif head.startswith(b"PK\x03\x04") and ext in (".dwf", ".dwfx"):
        detected_fmt, category, detail = "DWF", "cad", "DWF/DWFx ZIP Container"
    else:
        text_head = head.decode("utf-8", errors="ignore").lstrip()
        if "<svg" in text_head.lower() or (text_head.startswith("<?xml") and ext == ".svg"):
            detected_fmt, category = "SVG", "document"
        elif ext == ".dxf" or ("SECTION" in text_head and ("HEADER" in text_head or "ENTITIES" in text_head)):
            detected_fmt, category = "DXF", "cad"
        elif ext in (".plt", ".hpgl", ".hpg") or re.search(r"\b(IN;|SP\d+;|PU[\d,;\s-]+|PD[\d,;\s-]+)", text_head):
            detected_fmt, category = "PLT/HPGL", "cad"
        elif ext == ".dgn":
            detected_fmt, category = "DGN", "cad"

    if not detected_fmt and ext in FORMAT_MAP:
        detected_fmt, category = FORMAT_MAP[ext]

    if not detected_fmt:
        return {
            "supported": False,
            "format": ext.lstrip(".").upper() or "UNKNOWN",
            "category": "unknown",
            "detail": "",
            "error": f"Unsupported file format ({ext or 'unknown'}).",
            "suggestions": ["DXF (.dxf)", "PDF (.pdf)", "SVG (.svg)", "PNG (.png)", "JPG (.jpg)", "IFC (.ifc)"],
        }

    return {
        "supported": True,
        "format": detected_fmt,
        "category": category,
        "detail": detail,
        "extension": ext,
    }


def pil_to_png_data_url(img: Image.Image, max_dim: int = 2200) -> Tuple[str, int, int]:
    rgb = img.convert("RGB")
    w, h = rgb.size
    longest = max(w, h, 1)
    if longest > max_dim:
        scale = max_dim / float(longest)
        w = max(1, int(round(w * scale)))
        h = max(1, int(round(h * scale)))
        rgb = rgb.resize((w, h), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    rgb.save(buf, format="PNG", optimize=True)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}", w, h


def render_vector_preview_png(
    segments: List[Dict[str, Any]],
    arcs: List[Dict[str, Any]],
    texts: List[Dict[str, Any]],
    bounds: Tuple[float, float, float, float],
    max_dim: int = 1800,
    y_up: bool = True,
) -> Tuple[str, int, int]:
    """Renders crisp architectural vector geometry into a preview PNG (without losing vector data)."""
    min_x, min_y, max_x, max_y = bounds
    span_x = max(1e-6, max_x - min_x)
    span_y = max(1e-6, max_y - min_y)
    pad = 0.04
    eff_x = span_x * (1 + 2 * pad)
    eff_y = span_y * (1 + 2 * pad)
    aspect = eff_y / eff_x
    if aspect >= 1.0:
        img_h = min(max_dim, 1600)
        img_w = max(480, int(round(img_h / aspect)))
    else:
        img_w = min(max_dim, 1800)
        img_h = max(420, int(round(img_w * aspect)))

    canvas = np.full((img_h, img_w, 3), 255, dtype=np.uint8)

    def to_px(x: float, y: float) -> Tuple[int, int]:
        nx = (x - min_x + span_x * pad) / eff_x
        ny_raw = (y - min_y + span_y * pad) / eff_y
        ny = (1.0 - ny_raw) if y_up else ny_raw
        return int(round(clamp01(nx) * (img_w - 1))), int(round(clamp01(ny) * (img_h - 1)))

    for seg in segments:
        p1 = to_px(seg["x1"], seg["y1"])
        p2 = to_px(seg["x2"], seg["y2"])
        kind = seg.get("kind", "line")
        if kind == "wall_ext":
            color, thick = (15, 23, 42), 3
        elif kind == "wall_int":
            color, thick = (30, 41, 59), 2
        elif kind == "window":
            color, thick = (2, 132, 199), 2
        elif kind == "door":
            color, thick = (217, 119, 6), 2
        elif kind == "stair":
            color, thick = (147, 51, 234), 1
        else:
            color, thick = (71, 85, 105), 1
        cv2.line(canvas, p1, p2, color, thick, cv2.LINE_AA)

    for arc in arcs:
        cx, cy = to_px(arc["cx"], arc["cy"])
        rx = max(2, int(round((arc["r"] / eff_x) * img_w)))
        ry = max(2, int(round((arc["r"] / eff_y) * img_h)))
        a1 = float(arc.get("start_deg", 0))
        a2 = float(arc.get("end_deg", 90))
        if y_up:
            # Flip angles for downward image Y axis
            sa, ea = -a2, -a1
        else:
            sa, ea = a1, a2
        cv2.ellipse(canvas, (cx, cy), (rx, ry), 0, sa, ea, (217, 119, 6), 2, cv2.LINE_AA)

    for txt in texts[:150]:
        tx, ty = to_px(txt["x"], txt["y"])
        label = str(txt.get("text", "")).strip()[:28]
        if not label:
            continue
        cv2.putText(
            canvas,
            label,
            (max(4, min(img_w - 80, tx)), max(14, min(img_h - 6, ty))),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.42,
            (15, 23, 42),
            1,
            cv2.LINE_AA,
        )

    pil_img = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    return pil_to_png_data_url(pil_img, max_dim=max_dim)


def normalize_coord(val: float, min_v: float, span: float, pad: float = 0.04, flip: bool = False) -> float:
    eff = max(1e-6, span * (1 + 2 * pad))
    n = (val - min_v + span * pad) / eff
    return clamp01(1.0 - n if flip else n)


# =============================================================================
# SHARED GEOMETRY RECONSTRUCTION HELPERS (Shapely-based)
# =============================================================================


def build_rooms_from_walls_shapely(
    walls: List[Dict[str, Any]],
    text_labels: List[Dict[str, Any]],
    dimensions: List[Dict[str, Any]],
    origin: str,
) -> List[Dict[str, Any]]:
    """
    Uses Shapely polygonize() on snapped wall centerlines to reconstruct enclosed rooms,
    and attaches detected room names and dimensions spatially.
    """
    if not HAS_SHAPELY or len(walls) < 4:
        return []

    # Snap wall endpoints within tolerance (0.018 normalized) so door gaps and near-misses close cleanly
    pts: List[Tuple[float, float]] = []
    for w in walls:
        pts.append((w["x1"], w["y1"]))
        pts.append((w["x2"], w["y2"]))

    snap_tol = 0.018
    clusters: List[List[Tuple[float, float]]] = []
    for p in pts:
        placed = False
        for c in clusters:
            cx = sum(q[0] for q in c) / len(c)
            cy = sum(q[1] for q in c) / len(c)
            if math.hypot(p[0] - cx, p[1] - cy) <= snap_tol:
                c.append(p)
                placed = True
                break
        if not placed:
            clusters.append([p])

    centroids = [(sum(q[0] for q in c) / len(c), sum(q[1] for q in c) / len(c)) for c in clusters]

    def snap_pt(px: float, py: float) -> Tuple[float, float]:
        best = (px, py)
        best_d = snap_tol
        for cx, cy in centroids:
            d = math.hypot(px - cx, py - cy)
            if d < best_d:
                best_d = d
                best = (cx, cy)
        return best

    lines: List[LineString] = []
    for w in walls:
        p1 = snap_pt(w["x1"], w["y1"])
        p2 = snap_pt(w["x2"], w["y2"])
        if math.hypot(p2[0] - p1[0], p2[1] - p1[1]) >= 0.01:
            # Extend slightly (0.008) along axis to bridge small corner/door gaps for room polygonization
            dx, dy = p2[0] - p1[0], p2[1] - p1[1]
            L = math.hypot(dx, dy)
            ext = min(0.014, L * 0.15)
            ux, uy = dx / L, dy / L
            lines.append(
                LineString(
                    [
                        (clamp01(p1[0] - ux * ext), clamp01(p1[1] - uy * ext)),
                        (clamp01(p2[0] + ux * ext), clamp01(p2[1] + uy * ext)),
                    ]
                )
            )

    if len(lines) < 4:
        return []

    noded = unary_union(lines)
    polys = list(polygonize(noded))
    if not polys:
        return []

    # Compute building bounding box area to filter out outer shell or micro-slivers
    all_x = [w["x1"] for w in walls] + [w["x2"] for w in walls]
    all_y = [w["y1"] for w in walls] + [w["y2"] for w in walls]
    env_w = max(0.05, max(all_x) - min(all_x))
    env_h = max(0.05, max(all_y) - min(all_y))
    env_area = env_w * env_h

    rooms: List[Dict[str, Any]] = []
    used_labels = set()

    # Sort polygons largest-first so nested room matching is deterministic
    polys.sort(key=lambda p: p.area, reverse=True)

    for poly in polys:
        area = poly.area
        if area < env_area * 0.012 or area > env_area * 0.92:
            continue
        minx, miny, maxx, maxy = poly.bounds
        rw = maxx - minx
        rh = maxy - miny
        if rw < 0.035 or rh < 0.035:
            continue

        simp = poly.simplify(0.004, preserve_topology=True)
        coords = list(simp.exterior.coords)[:-1]
        if len(coords) < 3:
            continue

        # Find best room text label inside or very close to polygon
        matched_label = None
        for idx_l, lbl in enumerate(text_labels):
            if idx_l in used_labels:
                continue
            pt = Point(lbl["x"], lbl["y"])
            if poly.contains(pt) or poly.distance(pt) < 0.012:
                if lbl.get("kind") == "room-label" or is_room_name_text(lbl.get("text", "")):
                    matched_label = (idx_l, lbl)
                    break

        if matched_label:
            used_labels.add(matched_label[0])
            r_name = matched_label[1]["text"].strip()
            r_type = classify_room_type(r_name)
            conf = 0.90 if origin != "raster-cv" else 0.84
        else:
            # Check any non-dimension label inside polygon
            fallback_lbl = None
            for idx_l, lbl in enumerate(text_labels):
                if idx_l in used_labels:
                    continue
                if lbl.get("kind") in ("title-block", "legend-text"):
                    continue
                pt = Point(lbl["x"], lbl["y"])
                if poly.contains(pt) and len(lbl.get("text", "").strip()) >= 3:
                    if not parse_dimension_to_meters(lbl["text"]):
                        fallback_lbl = (idx_l, lbl)
                        break
            if fallback_lbl:
                used_labels.add(fallback_lbl[0])
                r_name = fallback_lbl[1]["text"].strip()
                r_type = classify_room_type(r_name)
                conf = 0.78
            else:
                r_name = f"Room {len(rooms) + 1}"
                r_type = "custom"
                conf = 0.68

        # Look for room dimension text inside the room or directly beneath the room label
        dim_note = None
        labelled_w_m = None
        labelled_h_m = None
        labelled_dim_txt = None
        # First check if the room label itself embeds the dimension pair
        pair_self = parse_room_size_pair(r_name)
        if pair_self:
            labelled_w_m, labelled_h_m, _ = pair_self
            labelled_dim_txt = r_name
            dim_note = f"Labelled size constraint: {r_name}"
        else:
            for lbl in text_labels:
                pt = Point(lbl["x"], lbl["y"])
                if poly.contains(pt) or poly.distance(pt) < 0.014:
                    pair = parse_room_size_pair(lbl.get("text", ""))
                    if pair:
                        labelled_w_m, labelled_h_m, _ = pair
                        labelled_dim_txt = lbl["text"].strip()
                        dim_note = f"Labelled size constraint: {labelled_dim_txt}"
                        break

        room_entry: Dict[str, Any] = {
            "id": f"loc-room-{len(rooms) + 1}",
            "name": r_name[:56],
            "roomType": r_type,
            "x": round4(minx),
            "y": round4(miny),
            "width": round4(rw),
            "height": round4(rh),
            "polygon": [{"x": round4(c[0]), "y": round4(c[1])} for c in coords[:24]],
            "confidence": conf,
            "status": "approved" if conf >= 0.72 else "uncertain",
            "source": "ai",
            "origin": origin,
            "note": dim_note or f"Shapely reconstructed enclosed space ({len(coords)} vertices)",
        }
        if labelled_w_m is not None and labelled_h_m is not None:
            room_entry["labelledWidthMeters"] = round2(labelled_w_m)
            room_entry["labelledHeightMeters"] = round2(labelled_h_m)
            room_entry["labelledDimensionText"] = labelled_dim_txt
        rooms.append(room_entry)

    # If Shapely polygonize produced no rooms (e.g. open-plan with wide openings) but room labels exist,
    # synthesize uncertain room regions around detected room labels so user can inspect/confirm
    if not rooms:
        for lbl in text_labels:
            if lbl.get("kind") == "room-label" or is_room_name_text(lbl.get("text", "")):
                cx, cy = lbl["x"], lbl["y"]
                rw, rh = 0.16, 0.14
                rx, ry = clamp01(cx - rw / 2), clamp01(cy - rh / 2)
                rooms.append(
                    {
                        "id": f"loc-room-{len(rooms) + 1}",
                        "name": lbl["text"].strip()[:56],
                        "roomType": classify_room_type(lbl["text"]),
                        "x": round4(rx),
                        "y": round4(ry),
                        "width": round4(min(1.0 - rx, rw)),
                        "height": round4(min(1.0 - ry, rh)),
                        "confidence": 0.62,
                        "status": "uncertain",
                        "source": "ai",
                        "origin": origin,
                        "note": "Room label detected via OCR/text; verify or adjust enclosing walls",
                    }
                )

    return rooms


def pair_parallel_wall_lines(
    raw_lines: List[Dict[str, Any]],
    min_len_norm: float = 0.025,
    max_gap_norm: float = 0.032,
    min_gap_norm: float = 0.0025,
    drawing_span_m: Optional[float] = None,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Pairs parallel double-line architectural wall outlines into single wall centerlines
    with measured wall thickness, keeping unpaired long structural lines as single-line walls.
    Returns (walls, window_candidates).
    """
    valid = []
    for seg in raw_lines:
        L = math.hypot(seg["x2"] - seg["x1"], seg["y2"] - seg["y1"])
        if L >= min_len_norm:
            ang = math.atan2(seg["y2"] - seg["y1"], seg["x2"] - seg["x1"]) % math.pi
            valid.append({**seg, "_len": L, "_ang": ang})

    valid.sort(key=lambda s: s["_len"], reverse=True)
    used = set()
    walls: List[Dict[str, Any]] = []
    windows: List[Dict[str, Any]] = []

    for i, a in enumerate(valid):
        if i in used:
            continue
        ux = (a["x2"] - a["x1"]) / a["_len"]
        uy = (a["y2"] - a["y1"]) / a["_len"]
        nx, ny = -uy, ux

        best_j = None
        best_gap = max_gap_norm
        best_overlap = None

        for j in range(i + 1, len(valid)):
            if j in used:
                continue
            b = valid[j]
            da = min(abs(a["_ang"] - b["_ang"]), math.pi - abs(a["_ang"] - b["_ang"]))
            if da > 0.08:  # ~4.5 degrees
                continue
            # Perpendicular distance from b midpoint to line a
            bmx = (b["x1"] + b["x2"]) * 0.5
            bmy = (b["y1"] + b["y2"]) * 0.5
            perp = abs((bmx - a["x1"]) * nx + (bmy - a["y1"]) * ny)
            if not (min_gap_norm <= perp <= best_gap):
                continue

            # Projection overlap along line a
            t1 = (b["x1"] - a["x1"]) * ux + (b["y1"] - a["y1"]) * uy
            t2 = (b["x2"] - a["x1"]) * ux + (b["y2"] - a["y1"]) * uy
            tmin, tmax = min(t1, t2), max(t1, t2)
            ov_start = max(0.0, tmin)
            ov_end = min(a["_len"], tmax)
            ov = ov_end - ov_start
            if ov >= min(a["_len"], b["_len"]) * 0.55 and ov >= min_len_norm:
                best_gap = perp
                best_j = j
                best_overlap = (ov_start, ov_end, perp, (bmx - a["x1"]) * nx + (bmy - a["y1"]) * ny)

        if best_j is not None and best_overlap is not None:
            used.add(i)
            used.add(best_j)
            ov_start, ov_end, gap_norm, signed_perp = best_overlap
            # Check if there is a 3rd thin parallel line right in between -> window glazing indicator!
            has_middle_mullion = False
            for k, c in enumerate(valid):
                if k in used:
                    continue
                da = min(abs(a["_ang"] - c["_ang"]), math.pi - abs(a["_ang"] - c["_ang"]))
                if da > 0.08:
                    continue
                cmx = (c["x1"] + c["x2"]) * 0.5
                cmy = (c["y1"] + c["y2"]) * 0.5
                cperp = (cmx - a["x1"]) * nx + (cmy - a["y1"]) * ny
                if signed_perp * cperp > 0 and 0.2 * gap_norm <= abs(cperp) <= 0.8 * gap_norm:
                    ct = (cmx - a["x1"]) * ux + (cmy - a["y1"]) * uy
                    if ov_start <= ct <= ov_end and c["_len"] <= (ov_end - ov_start) * 1.15:
                        has_middle_mullion = True
                        used.add(k)
                        break

            # Centerline endpoints
            s_min = min(0.0, ov_start)
            s_max = max(a["_len"], ov_end)
            shift = signed_perp * 0.5
            cx1 = clamp01(a["x1"] + ux * s_min + nx * shift)
            cy1 = clamp01(a["y1"] + uy * s_min + ny * shift)
            cx2 = clamp01(a["x1"] + ux * s_max + nx * shift)
            cy2 = clamp01(a["y1"] + uy * s_max + ny * shift)
            thick_m = round2(gap_norm * drawing_span_m) if drawing_span_m else None
            if thick_m is not None:
                thick_m = max(0.08, min(0.60, thick_m))

            walls.append(
                {
                    "x1": round4(cx1),
                    "y1": round4(cy1),
                    "x2": round4(cx2),
                    "y2": round4(cy2),
                    "gapNorm": round4(gap_norm),
                    "thicknessMeters": thick_m,
                    "paired": True,
                    "layer": a.get("layer", ""),
                    "confidence": 0.92,
                }
            )
            if has_middle_mullion:
                windows.append(
                    {
                        "x": round4((cx1 + cx2) * 0.5),
                        "y": round4((cy1 + cy2) * 0.5),
                        "widthNorm": round4(min(0.25, max(0.025, ov_end - ov_start))),
                        "rotationDeg": int(round(math.degrees(math.atan2(cy2 - cy1, cx2 - cx1)))) % 180,
                        "confidence": 0.80,
                        "note": "Detected triple-line glazing profile",
                    }
                )
        else:
            used.add(i)
            walls.append(
                {
                    "x1": round4(a["x1"]),
                    "y1": round4(a["y1"]),
                    "x2": round4(a["x2"]),
                    "y2": round4(a["y2"]),
                    "gapNorm": 0.0,
                    "thicknessMeters": None,
                    "paired": False,
                    "layer": a.get("layer", ""),
                    "confidence": 0.78 if a["_len"] >= 0.06 else 0.65,
                }
            )

    # Classify external vs internal walls based on envelope proximity & thickness
    if walls:
        xs = [w["x1"] for w in walls] + [w["x2"] for w in walls]
        ys = [w["y1"] for w in walls] + [w["y2"] for w in walls]
        min_x, max_x = min(xs), max(xs)
        min_y, max_y = min(ys), max(ys)
        paired_gaps = [w["gapNorm"] for w in walls if w["gapNorm"] > 0]
        median_gap = float(np.median(paired_gaps)) if paired_gaps else 0.0

        for idx, w in enumerate(walls):
            mx, my = (w["x1"] + w["x2"]) * 0.5, (w["y1"] + w["y2"]) * 0.5
            near_border = (
                abs(mx - min_x) < 0.035
                or abs(mx - max_x) < 0.035
                or abs(my - min_y) < 0.035
                or abs(my - max_y) < 0.035
            )
            layer_u = str(w.get("layer", "")).upper()
            is_ext = (
                "EXT" in layer_u
                or near_border
                or (median_gap > 0 and w["gapNorm"] >= median_gap * 1.18)
            )
            w["id"] = f"vec-wall-{idx + 1}"
            w["wallKind"] = "external" if is_ext else "internal"
            if w["thicknessMeters"] is None:
                w["thicknessMeters"] = 0.23 if is_ext else 0.15
            w["status"] = "approved" if w["confidence"] >= 0.72 else "uncertain"
            w["source"] = "ai"

    walls = regularize_wall_network(walls)
    return walls, windows


def regularize_wall_network(
    walls: List[Dict[str, Any]],
    ortho_angle_deg: float = 3.5,
    snap_tol: float = 0.016,
    merge_dist_tol: float = 0.008,
    merge_gap_tol: float = 0.015,
    min_floating_len: float = 0.03,
) -> List[Dict[str, Any]]:
    """
    Reconstructs clean, continuous architectural wall geometry:
    1. Snaps near-horizontal/near-vertical walls to exact orthogonal axes.
    2. Merges collinear overlapping or nearly touching wall segments.
    3. Snaps endpoints to corners and T-junctions within snap_tol so corners close cleanly.
    4. Removes duplicate parallel overlays and tiny disconnected micro-fragments.
    5. Marks remaining disconnected/floating segments as 'uncertain' instead of 'approved'.
    """
    if not walls:
        return []

    ortho_tan = math.tan(math.radians(ortho_angle_deg))
    cleaned: List[Dict[str, Any]] = []

    # Step 1: Straighten near-orthogonal segments
    for w in walls:
        x1, y1, x2, y2 = float(w["x1"]), float(w["y1"]), float(w["x2"]), float(w["y2"])
        dx, dy = x2 - x1, y2 - y1
        L = math.hypot(dx, dy)
        if L < 0.012:
            continue
        if abs(dy) <= abs(dx) * ortho_tan:
            ym = (y1 + y2) * 0.5
            y1 = y2 = ym
        elif abs(dx) <= abs(dy) * ortho_tan:
            xm = (x1 + x2) * 0.5
            x1 = x2 = xm
        item = dict(w)
        item["x1"], item["y1"], item["x2"], item["y2"] = clamp01(x1), clamp01(y1), clamp01(x2), clamp01(y2)
        cleaned.append(item)

    # Step 2: Merge collinear overlapping/near-touching wall segments (preserving external kind & thickest width)
    cleaned.sort(key=lambda s: math.hypot(s["x2"] - s["x1"], s["y2"] - s["y1"]), reverse=True)
    used = [False] * len(cleaned)
    merged: List[Dict[str, Any]] = []
    for i in range(len(cleaned)):
        if used[i]:
            continue
        used[i] = True
        base = dict(cleaned[i])
        L = math.hypot(base["x2"] - base["x1"], base["y2"] - base["y1"])
        if L < 1e-6:
            continue
        ux, uy = (base["x2"] - base["x1"]) / L, (base["y2"] - base["y1"]) / L
        nx, ny = -uy, ux
        ang = math.atan2(uy, ux) % math.pi
        ox, oy = base["x1"], base["y1"]
        min_t, max_t = 0.0, L

        changed = True
        while changed:
            changed = False
            for j in range(len(cleaned)):
                if used[j]:
                    continue
                cand = cleaned[j]
                cL = math.hypot(cand["x2"] - cand["x1"], cand["y2"] - cand["y1"])
                if cL < 1e-6:
                    used[j] = True
                    continue
                cang = math.atan2(cand["y2"] - cand["y1"], cand["x2"] - cand["x1"]) % math.pi
                if min(abs(ang - cang), math.pi - abs(ang - cang)) > 0.065:
                    continue
                d1 = abs((cand["x1"] - ox) * nx + (cand["y1"] - oy) * ny)
                d2 = abs((cand["x2"] - ox) * nx + (cand["y2"] - oy) * ny)
                if max(d1, d2) > merge_dist_tol:
                    continue
                t1 = (cand["x1"] - ox) * ux + (cand["y1"] - oy) * uy
                t2 = (cand["x2"] - ox) * ux + (cand["y2"] - oy) * uy
                cmin, cmax = min(t1, t2), max(t1, t2)
                if cmin <= max_t + merge_gap_tol and cmax >= min_t - merge_gap_tol:
                    min_t = min(min_t, cmin)
                    max_t = max(max_t, cmax)
                    if cand.get("wallKind") == "external":
                        base["wallKind"] = "external"
                    base["thicknessMeters"] = max(
                        float(base.get("thicknessMeters") or 0.15),
                        float(cand.get("thicknessMeters") or 0.15),
                    )
                    base["confidence"] = max(float(base.get("confidence", 0.75)), float(cand.get("confidence", 0.75)))
                    used[j] = True
                    changed = True

        base["x1"] = round4(clamp01(ox + ux * min_t))
        base["y1"] = round4(clamp01(oy + uy * min_t))
        base["x2"] = round4(clamp01(ox + ux * max_t))
        base["y2"] = round4(clamp01(oy + uy * max_t))
        merged.append(base)

    # Step 3: Endpoint-to-endpoint corner clustering & endpoint-to-segment T-junction snapping
    pts: List[Tuple[float, float]] = []
    for w in merged:
        pts.append((w["x1"], w["y1"]))
        pts.append((w["x2"], w["y2"]))

    clusters: List[List[Tuple[float, float]]] = []
    for p in pts:
        placed = False
        for c in clusters:
            cx = sum(q[0] for q in c) / len(c)
            cy = sum(q[1] for q in c) / len(c)
            if math.hypot(p[0] - cx, p[1] - cy) <= snap_tol:
                c.append(p)
                placed = True
                break
        if not placed:
            clusters.append([p])

    centroids = [(sum(q[0] for q in c) / len(c), sum(q[1] for q in c) / len(c)) for c in clusters]

    def snap_corner(px: float, py: float) -> Tuple[float, float]:
        best = (px, py)
        best_d = snap_tol
        for cx, cy in centroids:
            d = math.hypot(px - cx, py - cy)
            if d < best_d:
                best_d = d
                best = (cx, cy)
        return best

    for w in merged:
        w["x1"], w["y1"] = [round4(v) for v in snap_corner(w["x1"], w["y1"])]
        w["x2"], w["y2"] = [round4(v) for v in snap_corner(w["x2"], w["y2"])]

    # Snap dangling endpoints onto perpendicular T-junction walls within snap_tol
    for i, w in enumerate(merged):
        for end_idx in (1, 2):
            px, py = (w["x1"], w["y1"]) if end_idx == 1 else (w["x2"], w["y2"])
            best_proj = None
            best_d = snap_tol
            for j, other in enumerate(merged):
                if i == j:
                    continue
                vx, vy = other["x2"] - other["x1"], other["y2"] - other["y1"]
                l2 = vx * vx + vy * vy
                if l2 < 1e-8:
                    continue
                t = max(0.0, min(1.0, ((px - other["x1"]) * vx + (py - other["y1"]) * vy) / l2))
                qx, qy = other["x1"] + t * vx, other["y1"] + t * vy
                d = math.hypot(px - qx, py - qy)
                if 1e-5 < d < best_d:
                    best_d = d
                    best_proj = (qx, qy)
            if best_proj is not None:
                if end_idx == 1:
                    w["x1"], w["y1"] = round4(best_proj[0]), round4(best_proj[1])
                else:
                    w["x2"], w["y2"] = round4(best_proj[0]), round4(best_proj[1])

    # Re-enforce exact H/V if snapped slightly off-axis
    deduped: List[Dict[str, Any]] = []
    for w in merged:
        dx, dy = w["x2"] - w["x1"], w["y2"] - w["y1"]
        L = math.hypot(dx, dy)
        if L < 0.014:
            continue
        if abs(dy) <= abs(dx) * ortho_tan:
            ym = round4((w["y1"] + w["y2"]) * 0.5)
            w["y1"] = w["y2"] = ym
        elif abs(dx) <= abs(dy) * ortho_tan:
            xm = round4((w["x1"] + w["x2"]) * 0.5)
            w["x1"] = w["x2"] = xm
        # Eliminate exact/near-exact duplicate segments
        is_dup = False
        for ex in deduped:
            same = math.hypot(w["x1"] - ex["x1"], w["y1"] - ex["y1"]) < 0.01 and math.hypot(w["x2"] - ex["x2"], w["y2"] - ex["y2"]) < 0.01
            rev = math.hypot(w["x1"] - ex["x2"], w["y1"] - ex["y2"]) < 0.01 and math.hypot(w["x2"] - ex["x1"], w["y2"] - ex["y1"]) < 0.01
            if same or rev:
                is_dup = True
                break
        if not is_dup:
            deduped.append(w)

    # Step 4: Evaluate endpoint connectivity so floating fragments are pruned or flagged uncertain
    def endpoint_connected(idx_self: int, px: float, py: float, tol: float = 0.018) -> bool:
        for k, other in enumerate(deduped):
            if k == idx_self:
                continue
            vx, vy = other["x2"] - other["x1"], other["y2"] - other["y1"]
            l2 = vx * vx + vy * vy
            if l2 < 1e-8:
                continue
            t = max(0.0, min(1.0, ((px - other["x1"]) * vx + (py - other["y1"]) * vy) / l2))
            if math.hypot(px - (other["x1"] + t * vx), py - (other["y1"] + t * vy)) <= tol:
                return True
        return False

    final_walls: List[Dict[str, Any]] = []
    for idx, w in enumerate(deduped):
        L = math.hypot(w["x2"] - w["x1"], w["y2"] - w["y1"])
        c1 = endpoint_connected(idx, w["x1"], w["y1"])
        c2 = endpoint_connected(idx, w["x2"], w["y2"])
        if not c1 and not c2:
            if L < min_floating_len:
                # Prune tiny isolated floating noise micro-segment
                continue
            w["status"] = "uncertain"
            w["confidence"] = min(float(w.get("confidence", 0.65)), 0.62)
            w["note"] = "Disconnected floating wall segment — verify against source drawing"
        elif (not c1 or not c2) and L < 0.035 and not w.get("paired"):
            w["status"] = "uncertain"
            w["confidence"] = min(float(w.get("confidence", 0.68)), 0.66)
        w["id"] = f"vec-wall-{len(final_walls) + 1}"
        final_walls.append(w)

    return final_walls


def compute_overall_building_dimensions(
    walls: List[Dict[str, Any]],
    drawing_width_m: Optional[float],
    drawing_height_m: Optional[float],
    unit: str,
) -> Optional[Dict[str, Any]]:
    if not walls:
        return None
    # Prefer approved structural walls so floating title-block/sheet-border lines don't inflate building bounds
    approved = [w for w in walls if w.get("status") == "approved"]
    source_walls = approved if len(approved) >= 4 else walls
    xs = [w["x1"] for w in source_walls] + [w["x2"] for w in source_walls]
    ys = [w["y1"] for w in source_walls] + [w["y2"] for w in source_walls]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    w_norm = max(0.0, max_x - min_x)
    h_norm = max(0.0, max_y - min_y)
    if w_norm < 0.05 or h_norm < 0.05:
        return None
    out: Dict[str, Any] = {
        "minX": round4(min_x),
        "minY": round4(min_y),
        "maxX": round4(max_x),
        "maxY": round4(max_y),
        "widthNorm": round4(w_norm),
        "heightNorm": round4(h_norm),
        "unit": unit,
    }
    if drawing_width_m and drawing_height_m:
        wm = round2(w_norm * drawing_width_m)
        hm = round2(h_norm * drawing_height_m)
        out["widthMeters"] = wm
        out["heightMeters"] = hm
        if unit == "ft":
            out["labelText"] = f"{round2(wm / FT_TO_M)}' × {round2(hm / FT_TO_M)}'"
        elif unit == "mm":
            out["labelText"] = f"{int(round(wm * 1000))} mm × {int(round(hm * 1000))} mm"
        elif unit == "in":
            out["labelText"] = f"{round2(wm / IN_TO_M)}\" × {round2(hm / IN_TO_M)}\""
        else:
            out["labelText"] = f"{wm} m × {hm} m"
    return out


# =============================================================================
# 1. RASTER ARCHITECTURAL RECOGNITION ENGINE (OpenCV + Tesseract OCR + Shapely)
# =============================================================================


def run_opencv_tesseract_recognition(
    bgr: np.ndarray,
    default_unit: str = "m",
    page_number: int = 1,
    source_kind: str = "raster-image",
) -> Dict[str, Any]:
    """
    Full local raster floor-plan architectural recognition using OpenCV, Tesseract OCR, and Shapely:
    - Wall & wall-thickness extraction (external vs internal)
    - Door & door-swing arc recognition
    - Window opening recognition
    - Staircase parallel tread recognition
    - Tesseract OCR room names & architectural dimension extraction
    - Shapely enclosed room polygon reconstruction
    """
    h, w = bgr.shape[:2]
    max_proc = 1800
    scale = min(1.0, max_proc / float(max(w, h, 1)))
    if scale < 1.0:
        proc = cv2.resize(bgr, (int(round(w * scale)), int(round(h * scale))), interpolation=cv2.INTER_AREA)
    else:
        proc = bgr.copy()
    ph, pw = proc.shape[:2]

    gray = cv2.cvtColor(proc, cv2.COLOR_BGR2GRAY)
    # Normalize contrast for faint scans
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    norm_gray = clahe.apply(gray)

    # Dark ink mask (handles light background drawings & inverted dark blueprints)
    mean_lum = float(np.mean(gray))
    if mean_lum < 100:
        # Dark background blueprint -> invert
        work_gray = 255 - norm_gray
    else:
        work_gray = norm_gray

    # Adaptive binary mask of all dark drawing strokes
    ink = cv2.adaptiveThreshold(
        work_gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 25, 10
    )
    # Clean 1px salt noise
    ink = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))

    # --- STEP A: Tesseract OCR BEFORE masking text ---
    text_labels: List[Dict[str, Any]] = []
    ocr_dimensions: List[Dict[str, Any]] = []
    ocr_text_boxes: List[Tuple[int, int, int, int]] = []
    warnings: List[str] = []

    if HAS_TESSERACT:
        try:
            # Upscale slightly if small image for cleaner OCR
            ocr_scale = 2.0 if max(pw, ph) < 1000 else 1.0
            ocr_img = (
                cv2.resize(work_gray, (int(pw * ocr_scale), int(ph * ocr_scale)), interpolation=cv2.INTER_CUBIC)
                if ocr_scale > 1.0
                else work_gray
            )
            _, ocr_bin = cv2.threshold(ocr_img, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
            data = pytesseract.image_to_data(
                ocr_bin,
                output_type=TessOutput.DICT,
                config="--oem 3 --psm 11",
            )
            # Group words on the same line (block_num, par_num, line_num)
            lines_map: Dict[Tuple[int, int, int], List[Dict[str, Any]]] = defaultdict(list)
            n_boxes = len(data.get("text", []))
            for idx in range(n_boxes):
                txt = (data["text"][idx] or "").strip()
                conf_raw = data["conf"][idx]
                try:
                    conf_val = float(conf_raw)
                except Exception:
                    conf_val = -1.0
                if not txt or conf_val < 30:
                    continue
                bx = int(data["left"][idx] / ocr_scale)
                by = int(data["top"][idx] / ocr_scale)
                bw = int(data["width"][idx] / ocr_scale)
                bh = int(data["height"][idx] / ocr_scale)
                if bw < 4 or bh < 5 or bw > pw * 0.55 or bh > ph * 0.25:
                    continue
                ocr_text_boxes.append((bx, by, bw, bh))
                key = (int(data["block_num"][idx]), int(data["par_num"][idx]), int(data["line_num"][idx]))
                lines_map[key].append(
                    {"text": txt, "x": bx, "y": by, "w": bw, "h": bh, "conf": conf_val / 100.0}
                )

            for _, words in lines_map.items():
                words.sort(key=lambda item: item["x"])
                # Split words on same line if separated horizontally by > 3x average height
                groups: List[List[Dict[str, Any]]] = []
                for wd in words:
                    if not groups:
                        groups.append([wd])
                    else:
                        prev = groups[-1][-1]
                        gap = wd["x"] - (prev["x"] + prev["w"])
                        if gap > max(24, prev["h"] * 2.8):
                            groups.append([wd])
                        else:
                            groups[-1].append(wd)

                for grp in groups:
                    full_txt = " ".join(g["text"] for g in grp).strip()
                    if len(full_txt) < 2:
                        continue
                    gx1 = min(g["x"] for g in grp)
                    gy1 = min(g["y"] for g in grp)
                    gx2 = max(g["x"] + g["w"] for g in grp)
                    gy2 = max(g["y"] + g["h"] for g in grp)
                    cx_n = round4((gx1 + gx2) * 0.5 / pw)
                    cy_n = round4((gy1 + gy2) * 0.5 / ph)
                    avg_conf = round2(min(0.95, sum(g["conf"] for g in grp) / len(grp)))

                    dim_parsed = parse_dimension_to_meters(full_txt, default_unit)
                    size_pair = parse_room_size_pair(full_txt, default_unit)
                    if is_room_name_text(full_txt):
                        kind = "room-label"
                    elif dim_parsed or size_pair:
                        kind = "annotation"
                    else:
                        kind = "annotation"

                    text_labels.append(
                        {
                            "id": f"ocr-txt-{len(text_labels) + 1}",
                            "text": full_txt[:96],
                            "x": cx_n,
                            "y": cy_n,
                            "kind": kind,
                            "confidence": max(0.55, avg_conf),
                            "status": "approved" if avg_conf >= 0.65 else "uncertain",
                            "source": "ai",
                        }
                    )
                    if dim_parsed:
                        meters, u_det, clean_lbl = dim_parsed
                        ocr_dimensions.append(
                            {
                                "id": f"ocr-dim-{len(ocr_dimensions) + 1}",
                                "x1": round4(gx1 / pw),
                                "y1": cy_n,
                                "x2": round4(gx2 / pw),
                                "y2": cy_n,
                                "labelText": clean_lbl,
                                "parsedMeters": meters,
                                "unitDetected": u_det,
                                "measurementKind": "exact",
                                "confidence": max(0.62, avg_conf),
                                "status": "approved" if avg_conf >= 0.72 else "uncertain",
                                "source": "ai",
                                "origin": "raster-cv",
                            }
                        )
        except Exception as exc:
            warnings.append(f"Tesseract OCR warning: {exc}")
    else:
        warnings.append("Tesseract OCR binary not available; text extraction skipped.")

    # --- STEP B: Separate Structural Walls vs Thin Detail (OpenCV Distance Transform & Morphology) ---
    ink_no_text = ink.copy()
    for bx, by, bw, bh in ocr_text_boxes:
        cv2.rectangle(ink_no_text, (max(0, bx - 2), max(0, by - 2)), (min(pw, bx + bw + 2), min(ph, by + bh + 2)), 0, -1)

    # Measure stroke thickness via distance transform
    dist_map = cv2.distanceTransform(ink_no_text, cv2.DIST_L2, 5)
    nonzero_dist = dist_map[dist_map > 0]
    if nonzero_dist.size == 0:
        return {
            "sourceKind": source_kind,
            "pageNumber": page_number,
            "walls": [],
            "rooms": [],
            "openings": [],
            "columns": [],
            "staircases": [],
            "furniture": [],
            "symbols": [],
            "wiringPaths": [],
            "dimensions": ocr_dimensions,
            "textLabels": text_labels,
            "legendEntries": [],
            "titleBlock": {},
            "warnings": warnings + ["No architectural dark strokes detected on this image."],
            "summary": "No wall geometry detected. Adjust contrast/crop or trace walls manually.",
        }

    p75_half_thick = float(np.percentile(nonzero_dist, 75))
    wall_half_thresh = max(1.5, min(8.0, p75_half_thick * 0.85))

    # Thick solid walls (filled black/gray wall poche)
    thick_seed = ((dist_map >= wall_half_thresh).astype(np.uint8)) * 255
    thick_walls_mask = cv2.dilate(thick_seed, np.ones((3, 3), np.uint8), iterations=1)
    thick_walls_mask = cv2.bitwise_and(thick_walls_mask, ink_no_text)

    # Also capture hollow double-line walls via morphological closing along H & V orientations
    min_dim = min(pw, ph)
    k_long = max(15, int(round(min_dim * 0.028)))
    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (k_long, 1))
    v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, k_long))
    h_lines_mask = cv2.morphologyEx(ink_no_text, cv2.MORPH_OPEN, h_kernel)
    v_lines_mask = cv2.morphologyEx(ink_no_text, cv2.MORPH_OPEN, v_kernel)
    struct_mask = cv2.bitwise_or(thick_walls_mask, cv2.bitwise_or(h_lines_mask, v_lines_mask))

    # Extract line segments with Probabilistic Hough Transform
    edges = cv2.Canny(struct_mask, 50, 150, apertureSize=3)
    min_line_px = max(24, int(round(min_dim * 0.032)))
    max_gap_px = max(8, int(round(min_dim * 0.012)))
    hough_lines = cv2.HoughLinesP(
        edges, 1, np.pi / 180.0, threshold=32, minLineLength=min_line_px, maxLineGap=max_gap_px
    )

    raw_wall_segs: List[Dict[str, Any]] = []
    if hough_lines is not None:
        for line in hough_lines[:, 0]:
            x1, y1, x2, y2 = [int(v) for v in line]
            # Snap near-orthogonal lines (within 3.5 degrees) to exact H/V
            dx, dy = x2 - x1, y2 - y1
            if abs(dy) <= abs(dx) * 0.06:
                ym = int(round((y1 + y2) * 0.5))
                y1 = y2 = ym
            elif abs(dx) <= abs(dy) * 0.06:
                xm = int(round((x1 + x2) * 0.5))
                x1 = x2 = xm
            # Sample local stroke thickness from dist_map along segment
            samples = 9
            thick_vals = []
            for s in range(samples):
                t = s / float(samples - 1)
                sx = int(round(x1 + (x2 - x1) * t))
                sy = int(round(y1 + (y2 - y1) * t))
                if 0 <= sx < pw and 0 <= sy < ph:
                    patch = dist_map[max(0, sy - 3) : min(ph, sy + 4), max(0, sx - 3) : min(pw, sx + 4)]
                    if patch.size > 0:
                        thick_vals.append(float(np.max(patch)) * 2.0)
            avg_thick_px = float(np.median(thick_vals)) if thick_vals else 2.0
            raw_wall_segs.append(
                {
                    "x1": clamp01(x1 / float(pw)),
                    "y1": clamp01(y1 / float(ph)),
                    "x2": clamp01(x2 / float(pw)),
                    "y2": clamp01(y2 / float(ph)),
                    "thickPx": avg_thick_px,
                    "layer": "",
                }
            )

    # Merge collinear overlapping segments first, then pair double-line walls
    merged_segs = merge_collinear_segments(raw_wall_segs, angle_tol=0.07, dist_tol=0.009, gap_tol=0.014)
    walls, window_cands = pair_parallel_wall_lines(
        merged_segs, min_len_norm=0.028, max_gap_norm=0.032, min_gap_norm=0.003
    )

    # Refine wall thickness estimate from pixel thickness ratio
    if walls:
        thick_px_list = [s.get("thickPx", 4.0) for s in merged_segs if s.get("thickPx", 0) > 1.0]
        med_px = float(np.median(thick_px_list)) if thick_px_list else 6.0
        for idx, wl in enumerate(walls):
            wl["id"] = f"cv-wall-{idx + 1}"
            wl["origin"] = "raster-cv"
            # Estimate relative wall thickness (external ~0.23m, internal ~0.12-0.15m)
            if wl["wallKind"] == "external":
                wl["thicknessMeters"] = 0.23
            else:
                wl["thicknessMeters"] = 0.15
            wl["note"] = (
                f"OpenCV detected {wl['wallKind']} wall (est. {int(round(wl['thicknessMeters']*1000))}mm; calibrate scale to verify)"
            )

    # --- STEP C: Door Swing Arc & Wall-Gap Opening Detection ---
    openings: List[Dict[str, Any]] = []
    # 1. Detect curved door swing arcs on the thin-detail mask (ink_no_text minus thick_walls_mask)
    thin_mask = cv2.bitwise_and(ink_no_text, cv2.bitwise_not(thick_walls_mask))
    contours, _ = cv2.findContours(thin_mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
    min_door_px = max(14, int(round(min_dim * 0.022)))
    max_door_px = max(48, int(round(min_dim * 0.12)))

    for cnt in contours:
        area = cv2.contourArea(cnt)
        perim = cv2.arcLength(cnt, False)
        if perim < min_door_px * 1.2 or perim > max_door_px * 4.5:
            continue
        bx, by, bw, bh = cv2.boundingRect(cnt)
        if not (min_door_px <= bw <= max_door_px and min_door_px <= bh <= max_door_px):
            continue
        aspect = bw / float(max(1, bh))
        if not (0.65 <= aspect <= 1.55):
            continue
        # Quarter-circle arc has low solidity / area relative to bounding box & curved approxPolyDP
        approx = cv2.approxPolyDP(cnt, 0.04 * perim, False)
        if len(approx) < 4:
            continue
        fill_ratio = area / float(max(1, bw * bh))
        if 0.05 <= fill_ratio <= 0.55:
            cx_n = round4((bx + bw * 0.5) / float(pw))
            cy_n = round4((by + bh * 0.5) / float(ph))
            # Check proximity to a detected wall
            near_wall = find_nearest_wall(cx_n, cy_n, walls, max_dist=0.06)
            if near_wall is None:
                continue
            wall_ang = int(round(math.degrees(math.atan2(near_wall["y2"] - near_wall["y1"], near_wall["x2"] - near_wall["x1"])))) % 180
            # Determine swing quadrant from contour centroid vs bounding box center
            M = cv2.moments(cnt)
            if M["m00"] > 0:
                mcx = M["m10"] / M["m00"]
                mcy = M["m01"] / M["m00"]
                sx = "right" if mcx >= bx + bw * 0.5 else "left"
                sy = "in" if mcy >= by + bh * 0.5 else "out"
                swing_dir = f"{sx}-{sy}"
            else:
                swing_dir = "left-in"
            # Avoid duplicates
            if any(math.hypot(o["x"] - cx_n, o["y"] - cy_n) < 0.04 for o in openings):
                continue
            openings.append(
                {
                    "id": f"cv-door-{len(openings) + 1}",
                    "kind": "door",
                    "x": cx_n,
                    "y": cy_n,
                    "widthNorm": round4(max(bw, bh) / float(pw)),
                    "rotationDeg": wall_ang,
                    "swingDirection": swing_dir,
                    "confidence": 0.74,
                    "status": "approved",
                    "source": "ai",
                    "note": f"OpenCV arc door swing ({swing_dir})",
                }
            )

    # 2. Detect doorway gaps between collinear wall segments (even when no swing arc was drawn)
    for i in range(len(walls)):
        for j in range(i + 1, len(walls)):
            a, b = walls[i], walls[j]
            ang_a = math.atan2(a["y2"] - a["y1"], a["x2"] - a["x1"]) % math.pi
            ang_b = math.atan2(b["y2"] - b["y1"], b["x2"] - b["x1"]) % math.pi
            if min(abs(ang_a - ang_b), math.pi - abs(ang_a - ang_b)) > 0.08:
                continue
            # Check endpoint-to-endpoint gap in doorway range [0.025, 0.095]
            pairs = [
                ((a["x1"], a["y1"]), (b["x1"], b["y1"])),
                ((a["x1"], a["y1"]), (b["x2"], b["y2"])),
                ((a["x2"], a["y2"]), (b["x1"], b["y1"])),
                ((a["x2"], a["y2"]), (b["x2"], b["y2"])),
            ]
            for p1, p2 in pairs:
                d = math.hypot(p2[0] - p1[0], p2[1] - p1[1])
                if 0.025 <= d <= 0.095:
                    # Verify collinearity (gap vector aligns with wall angle)
                    gap_ang = math.atan2(p2[1] - p1[1], p2[0] - p1[0]) % math.pi
                    if min(abs(gap_ang - ang_a), math.pi - abs(gap_ang - ang_a)) > 0.14:
                        continue
                    mx, my = (p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5
                    if any(math.hypot(o["x"] - mx, o["y"] - my) < 0.045 for o in openings):
                        continue
                    is_ext_gap = a["wallKind"] == "external" and b["wallKind"] == "external"
                    kind = "window" if (is_ext_gap and d > 0.055) else "door"
                    openings.append(
                        {
                            "id": f"cv-open-{len(openings) + 1}",
                            "kind": kind,
                            "x": round4(mx),
                            "y": round4(my),
                            "widthNorm": round4(d),
                            "rotationDeg": int(round(math.degrees(ang_a))) % 180,
                            "swingDirection": "left-in" if kind == "door" else None,
                            "confidence": 0.66,
                            "status": "uncertain",
                            "source": "ai",
                            "note": f"Detected wall gap ({kind} candidate — verify type & swing)",
                        }
                    )

    # Append triple-line window candidates
    for wc in window_cands:
        if not any(math.hypot(o["x"] - wc["x"], o["y"] - wc["y"]) < 0.045 for o in openings):
            openings.append(
                {
                    "id": f"cv-win-{len(openings) + 1}",
                    "kind": "window",
                    "x": wc["x"],
                    "y": wc["y"],
                    "widthNorm": wc["widthNorm"],
                    "rotationDeg": wc["rotationDeg"],
                    "confidence": wc["confidence"],
                    "status": "approved",
                    "source": "ai",
                    "note": wc.get("note", "Detected window opening"),
                }
            )

    # --- STEP D: Staircase Detection (parallel equally-spaced treads + OCR keywords) ---
    staircases = detect_staircases_from_lines_and_text(raw_wall_segs, text_labels)

    # --- STEP D2: Structural Column Detection (compact solid squares/rectangles along wall grid) ---
    columns: List[Dict[str, Any]] = []
    col_contours, _ = cv2.findContours(thick_walls_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    min_col_px = max(6, int(round(min_dim * 0.008)))
    max_col_px = max(24, int(round(min_dim * 0.045)))
    for cnt in col_contours:
        bx, by, bw, bh = cv2.boundingRect(cnt)
        if not (min_col_px <= bw <= max_col_px and min_col_px <= bh <= max_col_px):
            continue
        aspect = bw / float(max(1, bh))
        if not (0.55 <= aspect <= 1.8):
            continue
        area = cv2.contourArea(cnt)
        fill = area / float(max(1, bw * bh))
        if fill < 0.72:
            continue
        cx_n = round4((bx + bw * 0.5) / float(pw))
        cy_n = round4((by + bh * 0.5) / float(ph))
        if any(math.hypot(c["x"] - cx_n, c["y"] - cy_n) < 0.025 for c in columns):
            continue
        columns.append(
            {
                "id": f"cv-col-{len(columns) + 1}",
                "label": f"C{len(columns) + 1}",
                "x": cx_n,
                "y": cy_n,
                "widthNorm": round4(bw / float(pw)),
                "heightNorm": round4(bh / float(ph)),
                "confidence": 0.76,
                "status": "uncertain",
                "source": "ai",
            }
        )

    # --- STEP E: Reconstruct Rooms via Shapely Polygonization + OCR Room Labels ---
    rooms = build_rooms_from_walls_shapely(walls, text_labels, ocr_dimensions, origin="raster-cv")

    # Overall building bounding box (norm only — never inventing meters before scale calibration!)
    overall_dims = compute_overall_building_dimensions(walls, None, None, default_unit)

    return {
        "sourceKind": source_kind,
        "pageNumber": page_number,
        "walls": walls,
        "rooms": rooms,
        "openings": openings,
        "columns": columns[:64],
        "staircases": staircases,
        "furniture": [],
        "symbols": [],
        "wiringPaths": [],
        "dimensions": ocr_dimensions,
        "textLabels": text_labels,
        "legendEntries": [],
        "titleBlock": {},
        "overallBuildingDimensions": overall_dims,
        "warnings": warnings,
        "summary": (
            f"Local OpenCV + Tesseract + Shapely conversion detected {len(walls)} wall(s), "
            f"{len(rooms)} room(s), {len(openings)} door/window opening(s), {len(columns[:64])} column(s), "
            f"{len(staircases)} staircase(s), and {len(ocr_dimensions)} dimension label(s). "
            f"Confirm scale calibration before converting to 2D CAD."
        ),
    }


def merge_collinear_segments(
    segs: List[Dict[str, Any]],
    angle_tol: float = 0.06,
    dist_tol: float = 0.008,
    gap_tol: float = 0.015,
) -> List[Dict[str, Any]]:
    if not segs:
        return []
    items = []
    for s in segs:
        L = math.hypot(s["x2"] - s["x1"], s["y2"] - s["y1"])
        if L < 0.005:
            continue
        ang = math.atan2(s["y2"] - s["y1"], s["x2"] - s["x1"]) % math.pi
        items.append({**s, "_ang": ang, "_len": L})

    items.sort(key=lambda s: s["_len"], reverse=True)
    used = [False] * len(items)
    merged: List[Dict[str, Any]] = []

    for i in range(len(items)):
        if used[i]:
            continue
        used[i] = True
        base = dict(items[i])
        ux = (base["x2"] - base["x1"]) / base["_len"]
        uy = (base["y2"] - base["y1"]) / base["_len"]
        nx, ny = -uy, ux
        min_t, max_t = 0.0, base["_len"]
        ox, oy = base["x1"], base["y1"]

        changed = True
        while changed:
            changed = False
            for j in range(len(items)):
                if used[j]:
                    continue
                cand = items[j]
                da = min(abs(base["_ang"] - cand["_ang"]), math.pi - abs(base["_ang"] - cand["_ang"]))
                if da > angle_tol:
                    continue
                d1 = abs((cand["x1"] - ox) * nx + (cand["y1"] - oy) * ny)
                d2 = abs((cand["x2"] - ox) * nx + (cand["y2"] - oy) * ny)
                if max(d1, d2) > dist_tol:
                    continue
                t1 = (cand["x1"] - ox) * ux + (cand["y1"] - oy) * uy
                t2 = (cand["x2"] - ox) * ux + (cand["y2"] - oy) * uy
                cmin, cmax = min(t1, t2), max(t1, t2)
                if cmin <= max_t + gap_tol and cmax >= min_t - gap_tol:
                    min_t = min(min_t, cmin)
                    max_t = max(max_t, cmax)
                    used[j] = True
                    changed = True

        base["x1"] = clamp01(ox + ux * min_t)
        base["y1"] = clamp01(oy + uy * min_t)
        base["x2"] = clamp01(ox + ux * max_t)
        base["y2"] = clamp01(oy + uy * max_t)
        merged.append(base)

    return merged


def find_nearest_wall(px: float, py: float, walls: List[Dict[str, Any]], max_dist: float) -> Optional[Dict[str, Any]]:
    best = None
    best_d = max_dist
    for w in walls:
        vx, vy = w["x2"] - w["x1"], w["y2"] - w["y1"]
        l2 = vx * vx + vy * vy
        if l2 < 1e-8:
            continue
        t = max(0.0, min(1.0, ((px - w["x1"]) * vx + (py - w["y1"]) * vy) / l2))
        d = math.hypot(px - (w["x1"] + t * vx), py - (w["y1"] + t * vy))
        if d < best_d:
            best_d = d
            best = w
    return best


def detect_staircases_from_lines_and_text(
    raw_segs: List[Dict[str, Any]], text_labels: List[Dict[str, Any]]
) -> List[Dict[str, Any]]:
    """Detects staircases via parallel equally-spaced tread arrays or explicit STAIR/UP/DN text."""
    staircases: List[Dict[str, Any]] = []

    # Group short parallel segments of similar length (typical stair treads: 0.03..0.16 norm)
    h_treads = []
    v_treads = []
    for s in raw_segs:
        dx, dy = abs(s["x2"] - s["x1"]), abs(s["y2"] - s["y1"])
        L = math.hypot(dx, dy)
        if not (0.025 <= L <= 0.16):
            continue
        if dy < 0.005:
            h_treads.append((min(s["x1"], s["x2"]), max(s["x1"], s["x2"]), (s["y1"] + s["y2"]) * 0.5, L))
        elif dx < 0.005:
            v_treads.append(((s["x1"] + s["x2"]) * 0.5, min(s["y1"], s["y2"]), max(s["y1"], s["y2"]), L))

    # Cluster horizontal treads stacked along Y
    h_treads.sort(key=lambda t: t[2])
    used_h = set()
    for i, base in enumerate(h_treads):
        if i in used_h:
            continue
        cluster = [base]
        used_h.add(i)
        for j in range(i + 1, len(h_treads)):
            if j in used_h:
                continue
            cand = h_treads[j]
            last = cluster[-1]
            dy = cand[2] - last[2]
            if 0.004 <= dy <= 0.025 and abs(cand[0] - base[0]) < 0.025 and abs(cand[1] - base[1]) < 0.025:
                cluster.append(cand)
                used_h.add(j)
        if len(cluster) >= 5:
            xs1 = min(c[0] for c in cluster)
            xs2 = max(c[1] for c in cluster)
            ys1 = cluster[0][2]
            ys2 = cluster[-1][2]
            staircases.append(
                {
                    "id": f"loc-stair-{len(staircases) + 1}",
                    "label": f"Staircase ({len(cluster)} treads)",
                    "x": round4(xs1),
                    "y": round4(ys1),
                    "widthNorm": round4(max(0.04, xs2 - xs1)),
                    "heightNorm": round4(max(0.05, ys2 - ys1)),
                    "rotationDeg": 0,
                    "steps": len(cluster),
                    "confidence": 0.80,
                    "status": "approved",
                    "source": "ai",
                }
            )

    # Cluster vertical treads stacked along X
    v_treads.sort(key=lambda t: t[0])
    used_v = set()
    for i, base in enumerate(v_treads):
        if i in used_v:
            continue
        cluster = [base]
        used_v.add(i)
        for j in range(i + 1, len(v_treads)):
            if j in used_v:
                continue
            cand = v_treads[j]
            last = cluster[-1]
            dx = cand[0] - last[0]
            if 0.004 <= dx <= 0.025 and abs(cand[1] - base[1]) < 0.025 and abs(cand[2] - base[2]) < 0.025:
                cluster.append(cand)
                used_v.add(j)
        if len(cluster) >= 5:
            xs1 = cluster[0][0]
            xs2 = cluster[-1][0]
            ys1 = min(c[1] for c in cluster)
            ys2 = max(c[2] for c in cluster)
            staircases.append(
                {
                    "id": f"loc-stair-{len(staircases) + 1}",
                    "label": f"Staircase ({len(cluster)} treads)",
                    "x": round4(xs1),
                    "y": round4(ys1),
                    "widthNorm": round4(max(0.05, xs2 - xs1)),
                    "heightNorm": round4(max(0.04, ys2 - ys1)),
                    "rotationDeg": 90,
                    "steps": len(cluster),
                    "confidence": 0.80,
                    "status": "approved",
                    "source": "ai",
                }
            )

    # Keyword-based staircase hints if not already covered by a tread cluster
    for lbl in text_labels:
        if STAIR_KEYWORD_RE.search(lbl.get("text", "")):
            lx, ly = lbl["x"], lbl["y"]
            already = any(
                s["x"] - 0.04 <= lx <= s["x"] + s["widthNorm"] + 0.04
                and s["y"] - 0.04 <= ly <= s["y"] + s["heightNorm"] + 0.04
                for s in staircases
            )
            if not already:
                staircases.append(
                    {
                        "id": f"loc-stair-{len(staircases) + 1}",
                        "label": lbl["text"].strip()[:32] or "Staircase",
                        "x": round4(clamp01(lx - 0.05)),
                        "y": round4(clamp01(ly - 0.06)),
                        "widthNorm": 0.10,
                        "heightNorm": 0.12,
                        "rotationDeg": 0,
                        "steps": 12,
                        "confidence": 0.65,
                        "status": "uncertain",
                        "source": "ai",
                    }
                )

    return staircases


# =============================================================================
# 2. NATIVE VECTOR PARSERS (DXF, PDF via PyMuPDF, SVG, HPGL/PLT, IFC, EPS/PS, DGN, DWF)
# =============================================================================


DXF_INSUNITS_MAP: Dict[int, Tuple[str, float]] = {
    1: ("in", IN_TO_M),
    2: ("ft", FT_TO_M),
    4: ("mm", 0.001),
    5: ("cm", 0.01),
    6: ("m", 1.0),
}


def parse_dxf_file(file_path: str, default_unit: str = "m", convert_full: bool = True) -> Dict[str, Any]:
    if not HAS_EZDXF:
        raise RuntimeError("ezdxf library is not installed on the server.")

    doc = ezdxf.readfile(file_path)
    msp = doc.modelspace()
    insunits = int(doc.header.get("$INSUNITS", 0) or 0)
    native_unit, to_meters = DXF_INSUNITS_MAP.get(insunits, (None, None))

    raw_lines: List[Dict[str, Any]] = []
    raw_arcs: List[Dict[str, Any]] = []
    raw_texts: List[Dict[str, Any]] = []
    raw_dims: List[Dict[str, Any]] = []
    block_openings: List[Dict[str, Any]] = []
    unsupported_counts: Counter = Counter()

    def collect_entity(e, depth: int = 0):
        etype = e.dxftype()
        layer = str(getattr(e.dxf, "layer", "0") or "0")
        layer_u = layer.upper()
        if etype == "LINE":
            p1, p2 = e.dxf.start, e.dxf.end
            raw_lines.append({"x1": float(p1.x), "y1": float(p1.y), "x2": float(p2.x), "y2": float(p2.y), "layer": layer})
        elif etype == "LWPOLYLINE":
            pts = list(e.get_points("xy"))
            if len(pts) >= 2:
                for idx in range(len(pts) - 1):
                    raw_lines.append(
                        {"x1": float(pts[idx][0]), "y1": float(pts[idx][1]), "x2": float(pts[idx + 1][0]), "y2": float(pts[idx + 1][1]), "layer": layer}
                    )
                if e.closed and len(pts) >= 3:
                    raw_lines.append(
                        {"x1": float(pts[-1][0]), "y1": float(pts[-1][1]), "x2": float(pts[0][0]), "y2": float(pts[0][1]), "layer": layer}
                    )
        elif etype == "POLYLINE":
            pts = [(float(v.dxf.location.x), float(v.dxf.location.y)) for v in e.vertices]
            for idx in range(len(pts) - 1):
                raw_lines.append({"x1": pts[idx][0], "y1": pts[idx][1], "x2": pts[idx + 1][0], "y2": pts[idx + 1][1], "layer": layer})
            if e.is_closed and len(pts) >= 3:
                raw_lines.append({"x1": pts[-1][0], "y1": pts[-1][1], "x2": pts[0][0], "y2": pts[0][1], "layer": layer})
        elif etype == "ARC":
            c = e.dxf.center
            raw_arcs.append(
                {
                    "cx": float(c.x),
                    "cy": float(c.y),
                    "r": float(e.dxf.radius),
                    "start_deg": float(e.dxf.start_angle),
                    "end_deg": float(e.dxf.end_angle),
                    "layer": layer,
                }
            )
        elif etype == "CIRCLE":
            c = e.dxf.center
            raw_arcs.append(
                {"cx": float(c.x), "cy": float(c.y), "r": float(e.dxf.radius), "start_deg": 0.0, "end_deg": 360.0, "layer": layer}
            )
        elif etype == "SPLINE":
            try:
                pts = list(e.flattening(0.05))
                for idx in range(len(pts) - 1):
                    raw_lines.append(
                        {"x1": float(pts[idx].x), "y1": float(pts[idx].y), "x2": float(pts[idx + 1].x), "y2": float(pts[idx + 1].y), "layer": layer}
                    )
            except Exception:
                unsupported_counts["SPLINE (unflattenable)"] += 1
        elif etype in ("TEXT", "MTEXT"):
            txt = e.dxf.text if etype == "TEXT" else e.plain_text()
            ins = e.dxf.insert
            clean = re.sub(r"\s+", " ", str(txt or "")).strip()
            if clean:
                raw_texts.append({"text": clean, "x": float(ins.x), "y": float(ins.y), "layer": layer})
        elif etype == "DIMENSION":
            try:
                p1 = e.dxf.defpoint2 if e.dxf.hasattr("defpoint2") else e.dxf.defpoint
                p2 = e.dxf.defpoint3 if e.dxf.hasattr("defpoint3") else e.dxf.defpoint
                val_txt = (e.dxf.text or "").strip()
                if not val_txt or val_txt == "<>":
                    dist_raw = math.hypot(float(p2.x) - float(p1.x), float(p2.y) - float(p1.y))
                    val_txt = f"{round2(dist_raw)} {native_unit or ''}".strip()
                raw_dims.append(
                    {
                        "x1": float(p1.x),
                        "y1": float(p1.y),
                        "x2": float(p2.x),
                        "y2": float(p2.y),
                        "text": val_txt,
                        "layer": layer,
                    }
                )
            except Exception:
                unsupported_counts["DIMENSION (complex)"] += 1
        elif etype == "INSERT" and depth < 3:
            bname = str(getattr(e.dxf, "name", "") or "").upper()
            ins = e.dxf.insert
            rot = float(getattr(e.dxf, "rotation", 0.0) or 0.0)
            if any(k in bname or k in layer_u for k in ("DOOR", "DR-", "DR_")):
                block_openings.append({"kind": "door", "x": float(ins.x), "y": float(ins.y), "rot": rot, "name": bname})
            elif any(k in bname or k in layer_u for k in ("WIN", "WINDOW", "WD-", "GLAZ")):
                block_openings.append({"kind": "window", "x": float(ins.x), "y": float(ins.y), "rot": rot, "name": bname})
            try:
                for ve in e.virtual_entities():
                    collect_entity(ve, depth + 1)
            except Exception:
                unsupported_counts[f"INSERT:{bname or 'BLOCK'}"] += 1
        elif etype in ("HATCH", "SOLID", "POINT", "ATTDEF"):
            pass
        else:
            unsupported_counts[etype] += 1

    for entity in msp:
        collect_entity(entity)

    all_x: List[float] = []
    all_y: List[float] = []
    for s in raw_lines:
        all_x.extend([s["x1"], s["x2"]])
        all_y.extend([s["y1"], s["y2"]])
    for a in raw_arcs:
        all_x.extend([a["cx"] - a["r"], a["cx"] + a["r"]])
        all_y.extend([a["cy"] - a["r"], a["cy"] + a["r"]])
    for t in raw_texts:
        all_x.append(t["x"])
        all_y.append(t["y"])

    if not all_x or not all_y:
        raise ValueError("DXF file contains no readable 2D entities in modelspace.")

    min_x, max_x = min(all_x), max(all_x)
    min_y, max_y = min(all_y), max(all_y)
    span_x = max(1e-6, max_x - min_x)
    span_y = max(1e-6, max_y - min_y)

    # Render crisp vector preview
    preview_segs = []
    for s in raw_lines:
        lu = s["layer"].upper()
        kind = "wall_ext" if "WALL" in lu else "door" if "DOOR" in lu else "window" if "WIN" in lu else "stair" if "STAIR" in lu else "line"
        preview_segs.append({**s, "kind": kind})
    preview_url, img_w, img_h = render_vector_preview_png(
        preview_segs, raw_arcs, raw_texts, (min_x, min_y, max_x, max_y), y_up=True
    )

    unsupported_list = [
        {"entityType": k, "count": int(v), "reason": f"DXF entity {k} is not converted directly to 2D architectural walls/openings"}
        for k, v in unsupported_counts.items()
    ]

    # Calculate true drawing span in meters ONLY if $INSUNITS is explicitly set and valid
    pad = 0.04
    eff_x = span_x * (1 + 2 * pad)
    eff_y = span_y * (1 + 2 * pad)
    native_span_m = None
    if native_unit and to_meters:
        w_m = round2(eff_x * to_meters)
        h_m = round2(eff_y * to_meters)
        if 1.0 <= w_m <= 400.0 and 1.0 <= h_m <= 400.0:
            native_span_m = {"widthMeters": w_m, "heightMeters": h_m, "unit": native_unit}

    if not convert_full:
        return {
            "previewDataUrl": preview_url,
            "widthPx": img_w,
            "heightPx": img_h,
            "pageCount": 1,
            "pageNumber": 1,
            "isVectorNative": True,
            "nativeUnit": native_unit,
            "nativeSpanMeters": native_span_m,
            "entityCounts": {"lines": len(raw_lines), "arcs": len(raw_arcs), "texts": len(raw_texts), "dimensions": len(raw_dims)},
            "unsupportedElements": unsupported_list,
        }

    # Normalize coordinates (flip Y because DXF is Y-up and review canvas is Y-down)
    norm_lines = []
    for s in raw_lines:
        lu = s["layer"].upper()
        if any(skip in lu for skip in ("DIM", "TEXT", "ANNO", "GRID", "HATCH", "DEFPOINT", "TITLE", "BORDER")):
            continue
        norm_lines.append(
            {
                "x1": normalize_coord(s["x1"], min_x, span_x, pad, False),
                "y1": normalize_coord(s["y1"], min_y, span_y, pad, True),
                "x2": normalize_coord(s["x2"], min_x, span_x, pad, False),
                "y2": normalize_coord(s["y2"], min_y, span_y, pad, True),
                "layer": s["layer"],
            }
        )

    drawing_span_m = native_span_m["widthMeters"] if native_span_m else None
    merged_norm = merge_collinear_segments(norm_lines, angle_tol=0.04, dist_tol=0.005, gap_tol=0.008)
    walls, win_cands = pair_parallel_wall_lines(
        merged_norm, min_len_norm=0.02, max_gap_norm=0.035, min_gap_norm=0.002, drawing_span_m=drawing_span_m
    )
    for w in walls:
        w["origin"] = "pdf-vector"  # vector-native origin

    # Detect doors from quarter-circle DXF ARCs (sweep 65°..115°) + door blocks
    openings: List[Dict[str, Any]] = []
    for a in raw_arcs:
        sweep = (a["end_deg"] - a["start_deg"]) % 360.0
        r_norm = a["r"] / eff_x
        if 60.0 <= sweep <= 120.0 and 0.015 <= r_norm <= 0.14:
            cx_n = normalize_coord(a["cx"], min_x, span_x, pad, False)
            cy_n = normalize_coord(a["cy"], min_y, span_y, pad, True)
            mid_ang = math.radians(a["start_deg"] + sweep * 0.5)
            ox_n = clamp01(cx_n + math.cos(mid_ang) * r_norm * 0.5)
            oy_n = clamp01(cy_n - math.sin(mid_ang) * r_norm * 0.5)
            swing = "right-in" if math.sin(mid_ang) >= 0 else "left-out"
            openings.append(
                {
                    "id": f"dxf-door-{len(openings) + 1}",
                    "kind": "door",
                    "x": round4(ox_n),
                    "y": round4(oy_n),
                    "widthNorm": round4(r_norm),
                    "rotationDeg": int(round(a["start_deg"])) % 180,
                    "swingDirection": swing,
                    "confidence": 0.94,
                    "status": "approved",
                    "source": "ai",
                    "note": f"Native DXF door swing arc ({int(round(sweep))}°, {swing})",
                }
            )

    for bo in block_openings:
        ox_n = normalize_coord(bo["x"], min_x, span_x, pad, False)
        oy_n = normalize_coord(bo["y"], min_y, span_y, pad, True)
        if not any(math.hypot(o["x"] - ox_n, o["y"] - oy_n) < 0.035 for o in openings):
            openings.append(
                {
                    "id": f"dxf-blk-{len(openings) + 1}",
                    "kind": bo["kind"],
                    "x": round4(ox_n),
                    "y": round4(oy_n),
                    "widthNorm": 0.055 if bo["kind"] == "door" else 0.075,
                    "rotationDeg": int(round(bo["rot"])) % 180,
                    "swingDirection": "left-in" if bo["kind"] == "door" else None,
                    "confidence": 0.88,
                    "status": "approved",
                    "source": "ai",
                    "note": f"Native DXF block ({bo['name']})",
                }
            )

    for wc in win_cands:
        if not any(math.hypot(o["x"] - wc["x"], o["y"] - wc["y"]) < 0.04 for o in openings):
            openings.append(
                {
                    "id": f"dxf-win-{len(openings) + 1}",
                    "kind": "window",
                    "x": wc["x"],
                    "y": wc["y"],
                    "widthNorm": wc["widthNorm"],
                    "rotationDeg": wc["rotationDeg"],
                    "confidence": 0.88,
                    "status": "approved",
                    "source": "ai",
                    "note": "Native DXF glazing lines",
                }
            )

    text_labels: List[Dict[str, Any]] = []
    dimensions: List[Dict[str, Any]] = []
    for t in raw_texts:
        tx = normalize_coord(t["x"], min_x, span_x, pad, False)
        ty = normalize_coord(t["y"], min_y, span_y, pad, True)
        kind = "room-label" if is_room_name_text(t["text"]) else "annotation"
        text_labels.append(
            {
                "id": f"dxf-txt-{len(text_labels) + 1}",
                "text": t["text"][:96],
                "x": round4(tx),
                "y": round4(ty),
                "kind": kind,
                "confidence": 0.96,
                "status": "approved",
                "source": "ai",
            }
        )

    for d in raw_dims:
        dx1 = normalize_coord(d["x1"], min_x, span_x, pad, False)
        dy1 = normalize_coord(d["y1"], min_y, span_y, pad, True)
        dx2 = normalize_coord(d["x2"], min_x, span_x, pad, False)
        dy2 = normalize_coord(d["y2"], min_y, span_y, pad, True)
        parsed = parse_dimension_to_meters(d["text"], native_unit or default_unit)
        dimensions.append(
            {
                "id": f"dxf-dim-{len(dimensions) + 1}",
                "x1": round4(dx1),
                "y1": round4(dy1),
                "x2": round4(dx2),
                "y2": round4(dy2),
                "labelText": d["text"],
                "parsedMeters": parsed[0] if parsed else None,
                "measurementKind": "exact",
                "confidence": 0.96,
                "status": "approved",
                "source": "ai",
                "origin": "pdf-vector",
            }
        )

    staircases = detect_staircases_from_lines_and_text(norm_lines, text_labels)
    rooms = build_rooms_from_walls_shapely(walls, text_labels, dimensions, origin="pdf-vector")
    overall_dims = compute_overall_building_dimensions(
        walls,
        native_span_m["widthMeters"] if native_span_m else None,
        native_span_m["heightMeters"] if native_span_m else None,
        native_unit or default_unit,
    )

    warnings = []
    if unsupported_list:
        warnings.append(
            f"{sum(u['count'] for u in unsupported_list)} non-2D/auxiliary DXF entities were logged and not silently discarded."
        )
    if not native_span_m:
        warnings.append("DXF $INSUNITS is unset (unitless); confirm a known dimension using Scale Calibration.")

    return {
        "previewDataUrl": preview_url,
        "widthPx": img_w,
        "heightPx": img_h,
        "pageCount": 1,
        "pageNumber": 1,
        "isVectorNative": True,
        "nativeUnit": native_unit,
        "nativeSpanMeters": native_span_m,
        "unsupportedElements": unsupported_list,
        "model": {
            "sourceKind": "vector-pdf",
            "pageNumber": 1,
            "walls": walls,
            "rooms": rooms,
            "openings": openings,
            "columns": [],
            "staircases": staircases,
            "furniture": [],
            "symbols": [],
            "wiringPaths": [],
            "dimensions": dimensions,
            "textLabels": text_labels,
            "legendEntries": [],
            "titleBlock": {"unitText": native_unit or "Unitless"},
            "overallBuildingDimensions": overall_dims,
            "unsupportedElements": unsupported_list,
            "warnings": warnings,
            "summary": (
                f"Native ezdxf vector conversion preserved {len(walls)} wall(s), {len(rooms)} room(s), "
                f"{len(openings)} door/window opening(s), {len(staircases)} staircase(s), and {len(dimensions)} CAD dimension(s)."
            ),
        },
    }


def parse_pdf_pymupdf(file_path: str, page_number: int = 1, default_unit: str = "m", convert_full: bool = True) -> Dict[str, Any]:
    if not HAS_PYMUPDF:
        raise RuntimeError("PyMuPDF (fitz) is not installed on the server.")

    doc = fitz.open(file_path)
    try:
        page_count = len(doc)
        if page_count == 0:
            raise ValueError("PDF document has 0 pages.")
        idx = max(0, min(page_count - 1, page_number - 1))
        page = doc[idx]
        rect = page.rect
        pw_pt, ph_pt = max(1.0, float(rect.width)), max(1.0, float(rect.height))

        # Render high-res preview PNG (200 DPI capped at 2400px)
        zoom = min(2.8, 2200.0 / max(pw_pt, ph_pt))
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
        pil_img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
        preview_url, img_w, img_h = pil_to_png_data_url(pil_img, max_dim=2200)

        drawings = page.get_drawings()
        raw_lines: List[Dict[str, Any]] = []
        raw_curves: List[Dict[str, Any]] = []
        for d in drawings:
            for item in d.get("items", []):
                op = item[0]
                if op == "l":
                    p1, p2 = item[1], item[2]
                    raw_lines.append(
                        {
                            "x1": clamp01(p1.x / pw_pt),
                            "y1": clamp01(p1.y / ph_pt),
                            "x2": clamp01(p2.x / pw_pt),
                            "y2": clamp01(p2.y / ph_pt),
                            "layer": "",
                        }
                    )
                elif op == "re":
                    r = item[1]
                    x1, y1, x2, y2 = r.x0 / pw_pt, r.y0 / ph_pt, r.x1 / pw_pt, r.y1 / ph_pt
                    # Skip full-page white background fill rects
                    if (x2 - x1) > 0.96 and (y2 - y1) > 0.96:
                        continue
                    pts = [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]
                    for k in range(4):
                        a, b = pts[k], pts[(k + 1) % 4]
                        raw_lines.append({"x1": clamp01(a[0]), "y1": clamp01(a[1]), "x2": clamp01(b[0]), "y2": clamp01(b[1]), "layer": ""})
                elif op == "c":
                    # Cubic Bezier (potential door swing arc or curved wall)
                    p0, p1, p2, p3 = item[1], item[2], item[3], item[4]
                    chord = math.hypot((p3.x - p0.x) / pw_pt, (p3.y - p0.y) / ph_pt)
                    if 0.018 <= chord <= 0.14:
                        raw_curves.append(
                            {
                                "x0": p0.x / pw_pt,
                                "y0": p0.y / ph_pt,
                                "x3": p3.x / pw_pt,
                                "y3": p3.y / ph_pt,
                                "chord": chord,
                            }
                        )

        has_large_raster = False
        try:
            for img_info in page.get_images(full=True):
                for im_rect in page.get_image_rects(img_info[0]):
                    if (im_rect.width * im_rect.height) / max(1.0, pw_pt * ph_pt) > 0.45:
                        has_large_raster = True
                        break
                if has_large_raster:
                    break
        except Exception:
            has_large_raster = False

        is_vector = len(raw_lines) >= 16 or (len(raw_lines) >= 6 and not has_large_raster)

        if not convert_full:
            return {
                "previewDataUrl": preview_url,
                "widthPx": img_w,
                "heightPx": img_h,
                "pageCount": page_count,
                "pageNumber": idx + 1,
                "isVectorNative": is_vector,
                "nativeUnit": None,
                "unsupportedElements": [],
            }

        if not is_vector:
            # Scanned PDF -> run full OpenCV + Tesseract OCR + Shapely pipeline!
            bgr = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)
            model = run_opencv_tesseract_recognition(bgr, default_unit=default_unit, page_number=idx + 1, source_kind="scanned-pdf")
            return {
                "previewDataUrl": preview_url,
                "widthPx": img_w,
                "heightPx": img_h,
                "pageCount": page_count,
                "pageNumber": idx + 1,
                "isVectorNative": False,
                "unsupportedElements": [],
                "model": model,
            }

        # Native Vector PDF: preserve vector geometry directly + extract exact PDF text spans!
        text_labels: List[Dict[str, Any]] = []
        dimensions: List[Dict[str, Any]] = []
        tdict = page.get_text("dict")
        for blk in tdict.get("blocks", []):
            if blk.get("type") != 0:
                continue
            for ln in blk.get("lines", []):
                txt = " ".join(sp.get("text", "") for sp in ln.get("spans", [])).strip()
                if not txt or len(txt) < 2:
                    continue
                bx0, by0, bx1, by1 = ln.get("bbox", (0, 0, 0, 0))
                cx_n = round4((bx0 + bx1) * 0.5 / pw_pt)
                cy_n = round4((by0 + by1) * 0.5 / ph_pt)
                kind = "room-label" if is_room_name_text(txt) else "annotation"
                text_labels.append(
                    {
                        "id": f"pdf-txt-{len(text_labels) + 1}",
                        "text": txt[:96],
                        "x": cx_n,
                        "y": cy_n,
                        "kind": kind,
                        "confidence": 0.96,
                        "status": "approved",
                        "source": "ai",
                    }
                )
                dp = parse_dimension_to_meters(txt, default_unit)
                if dp:
                    dimensions.append(
                        {
                            "id": f"pdf-dim-{len(dimensions) + 1}",
                            "x1": round4(bx0 / pw_pt),
                            "y1": cy_n,
                            "x2": round4(bx1 / pw_pt),
                            "y2": cy_n,
                            "labelText": dp[2],
                            "parsedMeters": dp[0],
                            "measurementKind": "exact",
                            "confidence": 0.92,
                            "status": "approved",
                            "source": "ai",
                            "origin": "pdf-vector",
                        }
                    )

        merged = merge_collinear_segments(raw_lines, angle_tol=0.05, dist_tol=0.006, gap_tol=0.01)
        walls, win_cands = pair_parallel_wall_lines(merged, min_len_norm=0.024, max_gap_norm=0.032, min_gap_norm=0.0025)
        for w in walls:
            w["origin"] = "pdf-vector"

        openings: List[Dict[str, Any]] = []
        for cv_arc in raw_curves:
            mx, my = (cv_arc["x0"] + cv_arc["x3"]) * 0.5, (cv_arc["y0"] + cv_arc["y3"]) * 0.5
            near_w = find_nearest_wall(mx, my, walls, 0.055)
            if near_w and not any(math.hypot(o["x"] - mx, o["y"] - my) < 0.04 for o in openings):
                ang = int(round(math.degrees(math.atan2(near_w["y2"] - near_w["y1"], near_w["x2"] - near_w["x1"])))) % 180
                openings.append(
                    {
                        "id": f"pdf-door-{len(openings) + 1}",
                        "kind": "door",
                        "x": round4(mx),
                        "y": round4(my),
                        "widthNorm": round4(cv_arc["chord"] / 1.414),
                        "rotationDeg": ang,
                        "swingDirection": "left-in",
                        "confidence": 0.85,
                        "status": "approved",
                        "source": "ai",
                        "note": "Native PDF Bézier door swing arc",
                    }
                )
        for wc in win_cands:
            openings.append(
                {
                    "id": f"pdf-win-{len(openings) + 1}",
                    "kind": "window",
                    "x": wc["x"],
                    "y": wc["y"],
                    "widthNorm": wc["widthNorm"],
                    "rotationDeg": wc["rotationDeg"],
                    "confidence": 0.84,
                    "status": "approved",
                    "source": "ai",
                    "note": "Native PDF vector glazing lines",
                }
            )

        staircases = detect_staircases_from_lines_and_text(raw_lines, text_labels)
        rooms = build_rooms_from_walls_shapely(walls, text_labels, dimensions, origin="pdf-vector")
        overall_dims = compute_overall_building_dimensions(walls, None, None, default_unit)

        return {
            "previewDataUrl": preview_url,
            "widthPx": img_w,
            "heightPx": img_h,
            "pageCount": page_count,
            "pageNumber": idx + 1,
            "isVectorNative": True,
            "unsupportedElements": [],
            "model": {
                "sourceKind": "vector-pdf",
                "pageNumber": idx + 1,
                "walls": walls,
                "rooms": rooms,
                "openings": openings,
                "columns": [],
                "staircases": staircases,
                "furniture": [],
                "symbols": [],
                "wiringPaths": [],
                "dimensions": dimensions,
                "textLabels": text_labels,
                "legendEntries": [],
                "titleBlock": {},
                "overallBuildingDimensions": overall_dims,
                "warnings": [],
                "summary": (
                    f"PyMuPDF preserved native vector geometry from PDF page {idx + 1}: "
                    f"{len(walls)} wall(s), {len(rooms)} room(s), {len(openings)} opening(s), "
                    f"{len(staircases)} staircase(s), {len(text_labels)} text label(s)."
                ),
            },
        }
    finally:
        doc.close()


def parse_svg_file(file_path: str, default_unit: str = "m", convert_full: bool = True) -> Dict[str, Any]:
    """Safe, native SVG vector parser preserving vector paths, shapes, and text (no script execution)."""
    raw_bytes = Path(file_path).read_bytes()
    # Reject XXE / DOCTYPE ENTITY attacks safely
    if b"<!ENTITY" in raw_bytes.upper():
        raise ValueError("SVG contains disallowed XML ENTITY declarations.")

    root = ET.fromstring(raw_bytes)
    raw_lines: List[Dict[str, Any]] = []
    raw_arcs: List[Dict[str, Any]] = []
    raw_texts: List[Dict[str, Any]] = []
    unsupported_counts: Counter = Counter()

    def parse_transform_offset(attr: Optional[str]) -> Tuple[float, float, float, float]:
        tx, ty, sx, sy = 0.0, 0.0, 1.0, 1.0
        if not attr:
            return tx, ty, sx, sy
        m = re.search(r"translate\(\s*([-\d.]+)(?:[\s,]+([-\d.]+))?\s*\)", attr)
        if m:
            tx = float(m.group(1))
            ty = float(m.group(2) or 0.0)
        ms = re.search(r"scale\(\s*([-\d.]+)(?:[\s,]+([-\d.]+))?\s*\)", attr)
        if ms:
            sx = float(ms.group(1))
            sy = float(ms.group(2) or sx)
        return tx, ty, sx, sy

    def walk(el: ET.Element, tx: float = 0.0, ty: float = 0.0, sx: float = 1.0, sy: float = 1.0):
        tag = el.tag.split("}")[-1].lower()
        dtx, dty, dsx, dsy = parse_transform_offset(el.attrib.get("transform"))
        ntx, nty = tx + dtx * sx, ty + dty * sy
        nsx, nsy = sx * dsx, sy * dsy

        def xf(x: float, y: float) -> Tuple[float, float]:
            return x * nsx + ntx, y * nsy + nty

        if tag == "line":
            x1, y1 = xf(float(el.attrib.get("x1", 0)), float(el.attrib.get("y1", 0)))
            x2, y2 = xf(float(el.attrib.get("x2", 0)), float(el.attrib.get("y2", 0)))
            raw_lines.append({"x1": x1, "y1": y1, "x2": x2, "y2": y2, "layer": el.attrib.get("id", "")})
        elif tag == "rect":
            x, y = float(el.attrib.get("x", 0)), float(el.attrib.get("y", 0))
            rw, rh = float(el.attrib.get("width", 0)), float(el.attrib.get("height", 0))
            if rw > 0 and rh > 0:
                pts = [xf(x, y), xf(x + rw, y), xf(x + rw, y + rh), xf(x, y + rh)]
                for k in range(4):
                    a, b = pts[k], pts[(k + 1) % 4]
                    raw_lines.append({"x1": a[0], "y1": a[1], "x2": b[0], "y2": b[1], "layer": el.attrib.get("id", "")})
        elif tag in ("polyline", "polygon"):
            nums = [float(v) for v in re.findall(r"[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?", el.attrib.get("points", ""))]
            pts = [xf(nums[i], nums[i + 1]) for i in range(0, len(nums) - 1, 2)]
            for k in range(len(pts) - 1):
                raw_lines.append({"x1": pts[k][0], "y1": pts[k][1], "x2": pts[k + 1][0], "y2": pts[k + 1][1], "layer": ""})
            if tag == "polygon" and len(pts) >= 3:
                raw_lines.append({"x1": pts[-1][0], "y1": pts[-1][1], "x2": pts[0][0], "y2": pts[0][1], "layer": ""})
        elif tag == "path" and HAS_SVGPATHTOOLS:
            d_str = el.attrib.get("d", "")
            if d_str.strip():
                try:
                    path = parse_svg_path(d_str)
                    for seg in path:
                        cls = type(seg).__name__
                        if cls == "Line":
                            p1 = xf(seg.start.real, seg.start.imag)
                            p2 = xf(seg.end.real, seg.end.imag)
                            raw_lines.append({"x1": p1[0], "y1": p1[1], "x2": p2[0], "y2": p2[1], "layer": ""})
                        else:
                            # Tessellate curve or record arc
                            steps = 6
                            prev = xf(seg.point(0).real, seg.point(0).imag)
                            for s in range(1, steps + 1):
                                cur_c = seg.point(s / float(steps))
                                cur = xf(cur_c.real, cur_c.imag)
                                raw_lines.append({"x1": prev[0], "y1": prev[1], "x2": cur[0], "y2": cur[1], "layer": "ARC"})
                                prev = cur
                except Exception:
                    unsupported_counts["SVG:path(complex)"] += 1
        elif tag == "text":
            txt = "".join(el.itertext()).strip()
            if txt:
                x, y = xf(float(el.attrib.get("x", 0)), float(el.attrib.get("y", 0)))
                raw_texts.append({"text": re.sub(r"\s+", " ", txt), "x": x, "y": y})
        elif tag in ("image", "filter", "foreignobject", "script"):
            unsupported_counts[f"SVG:<{tag}>"] += 1
        for child in el:
            walk(child, ntx, nty, nsx, nsy)

    walk(root)

    if not raw_lines:
        raise ValueError("SVG file contains no extractable vector line or path geometry.")

    all_x = [s["x1"] for s in raw_lines] + [s["x2"] for s in raw_lines]
    all_y = [s["y1"] for s in raw_lines] + [s["y2"] for s in raw_lines]
    min_x, max_x = min(all_x), max(all_x)
    min_y, max_y = min(all_y), max(all_y)
    span_x = max(1e-6, max_x - min_x)
    span_y = max(1e-6, max_y - min_y)

    preview_url, img_w, img_h = render_vector_preview_png(
        raw_lines, raw_arcs, raw_texts, (min_x, min_y, max_x, max_y), y_up=False
    )
    unsupported_list = [
        {"entityType": k, "count": int(v), "reason": "Non-vector or unsafe SVG element skipped during vector conversion"}
        for k, v in unsupported_counts.items()
    ]

    if not convert_full:
        return {
            "previewDataUrl": preview_url,
            "widthPx": img_w,
            "heightPx": img_h,
            "pageCount": 1,
            "pageNumber": 1,
            "isVectorNative": True,
            "unsupportedElements": unsupported_list,
        }

    pad = 0.04
    norm_lines = [
        {
            "x1": normalize_coord(s["x1"], min_x, span_x, pad, False),
            "y1": normalize_coord(s["y1"], min_y, span_y, pad, False),
            "x2": normalize_coord(s["x2"], min_x, span_x, pad, False),
            "y2": normalize_coord(s["y2"], min_y, span_y, pad, False),
            "layer": s.get("layer", ""),
        }
        for s in raw_lines
    ]
    merged = merge_collinear_segments(norm_lines, angle_tol=0.05, dist_tol=0.006, gap_tol=0.01)
    walls, win_cands = pair_parallel_wall_lines(merged, min_len_norm=0.022, max_gap_norm=0.035, min_gap_norm=0.0025)
    for w in walls:
        w["origin"] = "pdf-vector"

    text_labels = []
    dimensions = []
    for t in raw_texts:
        tx = normalize_coord(t["x"], min_x, span_x, pad, False)
        ty = normalize_coord(t["y"], min_y, span_y, pad, False)
        text_labels.append(
            {
                "id": f"svg-txt-{len(text_labels) + 1}",
                "text": t["text"][:96],
                "x": round4(tx),
                "y": round4(ty),
                "kind": "room-label" if is_room_name_text(t["text"]) else "annotation",
                "confidence": 0.96,
                "status": "approved",
                "source": "ai",
            }
        )
        dp = parse_dimension_to_meters(t["text"], default_unit)
        if dp:
            dimensions.append(
                {
                    "id": f"svg-dim-{len(dimensions) + 1}",
                    "x1": round4(clamp01(tx - 0.03)),
                    "y1": round4(ty),
                    "x2": round4(clamp01(tx + 0.03)),
                    "y2": round4(ty),
                    "labelText": dp[2],
                    "parsedMeters": dp[0],
                    "measurementKind": "exact",
                    "confidence": 0.92,
                    "status": "approved",
                    "source": "ai",
                    "origin": "pdf-vector",
                }
            )

    openings = [
        {
            "id": f"svg-win-{i + 1}",
            "kind": "window",
            "x": wc["x"],
            "y": wc["y"],
            "widthNorm": wc["widthNorm"],
            "rotationDeg": wc["rotationDeg"],
            "confidence": 0.82,
            "status": "approved",
            "source": "ai",
        }
        for i, wc in enumerate(win_cands)
    ]
    staircases = detect_staircases_from_lines_and_text(norm_lines, text_labels)
    rooms = build_rooms_from_walls_shapely(walls, text_labels, dimensions, origin="pdf-vector")
    overall_dims = compute_overall_building_dimensions(walls, None, None, default_unit)

    return {
        "previewDataUrl": preview_url,
        "widthPx": img_w,
        "heightPx": img_h,
        "pageCount": 1,
        "pageNumber": 1,
        "isVectorNative": True,
        "unsupportedElements": unsupported_list,
        "model": {
            "sourceKind": "vector-pdf",
            "pageNumber": 1,
            "walls": walls,
            "rooms": rooms,
            "openings": openings,
            "columns": [],
            "staircases": staircases,
            "furniture": [],
            "symbols": [],
            "wiringPaths": [],
            "dimensions": dimensions,
            "textLabels": text_labels,
            "legendEntries": [],
            "titleBlock": {},
            "overallBuildingDimensions": overall_dims,
            "unsupportedElements": unsupported_list,
            "warnings": [],
            "summary": f"Native SVG vector conversion preserved {len(walls)} wall(s), {len(rooms)} room(s), {len(openings)} opening(s), and {len(text_labels)} label(s).",
        },
    }


def parse_hpgl_file(file_path: str, default_unit: str = "m", convert_full: bool = True) -> Dict[str, Any]:
    """Native HPGL / PLT vector parser supporting PU, PD, PA, PR, LB commands."""
    raw = Path(file_path).read_text(encoding="latin-1", errors="ignore")
    cmds = [c.strip() for c in raw.split(";") if c.strip()]
    pen_down = False
    relative = False
    cx, cy = 0.0, 0.0
    raw_lines: List[Dict[str, Any]] = []
    raw_texts: List[Dict[str, Any]] = []

    for cmd in cmds:
        op = cmd[:2].upper()
        arg = cmd[2:].strip()
        if op == "PA":
            relative = False
            nums = [float(v) for v in re.findall(r"[-+]?\d*\.?\d+", arg)]
            for i in range(0, len(nums) - 1, 2):
                nx, ny = nums[i], nums[i + 1]
                if pen_down:
                    raw_lines.append({"x1": cx, "y1": cy, "x2": nx, "y2": ny, "layer": "HPGL"})
                cx, cy = nx, ny
        elif op == "PR":
            relative = True
            nums = [float(v) for v in re.findall(r"[-+]?\d*\.?\d+", arg)]
            for i in range(0, len(nums) - 1, 2):
                nx, ny = cx + nums[i], cy + nums[i + 1]
                if pen_down:
                    raw_lines.append({"x1": cx, "y1": cy, "x2": nx, "y2": ny, "layer": "HPGL"})
                cx, cy = nx, ny
        elif op == "PU":
            pen_down = False
            nums = [float(v) for v in re.findall(r"[-+]?\d*\.?\d+", arg)]
            for i in range(0, len(nums) - 1, 2):
                cx = cx + nums[i] if relative else nums[i]
                cy = cy + nums[i + 1] if relative else nums[i + 1]
        elif op == "PD":
            pen_down = True
            nums = [float(v) for v in re.findall(r"[-+]?\d*\.?\d+", arg)]
            for i in range(0, len(nums) - 1, 2):
                nx = cx + nums[i] if relative else nums[i]
                ny = cy + nums[i + 1] if relative else nums[i + 1]
                raw_lines.append({"x1": cx, "y1": cy, "x2": nx, "y2": ny, "layer": "HPGL"})
                cx, cy = nx, ny
        elif op == "LB":
            txt = arg.rstrip("\x03").strip()
            if txt:
                raw_texts.append({"text": txt, "x": cx, "y": cy})

    if not raw_lines:
        raise ValueError("PLT/HPGL file did not contain valid HPGL pen-down vector commands.")

    all_x = [s["x1"] for s in raw_lines] + [s["x2"] for s in raw_lines]
    all_y = [s["y1"] for s in raw_lines] + [s["y2"] for s in raw_lines]
    min_x, max_x = min(all_x), max(all_x)
    min_y, max_y = min(all_y), max(all_y)
    span_x, span_y = max(1e-6, max_x - min_x), max(1e-6, max_y - min_y)

    preview_url, img_w, img_h = render_vector_preview_png(raw_lines, [], raw_texts, (min_x, min_y, max_x, max_y), y_up=True)
    if not convert_full:
        return {
            "previewDataUrl": preview_url,
            "widthPx": img_w,
            "heightPx": img_h,
            "pageCount": 1,
            "pageNumber": 1,
            "isVectorNative": True,
            "unsupportedElements": [],
        }

    pad = 0.04
    norm_lines = [
        {
            "x1": normalize_coord(s["x1"], min_x, span_x, pad, False),
            "y1": normalize_coord(s["y1"], min_y, span_y, pad, True),
            "x2": normalize_coord(s["x2"], min_x, span_x, pad, False),
            "y2": normalize_coord(s["y2"], min_y, span_y, pad, True),
            "layer": "HPGL",
        }
        for s in raw_lines
    ]
    merged = merge_collinear_segments(norm_lines, angle_tol=0.05, dist_tol=0.006, gap_tol=0.01)
    walls, win_cands = pair_parallel_wall_lines(merged, min_len_norm=0.022, max_gap_norm=0.035, min_gap_norm=0.0025)
    for w in walls:
        w["origin"] = "pdf-vector"

    text_labels = [
        {
            "id": f"hpgl-txt-{i + 1}",
            "text": t["text"][:96],
            "x": round4(normalize_coord(t["x"], min_x, span_x, pad, False)),
            "y": round4(normalize_coord(t["y"], min_y, span_y, pad, True)),
            "kind": "room-label" if is_room_name_text(t["text"]) else "annotation",
            "confidence": 0.94,
            "status": "approved",
            "source": "ai",
        }
        for i, t in enumerate(raw_texts)
    ]
    openings = [
        {
            "id": f"hpgl-win-{i + 1}",
            "kind": "window",
            "x": wc["x"],
            "y": wc["y"],
            "widthNorm": wc["widthNorm"],
            "rotationDeg": wc["rotationDeg"],
            "confidence": 0.80,
            "status": "approved",
            "source": "ai",
        }
        for i, wc in enumerate(win_cands)
    ]
    staircases = detect_staircases_from_lines_and_text(norm_lines, text_labels)
    rooms = build_rooms_from_walls_shapely(walls, text_labels, [], origin="pdf-vector")
    overall_dims = compute_overall_building_dimensions(walls, None, None, default_unit)

    return {
        "previewDataUrl": preview_url,
        "widthPx": img_w,
        "heightPx": img_h,
        "pageCount": 1,
        "pageNumber": 1,
        "isVectorNative": True,
        "unsupportedElements": [],
        "model": {
            "sourceKind": "vector-pdf",
            "pageNumber": 1,
            "walls": walls,
            "rooms": rooms,
            "openings": openings,
            "columns": [],
            "staircases": staircases,
            "furniture": [],
            "symbols": [],
            "wiringPaths": [],
            "dimensions": [],
            "textLabels": text_labels,
            "legendEntries": [],
            "titleBlock": {},
            "overallBuildingDimensions": overall_dims,
            "warnings": [],
            "summary": f"Native HPGL/PLT vector parser reconstructed {len(walls)} wall(s), {len(rooms)} room(s), and {len(text_labels)} label(s).",
        },
    }


def parse_ifc_step_file(file_path: str, default_unit: str = "m", convert_full: bool = True) -> Dict[str, Any]:
    """
    Native ISO-10303-21 STEP parser for IFC2X3 / IFC4 architectural BIM models.
    Extracts IFCWALL/IFCWALLSTANDARDCASE, IFCDOOR, IFCWINDOW, IFCSPACE, IFCSTAIR, IFCCOLUMN,
    and real project length units (IFCSIUNIT / IFCCONVERSIONBASEDUNIT).
    """
    content = Path(file_path).read_text(encoding="utf-8", errors="ignore")
    entities: Dict[int, Tuple[str, str]] = {}
    for m in re.finditer(r"#(\d+)\s*=\s*([A-Z0-9_]+)\s*\((.*?)\)\s*;", content, re.S):
        entities[int(m.group(1))] = (m.group(2).upper(), m.group(3))

    if not entities:
        raise ValueError("IFC file does not contain readable ISO-10303-21 STEP entities.")

    # Determine length unit scale to meters
    unit_scale = 1.0
    native_unit = "m"
    for eid, (etype, args) in entities.items():
        if etype == "IFCSIUNIT" and ".LENGTHUNIT." in args.upper():
            if ".MILLI." in args.upper():
                unit_scale, native_unit = 0.001, "mm"
            elif ".CENTI." in args.upper():
                unit_scale, native_unit = 0.01, "cm"
            else:
                unit_scale, native_unit = 1.0, "m"
        elif etype == "IFCCONVERSIONBASEDUNIT" and ".LENGTHUNIT." in args.upper():
            if "FOOT" in args.upper() or "FEET" in args.upper():
                unit_scale, native_unit = FT_TO_M, "ft"
            elif "INCH" in args.upper():
                unit_scale, native_unit = IN_TO_M, "in"

    def parse_refs(s: str) -> List[int]:
        return [int(x) for x in re.findall(r"#(\d+)", s)]

    def parse_floats(s: str) -> List[float]:
        return [float(x) for x in re.findall(r"[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?", s)]

    def parse_step_strings(s: str) -> List[str]:
        return [m.group(1) for m in re.finditer(r"'([^']*)'", s)]

    def get_cartesian_point(ref: int) -> Tuple[float, float]:
        ent = entities.get(ref)
        if not ent or ent[0] != "IFCCARTESIANPOINT":
            return (0.0, 0.0)
        nums = parse_floats(ent[1])
        return (nums[0] * unit_scale if len(nums) > 0 else 0.0, nums[1] * unit_scale if len(nums) > 1 else 0.0)

    def get_direction_angle(ref: int) -> float:
        ent = entities.get(ref)
        if not ent or ent[0] != "IFCDIRECTION":
            return 0.0
        nums = parse_floats(ent[1])
        if len(nums) >= 2:
            return math.atan2(nums[1], nums[0])
        return 0.0

    def get_placement_2d(ref: int, depth: int = 0) -> Tuple[float, float, float]:
        if depth > 8 or ref not in entities:
            return (0.0, 0.0, 0.0)
        etype, args = entities[ref]
        if etype != "IFCLOCALPLACEMENT":
            return (0.0, 0.0, 0.0)
        # Split top-level args: (PlacementRelTo, RelativePlacement)
        parts = [p.strip() for p in args.split(",")]
        parent_x, parent_y, parent_ang = 0.0, 0.0, 0.0
        if parts and parts[0].startswith("#"):
            parent_x, parent_y, parent_ang = get_placement_2d(int(parts[0][1:]), depth + 1)
        rel_x, rel_y, rel_ang = 0.0, 0.0, 0.0
        if len(parts) >= 2 and parts[1].startswith("#"):
            ax_ref = int(parts[1][1:])
            ax_ent = entities.get(ax_ref)
            if ax_ent and ax_ent[0] in ("IFCAXIS2PLACEMENT3D", "IFCAXIS2PLACEMENT2D"):
                ax_parts = [p.strip() for p in ax_ent[1].split(",")]
                if ax_parts and ax_parts[0].startswith("#"):
                    rel_x, rel_y = get_cartesian_point(int(ax_parts[0][1:]))
                dir_idx = 2 if ax_ent[0] == "IFCAXIS2PLACEMENT3D" else 1
                if len(ax_parts) > dir_idx and ax_parts[dir_idx].startswith("#"):
                    rel_ang = get_direction_angle(int(ax_parts[dir_idx][1:]))
        ca, sa = math.cos(parent_ang), math.sin(parent_ang)
        gx = parent_x + rel_x * ca - rel_y * sa
        gy = parent_y + rel_x * sa + rel_y * ca
        return (gx, gy, parent_ang + rel_ang)

    def extract_wall_segment_from_shape(shape_ref: int, px: float, py: float, pang: float) -> Optional[Tuple[float, float, float, float, float]]:
        """Traverses IFCPRODUCTDEFINITIONSHAPE -> IFCSHAPEREPRESENTATION -> IFCPOLYLINE or IFCEXTRUDEDAREASOLID."""
        visited = set()
        queue = [shape_ref]
        ca, sa = math.cos(pang), math.sin(pang)
        thick_m = 0.20

        def to_world(lx: float, ly: float) -> Tuple[float, float]:
            return (px + lx * ca - ly * sa, py + lx * sa + ly * ca)

        axis_pts: Optional[List[Tuple[float, float]]] = None
        rect_dims: Optional[Tuple[float, float]] = None

        while queue:
            cur = queue.pop(0)
            if cur in visited or cur not in entities:
                continue
            visited.add(cur)
            etype, args = entities[cur]
            if etype == "IFCPOLYLINE":
                pt_refs = parse_refs(args)
                pts = [get_cartesian_point(r) for r in pt_refs]
                if len(pts) >= 2:
                    axis_pts = pts
            elif etype == "IFCRECTANGLEPROFILEDEF":
                nums = parse_floats(args)
                if len(nums) >= 2:
                    rect_dims = (nums[-2] * unit_scale, nums[-1] * unit_scale)
                    thick_m = min(rect_dims[0], rect_dims[1])
            elif etype in ("IFCPRODUCTDEFINITIONSHAPE", "IFCSHAPEREPRESENTATION", "IFCEXTRUDEDAREASOLID"):
                queue.extend(parse_refs(args))

        if axis_pts and len(axis_pts) >= 2:
            w1 = to_world(*axis_pts[0])
            w2 = to_world(*axis_pts[-1])
            return (w1[0], w1[1], w2[0], w2[1], max(0.08, min(0.6, thick_m)))
        if rect_dims:
            lx, ly = rect_dims
            if lx >= ly:
                w1, w2 = to_world(-lx * 0.5, 0.0), to_world(lx * 0.5, 0.0)
                return (w1[0], w1[1], w2[0], w2[1], max(0.08, min(0.6, ly)))
            else:
                w1, w2 = to_world(0.0, -ly * 0.5), to_world(0.0, ly * 0.5)
                return (w1[0], w1[1], w2[0], w2[1], max(0.08, min(0.6, lx)))
        return None

    ifc_walls: List[Dict[str, Any]] = []
    ifc_openings: List[Dict[str, Any]] = []
    ifc_spaces: List[Dict[str, Any]] = []
    ifc_stairs: List[Dict[str, Any]] = []
    ifc_columns: List[Dict[str, Any]] = []
    unsupported_counts: Counter = Counter()

    for eid, (etype, args) in entities.items():
        refs = parse_refs(args)
        strs = parse_step_strings(args)
        name = strs[1] if len(strs) > 1 and strs[1] else (strs[0] if strs else f"{etype}-{eid}")

        if etype in ("IFCWALL", "IFCWALLSTANDARDCASE"):
            place_ref = next((r for r in refs if entities.get(r, ("", ""))[0] == "IFCLOCALPLACEMENT"), None)
            shape_ref = next((r for r in refs if entities.get(r, ("", ""))[0] == "IFCPRODUCTDEFINITIONSHAPE"), None)
            px, py, pang = get_placement_2d(place_ref) if place_ref else (0.0, 0.0, 0.0)
            seg = extract_wall_segment_from_shape(shape_ref, px, py, pang) if shape_ref else None
            if seg:
                ifc_walls.append(
                    {"x1": seg[0], "y1": seg[1], "x2": seg[2], "y2": seg[3], "thickness": seg[4], "name": name}
                )
        elif etype in ("IFCDOOR", "IFCWINDOW"):
            place_ref = next((r for r in refs if entities.get(r, ("", ""))[0] == "IFCLOCALPLACEMENT"), None)
            px, py, pang = get_placement_2d(place_ref) if place_ref else (0.0, 0.0, 0.0)
            nums = parse_floats(args)
            # IFCDOOR/IFCWINDOW last 2 floats are OverallHeight, OverallWidth
            width_m = nums[-1] * unit_scale if len(nums) >= 2 and nums[-1] > 0 else (0.9 if etype == "IFCDOOR" else 1.2)
            width_m = max(0.45, min(4.0, width_m))
            ifc_openings.append(
                {
                    "kind": "door" if etype == "IFCDOOR" else "window",
                    "x": px,
                    "y": py,
                    "width_m": width_m,
                    "rot_deg": int(round(math.degrees(pang))) % 180,
                    "name": name,
                }
            )
        elif etype == "IFCSPACE":
            place_ref = next((r for r in refs if entities.get(r, ("", ""))[0] == "IFCLOCALPLACEMENT"), None)
            px, py, _ = get_placement_2d(place_ref) if place_ref else (0.0, 0.0, 0.0)
            long_name = next((s for s in reversed(strs) if s and not s.startswith("0") and len(s) > 2), name)
            ifc_spaces.append({"name": long_name, "x": px, "y": py})
        elif etype in ("IFCSTAIR", "IFCSTAIRFLIGHT"):
            place_ref = next((r for r in refs if entities.get(r, ("", ""))[0] == "IFCLOCALPLACEMENT"), None)
            px, py, pang = get_placement_2d(place_ref) if place_ref else (0.0, 0.0, 0.0)
            ifc_stairs.append({"name": name, "x": px, "y": py, "rot_deg": int(round(math.degrees(pang))) % 180})
        elif etype == "IFCCOLUMN":
            place_ref = next((r for r in refs if entities.get(r, ("", ""))[0] == "IFCLOCALPLACEMENT"), None)
            px, py, _ = get_placement_2d(place_ref) if place_ref else (0.0, 0.0, 0.0)
            ifc_columns.append({"name": name, "x": px, "y": py})
        elif etype in ("IFCROOF", "IFCSLAB", "IFCBEAM", "IFCCURTAINWALL", "IFCRAILING", "IFCFURNISHINGELEMENT"):
            unsupported_counts[etype] += 1

    if not ifc_walls and not ifc_spaces:
        raise ValueError("IFC file did not contain extractable 2D wall or space geometry.")

    all_x = [w["x1"] for w in ifc_walls] + [w["x2"] for w in ifc_walls] + [s["x"] for s in ifc_spaces]
    all_y = [w["y1"] for w in ifc_walls] + [w["y2"] for w in ifc_walls] + [s["y"] for s in ifc_spaces]
    min_x, max_x = min(all_x), max(all_x)
    min_y, max_y = min(all_y), max(all_y)
    span_x = max(1.0, max_x - min_x)
    span_y = max(1.0, max_y - min_y)
    pad = 0.04
    eff_x, eff_y = span_x * (1 + 2 * pad), span_y * (1 + 2 * pad)

    preview_segs = [{"x1": w["x1"], "y1": w["y1"], "x2": w["x2"], "y2": w["y2"], "kind": "wall_ext"} for w in ifc_walls]
    preview_texts = [{"text": s["name"], "x": s["x"], "y": s["y"]} for s in ifc_spaces]
    preview_url, img_w, img_h = render_vector_preview_png(preview_segs, [], preview_texts, (min_x, min_y, max_x, max_y), y_up=True)

    unsupported_list = [
        {"entityType": k, "count": int(v), "reason": f"3D BIM entity {k} is preserved as metadata warning (2D floor plan imports walls, rooms, openings, columns, stairs)"}
        for k, v in unsupported_counts.items()
    ]
    native_span_m = {"widthMeters": round2(eff_x), "heightMeters": round2(eff_y), "unit": native_unit}

    if not convert_full:
        return {
            "previewDataUrl": preview_url,
            "widthPx": img_w,
            "heightPx": img_h,
            "pageCount": 1,
            "pageNumber": 1,
            "isVectorNative": True,
            "nativeUnit": native_unit,
            "nativeSpanMeters": native_span_m,
            "unsupportedElements": unsupported_list,
        }

    walls: List[Dict[str, Any]] = []
    for idx, iw in enumerate(ifc_walls):
        x1 = normalize_coord(iw["x1"], min_x, span_x, pad, False)
        y1 = normalize_coord(iw["y1"], min_y, span_y, pad, True)
        x2 = normalize_coord(iw["x2"], min_x, span_x, pad, False)
        y2 = normalize_coord(iw["y2"], min_y, span_y, pad, True)
        is_ext = "EXT" in iw["name"].upper() or iw["thickness"] >= 0.20
        walls.append(
            {
                "id": f"ifc-wall-{idx + 1}",
                "x1": round4(x1),
                "y1": round4(y1),
                "x2": round4(x2),
                "y2": round4(y2),
                "wallKind": "external" if is_ext else "internal",
                "thicknessMeters": round2(iw["thickness"]),
                "confidence": 0.96,
                "status": "approved",
                "source": "ai",
                "origin": "pdf-vector",
                "note": f"IFC BIM wall ({iw['name']}, {int(round(iw['thickness']*1000))}mm)",
            }
        )

    openings = [
        {
            "id": f"ifc-open-{i + 1}",
            "kind": op["kind"],
            "x": round4(normalize_coord(op["x"], min_x, span_x, pad, False)),
            "y": round4(normalize_coord(op["y"], min_y, span_y, pad, True)),
            "widthNorm": round4(max(0.02, min(0.25, op["width_m"] / eff_x))),
            "rotationDeg": op["rot_deg"],
            "swingDirection": "left-in" if op["kind"] == "door" else None,
            "confidence": 0.95,
            "status": "approved",
            "source": "ai",
            "note": f"IFC BIM {op['kind']} ({op['name']})",
        }
        for i, op in enumerate(ifc_openings)
    ]

    text_labels = [
        {
            "id": f"ifc-space-{i + 1}",
            "text": sp["name"][:64],
            "x": round4(normalize_coord(sp["x"], min_x, span_x, pad, False)),
            "y": round4(normalize_coord(sp["y"], min_y, span_y, pad, True)),
            "kind": "room-label",
            "confidence": 0.98,
            "status": "approved",
            "source": "ai",
        }
        for i, sp in enumerate(ifc_spaces)
    ]

    columns = [
        {
            "id": f"ifc-col-{i + 1}",
            "label": c["name"][:20] or f"C{i + 1}",
            "x": round4(normalize_coord(c["x"], min_x, span_x, pad, False)),
            "y": round4(normalize_coord(c["y"], min_y, span_y, pad, True)),
            "widthNorm": round4(max(0.012, 0.35 / eff_x)),
            "heightNorm": round4(max(0.012, 0.35 / eff_y)),
            "confidence": 0.94,
            "status": "approved",
            "source": "ai",
        }
        for i, c in enumerate(ifc_columns)
    ]

    staircases = [
        {
            "id": f"ifc-stair-{i + 1}",
            "label": st["name"][:32] or f"Staircase {i + 1}",
            "x": round4(normalize_coord(st["x"], min_x, span_x, pad, False)),
            "y": round4(normalize_coord(st["y"], min_y, span_y, pad, True)),
            "widthNorm": round4(max(0.06, 1.2 / eff_x)),
            "heightNorm": round4(max(0.08, 2.8 / eff_y)),
            "rotationDeg": st["rot_deg"],
            "steps": 14,
            "confidence": 0.92,
            "status": "approved",
            "source": "ai",
        }
        for i, st in enumerate(ifc_stairs)
    ]

    rooms = build_rooms_from_walls_shapely(walls, text_labels, [], origin="pdf-vector")
    overall_dims = compute_overall_building_dimensions(walls, eff_x, eff_y, native_unit)

    return {
        "previewDataUrl": preview_url,
        "widthPx": img_w,
        "heightPx": img_h,
        "pageCount": 1,
        "pageNumber": 1,
        "isVectorNative": True,
        "nativeUnit": native_unit,
        "nativeSpanMeters": native_span_m,
        "unsupportedElements": unsupported_list,
        "model": {
            "sourceKind": "vector-pdf",
            "pageNumber": 1,
            "walls": walls,
            "rooms": rooms,
            "openings": openings,
            "columns": columns,
            "staircases": staircases,
            "furniture": [],
            "symbols": [],
            "wiringPaths": [],
            "dimensions": [],
            "textLabels": text_labels,
            "legendEntries": [],
            "titleBlock": {"unitText": native_unit},
            "overallBuildingDimensions": overall_dims,
            "unsupportedElements": unsupported_list,
            "warnings": (
                [f"IFC BIM entities not mapped to 2D plan: {', '.join(u['entityType'] + '×' + str(u['count']) for u in unsupported_list)}"]
                if unsupported_list
                else []
            ),
            "summary": f"Native IFC STEP BIM conversion extracted {len(walls)} wall(s), {len(rooms)} space(s), {len(openings)} door/window(s), {len(columns)} column(s), and {len(staircases)} staircase(s).",
        },
    }


def parse_dwf_file(file_path: str, work_dir: str, default_unit: str = "m", convert_full: bool = True) -> Dict[str, Any]:
    """Parses DWFx (ZIP + XPS FixedPage vector XML) or DWF ZIP containers with embedded 2D sheets."""
    if not zipfile.is_zipfile(file_path):
        raise ValueError(
            "This DWF file uses a legacy proprietary binary W2D stream that cannot be decoded natively without Autodesk Design Review. "
            "Please export the drawing to DXF (.dxf) or PDF (.pdf) for lossless vector import."
        )

    with zipfile.ZipFile(file_path, "r") as zf:
        names = zf.namelist()
        # 1. Check DWFx XPS FixedPage (.fpage) vector paths
        fpages = [n for n in names if n.lower().endswith(".fpage")]
        if fpages:
            raw_xml = zf.read(fpages[0])
            if b"<!ENTITY" in raw_xml.upper():
                raise ValueError("DWFx XML contains disallowed ENTITY declarations.")
            root = ET.fromstring(raw_xml)
            raw_lines: List[Dict[str, Any]] = []
            raw_texts: List[Dict[str, Any]] = []
            for el in root.iter():
                tag = el.tag.split("}")[-1].lower()
                if tag == "path" and HAS_SVGPATHTOOLS and el.attrib.get("Data"):
                    try:
                        p = parse_svg_path(el.attrib["Data"])
                        for seg in p:
                            raw_lines.append(
                                {"x1": seg.start.real, "y1": seg.start.imag, "x2": seg.end.real, "y2": seg.end.imag, "layer": "DWFX"}
                            )
                    except Exception:
                        pass
                elif tag == "glyphs" and el.attrib.get("UnicodeString"):
                    raw_texts.append(
                        {
                            "text": el.attrib["UnicodeString"].strip(),
                            "x": float(el.attrib.get("OriginX", 0)),
                            "y": float(el.attrib.get("OriginY", 0)),
                        }
                    )
            if raw_lines:
                # Reuse SVG-style vector normalization (Y-down XPS coords)
                all_x = [s["x1"] for s in raw_lines] + [s["x2"] for s in raw_lines]
                all_y = [s["y1"] for s in raw_lines] + [s["y2"] for s in raw_lines]
                min_x, max_x, min_y, max_y = min(all_x), max(all_x), min(all_y), max(all_y)
                span_x, span_y = max(1e-6, max_x - min_x), max(1e-6, max_y - min_y)
                preview_url, img_w, img_h = render_vector_preview_png(raw_lines, [], raw_texts, (min_x, min_y, max_x, max_y), y_up=False)
                if not convert_full:
                    return {
                        "previewDataUrl": preview_url,
                        "widthPx": img_w,
                        "heightPx": img_h,
                        "pageCount": len(fpages),
                        "pageNumber": 1,
                        "isVectorNative": True,
                        "unsupportedElements": [],
                    }
                pad = 0.04
                norm_lines = [
                    {
                        "x1": normalize_coord(s["x1"], min_x, span_x, pad, False),
                        "y1": normalize_coord(s["y1"], min_y, span_y, pad, False),
                        "x2": normalize_coord(s["x2"], min_x, span_x, pad, False),
                        "y2": normalize_coord(s["y2"], min_y, span_y, pad, False),
                        "layer": "DWFX",
                    }
                    for s in raw_lines
                ]
                merged = merge_collinear_segments(norm_lines)
                walls, win_cands = pair_parallel_wall_lines(merged)
                for w in walls:
                    w["origin"] = "pdf-vector"
                text_labels = [
                    {
                        "id": f"dwf-txt-{i + 1}",
                        "text": t["text"][:96],
                        "x": round4(normalize_coord(t["x"], min_x, span_x, pad, False)),
                        "y": round4(normalize_coord(t["y"], min_y, span_y, pad, False)),
                        "kind": "room-label" if is_room_name_text(t["text"]) else "annotation",
                        "confidence": 0.94,
                        "status": "approved",
                        "source": "ai",
                    }
                    for i, t in enumerate(raw_texts)
                ]
                rooms = build_rooms_from_walls_shapely(walls, text_labels, [], origin="pdf-vector")
                return {
                    "previewDataUrl": preview_url,
                    "widthPx": img_w,
                    "heightPx": img_h,
                    "pageCount": len(fpages),
                    "pageNumber": 1,
                    "isVectorNative": True,
                    "unsupportedElements": [],
                    "model": {
                        "sourceKind": "vector-pdf",
                        "pageNumber": 1,
                        "walls": walls,
                        "rooms": rooms,
                        "openings": [],
                        "columns": [],
                        "staircases": [],
                        "furniture": [],
                        "symbols": [],
                        "wiringPaths": [],
                        "dimensions": [],
                        "textLabels": text_labels,
                        "legendEntries": [],
                        "titleBlock": {},
                        "overallBuildingDimensions": compute_overall_building_dimensions(walls, None, None, default_unit),
                        "warnings": [],
                        "summary": f"Extracted {len(walls)} vector wall(s) and {len(rooms)} room(s) from DWFx sheet.",
                    },
                }

        # 2. Check embedded sheet preview image (PNG/JPG/TIF) inside DWF package
        img_entries = [n for n in names if n.lower().endswith((".png", ".jpg", ".jpeg", ".tif", ".tiff")) and "thumb" not in n.lower()]
        if img_entries:
            img_path = os.path.join(work_dir, "dwf_sheet" + Path(img_entries[0]).suffix.lower())
            with open(img_path, "wb") as out:
                out.write(zf.read(img_entries[0]))
            res = process_raster_image(img_path, page_number=1, default_unit=default_unit, convert_full=convert_full)
            if "model" in res:
                res["model"]["warnings"].append("Extracted embedded 2D raster sheet from DWF package; for exact CAD vectors, export as DXF or PDF.")
            return res

    raise ValueError(
        "This DWF package does not contain readable DWFx vector pages or embedded 2D sheets (binary W2D/3D-only DWF). "
        "Please export to DXF (.dxf) or PDF (.pdf) from your CAD software."
    )


def process_raster_image(file_path: str, page_number: int = 1, default_unit: str = "m", convert_full: bool = True) -> Dict[str, Any]:
    """Handles JPG, PNG, BMP, TIFF (single & multi-page), WEBP, GIF (static frame 0), HEIC/HEIF."""
    try:
        pil_img = Image.open(file_path)
    except Exception as exc:
        # Fallback to ImageMagick convert for exotic TIFF/HEIF encodings
        if CONVERT_BIN:
            out_png = file_path + ".converted.png"
            proc = subprocess.run([CONVERT_BIN, f"{file_path}[0]", out_png], capture_output=True, text=True, timeout=25)
            if proc.returncode == 0 and os.path.exists(out_png):
                pil_img = Image.open(out_png)
            else:
                raise ValueError(f"Could not decode image file: {exc}") from exc
        else:
            raise ValueError(f"Could not decode image file: {exc}") from exc

    n_frames = int(getattr(pil_img, "n_frames", 1) or 1)
    fmt_name = (pil_img.format or "").upper()
    # GIF -> static frame 0 extraction; TIFF -> support multi-page selection
    if fmt_name == "GIF":
        page_count = 1
        target_frame = 0
    else:
        page_count = max(1, n_frames)
        target_frame = max(0, min(page_count - 1, page_number - 1))

    if target_frame > 0:
        try:
            pil_img.seek(target_frame)
        except EOFError:
            target_frame = 0
            pil_img.seek(0)

    # Apply EXIF orientation & flatten alpha onto white background
    pil_img = ImageOps.exif_transpose(pil_img)
    if pil_img.mode in ("RGBA", "LA") or (pil_img.mode == "P" and "transparency" in pil_img.info):
        rgba = pil_img.convert("RGBA")
        bg = Image.new("RGB", rgba.size, (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[3])
        rgb = bg
    else:
        rgb = pil_img.convert("RGB")

    preview_url, img_w, img_h = pil_to_png_data_url(rgb, max_dim=2200)
    if not convert_full:
        return {
            "previewDataUrl": preview_url,
            "widthPx": img_w,
            "heightPx": img_h,
            "pageCount": page_count,
            "pageNumber": target_frame + 1,
            "isVectorNative": False,
            "unsupportedElements": [],
        }

    bgr = cv2.cvtColor(np.array(rgb), cv2.COLOR_RGB2BGR)
    model = run_opencv_tesseract_recognition(bgr, default_unit=default_unit, page_number=target_frame + 1, source_kind="raster-image")
    if fmt_name == "GIF" and n_frames > 1:
        model["warnings"].append(f"Animated GIF detected ({n_frames} frames); extracted static frame 1 for conversion.")

    return {
        "previewDataUrl": preview_url,
        "widthPx": img_w,
        "heightPx": img_h,
        "pageCount": page_count,
        "pageNumber": target_frame + 1,
        "isVectorNative": False,
        "unsupportedElements": [],
        "model": model,
    }


def run_pipeline(mode: str, file_path: str, original_name: str, page_number: int, default_unit: str) -> Dict[str, Any]:
    det = detect_file_format(file_path, original_name)
    if not det["supported"]:
        return {
            "ok": False,
            "code": "UNSUPPORTED_FORMAT",
            "detectedFormat": det["format"],
            "error": det["error"],
            "suggestions": det["suggestions"],
        }

    fmt = det["format"]
    cat = det["category"]
    convert_full = mode == "convert"

    with tempfile.TemporaryDirectory(prefix="bs-conv-") as work_dir:
        # Honest handling for proprietary formats that require external conversion tools
        if fmt == "RVT":
            return {
                "ok": False,
                "code": "TOOLING_UNAVAILABLE_RVT",
                "detectedFormat": "RVT",
                "formatCategory": "bim",
                "error": (
                    "Autodesk Revit (.rvt) is a proprietary binary BIM format that cannot be parsed directly without Autodesk Revit or compatible commercial conversion tooling."
                ),
                "suggestions": [
                    "Export your Revit model to IFC (.ifc) for direct BIM wall/room/door/window import",
                    "Export the floor plan view to DXF (.dxf) for exact 2D CAD vector import",
                    "Print the floor plan sheet to vector PDF (.pdf)",
                ],
            }

        if fmt == "DWG":
            if DWG2DXF_BIN:
                dxf_out = os.path.join(work_dir, "converted.dxf")
                proc = subprocess.run([DWG2DXF_BIN, "-o", dxf_out, file_path], capture_output=True, text=True, timeout=30)
                if proc.returncode == 0 and os.path.exists(dxf_out):
                    res = parse_dxf_file(dxf_out, default_unit=default_unit, convert_full=convert_full)
                    return {"ok": True, "detectedFormat": "DWG", "formatCategory": "cad", **res}
            ver_label = f" ({det['detail']})" if det.get("detail") else ""
            return {
                "ok": False,
                "code": "TOOLING_UNAVAILABLE_DWG",
                "detectedFormat": "DWG",
                "formatCategory": "cad",
                "error": (
                    f"AutoCAD DWG{ver_label} detected, but no local DWG-to-DXF binary converter (ODA File Converter or LibreDWG) is installed on this server. "
                    "BlueSpace does not fake DWG parsing."
                ),
                "suggestions": [
                    "Save As / Export as AutoCAD DXF (.dxf) for 100% lossless vector conversion",
                    "Export as vector PDF (.pdf) or SVG (.svg)",
                ],
            }

        if cat == "image":
            res = process_raster_image(file_path, page_number=page_number, default_unit=default_unit, convert_full=convert_full)
            return {"ok": True, "detectedFormat": fmt, "formatCategory": cat, **res}

        if fmt == "PDF":
            res = parse_pdf_pymupdf(file_path, page_number=page_number, default_unit=default_unit, convert_full=convert_full)
            return {"ok": True, "detectedFormat": "PDF", "formatCategory": "document", **res}

        if fmt == "SVG":
            res = parse_svg_file(file_path, default_unit=default_unit, convert_full=convert_full)
            return {"ok": True, "detectedFormat": "SVG", "formatCategory": "document", **res}

        if fmt in ("EPS", "PS"):
            if not GS_BIN:
                return {
                    "ok": False,
                    "code": "TOOLING_UNAVAILABLE_EPS",
                    "detectedFormat": fmt,
                    "formatCategory": "document",
                    "error": f"Ghostscript (gs) is not available to convert {fmt} files.",
                    "suggestions": ["PDF (.pdf)", "SVG (.svg)", "PNG (.png)"],
                }
            pdf_out = os.path.join(work_dir, "converted.pdf")
            gs_cmd = [
                GS_BIN,
                "-dSAFER",
                "-dBATCH",
                "-dNOPAUSE",
                "-sFONTPATH=/usr/share/fonts",
                "-sDEVICE=pdfwrite",
                "-dEPSCrop" if fmt == "EPS" else "-dAutoRotatePages=/None",
                f"-sOutputFile={pdf_out}",
                file_path,
            ]
            proc = subprocess.run(gs_cmd, capture_output=True, text=True, timeout=30)
            if proc.returncode != 0 or not os.path.exists(pdf_out):
                return {
                    "ok": False,
                    "code": "CONVERSION_FAILED",
                    "detectedFormat": fmt,
                    "formatCategory": "document",
                    "error": f"Ghostscript could not decode this {fmt} drawing file.",
                    "suggestions": ["PDF (.pdf)", "SVG (.svg)", "PNG (.png)"],
                }
            res = parse_pdf_pymupdf(pdf_out, page_number=page_number, default_unit=default_unit, convert_full=convert_full)
            return {"ok": True, "detectedFormat": fmt, "formatCategory": "document", **res}

        if fmt == "DXF":
            res = parse_dxf_file(file_path, default_unit=default_unit, convert_full=convert_full)
            return {"ok": True, "detectedFormat": "DXF", "formatCategory": "cad", **res}

        if fmt == "PLT/HPGL":
            try:
                res = parse_hpgl_file(file_path, default_unit=default_unit, convert_full=convert_full)
                return {"ok": True, "detectedFormat": "PLT/HPGL", "formatCategory": "cad", **res}
            except Exception as exc:
                if HP2XX_BIN:
                    dxf_out = os.path.join(work_dir, "hpgl.dxf")
                    proc = subprocess.run([HP2XX_BIN, "-m", "dxf", "-f", dxf_out, file_path], capture_output=True, text=True, timeout=25)
                    if proc.returncode == 0 and os.path.exists(dxf_out):
                        res = parse_dxf_file(dxf_out, default_unit=default_unit, convert_full=convert_full)
                        return {"ok": True, "detectedFormat": "PLT/HPGL", "formatCategory": "cad", **res}
                return {
                    "ok": False,
                    "code": "CONVERSION_FAILED",
                    "detectedFormat": "PLT/HPGL",
                    "formatCategory": "cad",
                    "error": f"Could not parse PLT/HPGL file: {exc}",
                    "suggestions": ["DXF (.dxf)", "PDF (.pdf)", "SVG (.svg)"],
                }

        if fmt == "DGN":
            if not OGR2OGR_BIN:
                return {
                    "ok": False,
                    "code": "TOOLING_UNAVAILABLE_DGN",
                    "detectedFormat": "DGN",
                    "formatCategory": "cad",
                    "error": "GDAL ogr2ogr is not available for MicroStation DGN conversion.",
                    "suggestions": ["DXF (.dxf)", "PDF (.pdf)"],
                }
            dxf_out = os.path.join(work_dir, "dgn_converted.dxf")
            proc = subprocess.run([OGR2OGR_BIN, "-f", "DXF", dxf_out, file_path], capture_output=True, text=True, timeout=30)
            if proc.returncode != 0 or not os.path.exists(dxf_out):
                return {
                    "ok": False,
                    "code": "DGN_UNSUPPORTED_VERSION",
                    "detectedFormat": "DGN",
                    "formatCategory": "cad",
                    "error": (
                        "Could not convert this MicroStation DGN file with GDAL (MicroStation DGN v7 is supported natively; proprietary DGN v8 dialects require MicroStation export)."
                    ),
                    "suggestions": ["Export as DXF (.dxf) from MicroStation", "Export as vector PDF (.pdf)"],
                }
            res = parse_dxf_file(dxf_out, default_unit=default_unit, convert_full=convert_full)
            return {"ok": True, "detectedFormat": "DGN", "formatCategory": "cad", **res}

        if fmt == "DWF":
            try:
                res = parse_dwf_file(file_path, work_dir, default_unit=default_unit, convert_full=convert_full)
                return {"ok": True, "detectedFormat": "DWF", "formatCategory": "cad", **res}
            except Exception as exc:
                return {
                    "ok": False,
                    "code": "DWF_INCOMPATIBLE",
                    "detectedFormat": "DWF",
                    "formatCategory": "cad",
                    "error": str(exc),
                    "suggestions": ["DXF (.dxf)", "PDF (.pdf)", "PNG (.png)"],
                }

        if fmt == "IFC":
            res = parse_ifc_step_file(file_path, default_unit=default_unit, convert_full=convert_full)
            return {"ok": True, "detectedFormat": "IFC", "formatCategory": "bim", **res}

    return {
        "ok": False,
        "code": "UNSUPPORTED_FORMAT",
        "detectedFormat": fmt,
        "error": f"Format {fmt} is not supported.",
        "suggestions": ["DXF (.dxf)", "PDF (.pdf)", "SVG (.svg)", "PNG (.png)", "IFC (.ifc)"],
    }


def get_capabilities() -> Dict[str, Any]:
    return {
        "ok": True,
        "apiFree": True,
        "engines": {
            "opencv": True,
            "tesseractOcr": HAS_TESSERACT,
            "pymupdf": HAS_PYMUPDF,
            "shapely": HAS_SHAPELY,
            "ezdxf": HAS_EZDXF,
            "pillow": True,
            "pillowHeif": HAS_PILLOW_HEIF,
            "ghostscript": bool(GS_BIN),
            "hp2xx": bool(HP2XX_BIN),
            "gdalOgr2Ogr": bool(OGR2OGR_BIN),
            "dwgConverter": bool(DWG2DXF_BIN),
            "nativeSvgParser": HAS_SVGPATHTOOLS,
            "nativeIfcParser": True,
            "nativeHpglParser": True,
        },
        "formats": {
            "images": ["JPG", "JPEG", "PNG", "BMP", "TIFF", "TIF", "WEBP", "GIF", "HEIC", "HEIF"],
            "documents": ["PDF", "SVG", "EPS", "PS"],
            "cadNative": ["DXF", "PLT/HPGL", "DGN (v7)", "DWFx"],
            "cadExternalRequired": ["DWG" if not DWG2DXF_BIN else ""],
            "bimNative": ["IFC"],
            "bimExternalRequired": ["RVT"],
        },
    }


def main() -> None:
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Usage: local_architectural_converter.py <capabilities|inspect|convert> [args...]"}))
        sys.exit(1)

    mode = sys.argv[1]
    if mode == "capabilities":
        print(json.dumps(get_capabilities()))
        return

    if mode not in ("inspect", "convert") or len(sys.argv) < 4:
        print(json.dumps({"ok": False, "error": "Invalid arguments."}))
        sys.exit(1)

    file_path = sys.argv[2]
    original_name = sys.argv[3]
    page_number = int(sys.argv[4]) if len(sys.argv) > 4 else 1
    default_unit = sys.argv[5] if len(sys.argv) > 5 else "m"

    try:
        result = run_pipeline(mode, file_path, original_name, page_number, default_unit)
        print(json.dumps(result))
    except Exception as exc:
        print(
            json.dumps(
                {
                    "ok": False,
                    "code": "PROCESSING_ERROR",
                    "error": str(exc),
                    "suggestions": ["DXF (.dxf)", "PDF (.pdf)", "PNG (.png)", "JPG (.jpg)", "SVG (.svg)", "IFC (.ifc)"],
                }
            )
        )


if __name__ == "__main__":
    main()
