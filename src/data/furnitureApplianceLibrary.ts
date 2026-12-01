import { FurnitureCategoryId, FurnitureKind } from '../types/design';

export type FurnitureMountType = 'floor' | 'wall' | 'countertop';

export interface FurnitureLibraryCategory {
  id: FurnitureCategoryId;
  label: string;
  shortLabel: string;
  icon: string;
  description: string;
}

export interface FurnitureCatalogItem {
  kind: FurnitureKind;
  label: string;
  shortLabel: string;
  category: FurnitureCategoryId;
  /** Real-world default width in meters */
  defaultWidth: number;
  /** Real-world default depth in meters */
  defaultDepth: number;
  /** Real-world default height in meters */
  defaultHeight: number;
  /** Default vertical elevation above the floor slab in meters */
  defaultElevationZ: number;
  mountType: FurnitureMountType;
  icon: string;
  defaultColor: string;
  description: string;
  keywords: string[];
}

export const FURNITURE_LIBRARY_CATEGORIES: FurnitureLibraryCategory[] = [
  {
    id: 'bedroom',
    label: 'Bedroom Furniture',
    shortLabel: 'Bedroom',
    icon: 'bed',
    description: 'Double & single beds, wardrobes, nightstands, dressing tables',
  },
  {
    id: 'living',
    label: 'Living Room & Seating',
    shortLabel: 'Living',
    icon: 'weekend',
    description: 'Sofas, L-sectionals, lounge chairs, coffee tables, TV consoles',
  },
  {
    id: 'dining',
    label: 'Dining & Chairs',
    shortLabel: 'Dining',
    icon: 'table_restaurant',
    description: 'Dining table sets, dining chairs, ergonomic office seating',
  },
  {
    id: 'storage',
    label: 'Cabinets & Storage',
    shortLabel: 'Storage',
    icon: 'door_sliding',
    description: 'Wardrobes, wall kitchen cabinets, kitchen islands, bookshelves',
  },
  {
    id: 'kitchen',
    label: 'Kitchen & Appliances',
    shortLabel: 'Kitchen',
    icon: 'kitchen',
    description: 'Refrigerators, microwave ovens, dishwashers, stoves, chimneys, RO',
  },
  {
    id: 'laundry-bath',
    label: 'Laundry & Bathroom',
    shortLabel: 'Bath & Laundry',
    icon: 'local_laundry_service',
    description: 'Washing machines, dryers, geysers, vanities, WCs, bathtubs',
  },
  {
    id: 'climate-utilities',
    label: 'AC, TV & Climate',
    shortLabel: 'AC & Electronics',
    icon: 'ac_unit',
    description: 'Split ACs, wall smart TVs, tower air coolers & purifiers',
  },
  {
    id: 'office',
    label: 'Study & Home Office',
    shortLabel: 'Study / Office',
    icon: 'desk',
    description: 'Study desks, office chairs, shelving units',
  },
];

