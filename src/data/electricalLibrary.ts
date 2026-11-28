import { CatalogueCategory, ManufacturerReference, ProductCatalogueItem } from '../types/catalogue';
import { CircuitId, ElectricalItemType, ElectricalPoint } from '../types/design';

export type ElectricalLibraryCategoryId =
  | 'switches-and-accessories'
  | 'lighting'
  | 'fans-and-ventilation'
  | 'distribution-and-protection'
  | 'wires-and-cables'
  | 'earthing-and-safety'
  | 'conduits-and-wiring-accessories'
  | 'appliances-and-equipment'
  | 'low-voltage-and-smart-systems'
  | 'electrical-panels-and-equipment';

export type ElectricalSymbolKind =
  | 'switch_1m'
  | 'switch_multi'
  | 'switch_bell'
  | 'fan_regulator'
  | 'dimmer'
  | 'switch_2way'
  | 'switch_intermediate'
  | 'indicator'
  | 'socket_standard'
  | 'socket_power'
  | 'socket_usb'
  | 'modular_plate'
  | 'modular_box'
  | 'led_bulb'
  | 'led_panel'
  | 'led_downlight'
  | 'led_spotlight'
  | 'led_strip'
  | 'tube_batten'
  | 'pendant_light'
  | 'wall_light'
  | 'outdoor_light'
  | 'emergency_light'
  | 'sensor_light'
  | 'ceiling_fan'
  | 'bldc_fan'
  | 'exhaust_fan'
  | 'wall_fan'
  | 'pedestal_fan'
  | 'mcb'
  | 'rccb'
  | 'isolator'
  | 'db'
  | 'changeover'
  | 'spd'
  | 'fuse'
  | 'wire_single'
  | 'cable_multi'
  | 'wire_earth'
  | 'cable_data'
  | 'earth_electrode'
  | 'earth_pit'
  | 'earth_busbar'
  | 'lightning_arrester'
  | 'earth_clamp'
  | 'conduit'
  | 'junction_box'
  | 'cable_tray'
  | 'cable_accessory'
  | 'geyser'
  | 'air_conditioner'
  | 'refrigerator'
  | 'washing_machine'
  | 'microwave'
  | 'induction'
  | 'water_purifier'
  | 'doorbell'
  | 'cctv'
  | 'wifi_router'
  | 'tv_point'
  | 'pir_sensor'
  | 'smart_switch'
  | 'thermostat'
  | 'smoke_detector'
  | 'fire_panel'
  | 'data_outlet'
  | 'video_door_phone'
  | 'meter_1ph'
  | 'meter_3ph'
  | 'panel'
  | 'capacitor_bank'
  | 'contactor_relay'
  | 'timer'
  | 'busbar'
  | 'motor_starter'
  | 'vfd';

export interface ElectricalLibraryCategory {
  id: ElectricalLibraryCategoryId;
  order: number;
  name: string;
  shortName: string;
  accentColor: string;
}

export interface ElectricalLibraryItem {
  id: string;
  name: string;
  categoryId: ElectricalLibraryCategoryId;
  category: string;
  /** Canonical ElectricalItemType preserved for 3D Viewport, wiring rules, and room breakdown compatibility */
  itemType: ElectricalItemType;
  symbol: ElectricalSymbolKind;
  shortCode: string;
  defaultWattage: number;
  defaultMountHeight: number;
  defaultCircuit: CircuitId;
  unit: string;
  catalogueCategories: CatalogueCategory[];
  searchKeywords: string[];
}

export const GENERIC_COMPANY_LABEL = 'Generic / Unbranded';

export const ELECTRICAL_LIBRARY_CATEGORIES: ElectricalLibraryCategory[] = [
  {
    id: 'switches-and-accessories',
    order: 1,
    name: 'Switches and Accessories',
    shortName: 'Switches',
    accentColor: '#38BDF8',
  },
  {
    id: 'lighting',
    order: 2,
    name: 'Lighting',
    shortName: 'Lighting',
    accentColor: '#FACC15',
  },
  {
    id: 'fans-and-ventilation',
    order: 3,
    name: 'Fans and Ventilation',
    shortName: 'Fans',
    accentColor: '#2DD4BF',
  },
  {
    id: 'distribution-and-protection',
    order: 4,
    name: 'Distribution and Protection',
    shortName: 'Distribution',
    accentColor: '#60A5FA',
  },
  {
    id: 'wires-and-cables',
    order: 5,
    name: 'Wires and Cables',
    shortName: 'Wires',
    accentColor: '#F97316',
  },
  {
    id: 'earthing-and-safety',
    order: 6,
    name: 'Earthing and Safety',
    shortName: 'Earthing',
    accentColor: '#22C55E',
  },
  {
    id: 'conduits-and-wiring-accessories',
    order: 7,
    name: 'Conduits and Wiring Accessories',
    shortName: 'Conduits',
    accentColor: '#94A3B8',
  },
  {
    id: 'appliances-and-equipment',
    order: 8,
    name: 'Appliances and Equipment',
    shortName: 'Appliances',
    accentColor: '#FB923C',
  },
  {
    id: 'low-voltage-and-smart-systems',
    order: 9,
    name: 'Low-Voltage and Smart Systems',
    shortName: 'Smart / LV',
    accentColor: '#C084FC',
  },
  {
    id: 'electrical-panels-and-equipment',
    order: 10,
    name: 'Electrical Panels and Equipment',
    shortName: 'Panels',
    accentColor: '#818CF8',
  },
];

export const ELECTRICAL_LIBRARY_CATEGORY_MAP: Record<
  ElectricalLibraryCategoryId,
  ElectricalLibraryCategory
> = Object.fromEntries(
  ELECTRICAL_LIBRARY_CATEGORIES.map((c) => [c.id, c])
) as Record<ElectricalLibraryCategoryId, ElectricalLibraryCategory>;

