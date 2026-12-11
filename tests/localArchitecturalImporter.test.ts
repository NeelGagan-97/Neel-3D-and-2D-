import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server';
import {
  buildModelFromLocalConversion,
  computeBuildingFootprintBounds,
  computeDualAxisSiteCalibration,
  computeTwoPointCalibration,
  createConfirmedNativeUnitCalibration,
  createEmptyIntermediateModel,
  deduplicateAndClassifyWallCandidates,
  evaluateReconstructionCompleteness,
  generateEditable2DProjectFromModel,
  regularizeWallGeometry,
} from '../src/utils/aiDrawingConverter';
import { createDefaultDrawingLayers, loadSymbolMappings } from '../src/services/symbolMappingStorage';
import { projectStorage } from '../src/services/projectStorage';

const execFileAsync = promisify(execFile);
let BASE_URL = 'http://127.0.0.1:3000';

/**
 * Generates real residential floor plan fixture files on disk using Python (Pillow, pillow-heif,
 * PyMuPDF, ezdxf) so every format test exercises genuine real-world binary payloads.
 */
async function generateRealFloorPlanFixtures(tmpDir: string): Promise<Record<string, string>> {
  const pyScript = `
import os, sys, math
import fitz
import ezdxf
from PIL import Image, ImageDraw, ImageFont
import pillow_heif
pillow_heif.register_heif_opener()

out_dir = sys.argv[1]

def draw_floor_plan_image(w=1200, h=900, page_title=""):
    img = Image.new("RGB", (w, h), (255, 255, 255))
    d = ImageDraw.Draw(img)
    # Thick outer perimeter walls (14px solid black)
    x0, y0, x1, y1 = 120, 120, 1080, 780
    # Top wall with window gap
    d.rectangle([x0, y0, 460, y0+14], fill=(0,0,0))
    d.rectangle([580, y0, x1, y0+14], fill=(0,0,0))
    # Window glazing lines at top
    d.line([(460, y0+4), (580, y0+4)], fill=(0,0,0), width=2)
    d.line([(460, y0+10), (580, y0+10)], fill=(0,0,0), width=2)
    # Bottom wall with main door gap
    d.rectangle([x0, y1-14, 520, y1], fill=(0,0,0))
    d.rectangle([610, y1-14, x1, y1], fill=(0,0,0))
    # Door leaf & quarter-circle swing arc at bottom door
    d.line([(520, y1-14), (520, y1-104)], fill=(0,0,0), width=3)
    d.arc([430, y1-104, 610, y1+76], start=270, end=360, fill=(0,0,0), width=2)
    # Left & right outer walls
    d.rectangle([x0, y0, x0+14, y1], fill=(0,0,0))
    d.rectangle([x1-14, y0, x1, y1], fill=(0,0,0))

    # Internal vertical partition wall (x=600) with doorway gap
    d.rectangle([596, y0, 606, 390], fill=(0,0,0))
    d.rectangle([596, 480, 606, y1], fill=(0,0,0))
    # Internal door arc
    d.line([(606, 390), (690, 390)], fill=(0,0,0), width=2)
    d.arc([516, 306, 690, 480], start=0, end=90, fill=(0,0,0), width=2)

    # Internal horizontal partition wall (y=460) splitting left & right rooms
    d.rectangle([x0, 456, 350, 466], fill=(0,0,0))
    d.rectangle([435, 456, 596, 466], fill=(0,0,0))
    d.rectangle([606, 456, 860, 466], fill=(0,0,0))
    d.rectangle([940, 456, x1, 466], fill=(0,0,0))

    # Staircase treads in bottom-right corner
    for step in range(9):
        sy = 540 + step * 20
        d.line([(900, sy), (1040, sy)], fill=(0,0,0), width=2)
    d.rectangle([900, 540, 1040, 720], outline=(0,0,0), width=2)

    try:
        font_lg = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 26)
        font_sm = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 22)
    except Exception:
        font_lg = ImageFont.load_default()
        font_sm = ImageFont.load_default()

    d.text((220, 250), "LIVING ROOM", fill=(0,0,0), font=font_lg)
    d.text((240, 290), "14'-0\\" x 11'-0\\"", fill=(0,0,0), font=font_sm)
    d.text((720, 250), "MASTER BEDROOM", fill=(0,0,0), font=font_lg)
    d.text((750, 290), "4200 mm", fill=(0,0,0), font=font_sm)
    d.text((250, 580), "KITCHEN", fill=(0,0,0), font=font_lg)
    d.text((660, 580), "BATHROOM", fill=(0,0,0), font=font_lg)
    if page_title:
        d.text((130, 50), page_title, fill=(0,0,0), font=font_lg)
    return img

img1 = draw_floor_plan_image(page_title="GROUND FLOOR PLAN")
img2 = draw_floor_plan_image(page_title="FIRST FLOOR PLAN")

# 1. Raster image formats
img1.save(os.path.join(out_dir, "plan.png"), format="PNG")
img1.save(os.path.join(out_dir, "plan.jpg"), format="JPEG", quality=92)
img1.save(os.path.join(out_dir, "plan.bmp"), format="BMP")
img1.save(os.path.join(out_dir, "plan.webp"), format="WEBP", quality=92)
img1.save(os.path.join(out_dir, "plan.tiff"), format="TIFF", save_all=True, append_images=[img2])
img1.save(os.path.join(out_dir, "plan.gif"), format="GIF", save_all=True, append_images=[img2], duration=200, loop=0)
img1.save(os.path.join(out_dir, "plan.heic"), format="HEIF")

# 2. Vector PDF (PyMuPDF native drawings + text)
vpdf = fitz.open()
pg = vpdf.new_page(width=842, height=595)
sh = pg.new_shape()
# Outer walls (double lines)
outer_outer = fitz.Rect(80, 80, 760, 515)
outer_inner = fitz.Rect(92, 92, 748, 503)
sh.draw_rect(outer_outer)
sh.draw_rect(outer_inner)
# Internal partitions (double lines)
sh.draw_line(fitz.Point(420, 92), fitz.Point(420, 503))
sh.draw_line(fitz.Point(428, 92), fitz.Point(428, 503))
sh.draw_line(fitz.Point(92, 295), fitz.Point(748, 295))
sh.draw_line(fitz.Point(92, 303), fitz.Point(748, 303))
sh.finish(color=(0,0,0), width=1.6)
sh.commit()
pg.insert_text(fitz.Point(180, 190), "LIVING ROOM", fontsize=14)
pg.insert_text(fitz.Point(520, 190), "BEDROOM 1", fontsize=14)
pg.insert_text(fitz.Point(180, 410), "KITCHEN", fontsize=14)
pg.insert_text(fitz.Point(520, 410), "BATHROOM", fontsize=14)
pg.insert_text(fitz.Point(360, 62), "12000 mm", fontsize=12)
vpdf.save(os.path.join(out_dir, "vector_plan.pdf"))
vpdf.close()

# 3. Scanned multi-page PDF (2 pages of raster images)
spdf = fitz.open()
for idx, im_path in enumerate([os.path.join(out_dir, "plan.png"), os.path.join(out_dir, "plan.jpg")]):
    p = spdf.new_page(width=842, height=595)
    p.insert_image(fitz.Rect(20, 20, 822, 575), filename=im_path)
spdf.save(os.path.join(out_dir, "scanned_multipage.pdf"))
spdf.close()

# 4. Real AutoCAD DXF with $INSUNITS=4 (mm), walls, door arc, window, dimension, room labels, and unsupported 3DSOLID
doc = ezdxf.new("R2010")
doc.header["$INSUNITS"] = 4  # millimetres
msp = doc.modelspace()
# Outer box: 10000mm x 8000mm (wall thickness 230mm)
msp.add_lwpolyline([(0,0),(10000,0),(10000,8000),(0,8000)], close=True, dxfattribs={"layer": "A-WALL-EXT"})
msp.add_lwpolyline([(230,230),(9770,230),(9770,7770),(230,7770)], close=True, dxfattribs={"layer": "A-WALL-EXT"})
# Internal vertical wall at x=5000 (thickness 150mm)
msp.add_line((4925, 230), (4925, 7770), dxfattribs={"layer": "A-WALL-INT"})
msp.add_line((5075, 230), (5075, 7770), dxfattribs={"layer": "A-WALL-INT"})
# Internal horizontal wall at y=4000
msp.add_line((230, 3925), (9770, 3925), dxfattribs={"layer": "A-WALL-INT"})
msp.add_line((230, 4075), (9770, 4075), dxfattribs={"layer": "A-WALL-INT"})
# Door swing arc
msp.add_arc(center=(5000, 1500), radius=900, start_angle=0, end_angle=90, dxfattribs={"layer": "A-DOOR"})
# Window lines
msp.add_line((2000, 8000), (3500, 8000), dxfattribs={"layer": "A-WINDOW"})
# Room texts & dimension
msp.add_text("LIVING ROOM", dxfattribs={"layer": "A-TEXT", "height": 250}).set_placement((2500, 2000))
msp.add_text("KITCHEN", dxfattribs={"layer": "A-TEXT", "height": 250}).set_placement((7500, 2000))
msp.add_text("MASTER BEDROOM", dxfattribs={"layer": "A-TEXT", "height": 250}).set_placement((2500, 6000))
msp.add_text("BATHROOM", dxfattribs={"layer": "A-TEXT", "height": 250}).set_placement((7500, 6000))
msp.add_text("10000 mm", dxfattribs={"layer": "A-DIM", "height": 200}).set_placement((5000, -400))
# Unsupported 3D entity (3DFACE) so we verify non-silent reporting
msp.add_3dface([(0, 0, 3000), (10000, 0, 3000), (10000, 8000, 3000), (0, 8000, 3000)], dxfattribs={"layer": "3D-ROOF"})
doc.saveas(os.path.join(out_dir, "plan.dxf"))

# 5. Real SVG floor plan
svg_content = """<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 800" width="1000" height="800">
  <rect x="80" y="80" width="840" height="640" fill="none" stroke="#000" stroke-width="12"/>
  <line x1="500" y1="80" x2="500" y2="720" stroke="#000" stroke-width="8"/>
  <line x1="80" y1="400" x2="920" y2="400" stroke="#000" stroke-width="8"/>
  <text x="240" y="240" font-size="24">LIVING ROOM</text>
  <text x="680" y="240" font-size="24">BEDROOM</text>
  <text x="240" y="560" font-size="24">KITCHEN</text>
  <text x="680" y="560" font-size="24">BATHROOM</text>
</svg>"""
with open(os.path.join(out_dir, "plan.svg"), "w") as f:
    f.write(svg_content)

# 6. Real EPS file
eps_content = """%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 600 450
2 setlinewidth
50 50 moveto 550 50 lineto 550 400 lineto 50 400 lineto closepath stroke
300 50 moveto 300 400 lineto stroke
50 225 moveto 550 225 lineto stroke
/Helvetica findfont 14 scalefont setfont
120 130 moveto (LIVING ROOM) show
380 130 moveto (KITCHEN) show
showpage
"""
with open(os.path.join(out_dir, "plan.eps"), "w") as f:
    f.write(eps_content)

# 7. Real PLT / HPGL file
hpgl_content = "IN;SP1;PU0,0;PD10000,0,10000,8000,0,8000,0,0;PU5000,0;PD5000,8000;PU0,4000;PD10000,4000;PU2000,2000;LBHALL\\x03;"
with open(os.path.join(out_dir, "plan.plt"), "w") as f:
    f.write(hpgl_content)

# 8. Real ISO-10303-21 IFC BIM file (mm units, walls, door, window, spaces, stair, plus IFCROOF unsupported notice)
ifc_content = """ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('plan.ifc','2026-01-01T00:00:00',('Architect'),('BlueSpace'),'IFC2X3','BlueSpace','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCAXIS2PLACEMENT3D(#10,$,$);
#12=IFCLOCALPLACEMENT($,#11);
#20=IFCCARTESIANPOINT((0.,0.));
#21=IFCCARTESIANPOINT((10000.,0.));
#22=IFCPOLYLINE((#20,#21));
#23=IFCSHAPEREPRESENTATION($,'Axis','Curve2D',(#22));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#25=IFCWALLSTANDARDCASE('w1',$,'External South Wall',$,$,#12,#24,$);
#30=IFCCARTESIANPOINT((10000.,0.));
#31=IFCCARTESIANPOINT((10000.,8000.));
#32=IFCPOLYLINE((#30,#31));
#33=IFCSHAPEREPRESENTATION($,'Axis','Curve2D',(#32));
#34=IFCPRODUCTDEFINITIONSHAPE($,$,(#33));
#35=IFCWALLSTANDARDCASE('w2',$,'External East Wall',$,$,#12,#34,$);
#40=IFCCARTESIANPOINT((10000.,8000.));
#41=IFCCARTESIANPOINT((0.,8000.));
#42=IFCPOLYLINE((#40,#41));
#43=IFCSHAPEREPRESENTATION($,'Axis','Curve2D',(#42));
#44=IFCPRODUCTDEFINITIONSHAPE($,$,(#43));
#45=IFCWALLSTANDARDCASE('w3',$,'External North Wall',$,$,#12,#44,$);
#50=IFCCARTESIANPOINT((0.,8000.));
#51=IFCCARTESIANPOINT((0.,0.));
#52=IFCPOLYLINE((#50,#51));
#53=IFCSHAPEREPRESENTATION($,'Axis','Curve2D',(#52));
#54=IFCPRODUCTDEFINITIONSHAPE($,$,(#53));
#55=IFCWALLSTANDARDCASE('w4',$,'External West Wall',$,$,#12,#54,$);
#60=IFCCARTESIANPOINT((5000.,0.));
#61=IFCCARTESIANPOINT((5000.,8000.));
#62=IFCPOLYLINE((#60,#61));
#63=IFCSHAPEREPRESENTATION($,'Axis','Curve2D',(#62));
#64=IFCPRODUCTDEFINITIONSHAPE($,$,(#63));
#65=IFCWALLSTANDARDCASE('w5',$,'Internal Partition',$,$,#12,#64,$);
#70=IFCCARTESIANPOINT((5000.,2500.,0.));
#71=IFCAXIS2PLACEMENT3D(#70,$,$);
#72=IFCLOCALPLACEMENT($,#71);
#73=IFCDOOR('d1',$,'Interior Door',$,$,#72,$,$,2100.,900.);
#80=IFCCARTESIANPOINT((2500.,8000.,0.));
#81=IFCAXIS2PLACEMENT3D(#80,$,$);
#82=IFCLOCALPLACEMENT($,#81);
#83=IFCWINDOW('win1',$,'Front Window',$,$,#82,$,$,1200.,1500.);
#90=IFCCARTESIANPOINT((2500.,4000.,0.));
#91=IFCAXIS2PLACEMENT3D(#90,$,$);
#92=IFCLOCALPLACEMENT($,#91);
#93=IFCSPACE('sp1',$,'101',$,'Living Room',#92,$,'LIVING ROOM',.ELEMENT.,.INTERNAL.,$);
#95=IFCCARTESIANPOINT((7500.,4000.,0.));
#96=IFCAXIS2PLACEMENT3D(#95,$,$);
#97=IFCLOCALPLACEMENT($,#96);
#98=IFCSPACE('sp2',$,'102',$,'Kitchen',#97,$,'KITCHEN',.ELEMENT.,.INTERNAL.,$);
#100=IFCCARTESIANPOINT((8500.,1500.,0.));
#101=IFCAXIS2PLACEMENT3D(#100,$,$);
#102=IFCLOCALPLACEMENT($,#101);
#103=IFCSTAIR('st1',$,'Main Staircase',$,$,#102,$,$,.STRAIGHT_RUN_STAIR.);
#110=IFCROOF('rf1',$,'Pitched Roof',$,$,#12,$,$,.GABLE_ROOF.);
ENDSEC;
END-ISO-10303-21;
"""
with open(os.path.join(out_dir, "plan.ifc"), "w") as f:
    f.write(ifc_content)

# 9. Real-header unsupported proprietary files: DWG (AC1032) & RVT (OLE2) & corrupted
with open(os.path.join(out_dir, "proprietary.dwg"), "wb") as f:
    f.write(b"AC1032" + b"\\x00" * 128)
with open(os.path.join(out_dir, "model.rvt"), "wb") as f:
    f.write(b"\\xd0\\xcf\\x11\\xe0\\xa1\\xb1\\x1a\\xe1" + b"Revit\\x00" * 16)
with open(os.path.join(out_dir, "corrupted.png"), "wb") as f:
    f.write(b"NOT_A_VALID_IMAGE_BYTES_12345")
`;

  await execFileAsync('python3', ['-c', pyScript, tmpDir]);
  return {
    png: path.join(tmpDir, 'plan.png'),
    jpg: path.join(tmpDir, 'plan.jpg'),
    bmp: path.join(tmpDir, 'plan.bmp'),
    webp: path.join(tmpDir, 'plan.webp'),
    tiff: path.join(tmpDir, 'plan.tiff'),
    gif: path.join(tmpDir, 'plan.gif'),
    heic: path.join(tmpDir, 'plan.heic'),
    vectorPdf: path.join(tmpDir, 'vector_plan.pdf'),
    scannedPdf: path.join(tmpDir, 'scanned_multipage.pdf'),
    dxf: path.join(tmpDir, 'plan.dxf'),
    svg: path.join(tmpDir, 'plan.svg'),
    eps: path.join(tmpDir, 'plan.eps'),
    plt: path.join(tmpDir, 'plan.plt'),
    ifc: path.join(tmpDir, 'plan.ifc'),
    dwg: path.join(tmpDir, 'proprietary.dwg'),
    rvt: path.join(tmpDir, 'model.rvt'),
    corrupted: path.join(tmpDir, 'corrupted.png'),
  };
}