export const FURNITURE_CATALOG: FurnitureCatalogItem[] = [
  // ── BEDROOM ──────────────────────────────────────────────────────────
  {
    kind: 'bed',
    label: 'Queen / King Bed',
    shortLabel: 'King Bed',
    category: 'bedroom',
    defaultWidth: 2.0,
    defaultDepth: 2.1,
    defaultHeight: 1.05,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'bed',
    defaultColor: '#5c3d28',
    description: 'Platform double bed with upholstered headboard, mattress, duvet & pillows',
    keywords: ['bed', 'queen', 'king', 'double bed', 'master bedroom', 'mattress'],
  },
  {
    kind: 'single-bed',
    label: 'Single Bed',
    shortLabel: 'Single Bed',
    category: 'bedroom',
    defaultWidth: 1.05,
    defaultDepth: 2.0,
    defaultHeight: 0.95,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'single_bed',
    defaultColor: '#6b4c35',
    description: 'Compact single bed with wooden frame, headboard & pillow',
    keywords: ['single bed', 'kids bed', 'guest bed', 'bedroom', 'cot'],
  },
  {
    kind: 'bedside-table',
    label: 'Bedside Nightstand',
    shortLabel: 'Nightstand',
    category: 'bedroom',
    defaultWidth: 0.52,
    defaultDepth: 0.44,
    defaultHeight: 0.56,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'night_shelter',
    defaultColor: '#6d4c33',
    description: 'Two-drawer bedside table with brushed brass pulls and table lamp',
    keywords: ['nightstand', 'side table', 'bedside', 'drawer', 'bedroom'],
  },
  {
    kind: 'dressing-table',
    label: 'Dressing Table & Mirror',
    shortLabel: 'Dresser',
    category: 'bedroom',
    defaultWidth: 1.05,
    defaultDepth: 0.48,
    defaultHeight: 1.68,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'dresser',
    defaultColor: '#6b4c35',
    description: 'Vanity dresser with drawers, full mirror panel and padded stool',
    keywords: ['dressing table', 'dresser', 'mirror', 'bedroom', 'makeup'],
  },

  // ── LIVING ROOM ──────────────────────────────────────────────────────
  {
    kind: 'sofa',
    label: '3-Seater Sofa & Coffee Table',
    shortLabel: 'Sofa Set',
    category: 'living',
    defaultWidth: 2.2,
    defaultDepth: 1.5,
    defaultHeight: 0.85,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'weekend',
    defaultColor: '#334155',
    description: 'Upholstered 3-seater couch with throw pillows and marble coffee table',
    keywords: ['sofa', 'couch', 'living room', 'settee', 'seating', 'lounge'],
  },
  {
    kind: 'l-sofa',
    label: 'L-Shaped Sectional Sofa',
    shortLabel: 'L-Sofa',
    category: 'living',
    defaultWidth: 2.8,
    defaultDepth: 2.1,
    defaultHeight: 0.86,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'chair',
    defaultColor: '#475569',
    description: 'Corner sectional sofa with chaise lounge and accent cushions',
    keywords: ['l-sofa', 'sectional', 'corner sofa', 'chaise', 'living room'],
  },
  {
    kind: 'armchair',
    label: 'Accent Lounge Armchair',
    shortLabel: 'Armchair',
    category: 'living',
    defaultWidth: 0.85,
    defaultDepth: 0.84,
    defaultHeight: 0.84,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'chair_alt',
    defaultColor: '#854d0e',
    description: 'Upholstered accent armchair with angled timber legs and lumbar pillow',
    keywords: ['armchair', 'chair', 'lounge chair', 'recliner', 'living'],
  },
  {
    kind: 'coffee-table',
    label: 'Center Coffee Table',
    shortLabel: 'Coffee Table',
    category: 'living',
    defaultWidth: 1.2,
    defaultDepth: 0.65,
    defaultHeight: 0.42,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'table_bar',
    defaultColor: '#e2e8f0',
    description: 'Low-profile marble-top center table with powder-coated steel frame',
    keywords: ['coffee table', 'center table', 'teapoy', 'living room'],
  },
  {
    kind: 'tv-unit',
    label: 'TV Console & Smart TV',
    shortLabel: 'TV Unit',
    category: 'living',
    defaultWidth: 0.5,
    defaultDepth: 2.0,
    defaultHeight: 1.48,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'tv',
    defaultColor: '#5c3d28',
    description: 'Media credenza cabinet with 55" widescreen OLED smart television',
    keywords: ['tv', 'television', 'tv unit', 'entertainment', 'console', 'media'],
  },

  // ── DINING & CHAIRS ──────────────────────────────────────────────────
  {
    kind: 'dining-table',
    label: 'Dining Table Set (6-Seater)',
    shortLabel: 'Dining Set',
    category: 'dining',
    defaultWidth: 1.8,
    defaultDepth: 1.05,
    defaultHeight: 0.78,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'table_restaurant',
    defaultColor: '#5c3d28',
    description: 'Solid-wood dining table with steel legs and matching upholstered chairs',
    keywords: ['dining', 'dining table', 'table', 'chairs', 'eat', 'dining room'],
  },
  {
    kind: 'dining-chair',
    label: 'Dining Chair',
    shortLabel: 'Chair',
    category: 'dining',
    defaultWidth: 0.48,
    defaultDepth: 0.5,
    defaultHeight: 0.88,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'event_seat',
    defaultColor: '#5c3d28',
    description: 'Single wooden dining chair with upholstered seat cushion',
    keywords: ['chair', 'dining chair', 'seat', 'stool'],
  },
  {
    kind: 'office-chair',
    label: 'Ergonomic Office Chair',
    shortLabel: 'Office Chair',
    category: 'dining',
    defaultWidth: 0.64,
    defaultDepth: 0.64,
    defaultHeight: 1.08,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'chair',
    defaultColor: '#1e293b',
    description: 'Swivel mesh task chair with 5-star caster base, armrests & headrest',
    keywords: ['office chair', 'chair', 'study chair', 'swivel', 'ergonomic'],
  },

  // ── STORAGE & CABINETS ───────────────────────────────────────────────
  {
    kind: 'wardrobe',
    label: 'Wardrobe / Cupboard',
    shortLabel: 'Wardrobe',
    category: 'storage',
    defaultWidth: 1.8,
    defaultDepth: 0.62,
    defaultHeight: 2.2,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'door_sliding',
    defaultColor: '#6b4c35',
    description: '3-door architectural wardrobe with metallic handles and plinth base',
    keywords: ['wardrobe', 'closet', 'cupboard', 'almirah', 'cabinet', 'bedroom'],
  },
  {
    kind: 'kitchen-cabinet',
    label: 'Wall Kitchen Cabinet',
    shortLabel: 'Wall Cabinet',
    category: 'storage',
    defaultWidth: 1.5,
    defaultDepth: 0.36,
    defaultHeight: 0.72,
    defaultElevationZ: 1.48,
    mountType: 'wall',
    icon: 'shelves',
    defaultColor: '#cbd5e1',
    description: 'Overhead modular kitchen wall cabinet with glazed/laminate shutters',
    keywords: ['kitchen cabinet', 'cabinet', 'overhead', 'modular kitchen', 'cupboard'],
  },
  {
    kind: 'kitchen-island',
    label: 'Kitchen Island Counter',
    shortLabel: 'Island',
    category: 'storage',
    defaultWidth: 1.8,
    defaultDepth: 0.9,
    defaultHeight: 0.9,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'countertops',
    defaultColor: '#334155',
    description: 'Freestanding quartz-top kitchen island with base storage drawers',
    keywords: ['kitchen island', 'island', 'breakfast counter', 'kitchen cabinet'],
  },
  {
    kind: 'bookshelf',
    label: 'Tall Bookshelf / Display Unit',
    shortLabel: 'Bookshelf',
    category: 'storage',
    defaultWidth: 1.0,
    defaultDepth: 0.34,
    defaultHeight: 1.95,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'book_2',
    defaultColor: '#5c3d28',
    description: '5-tier open architectural bookcase with framed sides and lower cabinet',
    keywords: ['bookshelf', 'bookcase', 'shelf', 'rack', 'storage', 'study'],
  },

  // ── KITCHEN & APPLIANCES ─────────────────────────────────────────────
  {
    kind: 'kitchen-counter',
    label: 'Kitchen Base Counter & Sink',
    shortLabel: 'Kitchen Counter',
    category: 'kitchen',
    defaultWidth: 0.85,
    defaultDepth: 3.0,
    defaultHeight: 0.9,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'countertops',
    defaultColor: '#334155',
    description: 'Modular base cabinets, stone countertop, 4-burner hob & SS sink basin',
    keywords: ['kitchen', 'kitchen counter', 'kitchen cabinet', 'sink', 'countertop'],
  },
  {
    kind: 'refrigerator',
    label: 'Double-Door Refrigerator',
    shortLabel: 'Fridge',
    category: 'kitchen',
    defaultWidth: 0.78,
    defaultDepth: 0.74,
    defaultHeight: 1.82,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'kitchen',
    defaultColor: '#94a3b8',
    description: 'Brushed stainless-steel double-door fridge with water dispenser & handles',
    keywords: ['refrigerator', 'fridge', 'freezer', 'appliance', 'kitchen'],
  },
  {
    kind: 'microwave-oven',
    label: 'Microwave Oven',
    shortLabel: 'Microwave',
    category: 'kitchen',
    defaultWidth: 0.54,
    defaultDepth: 0.42,
    defaultHeight: 0.32,
    defaultElevationZ: 0.9,
    mountType: 'countertop',
    icon: 'microwave',
    defaultColor: '#1e293b',
    description: 'Countertop convection microwave oven with smoked glass door & LED display',
    keywords: ['microwave', 'oven', 'otg', 'appliance', 'kitchen'],
  },
  {
    kind: 'dishwasher',
    label: 'Under-Counter Dishwasher',
    shortLabel: 'Dishwasher',
    category: 'kitchen',
    defaultWidth: 0.6,
    defaultDepth: 0.6,
    defaultHeight: 0.85,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'dishwasher_gen',
    defaultColor: '#cbd5e1',
    description: 'Stainless-steel freestanding / under-counter dishwasher with digital strip',
    keywords: ['dishwasher', 'kitchen', 'appliance', 'washer'],
  },
  {
    kind: 'gas-stove',
    label: '4-Burner Cooking Range / Hob',
    shortLabel: 'Gas Stove',
    category: 'kitchen',
    defaultWidth: 0.76,
    defaultDepth: 0.54,
    defaultHeight: 0.12,
    defaultElevationZ: 0.9,
    mountType: 'countertop',
    icon: 'local_fire_department',
    defaultColor: '#0f172a',
    description: 'Tempered-glass 4-burner gas hob with brass burners and rotary knobs',
    keywords: ['stove', 'gas stove', 'hob', 'cooktop', 'burner', 'kitchen'],
  },
  {
    kind: 'chimney-hood',
    label: 'Kitchen Chimney Hood',
    shortLabel: 'Chimney',
    category: 'kitchen',
    defaultWidth: 0.9,
    defaultDepth: 0.5,
    defaultHeight: 0.78,
    defaultElevationZ: 1.62,
    mountType: 'wall',
    icon: 'air',
    defaultColor: '#334155',
    description: 'Wall-mounted T-shape stainless kitchen exhaust chimney with LED lights',
    keywords: ['chimney', 'hood', 'exhaust', 'kitchen', 'appliance'],
  },
  {
    kind: 'water-purifier',
    label: 'RO Water Purifier',
    shortLabel: 'RO Purifier',
    category: 'kitchen',
    defaultWidth: 0.36,
    defaultDepth: 0.24,
    defaultHeight: 0.52,
    defaultElevationZ: 1.4,
    mountType: 'wall',
    icon: 'water_drop',
    defaultColor: '#f8fafc',
    description: 'Wall-mounted RO + UV water purifier with translucent storage tank & tap',
    keywords: ['water purifier', 'ro', 'filter', 'aquaguard', 'kitchen', 'appliance'],
  },

  // ── LAUNDRY & BATHROOM ───────────────────────────────────────────────
  {
    kind: 'washing-machine',
    label: 'Front-Load Washing Machine',
    shortLabel: 'Washer',
    category: 'laundry-bath',
    defaultWidth: 0.6,
    defaultDepth: 0.62,
    defaultHeight: 0.85,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'local_laundry_service',
    defaultColor: '#e2e8f0',
    description: 'Front-load automatic washer with glass porthole drum, dial & detergent tray',
    keywords: ['washing machine', 'washer', 'laundry', 'utility', 'appliance'],
  },
  {
    kind: 'dryer',
    label: 'Tumble Clothes Dryer',
    shortLabel: 'Dryer',
    category: 'laundry-bath',
    defaultWidth: 0.6,
    defaultDepth: 0.62,
    defaultHeight: 0.85,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'dry_cleaning',
    defaultColor: '#cbd5e1',
    description: 'Heat-pump front-load tumble dryer with tinted door and digital panel',
    keywords: ['dryer', 'clothes dryer', 'laundry', 'utility', 'appliance'],
  },
  {
    kind: 'geyser',
    label: 'Storage Water Heater / Geyser',
    shortLabel: 'Geyser',
    category: 'laundry-bath',
    defaultWidth: 0.38,
    defaultDepth: 0.38,
    defaultHeight: 0.62,
    defaultElevationZ: 1.85,
    mountType: 'wall',
    icon: 'water_heater',
    defaultColor: '#f1f5f9',
    description: 'Wall-mounted 25L vertical electric geyser with temp dial & inlet/outlet pipes',
    keywords: ['geyser', 'water heater', 'boiler', 'hot water', 'bathroom', 'appliance'],
  },
  {
    kind: 'vanity',
    label: 'Bathroom Vanity & Mirror',
    shortLabel: 'Vanity',
    category: 'laundry-bath',
    defaultWidth: 1.2,
    defaultDepth: 0.6,
    defaultHeight: 1.85,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'bathroom',
    defaultColor: '#5c3d28',
    description: 'Countertop washbasin cabinet with chrome faucet and backlit wall mirror',
    keywords: ['vanity', 'washbasin', 'sink', 'bathroom', 'mirror'],
  },
  {
    kind: 'wc-toilet',
    label: 'Western WC Toilet',
    shortLabel: 'WC Toilet',
    category: 'laundry-bath',
    defaultWidth: 0.42,
    defaultDepth: 0.68,
    defaultHeight: 0.78,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'wc',
    defaultColor: '#f8fafc',
    description: 'One-piece ceramic western commode with cistern tank and chrome flush',
    keywords: ['toilet', 'wc', 'commode', 'bathroom', 'sanitary'],
  },
  {
    kind: 'bathtub',
    label: 'Freestanding Bathtub',
    shortLabel: 'Bathtub',
    category: 'laundry-bath',
    defaultWidth: 1.7,
    defaultDepth: 0.8,
    defaultHeight: 0.6,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'bathtub',
    defaultColor: '#f8fafc',
    description: 'Acrylic freestanding soaking tub with chrome floor-mount mixer spout',
    keywords: ['bathtub', 'tub', 'bath', 'bathroom', 'spa'],
  },

  // ── CLIMATE & ELECTRONICS ────────────────────────────────────────────
  {
    kind: 'split-ac',
    label: 'Split AC Indoor Unit',
    shortLabel: 'Split AC',
    category: 'climate-utilities',
    defaultWidth: 1.05,
    defaultDepth: 0.24,
    defaultHeight: 0.31,
    defaultElevationZ: 2.25,
    mountType: 'wall',
    icon: 'ac_unit',
    defaultColor: '#f8fafc',
    description: 'Wall-mounted 1.5T inverter split air conditioner with louver & temp LED',
    keywords: ['ac', 'air conditioner', 'split ac', 'hvac', 'cooling', 'appliance'],
  },
  {
    kind: 'smart-tv',
    label: 'Wall-Mounted Smart TV (55")',
    shortLabel: 'Wall TV',
    category: 'climate-utilities',
    defaultWidth: 1.24,
    defaultDepth: 0.08,
    defaultHeight: 0.72,
    defaultElevationZ: 1.15,
    mountType: 'wall',
    icon: 'connected_tv',
    defaultColor: '#0f172a',
    description: 'Slim-bezel wall-mounted 4K OLED television with bracket & soundbar',
    keywords: ['tv', 'smart tv', 'television', 'wall tv', 'oled', 'living', 'appliance'],
  },
  {
    kind: 'air-cooler',
    label: 'Air Purifier / Tower Cooler',
    shortLabel: 'Air Cooler',
    category: 'climate-utilities',
    defaultWidth: 0.42,
    defaultDepth: 0.42,
    defaultHeight: 1.05,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'mode_fan',
    defaultColor: '#e2e8f0',
    description: 'Floor-standing HEPA air purifier / tower air cooler with intake grille',
    keywords: ['cooler', 'air cooler', 'air purifier', 'fan', 'climate', 'appliance'],
  },

  // ── STUDY & HOME OFFICE ──────────────────────────────────────────────
  {
    kind: 'desk',
    label: 'Study / Office Desk',
    shortLabel: 'Study Desk',
    category: 'office',
    defaultWidth: 1.4,
    defaultDepth: 0.7,
    defaultHeight: 0.76,
    defaultElevationZ: 0,
    mountType: 'floor',
    icon: 'desk',
    defaultColor: '#5c3d28',
    description: 'Workstation desk with side pedestal drawers, monitor display & laptop',
    keywords: ['desk', 'study table', 'office desk', 'workstation', 'computer'],
  },
];