function makeItem(
  categoryId: ElectricalLibraryCategoryId,
  id: string,
  name: string,
  itemType: ElectricalItemType,
  symbol: ElectricalSymbolKind,
  shortCode: string,
  defaultWattage: number,
  defaultMountHeight: number,
  defaultCircuit: CircuitId,
  unit: string,
  catalogueCategories: CatalogueCategory[],
  searchKeywords: string[]
): ElectricalLibraryItem {
  return {
    id,
    name,
    categoryId,
    category: ELECTRICAL_LIBRARY_CATEGORY_MAP[categoryId].name,
    itemType,
    symbol,
    shortCode,
    defaultWattage,
    defaultMountHeight,
    defaultCircuit,
    unit,
    catalogueCategories,
    searchKeywords,
  };
}

export const ELECTRICAL_LIBRARY_ITEMS: ElectricalLibraryItem[] = [
  // 1. Switches and Accessories (19)
  makeItem('switches-and-accessories', '1-module-switch', '1-module switch', 'switch', 'switch_1m', 'SW1', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['1m', '1 module', '1-module', 'switch', 'modular']),
  makeItem('switches-and-accessories', '2-module-switch', '2-module switch', 'switchboard', 'switch_multi', 'SW2', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['2m', '2 module', '2-module', 'switch', 'modular']),
  makeItem('switches-and-accessories', '3-module-switch', '3-module switch', 'switchboard', 'switch_multi', 'SW3', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['3m', '3 module', '3-module', 'switch', 'modular']),
  makeItem('switches-and-accessories', '4-module-switch', '4-module switch', 'switchboard', 'switch_multi', 'SW4', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['4m', '4 module', '4-module', 'switch', 'modular']),
  makeItem('switches-and-accessories', '6-module-switch', '6-module switch', 'switchboard', 'switch_multi', 'SW6', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['6m', '6 module', '6-module', 'switch', 'modular']),
  makeItem('switches-and-accessories', 'bell-push-switch', 'Bell push switch', 'switch', 'switch_bell', 'BP', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['bell push', 'bell', 'push switch']),
  makeItem('switches-and-accessories', 'fan-regulator', 'Fan regulator', 'switch', 'fan_regulator', 'REG', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['regulator', 'fan regulator', 'step regulator']),
  makeItem('switches-and-accessories', 'dimmer-switch', 'Dimmer switch', 'switch', 'dimmer', 'DIM', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['dimmer', 'light dimmer']),
  makeItem('switches-and-accessories', '1-way-switch', '1-way switch', 'switch', 'switch_1m', 'S1W', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['1 way', '1-way', 'one way', 'switch']),
  makeItem('switches-and-accessories', '2-way-switch', '2-way switch', 'switch', 'switch_2way', 'S2W', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['2 way', '2-way', 'two way', 'switch']),
  makeItem('switches-and-accessories', 'intermediate-switch', 'Intermediate switch', 'switch', 'switch_intermediate', 'SINT', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['intermediate', 'switch']),
  makeItem('switches-and-accessories', 'indicator', 'Indicator', 'switch', 'indicator', 'IND', 1, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['indicator', 'neon indicator', 'pilot lamp']),
  makeItem('switches-and-accessories', '5a-socket', '5A socket', 'socket_5a', 'socket_standard', 'SK5', 100, 0.45, 'CKT-L2 (Bedrooms)', 'Nos', ['Sockets', 'Switches'], ['5a', '6a', 'socket', 'outlet']),
  makeItem('switches-and-accessories', '6a-socket', '6A socket', 'socket_5a', 'socket_standard', 'SK6', 120, 0.45, 'CKT-L2 (Bedrooms)', 'Nos', ['Sockets', 'Switches'], ['6a', 'socket', 'outlet']),
  makeItem('switches-and-accessories', '16a-socket', '16A socket', 'socket_16a', 'socket_power', 'SK16', 1000, 0.45, 'CKT-P2 (Power 16A)', 'Nos', ['Sockets', 'Switches'], ['16a', '20a', 'power socket', 'socket']),
  makeItem('switches-and-accessories', 'universal-socket', 'Universal socket', 'socket_5a', 'socket_standard', 'SKU', 150, 0.45, 'CKT-L2 (Bedrooms)', 'Nos', ['Sockets', 'Switches'], ['universal', 'international', 'multi pin', 'socket']),
  makeItem('switches-and-accessories', 'usb-socket', 'USB socket', 'usb_outlet', 'socket_usb', 'USB', 25, 0.9, 'CKT-L2 (Bedrooms)', 'Nos', ['Sockets', 'Switches'], ['usb', 'charger', 'type-c', 'socket']),
  makeItem('switches-and-accessories', 'modular-switch-plates', 'Modular switch plates', 'switchboard', 'modular_plate', 'PLT', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['plate', 'cover plate', 'switch plate', 'frame', 'modular']),
  makeItem('switches-and-accessories', 'modular-boxes', 'Modular boxes', 'switchboard', 'modular_box', 'BOX', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Conduits & Accessories', 'Switches'], ['modular box', 'metal box', 'gi box', 'surface box']),

  // 2. Lighting (15)
  makeItem('lighting', 'led-bulb', 'LED bulb', 'led_light', 'led_bulb', 'LB', 12, 2.7, 'CKT-L1 (Lighting)', 'Nos', ['LED Bulbs'], ['led bulb', 'bulb', 'lamp', 'b22', 'e27']),
  makeItem('lighting', 'led-panel-light', 'LED panel light', 'panel_light', 'led_panel', 'PL', 18, 2.9, 'CKT-L1 (Lighting)', 'Nos', ['LED Panels'], ['panel', 'led panel', 'slim panel', 'recessed']),
  makeItem('lighting', 'led-downlight', 'LED downlight', 'spotlight', 'led_downlight', 'DL', 12, 2.9, 'CKT-L1 (Lighting)', 'Nos', ['LED Downlights'], ['downlight', 'down light', 'recessed']),
  makeItem('lighting', 'led-spotlight', 'LED spotlight', 'spotlight', 'led_spotlight', 'SP', 7, 2.9, 'CKT-L1 (Lighting)', 'Nos', ['LED Downlights'], ['spot', 'spotlight', 'cob', 'accent']),
  makeItem('lighting', 'led-strip-light', 'LED strip light', 'strip_light', 'led_strip', 'ST', 24, 2.8, 'CKT-L2 (Bedrooms)', 'm', ['LED Strips'], ['strip', 'rope', 'profile', 'led strip']),
  makeItem('lighting', 'tube-light', 'Tube light', 'led_light', 'tube_batten', 'TL', 20, 2.5, 'CKT-L1 (Lighting)', 'Nos', ['LED Battens', 'LED Bulbs'], ['tube', 'tubelight', 't5', 't8', 'batten']),
  makeItem('lighting', 'batten-light', 'Batten light', 'led_light', 'tube_batten', 'BT', 20, 2.5, 'CKT-L1 (Lighting)', 'Nos', ['LED Battens'], ['batten', 'led batten']),
  makeItem('lighting', 'ceiling-light', 'Ceiling light', 'panel_light', 'led_panel', 'CL', 18, 2.9, 'CKT-L1 (Lighting)', 'Nos', ['LED Panels', 'LED Downlights', 'LED Bulbs'], ['ceiling light', 'surface light', 'flush']),
  makeItem('lighting', 'cove-light', 'Cove light', 'strip_light', 'led_strip', 'CV', 20, 2.85, 'CKT-L2 (Bedrooms)', 'm', ['LED Strips'], ['cove', 'strip', 'indirect']),
  makeItem('lighting', 'pendant-light', 'Pendant light', 'chandelier', 'pendant_light', 'PD', 35, 2.6, 'CKT-L2 (Bedrooms)', 'Nos', ['LED Bulbs', 'LED Downlights'], ['pendant', 'hanging', 'chandelier']),
  makeItem('lighting', 'wall-light', 'Wall light', 'led_light', 'wall_light', 'WL', 12, 2.1, 'CKT-L1 (Lighting)', 'Nos', ['LED Bulbs', 'LED Downlights'], ['wall light', 'sconce', 'up down', 'mirror light']),
  makeItem('lighting', 'outdoor-light', 'Outdoor light', 'led_light', 'outdoor_light', 'OL', 30, 2.4, 'CKT-L2 (Bedrooms)', 'Nos', ['LED Bulbs', 'LED Downlights'], ['outdoor', 'flood', 'bulkhead', 'weatherproof', 'ip65', 'street']),
  makeItem('lighting', 'garden-light', 'Garden light', 'led_light', 'outdoor_light', 'GL', 15, 0.9, 'CKT-L2 (Bedrooms)', 'Nos', ['LED Bulbs', 'LED Downlights'], ['garden', 'bollard', 'landscape', 'spike']),
  makeItem('lighting', 'emergency-light', 'Emergency light', 'led_light', 'emergency_light', 'EL', 10, 2.4, 'CKT-L2 (Bedrooms)', 'Nos', ['LED Bulbs', 'LED Battens'], ['emergency', 'inverter', 'backup', 'exit']),
  makeItem('lighting', 'motion-sensor-light', 'Motion sensor light', 'led_light', 'sensor_light', 'MSL', 15, 2.6, 'CKT-L2 (Bedrooms)', 'Nos', ['LED Bulbs', 'LED Downlights', 'LED Panels'], ['motion', 'sensor', 'radar', 'pir']),

  // 3. Fans and Ventilation (7)
  makeItem('fans-and-ventilation', 'ceiling-fan', 'Ceiling fan', 'ceiling_fan', 'ceiling_fan', 'CF', 75, 2.8, 'CKT-L1 (Lighting)', 'Nos', ['Fans'], ['ceiling fan', 'fan', '1200mm', 'sweep']),
  makeItem('fans-and-ventilation', 'bldc-ceiling-fan', 'BLDC ceiling fan', 'ceiling_fan', 'bldc_fan', 'BLDC', 32, 2.8, 'CKT-L1 (Lighting)', 'Nos', ['Fans'], ['bldc', 'brushless', 'energy saver', 'ceiling fan', 'remote']),
  makeItem('fans-and-ventilation', 'exhaust-fan', 'Exhaust fan', 'exhaust_fan', 'exhaust_fan', 'EF', 45, 2.3, 'CKT-L2 (Bedrooms)', 'Nos', ['Fans'], ['exhaust', 'ventilator', 'kitchen fan', 'bathroom fan']),
  makeItem('fans-and-ventilation', 'wall-fan', 'Wall fan', 'exhaust_fan', 'wall_fan', 'WF', 55, 2.1, 'CKT-L1 (Lighting)', 'Nos', ['Fans'], ['wall fan', 'wall mounted']),
  makeItem('fans-and-ventilation', 'ventilation-fan', 'Ventilation fan', 'exhaust_fan', 'exhaust_fan', 'VF', 40, 2.3, 'CKT-L2 (Bedrooms)', 'Nos', ['Fans'], ['ventilation', 'ventilator', 'inline', 'exhaust']),
  makeItem('fans-and-ventilation', 'pedestal-fan', 'Pedestal fan', 'ceiling_fan', 'pedestal_fan', 'PF', 60, 1.2, 'CKT-L2 (Bedrooms)', 'Nos', ['Fans'], ['pedestal', 'stand fan', 'table fan']),
  makeItem('fans-and-ventilation', 'decorative-ceiling-fan', 'Decorative ceiling fan', 'ceiling_fan', 'ceiling_fan', 'DCF', 75, 2.8, 'CKT-L1 (Lighting)', 'Nos', ['Fans'], ['decorative', 'designer', 'underlight', 'ceiling fan']),

  // 4. Distribution and Protection (12)
  makeItem('distribution-and-protection', 'sp-mcb', 'SP MCB', 'distribution_board', 'mcb', 'MCB1', 0, 1.5, 'CKT-L1 (Lighting)', 'Nos', ['MCBs'], ['sp mcb', 'single pole', '1p', 'mcb']),
  makeItem('distribution-and-protection', 'dp-mcb', 'DP MCB', 'distribution_board', 'mcb', 'MCB2', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['MCBs'], ['dp mcb', 'double pole', '2p', 'mcb']),
  makeItem('distribution-and-protection', 'tp-mcb', 'TP MCB', 'distribution_board', 'mcb', 'MCB3', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['MCBs'], ['tp mcb', 'triple pole', '3p', 'mcb']),
  makeItem('distribution-and-protection', 'tpn-mcb', 'TPN MCB', 'distribution_board', 'mcb', 'MCB4', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['MCBs'], ['tpn', 'fp', '4p', 'four pole', 'mcb']),
  makeItem('distribution-and-protection', 'rccb', 'RCCB', 'distribution_board', 'rccb', 'RCCB', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['RCCBs & RCBOs'], ['rccb', 'elcb', '30ma', '100ma', 'residual']),
  makeItem('distribution-and-protection', 'rcbo', 'RCBO', 'distribution_board', 'rccb', 'RCBO', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['RCCBs & RCBOs'], ['rcbo', 'residual']),
  makeItem('distribution-and-protection', 'isolator', 'Isolator', 'distribution_board', 'isolator', 'ISO', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['MCBs', 'Distribution Boards'], ['isolator', 'disconnector']),
  makeItem('distribution-and-protection', 'main-switch', 'Main switch', 'distribution_board', 'isolator', 'MSW', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['Distribution Boards', 'MCBs'], ['main switch', 'switch disconnector', 'incomer']),
  makeItem('distribution-and-protection', 'distribution-board-db', 'Distribution board (DB)', 'distribution_board', 'db', 'DB', 0, 1.5, 'CKT-L1 (Lighting)', 'Nos', ['Distribution Boards'], ['distribution board', 'db', 'spn', 'tpn', 'enclosure']),
  makeItem('distribution-and-protection', 'changeover-switch', 'Changeover switch', 'distribution_board', 'changeover', 'COS', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['Distribution Boards', 'MCBs'], ['changeover', 'change over', 'ats', 'manual changeover']),
  makeItem('distribution-and-protection', 'spd', 'SPD', 'distribution_board', 'spd', 'SPD', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['MCBs', 'RCCBs & RCBOs', 'Earthing Accessories'], ['spd', 'surge', 'arrester']),
  makeItem('distribution-and-protection', 'fuse-unit', 'Fuse unit', 'distribution_board', 'fuse', 'FUSE', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['MCBs', 'Distribution Boards'], ['fuse', 'hrc', 'kitkat', 'fuse holder']),

  // 5. Wires and Cables (10)
  makeItem('wires-and-cables', 'single-core-copper-wire', 'Single-core copper wire', 'switch', 'wire_single', 'W1C', 0, 2.7, 'CKT-L1 (Lighting)', 'm', ['Cables & Wires'], ['single core', 'house wire', 'copper wire', '1.0', '1.5', '2.5', '4.0']),
  makeItem('wires-and-cables', 'multi-core-copper-cable', 'Multi-core copper cable', 'switch', 'cable_multi', 'WMC', 0, 2.7, 'CKT-P2 (Power 16A)', 'm', ['Cables & Wires'], ['multi core', 'multicore', '2 core', '3 core', '4 core', 'cable']),
  makeItem('wires-and-cables', 'flexible-wire', 'Flexible wire', 'switch', 'wire_single', 'WFLX', 0, 2.4, 'CKT-L2 (Bedrooms)', 'm', ['Cables & Wires'], ['flexible', 'flex', 'copper']),
  makeItem('wires-and-cables', 'wires-earth-wire', 'Earth wire', 'earthing_point', 'wire_earth', 'WE', 0, 0.5, 'CKT-L1 (Lighting)', 'm', ['Cables & Wires', 'Earthing Accessories'], ['earth wire', 'green', 'pe', 'ground']),
  makeItem('wires-and-cables', 'fr-wire', 'FR wire', 'switch', 'wire_single', 'WFR', 0, 2.7, 'CKT-L1 (Lighting)', 'm', ['Cables & Wires'], ['fr ', 'flame retardant', 'fr-lsh', 'house wire']),
  makeItem('wires-and-cables', 'frls-wire', 'FRLS wire', 'switch', 'wire_single', 'FRLS', 0, 2.7, 'CKT-L1 (Lighting)', 'm', ['Cables & Wires'], ['frls', 'frlsh', 'low smoke', 'zhfr']),
  makeItem('wires-and-cables', 'armoured-cable', 'Armoured cable', 'switch', 'cable_multi', 'ARM', 0, 0.6, 'CKT-P2 (Power 16A)', 'm', ['Cables & Wires'], ['armoured', 'armored', 'xlpe', 'ug cable']),
  makeItem('wires-and-cables', 'cat6-cable', 'CAT6 cable', 'usb_outlet', 'cable_data', 'CAT6', 0, 2.6, 'CKT-L2 (Bedrooms)', 'm', ['Cables & Wires'], ['cat6', 'cat 6', 'lan', 'ethernet', 'utp']),
  makeItem('wires-and-cables', 'coaxial-cable', 'Coaxial cable', 'usb_outlet', 'cable_data', 'COAX', 0, 2.6, 'CKT-L2 (Bedrooms)', 'm', ['Cables & Wires'], ['coaxial', 'rg6', 'rg11', 'tv cable']),
  makeItem('wires-and-cables', 'telephone-cable', 'Telephone cable', 'usb_outlet', 'cable_data', 'TELC', 0, 2.6, 'CKT-L2 (Bedrooms)', 'm', ['Cables & Wires'], ['telephone', 'pair', 'intercom', 'tele']),

  // 6. Earthing and Safety (7)
  makeItem('earthing-and-safety', 'earth-electrode', 'Earth electrode', 'earthing_point', 'earth_electrode', 'EE', 0, 0.2, 'CKT-P2 (Power 16A)', 'Nos', ['Earthing Accessories'], ['electrode', 'copper rod', 'gi pipe', 'chemical earthing']),
  makeItem('earthing-and-safety', 'earth-pit', 'Earth pit', 'earthing_point', 'earth_pit', 'EP', 0, 0.1, 'CKT-P2 (Power 16A)', 'Nos', ['Earthing Accessories'], ['earth pit', 'pit cover', 'chamber', 'earthing']),
  makeItem('earthing-and-safety', 'earth-busbar', 'Earth busbar', 'earthing_point', 'earth_busbar', 'EBB', 0, 1.4, 'CKT-P2 (Power 16A)', 'Nos', ['Earthing Accessories'], ['earth busbar', 'earth bar', 'copper bar']),
  makeItem('earthing-and-safety', 'earthing-earth-wire', 'Earth wire', 'earthing_point', 'wire_earth', 'EW', 0, 0.3, 'CKT-P2 (Power 16A)', 'm', ['Earthing Accessories', 'Cables & Wires'], ['earth wire', 'earthing strip', 'copper strip']),
  makeItem('earthing-and-safety', 'lightning-arrester', 'Lightning arrester', 'earthing_point', 'lightning_arrester', 'LA', 0, 3.0, 'CKT-P2 (Power 16A)', 'Nos', ['Earthing Accessories'], ['lightning', 'arrester', 'ese', 'spike']),
  makeItem('earthing-and-safety', 'surge-protection-device', 'Surge protection device', 'distribution_board', 'spd', 'SPD', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['Earthing Accessories', 'MCBs', 'RCCBs & RCBOs'], ['surge', 'spd', 'protection']),
  makeItem('earthing-and-safety', 'earth-clamp', 'Earth clamp', 'earthing_point', 'earth_clamp', 'EC', 0, 0.3, 'CKT-P2 (Power 16A)', 'Nos', ['Earthing Accessories'], ['clamp', 'earth clamp', 'u-bolt', 'connector']),

  // 7. Conduits and Wiring Accessories (11)
  makeItem('conduits-and-wiring-accessories', 'pvc-conduit', 'PVC conduit', 'switch', 'conduit', 'PVC', 0, 2.7, 'CKT-L1 (Lighting)', 'm', ['Conduits & Accessories'], ['pvc conduit', 'pvc pipe', 'rigid conduit', '20mm', '25mm']),
  makeItem('conduits-and-wiring-accessories', 'flexible-conduit', 'Flexible conduit', 'switch', 'conduit', 'FCND', 0, 2.7, 'CKT-L1 (Lighting)', 'm', ['Conduits & Accessories'], ['flexible conduit', 'corrugated', 'flex pipe']),
  makeItem('conduits-and-wiring-accessories', 'metal-conduit', 'Metal conduit', 'switch', 'conduit', 'MCND', 0, 2.7, 'CKT-P2 (Power 16A)', 'm', ['Conduits & Accessories'], ['metal conduit', 'ms conduit', 'gi conduit', 'steel conduit']),
  makeItem('conduits-and-wiring-accessories', 'pvc-junction-box', 'PVC junction box', 'switch', 'junction_box', 'JB', 0, 2.6, 'CKT-L1 (Lighting)', 'Nos', ['Conduits & Accessories'], ['junction box', 'circular box', 'deep box', 'pvc box']),
  makeItem('conduits-and-wiring-accessories', 'inspection-box', 'Inspection box', 'switch', 'junction_box', 'IB', 0, 2.6, 'CKT-L1 (Lighting)', 'Nos', ['Conduits & Accessories'], ['inspection', 'pull box', 'draw box']),
  makeItem('conduits-and-wiring-accessories', 'modular-concealed-box', 'Modular concealed box', 'switchboard', 'modular_box', 'MCB-X', 0, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Conduits & Accessories', 'Switches'], ['concealed box', 'modular box', 'gi concealed', 'metal box']),
  makeItem('conduits-and-wiring-accessories', 'cable-tray', 'Cable tray', 'switch', 'cable_tray', 'CT', 0, 2.8, 'CKT-P2 (Power 16A)', 'm', ['Conduits & Accessories'], ['cable tray', 'perforated', 'ladder tray']),
  makeItem('conduits-and-wiring-accessories', 'cable-trunking', 'Cable trunking', 'switch', 'cable_tray', 'TRK', 0, 2.6, 'CKT-L1 (Lighting)', 'm', ['Conduits & Accessories'], ['trunking', 'casing', 'capping', 'raceway']),
  makeItem('conduits-and-wiring-accessories', 'cable-gland', 'Cable gland', 'switch', 'cable_accessory', 'GLD', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['Conduits & Accessories'], ['gland', 'pg gland', 'brass gland', 'nylon gland']),
  makeItem('conduits-and-wiring-accessories', 'cable-tie', 'Cable tie', 'switch', 'cable_accessory', 'TIE', 0, 2.4, 'CKT-L1 (Lighting)', 'Nos', ['Conduits & Accessories'], ['cable tie', 'zip tie', 'nylon tie']),
  makeItem('conduits-and-wiring-accessories', 'saddles-and-clamps', 'Saddles and clamps', 'switch', 'cable_accessory', 'SDL', 0, 2.7, 'CKT-L1 (Lighting)', 'Nos', ['Conduits & Accessories'], ['saddle', 'clamp', 'spacer bar', 'clip']),

  // 8. Appliances and Equipment (12)
  makeItem('appliances-and-equipment', 'geyser', 'Geyser', 'geyser', 'geyser', 'GY', 2000, 1.9, 'CKT-P2 (Power 16A)', 'Nos', ['Electrical Appliances'], ['geyser', 'water heater', 'storage heater', 'instant']),
  makeItem('appliances-and-equipment', 'air-conditioner', 'Air conditioner', 'split_ac', 'air_conditioner', 'AC', 1800, 2.2, 'CKT-P2 (Power 16A)', 'Nos', ['Electrical Appliances'], ['air conditioner', 'ac', 'split ac', 'inverter ac']),
  makeItem('appliances-and-equipment', 'refrigerator', 'Refrigerator', 'refrigerator', 'refrigerator', 'RF', 350, 0.45, 'CKT-P1 (Kitchen)', 'Nos', ['Electrical Appliances'], ['refrigerator', 'fridge']),
  makeItem('appliances-and-equipment', 'washing-machine', 'Washing machine', 'appliance', 'washing_machine', 'WM', 1200, 0.9, 'CKT-P2 (Power 16A)', 'Nos', ['Electrical Appliances'], ['washing machine', 'washer', 'laundry']),
  makeItem('appliances-and-equipment', 'microwave', 'Microwave', 'appliance', 'microwave', 'MW', 1200, 1.1, 'CKT-P1 (Kitchen)', 'Nos', ['Electrical Appliances'], ['microwave', 'oven', 'otg']),
  makeItem('appliances-and-equipment', 'induction-cooktop', 'Induction cooktop', 'appliance', 'induction', 'IND-C', 2000, 1.0, 'CKT-P1 (Kitchen)', 'Nos', ['Electrical Appliances'], ['induction', 'cooktop', 'hob']),
  makeItem('appliances-and-equipment', 'water-purifier', 'Water purifier', 'appliance', 'water_purifier', 'WP', 60, 1.4, 'CKT-P1 (Kitchen)', 'Nos', ['Electrical Appliances'], ['water purifier', 'ro', 'uv']),
  makeItem('appliances-and-equipment', 'doorbell', 'Doorbell', 'appliance', 'doorbell', 'DBEL', 10, 2.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches', 'Electrical Appliances'], ['doorbell', 'door bell', 'ding dong', 'chime']),
  makeItem('appliances-and-equipment', 'cctv-camera', 'CCTV camera', 'appliance', 'cctv', 'CCTV', 15, 2.6, 'CKT-L2 (Bedrooms)', 'Nos', ['Electrical Appliances'], ['cctv', 'camera', 'dome', 'bullet', 'security']),
  makeItem('appliances-and-equipment', 'wi-fi-access-point', 'Wi-Fi access point', 'usb_outlet', 'wifi_router', 'WAP', 15, 2.7, 'CKT-L2 (Bedrooms)', 'Nos', ['Electrical Appliances', 'Sockets'], ['wifi', 'wi-fi', 'access point', 'ap']),
  makeItem('appliances-and-equipment', 'router', 'Router', 'usb_outlet', 'wifi_router', 'RTR', 18, 1.5, 'CKT-L2 (Bedrooms)', 'Nos', ['Electrical Appliances', 'Sockets'], ['router', 'modem', 'broadband']),
  makeItem('appliances-and-equipment', 'television-point', 'Television point', 'socket_5a', 'tv_point', 'TV', 150, 1.1, 'CKT-L2 (Bedrooms)', 'Nos', ['Sockets', 'Switches', 'Electrical Appliances'], ['tv', 'television', 'coax', 'antenna']),

  // 9. Low-Voltage and Smart Systems (10)
  makeItem('low-voltage-and-smart-systems', 'pir-motion-sensor', 'PIR motion sensor', 'switch', 'pir_sensor', 'PIR', 5, 2.6, 'CKT-L2 (Bedrooms)', 'Nos', ['Switches', 'LED Downlights'], ['pir', 'motion sensor', 'occupancy', 'sensor']),
  makeItem('low-voltage-and-smart-systems', 'smart-switch', 'Smart switch', 'switch', 'smart_switch', 'SMW', 5, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['smart switch', 'wifi switch', 'touch switch', 'iot']),
  makeItem('low-voltage-and-smart-systems', 'smart-relay', 'Smart relay', 'switch', 'smart_switch', 'SMR', 5, 1.2, 'CKT-L1 (Lighting)', 'Nos', ['Switches'], ['smart relay', 'automation', 'module']),
  makeItem('low-voltage-and-smart-systems', 'thermostat', 'Thermostat', 'switch', 'thermostat', 'THM', 5, 1.4, 'CKT-P2 (Power 16A)', 'Nos', ['Switches', 'Electrical Appliances'], ['thermostat', 'hvac', 'temperature']),
  makeItem('low-voltage-and-smart-systems', 'smoke-detector', 'Smoke detector', 'led_light', 'smoke_detector', 'SMD', 3, 2.9, 'CKT-L2 (Bedrooms)', 'Nos', ['Electrical Appliances'], ['smoke', 'detector', 'fire']),
  makeItem('low-voltage-and-smart-systems', 'heat-detector', 'Heat detector', 'led_light', 'smoke_detector', 'HTD', 3, 2.9, 'CKT-L2 (Bedrooms)', 'Nos', ['Electrical Appliances'], ['heat detector', 'fire']),
  makeItem('low-voltage-and-smart-systems', 'fire-alarm-panel', 'Fire alarm panel', 'distribution_board', 'fire_panel', 'FAP', 50, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['Distribution Boards', 'Electrical Appliances'], ['fire alarm', 'facp', 'panel']),
  makeItem('low-voltage-and-smart-systems', 'data-outlet', 'Data outlet', 'usb_outlet', 'data_outlet', 'RJ45', 0, 0.45, 'CKT-L2 (Bedrooms)', 'Nos', ['Sockets', 'Switches'], ['rj45', 'data', 'lan', 'information outlet', 'cat6']),
  makeItem('low-voltage-and-smart-systems', 'telephone-outlet', 'Telephone outlet', 'usb_outlet', 'data_outlet', 'RJ11', 0, 0.45, 'CKT-L2 (Bedrooms)', 'Nos', ['Sockets', 'Switches'], ['rj11', 'telephone', 'tel jack']),
  makeItem('low-voltage-and-smart-systems', 'video-door-phone', 'Video door phone', 'appliance', 'video_door_phone', 'VDP', 15, 1.4, 'CKT-L1 (Lighting)', 'Nos', ['Electrical Appliances', 'Switches'], ['video door', 'vdp', 'intercom']),

  // 10. Electrical Panels and Equipment (10)
  makeItem('electrical-panels-and-equipment', 'single-phase-meter', 'Single-phase meter', 'distribution_board', 'meter_1ph', 'M1P', 0, 1.6, 'CKT-P2 (Power 16A)', 'Nos', ['Distribution Boards', 'MCBs'], ['single phase', '1 phase', 'energy meter', 'kwh meter']),
  makeItem('electrical-panels-and-equipment', 'three-phase-meter', 'Three-phase meter', 'distribution_board', 'meter_3ph', 'M3P', 0, 1.6, 'CKT-P2 (Power 16A)', 'Nos', ['Distribution Boards', 'MCBs'], ['three phase', '3 phase', 'energy meter', 'kwh meter']),
  makeItem('electrical-panels-and-equipment', 'electrical-panel', 'Electrical panel', 'distribution_board', 'panel', 'PNL', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['Distribution Boards'], ['electrical panel', 'lt panel', 'mcc', 'pcc', 'panel']),
  makeItem('electrical-panels-and-equipment', 'capacitor-bank', 'Capacitor bank', 'distribution_board', 'capacitor_bank', 'CAP', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['Distribution Boards', 'MCBs'], ['capacitor', 'apfc', 'kvar']),
  makeItem('electrical-panels-and-equipment', 'contactor', 'Contactor', 'distribution_board', 'contactor_relay', 'CNT', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['MCBs', 'Distribution Boards'], ['contactor', 'power contactor']),
  makeItem('electrical-panels-and-equipment', 'relay', 'Relay', 'distribution_board', 'contactor_relay', 'RLY', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['MCBs', 'Distribution Boards'], ['relay', 'overload', 'auxiliary']),
  makeItem('electrical-panels-and-equipment', 'timer', 'Timer', 'distribution_board', 'timer', 'TMR', 0, 1.5, 'CKT-L2 (Bedrooms)', 'Nos', ['MCBs', 'Switches'], ['timer', 'time switch', 'astronomical']),
  makeItem('electrical-panels-and-equipment', 'busbar', 'Busbar', 'distribution_board', 'busbar', 'BUS', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['Distribution Boards', 'Earthing Accessories'], ['busbar', 'bus bar', 'chamber', 'comb']),
  makeItem('electrical-panels-and-equipment', 'motor-starter', 'Motor starter', 'distribution_board', 'motor_starter', 'DOL', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['MCBs', 'Distribution Boards'], ['motor starter', 'dol', 'star delta', 'starter']),
  makeItem('electrical-panels-and-equipment', 'vfd', 'VFD', 'distribution_board', 'vfd', 'VFD', 0, 1.5, 'CKT-P2 (Power 16A)', 'Nos', ['Distribution Boards', 'Electrical Appliances'], ['vfd', 'drive', 'variable frequency', 'inverter drive']),
];

export const ELECTRICAL_LIBRARY_BY_ID: Record<string, ElectricalLibraryItem> = Object.fromEntries(
  ELECTRICAL_LIBRARY_ITEMS.map((item) => [item.id, item])
);

export const ELECTRICAL_LIBRARY_BY_CATEGORY: Record<
  ElectricalLibraryCategoryId,
  ElectricalLibraryItem[]
> = ELECTRICAL_LIBRARY_CATEGORIES.reduce(
  (acc, cat) => {
    acc[cat.id] = ELECTRICAL_LIBRARY_ITEMS.filter((item) => item.categoryId === cat.id);
    return acc;
  },
  {} as Record<ElectricalLibraryCategoryId, ElectricalLibraryItem[]>
);

export function findLibraryItemById(id?: string | null): ElectricalLibraryItem | undefined {
  if (!id) return undefined;
  return ELECTRICAL_LIBRARY_BY_ID[id];
}

export function findLibraryItemForPoint(
  pt: Pick<ElectricalPoint, 'libraryItemId' | 'itemType' | 'name'>
): ElectricalLibraryItem | undefined {
  if (pt.libraryItemId && ELECTRICAL_LIBRARY_BY_ID[pt.libraryItemId]) {
    return ELECTRICAL_LIBRARY_BY_ID[pt.libraryItemId];
  }
  const lowerName = (pt.name || '').toLowerCase();
  if (lowerName.includes('bldc')) {
    return ELECTRICAL_LIBRARY_BY_ID['bldc-ceiling-fan'];
  }
  const fallbackMap: Partial<Record<ElectricalItemType, string>> = {
    ceiling_fan: 'ceiling-fan',
    exhaust_fan: 'exhaust-fan',
    led_light: 'led-bulb',
    spotlight: 'led-spotlight',
    panel_light: 'led-panel-light',
    strip_light: 'led-strip-light',
    chandelier: 'pendant-light',
    switch: '1-module-switch',
    switchboard: 'modular-switch-plates',
    socket_5a: '5a-socket',
    socket_16a: '16a-socket',
    usb_outlet: 'usb-socket',
    split_ac: 'air-conditioner',
    geyser: 'geyser',
    refrigerator: 'refrigerator',
    appliance: 'washing-machine',
    distribution_board: 'distribution-board-db',
    earthing_point: 'earth-pit',
  };
  const fallbackId = fallbackMap[pt.itemType];
  return fallbackId ? ELECTRICAL_LIBRARY_BY_ID[fallbackId] : undefined;
}

export function searchElectricalLibrary(
  query: string,
  categoryId?: ElectricalLibraryCategoryId | 'all'
): ElectricalLibraryItem[] {
  const q = query.trim().toLowerCase();
  return ELECTRICAL_LIBRARY_ITEMS.filter((item) => {
    if (categoryId && categoryId !== 'all' && item.categoryId !== categoryId) {
      return false;
    }
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) ||
      item.shortCode.toLowerCase().includes(q) ||
      item.searchKeywords.some((kw) => kw.includes(q))
    );
  });
}

export function normalizeManufacturerKey(name?: string | null): string {
  return (name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Resolves a manufacturer from the live Supabase catalogue_manufacturers directory
 * by ID, slug, or name so UI & BOQ always save the canonical manufacturerId.
 */
export function resolveManufacturerMatch(
  manufacturers: ManufacturerReference[],
  manufacturerId?: string | null,
  manufacturerName?: string | null
): ManufacturerReference | undefined {
  if (manufacturerId) {
    const byId = manufacturers.find(
      (m) => m.id === manufacturerId || m.slug === manufacturerId
    );
    if (byId) return byId;
  }
  const norm = normalizeManufacturerKey(manufacturerName);
  if (!norm || norm === 'generic-unbranded' || norm === 'not-specified' || norm === 'unspecified') {
    return undefined;
  }
  return manufacturers.find(
    (m) =>
      normalizeManufacturerKey(m.name) === norm ||
      normalizeManufacturerKey(m.slug) === norm
  );
}

/**
 * Checks whether a ProductCatalogueItem belongs to the chosen Supabase manufacturer.
 */
export function doesProductMatchManufacturer(
  product: ProductCatalogueItem,
  manufacturerId?: string | null,
  manufacturerName?: string | null
): boolean {
  if (!manufacturerId && !manufacturerName) return true;
  if (manufacturerId && product.manufacturerId && product.manufacturerId === manufacturerId) {
    return true;
  }
  const targetKey = normalizeManufacturerKey(manufacturerName || manufacturerId);
  if (!targetKey) return true;
  const prodMfrKey = normalizeManufacturerKey(product.manufacturer);
  const prodBrandKey = normalizeManufacturerKey(product.brand);
  return (
    prodMfrKey === targetKey ||
    prodBrandKey === targetKey ||
    (targetKey.length >= 3 && (prodMfrKey.includes(targetKey) || targetKey.includes(prodMfrKey)))
  );
}

/**
 * Dynamically filters & ranks live Supabase catalogue_products by selected company
 * and optional Electrical Library item/category. Never fabricates products.
 */
export function filterCatalogueProductsForSelection(
  products: ProductCatalogueItem[],
  opts: {
    manufacturerId?: string | null;
    manufacturerName?: string | null;
    libraryItemId?: string | null;
    itemType?: ElectricalItemType;
    searchQuery?: string;
    includeAllCompanyProducts?: boolean;
    limit?: number;
  }
): {
  matched: ProductCatalogueItem[];
  companyTotalCount: number;
  narrowedByLibraryItem: boolean;
} {
  const active = products.filter((p) => p.isActive !== false);
  const hasCompany = Boolean(opts.manufacturerId || opts.manufacturerName);
  const byCompany = hasCompany
    ? active.filter((p) =>
        doesProductMatchManufacturer(p, opts.manufacturerId, opts.manufacturerName)
      )
    : active;

  const q = (opts.searchQuery || '').trim().toLowerCase();
  const libItem = findLibraryItemById(opts.libraryItemId);

  const scoreProduct = (p: ProductCatalogueItem): number => {
    let score = 0;
    const text = `${p.productName} ${p.subcategory || ''} ${p.specification || ''} ${p.modelNumber || ''}`.toLowerCase();
    if (libItem) {
      if (libItem.catalogueCategories.includes(p.category)) score += 20;
      if (p.mappedItemType === libItem.itemType) score += 10;
      for (const kw of libItem.searchKeywords) {
        if (text.includes(kw)) score += 15;
      }
      if (text.includes(libItem.name.toLowerCase())) score += 30;
    } else if (opts.itemType && p.mappedItemType === opts.itemType) {
      score += 15;
    }
    if (q) {
      if (p.productName.toLowerCase().includes(q)) score += 25;
      if (p.modelNumber.toLowerCase().includes(q)) score += 20;
      if (p.manufacturer.toLowerCase().includes(q)) score += 10;
      if (text.includes(q)) score += 10;
    }
    return score;
  };

  let filtered = byCompany;
  if (q) {
    filtered = filtered.filter((p) => {
      const hay = `${p.productName} ${p.manufacturer} ${p.brand} ${p.modelNumber} ${p.category} ${p.subcategory || ''} ${p.specification || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }

  let narrowedByLibraryItem = false;
  if (!opts.includeAllCompanyProducts && !q && (libItem || opts.itemType)) {
    const relevant = filtered.filter((p) => {
      if (libItem) {
        if (libItem.catalogueCategories.includes(p.category)) return true;
        const text = `${p.productName} ${p.subcategory || ''}`.toLowerCase();
        return libItem.searchKeywords.some((kw) => kw.length >= 3 && text.includes(kw));
      }
      return p.mappedItemType === opts.itemType;
    });
    if (relevant.length > 0) {
      filtered = relevant;
      narrowedByLibraryItem = true;
    }
  }

  const ranked = [...filtered].sort((a, b) => {
    const diff = scoreProduct(b) - scoreProduct(a);
    if (diff !== 0) return diff;
    return a.productName.localeCompare(b.productName);
  });

  const limit = opts.limit ?? 80;
  return {
    matched: ranked.slice(0, limit),
    companyTotalCount: byCompany.length,
    narrowedByLibraryItem,
  };
}