async function postLocalImporter(
  endpoint: '/api/local-importer/inspect' | '/api/local-importer/convert',
  filePath: string,
  pageNumber = 1,
  defaultUnit = 'm'
) {
  const bytes = await fs.readFile(filePath);
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      fileName: path.basename(filePath),
      fileBase64: bytes.toString('base64'),
      pageNumber,
      defaultUnit,
    }),
  });
  const json = await res.json();
  return { status: res.status, json };
}

async function runTests() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-local-imp-test-'));
  const app = createApp({
    verifyWorkspaceAuth: async () => ({
      ok: true,
      status: 200,
      code: 'OK',
      role: 'EMPLOYEE',
      accountStatus: 'APPROVED',
    }),
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  BASE_URL = `http://127.0.0.1:${port}`;
  try {
    console.log('1. Checking /api/local-importer/capabilities...');
    const capRes = await fetch(`${BASE_URL}/api/local-importer/capabilities`);
    assert.equal(capRes.status, 200);
    const caps = await capRes.json();
    assert.equal(caps.ok, true);
    assert.equal(caps.apiFree, true);
    assert.equal(caps.engines.opencv, true);
    assert.equal(caps.engines.tesseractOcr, true);
    assert.equal(caps.engines.pymupdf, true);
    assert.equal(caps.engines.shapely, true);
    assert.equal(caps.engines.ezdxf, true);
    assert.equal(caps.engines.pillowHeif, true);
    assert.equal(caps.engines.ghostscript, true);
    assert.equal(caps.engines.nativeIfcParser, true);
    console.log('   OK: All local API-free engines ready (zero paid AI APIs).');

    console.log('2. Generating real floor-plan fixtures across all 17 formats...');
    const fx = await generateRealFloorPlanFixtures(tmpDir);

    // Test PNG full conversion (OpenCV + Tesseract OCR + Shapely)
    console.log('3. Testing PNG residential floor plan conversion (OpenCV + Tesseract + Shapely)...');
    const pngConv = await postLocalImporter('/api/local-importer/convert', fx.png, 1, 'ft');
    assert.equal(pngConv.status, 200, `PNG convert failed: ${JSON.stringify(pngConv.json)}`);
    assert.equal(pngConv.json.ok, true);
    assert.equal(pngConv.json.detectedFormat, 'PNG');
    assert.ok(pngConv.json.previewDataUrl.startsWith('data:image/png;base64,'));
    assert.ok(pngConv.json.model.walls.length >= 4, `Expected >=4 walls from PNG, got ${pngConv.json.model.walls.length}`);
    assert.ok(pngConv.json.model.rooms.length >= 2, `Expected >=2 rooms from PNG, got ${pngConv.json.model.rooms.length}`);
    assert.ok(pngConv.json.model.textLabels.length >= 2, `Expected OCR text labels from PNG`);
    const ocrTexts = pngConv.json.model.textLabels.map((t: { text: string }) => t.text.toUpperCase()).join(' ');
    assert.ok(
      ocrTexts.includes('LIVING') || ocrTexts.includes('KITCHEN') || ocrTexts.includes('BEDROOM'),
      `Expected OCR room names, got: ${ocrTexts}`
    );
    console.log(
      `   OK PNG: ${pngConv.json.model.walls.length} walls, ${pngConv.json.model.rooms.length} rooms, ${pngConv.json.model.openings.length} openings, ${pngConv.json.model.staircases.length} stairs, ${pngConv.json.model.dimensions.length} dims`
    );

    // Test remaining raster image formats: JPG, BMP, WEBP, GIF (static frame), HEIC, TIFF (multi-page)
    console.log('4. Testing JPG, BMP, WEBP, GIF (static frame), HEIC, and multi-page TIFF...');
    for (const [key, expectedFmt] of [
      ['jpg', 'JPEG'],
      ['bmp', 'BMP'],
      ['webp', 'WEBP'],
      ['gif', 'GIF'],
      ['heic', 'HEIC'],
    ] as const) {
      const r = await postLocalImporter('/api/local-importer/inspect', fx[key]);
      assert.equal(r.status, 200, `${key} inspect failed: ${JSON.stringify(r.json)}`);
      assert.equal(r.json.ok, true);
      assert.equal(r.json.detectedFormat, expectedFmt);
      assert.ok(r.json.previewDataUrl.startsWith('data:image/png;base64,'));
    }
    const tiffP2 = await postLocalImporter('/api/local-importer/inspect', fx.tiff, 2);
    assert.equal(tiffP2.status, 200);
    assert.equal(tiffP2.json.detectedFormat, 'TIFF');
    assert.equal(tiffP2.json.pageCount, 2);
    assert.equal(tiffP2.json.pageNumber, 2);
    console.log('   OK: JPG, BMP, WEBP, GIF (frame 0), HEIC, and 2-page TIFF all detected & previewed.');

    // Test Vector PDF & Multi-page Scanned PDF
    console.log('5. Testing native Vector PDF & Multi-Page Scanned PDF...');
    const vpdfConv = await postLocalImporter('/api/local-importer/convert', fx.vectorPdf, 1, 'mm');
    assert.equal(vpdfConv.status, 200);
    assert.equal(vpdfConv.json.detectedFormat, 'PDF');
    assert.equal(vpdfConv.json.isVectorNative, true, 'Vector PDF must preserve native vector mode');
    assert.ok(vpdfConv.json.model.walls.length >= 4, `Expected >=4 vector PDF walls, got ${vpdfConv.json.model.walls.length}`);
    assert.ok(vpdfConv.json.model.textLabels.length >= 3, 'Expected native PDF text labels');

    const spdfConv = await postLocalImporter('/api/local-importer/convert', fx.scannedPdf, 2, 'm');
    assert.equal(spdfConv.status, 200);
    assert.equal(spdfConv.json.detectedFormat, 'PDF');
    assert.equal(spdfConv.json.pageCount, 2);
    assert.equal(spdfConv.json.pageNumber, 2);
    assert.ok(spdfConv.json.model.walls.length >= 4, 'Expected OpenCV walls from scanned PDF page 2');
    console.log(
      `   OK PDF: Vector (${vpdfConv.json.model.walls.length} walls, vectorNative=true) & Scanned 2-page (${spdfConv.json.model.walls.length} walls)`
    );

    // Test DXF (native CAD vectors + $INSUNITS + door swing arc + unsupported 3DSOLID reporting)
    console.log('6. Testing DXF native vector conversion, $INSUNITS, and unsupported 3DSOLID reporting...');
    const dxfConv = await postLocalImporter('/api/local-importer/convert', fx.dxf, 1, 'mm');
    assert.equal(dxfConv.status, 200, `DXF failed: ${JSON.stringify(dxfConv.json)}`);
    assert.equal(dxfConv.json.detectedFormat, 'DXF');
    assert.equal(dxfConv.json.isVectorNative, true);
    assert.ok(dxfConv.json.nativeSpanMeters, 'DXF with $INSUNITS=4 must report nativeSpanMeters');
    assert.ok(dxfConv.json.model.walls.length >= 4, `Expected >=4 DXF walls, got ${dxfConv.json.model.walls.length}`);
    assert.ok(dxfConv.json.model.openings.length >= 1, 'Expected door swing / window detected from DXF');
    const dxfUnsupported = [
      ...(dxfConv.json.unsupportedElements || []),
      ...(dxfConv.json.model.unsupportedElements || []),
    ];
    assert.ok(
      dxfUnsupported.some((u: { entityType: string }) => u.entityType.includes('3DFACE')),
      `Expected 3DFACE reported in unsupportedElements, got: ${JSON.stringify(dxfUnsupported)}`
    );
    console.log(
      `   OK DXF: ${dxfConv.json.model.walls.length} walls, ${dxfConv.json.model.rooms.length} rooms, ${dxfConv.json.model.openings.length} openings, nativeSpan=${dxfConv.json.nativeSpanMeters.widthMeters}m×${dxfConv.json.nativeSpanMeters.heightMeters}m, unsupported=${dxfUnsupported.length}`
    );

    // Test SVG, EPS, PLT/HPGL
    console.log('7. Testing SVG, EPS (Ghostscript), and PLT/HPGL vector formats...');
    const svgConv = await postLocalImporter('/api/local-importer/convert', fx.svg);
    assert.equal(svgConv.status, 200);
    assert.equal(svgConv.json.detectedFormat, 'SVG');
    assert.equal(svgConv.json.isVectorNative, true);
    assert.ok(svgConv.json.model.walls.length >= 4);

    const epsConv = await postLocalImporter('/api/local-importer/convert', fx.eps);
    assert.equal(epsConv.status, 200, `EPS failed: ${JSON.stringify(epsConv.json)}`);
    assert.equal(epsConv.json.detectedFormat, 'EPS');
    assert.ok(epsConv.json.model.walls.length >= 4);

    const pltConv = await postLocalImporter('/api/local-importer/convert', fx.plt);
    assert.equal(pltConv.status, 200, `PLT failed: ${JSON.stringify(pltConv.json)}`);
    assert.equal(pltConv.json.detectedFormat, 'PLT/HPGL');
    assert.equal(pltConv.json.isVectorNative, true);
    assert.ok(pltConv.json.model.walls.length >= 4);
    console.log(
      `   OK Vector: SVG (${svgConv.json.model.walls.length}w), EPS (${epsConv.json.model.walls.length}w), PLT/HPGL (${pltConv.json.model.walls.length}w)`
    );

    // Test IFC BIM format
    console.log('8. Testing IFC BIM STEP conversion (walls, doors, windows, spaces, stairs, unsupported IFCROOF)...');
    const ifcConv = await postLocalImporter('/api/local-importer/convert', fx.ifc);
    assert.equal(ifcConv.status, 200, `IFC failed: ${JSON.stringify(ifcConv.json)}`);
    assert.equal(ifcConv.json.detectedFormat, 'IFC');
    assert.equal(ifcConv.json.isVectorNative, true);
    assert.ok(ifcConv.json.nativeSpanMeters, 'IFC with IFCSIUNIT mm must report nativeSpanMeters');
    assert.ok(ifcConv.json.model.walls.length >= 5, `Expected 5 IFC walls, got ${ifcConv.json.model.walls.length}`);
    assert.ok(ifcConv.json.model.openings.length >= 2, `Expected door & window from IFC`);
    assert.ok(ifcConv.json.model.staircases.length >= 1, `Expected staircase from IFC`);
    console.log(
      `   OK IFC: ${ifcConv.json.model.walls.length} walls, ${ifcConv.json.model.rooms.length} spaces, ${ifcConv.json.model.openings.length} openings, ${ifcConv.json.model.staircases.length} stairs`
    );

    // Test honest error handling for unsupported / incompatible formats (DWG, RVT, corrupted)
    console.log('9. Testing honest errors & suggested alternatives for DWG, RVT, and corrupted files...');
    const dwgRes = await postLocalImporter('/api/local-importer/inspect', fx.dwg);
    assert.equal(dwgRes.status, 422);
    assert.equal(dwgRes.json.ok, false);
    assert.equal(dwgRes.json.detectedFormat, 'DWG');
    assert.ok(Array.isArray(dwgRes.json.suggestions) && dwgRes.json.suggestions.length > 0);

    const rvtRes = await postLocalImporter('/api/local-importer/inspect', fx.rvt);
    assert.equal(rvtRes.status, 422);
    assert.equal(rvtRes.json.ok, false);
    assert.equal(rvtRes.json.detectedFormat, 'RVT');
    assert.ok(Array.isArray(rvtRes.json.suggestions) && rvtRes.json.suggestions.length > 0);

    const badRes = await postLocalImporter('/api/local-importer/inspect', fx.corrupted);
    assert.ok(badRes.status === 400 || badRes.status === 422, `Expected 400/422, got ${badRes.status}`);
    assert.equal(badRes.json.ok, false);
    console.log('   OK: DWG, RVT, and corrupted uploads all return HTTP 4xx with clear error + alternatives.');

    // Test full conversion into editable Blue Space 2D CAD ProjectData (feet, inches, mm & native DXF scale)
    console.log('10. Verifying scale calibration (ft/in/mm + native DXF) & editable 2D CAD ProjectData output...');
    const pngModel = buildModelFromLocalConversion({
      detectedFormat: pngConv.json.detectedFormat,
      pageNumber: 1,
      isVectorNative: false,
      rawModel: pngConv.json.model,
    });
    // Approve all detected entities as user would after review
    pngModel.walls = pngModel.walls.map((w) => ({ ...w, status: 'approved' }));
    pngModel.rooms = pngModel.rooms.map((r) => ({ ...r, status: 'approved' }));
    pngModel.openings = pngModel.openings.map((o) => ({ ...o, status: 'approved' }));

    // Test 2-point scale calibration in feet, inches, and millimetres
    const calFt = computeTwoPointCalibration({
      pointA: { x: 0.1, y: 0.13 },
      pointB: { x: 0.9, y: 0.13 },
      knownDistanceValue: 32,
      unit: 'ft',
      imageWidthPx: pngConv.json.widthPx,
      imageHeightPx: pngConv.json.heightPx,
    });
    assert.equal(calFt.ok, true);

    const calIn = computeTwoPointCalibration({
      pointA: { x: 0.1, y: 0.13 },
      pointB: { x: 0.9, y: 0.13 },
      knownDistanceValue: 384,
      unit: 'in',
      imageWidthPx: pngConv.json.widthPx,
      imageHeightPx: pngConv.json.heightPx,
    });
    assert.equal(calIn.ok, true);

    const calMm = computeTwoPointCalibration({
      pointA: { x: 0.1, y: 0.13 },
      pointB: { x: 0.9, y: 0.13 },
      knownDistanceValue: 9753.6,
      unit: 'mm',
      imageWidthPx: pngConv.json.widthPx,
      imageHeightPx: pngConv.json.heightPx,
    });
    assert.equal(calMm.ok, true);
    if (calFt.ok && calIn.ok && calMm.ok) {
      assert.ok(Math.abs(calFt.calibration.drawingWidthMeters - calIn.calibration.drawingWidthMeters) < 0.05);
      assert.ok(Math.abs(calFt.calibration.drawingWidthMeters - calMm.calibration.drawingWidthMeters) < 0.05);
    }

    // Test native DXF confirmed unit calibration + full ProjectData generation + .bluespace serialization
    const dxfModel = buildModelFromLocalConversion({
      detectedFormat: dxfConv.json.detectedFormat,
      pageNumber: 1,
      isVectorNative: true,
      unsupportedElements: dxfConv.json.unsupportedElements,
      rawModel: dxfConv.json.model,
    });
    dxfModel.walls = dxfModel.walls.map((w) => ({ ...w, status: 'approved' }));
    dxfModel.rooms = dxfModel.rooms.map((r) => ({ ...r, status: 'approved' }));
    dxfModel.openings = dxfModel.openings.map((o) => ({ ...o, status: 'approved' }));

    const nativeCal = createConfirmedNativeUnitCalibration({
      widthMeters: dxfConv.json.nativeSpanMeters.widthMeters,
      heightMeters: dxfConv.json.nativeSpanMeters.heightMeters,
      unit: dxfConv.json.nativeSpanMeters.unit,
      imageWidthPx: dxfConv.json.widthPx,
      imageHeightPx: dxfConv.json.heightPx,
      sourceLabel: 'DXF',
    });
    assert.equal(nativeCal.ok, true);

    if (nativeCal.ok) {
      const built = generateEditable2DProjectFromModel({
        model: dxfModel,
        calibration: nativeCal.calibration,
        metadata: {
          projectName: 'Converted 2BHK DXF Residence',
          drawingType: 'Architectural Floor Plan',
          measurementUnit: 'mm',
          scaleLabel: '1:100',
          defaultCeilingHeightM: 3.0,
          defaultWallThicknessM: 0.15,
          targetFloor: 1,
          importTarget: 'new-project',
          notes: '',
        },
        source: {
          originalFileName: 'plan.dxf',
          mimeType: 'application/dxf',
          selectedPage: 1,
        },
        symbolMappings: loadSymbolMappings(),
        layers: createDefaultDrawingLayers(),
      });

      assert.ok(built.project.customWalls.length >= 4, 'Editable 2D CAD must have customWalls');
      assert.ok(built.project.customWalls.every((w) => (w.thickness ?? 0) >= 0.05), 'Every wall must retain valid thickness');
      assert.ok(built.project.openings.length >= 1, 'Editable 2D CAD must preserve openings');
      const doorOpening = built.project.openings.find((o) => o.kind === 'door');
      if (doorOpening) {
        assert.ok(doorOpening.swingDirection, 'Door opening must preserve swingDirection');
      }

      // Verify full round-trip through BlueSpace native storage schema (used when opening in existing 2D CAD editor)
      const exportedJson = projectStorage.exportNativeBluespace(built.project);
      const parsed = projectStorage.parseImportedJson(exportedJson);
      assert.ok(parsed, 'Round-trip .bluespace import returned null');
      assert.equal(parsed.customWalls.length, built.project.customWalls.length);
      assert.equal(parsed.rooms.length, built.project.rooms.length);
      assert.equal(parsed.openings.length, built.project.openings.length);
      console.log(
        `   OK 2D CAD Schema: ${built.project.customWalls.length} editable walls, ${built.project.rooms.length} rooms, ${built.project.openings.length} openings -> passed .bluespace round-trip!`
      );
    }

    // Step 11: 30 ft × 60 ft Residential Plan Accuracy Validation, Dual-Axis Calibration & Underlay Alignment
    console.log('11. Verifying 30 ft × 60 ft residential plan calibration, regularization, room validation & underlay...');
    const plan30x60 = createEmptyIntermediateModel(1);
    const bx0 = 0.1;
    const bx1 = 0.9; // 0.80 norm = 30 ft (9.144 m)
    const by0 = 0.1;
    const by1 = 0.9; // 0.80 norm = 60 ft (18.288 m)
    const fxNorm = (ftX: number) => bx0 + (ftX / 30) * (bx1 - bx0);
    const fyNorm = (ftY: number) => by0 + (ftY / 60) * (by1 - by0);

    // Outer 30x60 perimeter with slight jitter + duplicate line + internal partitions
    const rawWalls30x60 = [
      { id: 'w-top', x1: bx0, y1: by0, x2: bx1, y2: by0 + 0.002, wallKind: 'external' as const, thicknessMeters: 0.23, confidence: 0.96, status: 'approved' as const, source: 'manual' as const },
      { id: 'w-top-dup', x1: bx0, y1: by0, x2: bx1, y2: by0, wallKind: 'external' as const, thicknessMeters: 0.23, confidence: 0.85, status: 'approved' as const, source: 'ai' as const },
      { id: 'w-right', x1: bx1, y1: by0 + 0.004, x2: bx1, y2: by1, wallKind: 'external' as const, thicknessMeters: 0.23, confidence: 0.96, status: 'approved' as const, source: 'manual' as const },
      { id: 'w-bottom', x1: bx1, y1: by1, x2: bx0, y2: by1, wallKind: 'external' as const, thicknessMeters: 0.23, confidence: 0.96, status: 'approved' as const, source: 'manual' as const },
      { id: 'w-left', x1: bx0, y1: by1, x2: bx0, y2: by0, wallKind: 'external' as const, thicknessMeters: 0.23, confidence: 0.96, status: 'approved' as const, source: 'manual' as const },
      // Internal partitions matching 30x60 layout
      { id: 'w-h1', x1: bx0, y1: fyNorm(15), x2: bx1, y2: fyNorm(15), wallKind: 'internal' as const, thicknessMeters: 0.15, confidence: 0.94, status: 'approved' as const, source: 'manual' as const },
      { id: 'w-h2', x1: bx0, y1: fyNorm(25), x2: bx1, y2: fyNorm(25), wallKind: 'internal' as const, thicknessMeters: 0.15, confidence: 0.94, status: 'approved' as const, source: 'manual' as const },
      { id: 'w-h3', x1: bx0, y1: fyNorm(43), x2: bx1, y2: fyNorm(43), wallKind: 'internal' as const, thicknessMeters: 0.15, confidence: 0.94, status: 'approved' as const, source: 'manual' as const },
      { id: 'w-v1', x1: fxNorm(15), y1: by0, x2: fxNorm(15), y2: fyNorm(15), wallKind: 'internal' as const, thicknessMeters: 0.15, confidence: 0.94, status: 'approved' as const, source: 'manual' as const },
      { id: 'w-v2', x1: fxNorm(12), y1: fyNorm(15), x2: fxNorm(12), y2: fyNorm(25), wallKind: 'internal' as const, thicknessMeters: 0.15, confidence: 0.94, status: 'approved' as const, source: 'manual' as const },
      { id: 'w-v3', x1: fxNorm(20), y1: fyNorm(15), x2: fxNorm(20), y2: fyNorm(25), wallKind: 'internal' as const, thicknessMeters: 0.15, confidence: 0.94, status: 'approved' as const, source: 'manual' as const },
      { id: 'w-v4', x1: fxNorm(16), y1: fyNorm(43), x2: fxNorm(16), y2: by1, wallKind: 'internal' as const, thicknessMeters: 0.15, confidence: 0.94, status: 'approved' as const, source: 'manual' as const },
    ];

    const dedup30 = deduplicateAndClassifyWallCandidates(rawWalls30x60);
    assert.ok(dedup30.removedDuplicatesCount >= 1, 'Duplicate perimeter wall must be removed');
    const reg30 = regularizeWallGeometry(dedup30.walls);
    assert.equal(reg30.floatingWallsCount, 0, 'Connected 30x60 wall network must have 0 floating walls');
    plan30x60.walls = reg30.walls;

    const makeRoom = (
      id: string,
      name: string,
      roomType: 'bedroom' | 'kitchen' | 'utility' | 'living' | 'bathroom' | 'balcony' | 'hall',
      xFt0: number,
      yFt0: number,
      xFt1: number,
      yFt1: number
    ) => {
      const wFt = xFt1 - xFt0;
      const hFt = yFt1 - yFt0;
      const x0 = fxNorm(xFt0);
      const y0 = fyNorm(yFt0);
      const x1 = fxNorm(xFt1);
      const y1 = fyNorm(yFt1);
      return {
        id,
        name,
        roomType,
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
        polygon: [
          { x: x0, y: y0 },
          { x: x1, y: y0 },
          { x: x1, y: y1 },
          { x: x0, y: y1 },
        ],
        labelledWidthMeters: Number((wFt * 0.3048).toFixed(3)),
        labelledHeightMeters: Number((hFt * 0.3048).toFixed(3)),
        labelledDimensionText: `${wFt}'-0" x ${hFt}'-0"`,
        confidence: 0.95,
        status: 'approved' as const,
        source: 'manual' as const,
      };
    };

    plan30x60.rooms = [
      makeRoom('r-bed1', 'Master Bedroom', 'bedroom', 0, 0, 15, 15),
      makeRoom('r-bed2', 'Bedroom 2', 'bedroom', 15, 0, 30, 15),
      makeRoom('r-kit', 'Kitchen', 'kitchen', 0, 15, 12, 25),
      makeRoom('r-pooja', 'Pooja Room', 'hall', 12, 15, 20, 20),
      makeRoom('r-wash', 'Wash Area', 'utility', 12, 20, 20, 25),
      makeRoom('r-t1', 'Attached Toilet', 'bathroom', 20, 15, 30, 20),
      makeRoom('r-t2', 'Common Toilet', 'bathroom', 20, 20, 30, 25),
      makeRoom('r-liv', 'Living / Dining', 'living', 0, 25, 22, 43),
      makeRoom('r-stair', 'Staircase', 'hall', 22, 25, 30, 43),
      makeRoom('r-ver', 'Verandah', 'balcony', 0, 43, 16, 60),
      makeRoom('r-park', 'Car Parking', 'utility', 16, 43, 30, 60),
    ];
    plan30x60.openings = [
      { id: 'op-d1', kind: 'door', x: fxNorm(15), y: fyNorm(15), widthNorm: 0.08, rotationDeg: 0, swingDirection: 'left-in', confidence: 0.92, status: 'approved', source: 'manual' },
      { id: 'op-w1', kind: 'window', x: fxNorm(7.5), y: by0, widthNorm: 0.12, rotationDeg: 0, confidence: 0.92, status: 'approved', source: 'manual' },
    ];
    plan30x60.columns = [
      { id: 'col-1', label: 'C1', x: bx0, y: by0, widthNorm: 0.02, heightNorm: 0.01, confidence: 0.95, status: 'approved', source: 'manual' },
    ];
    plan30x60.staircases = [
      { id: 'st-1', x: fxNorm(22), y: fyNorm(25), widthNorm: fxNorm(30) - fxNorm(22), heightNorm: fyNorm(43) - fyNorm(25), rotationDeg: 0, label: 'Staircase', confidence: 0.93, status: 'approved', source: 'manual' },
    ];

    const bounds30x60 = computeBuildingFootprintBounds(plan30x60.walls, plan30x60.rooms);
    assert.ok(bounds30x60, '30x60 building footprint bounds must be detected');
    const dualCal = computeDualAxisSiteCalibration({
      knownWidthValue: 30,
      knownHeightValue: 60,
      unit: 'ft',
      imageWidthPx: 1200,
      imageHeightPx: 2400,
      buildingBoundsNorm: bounds30x60!,
    });
    assert.equal(dualCal.ok, true, 'Dual-axis 30x60 ft calibration must succeed');

    if (dualCal.ok) {
      const reportValid = evaluateReconstructionCompleteness(plan30x60, dualCal.calibration, 'Architectural Floor Plan');
      assert.equal(reportValid.metrics.overallDimensionStatus, 'validated');
      assert.equal(reportValid.metrics.validatedRoomsCount, 11, 'All 11 labelled rooms must match calibrated geometry');
      assert.equal(reportValid.metrics.mismatchedRoomsCount, 0);
      assert.equal(reportValid.blockers.length, 0);

      // Verify strict rejection when overall dimensions are wrong (>5% off target 30x60 ft)
      const wrongCal = {
        ...dualCal.calibration,
        calibratedSiteWidthMeters: 12.0, // ~39.4 ft instead of 30 ft
        targetSiteWidthMeters: 9.144,
      };
      const reportWrong = evaluateReconstructionCompleteness(plan30x60, wrongCal, 'Architectural Floor Plan');
      assert.equal(reportWrong.metrics.overallDimensionStatus, 'mismatch');
      assert.equal(reportWrong.status, 'incomplete', 'Incorrect overall dimensions must block acceptance');
      assert.ok(reportWrong.blockers.some((b) => b.toLowerCase().includes('overall calibrated site dimensions')));

      // Verify honesty rule: uncertain geometry caps accuracy below 100%
      const uncertainModel = {
        ...plan30x60,
        columns: [{ ...plan30x60.columns[0], status: 'uncertain' as const }],
      };
      const reportUncertain = evaluateReconstructionCompleteness(uncertainModel, dualCal.calibration, 'Architectural Floor Plan');
      assert.ok(reportUncertain.score < 100, `Expected score < 100 with uncertain item, got ${reportUncertain.score}`);

      // Verify exact 30 ft × 60 ft output project + pixel-aligned locked reference underlay
      const built30x60 = generateEditable2DProjectFromModel({
        model: plan30x60,
        calibration: dualCal.calibration,
        metadata: {
          projectName: '30x60 Reference Residence',
          drawingType: 'Architectural Floor Plan',
          measurementUnit: 'ft',
          scaleLabel: '1:100',
          defaultCeilingHeightM: 3.0,
          defaultWallThicknessM: 0.23,
          targetFloor: 1,
          importTarget: 'new-project',
          notes: '',
        },
        source: {
          originalFileName: 'reference_30x60.png',
          mimeType: 'image/png',
          selectedPage: 1,
        },
        referenceOverlay: {
          dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          widthPx: 1200,
          heightPx: 2400,
          opacity: 0.35,
          visible: true,
        },
        symbolMappings: loadSymbolMappings(),
        layers: createDefaultDrawingLayers(),
      });
      assert.equal(built30x60.project.site.units, 'ft');
      assert.equal(built30x60.project.site.length, 30, 'Calibrated site length must equal 30 ft');
      assert.equal(built30x60.project.site.width, 60, 'Calibrated site width must equal 60 ft');
      assert.equal(built30x60.project.rooms.length, 11, 'All 11 rooms must be preserved');
      const overlay30 = built30x60.project.aiDrawingImport?.referenceOverlay;
      assert.ok(overlay30?.visible, 'Original drawing underlay must be visible and preserved');
      assert.ok((overlay30?.offsetXMeters ?? 0) < 0, 'Underlay X offset must account for left margin');
      assert.ok((overlay30?.offsetYMeters ?? 0) < 0, 'Underlay Y offset must account for top margin');
      console.log('   OK 30×60 ft Accuracy: exact 30 ft × 60 ft site, 11/11 validated rooms, rejected wrong scale, pixel-aligned underlay.');
    }

    console.log('\nALL LOCAL INTELLIGENT ARCHITECTURAL CONVERSION TESTS PASSED!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