export const FURNITURE_MAP: Record<FurnitureKind, FurnitureCatalogItem> = FURNITURE_CATALOG.reduce(
  (acc, item) => {
    acc[item.kind] = item;
    return acc;
  },
  {} as Record<FurnitureKind, FurnitureCatalogItem>
);

export const FURNITURE_BY_CATEGORY: Record<FurnitureCategoryId, FurnitureCatalogItem[]> =
  FURNITURE_LIBRARY_CATEGORIES.reduce((acc, cat) => {
    acc[cat.id] = FURNITURE_CATALOG.filter((item) => item.category === cat.id);
    return acc;
  }, {} as Record<FurnitureCategoryId, FurnitureCatalogItem[]>);

export function searchFurnitureApplianceLibrary(
  query: string,
  category: FurnitureCategoryId | 'all' = 'all'
): FurnitureCatalogItem[] {
  const q = query.trim().toLowerCase();
  return FURNITURE_CATALOG.filter((item) => {
    if (category !== 'all' && item.category !== category) return false;
    if (!q) return true;
    const hay = [
      item.label,
      item.shortLabel,
      item.kind,
      item.kind.replace(/-/g, ' '),
      item.category,
      item.mountType,
      item.description,
      ...item.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return q.split(/\s+/).every((tok) => hay.includes(tok));
  });
}

export function getFurnitureEffectiveHeight(item: { kind: FurnitureKind; height?: number }): number {
  if (typeof item.height === 'number' && Number.isFinite(item.height) && item.height >= 0.05) {
    return item.height;
  }
  return FURNITURE_MAP[item.kind]?.defaultHeight ?? 0.85;
}

export function getFurnitureEffectiveElevationZ(item: {
  kind: FurnitureKind;
  elevationZ?: number;
}): number {
  if (typeof item.elevationZ === 'number' && Number.isFinite(item.elevationZ) && item.elevationZ >= 0) {
    return item.elevationZ;
  }
  return FURNITURE_MAP[item.kind]?.defaultElevationZ ?? 0;
}
