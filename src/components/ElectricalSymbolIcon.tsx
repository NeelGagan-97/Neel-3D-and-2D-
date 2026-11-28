import React from 'react';
import { ElectricalSymbolKind } from '../data/electricalLibrary';

interface ElectricalSymbolGlyphProps {
  symbol: ElectricalSymbolKind;
  stroke?: string;
  fill?: string;
  accent?: string;
  scale?: number;
}

/**
 * Pure SVG <g> glyph rendered at origin (0,0) in ~[-9..9] coordinate space.
 * Reused both inside 2D CAD FloorPlan2D and inside the Electrical Library panel.
 */
export const ElectricalSymbolGlyph: React.FC<ElectricalSymbolGlyphProps> = ({
  symbol,
  stroke = '#E2E8F0',
  fill = '#0D1528',
  accent = '#38BDF8',
  scale = 1,
}) => {
  const s = scale;
  const transform = s !== 1 ? `scale(${s})` : undefined;

  switch (symbol) {
    // 1. Switches & Accessories
    case 'switch_1m':
      return (
        <g transform={transform}>
          <circle r="3.4" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <line x1="2.4" y1="-2.4" x2="7.2" y2="-7.2" stroke={accent} strokeWidth="1.6" />
          <line x1="5" y1="-7.2" x2="7.2" y2="-7.2" stroke={accent} strokeWidth="1.4" />
        </g>
      );
    case 'switch_2way':
      return (
        <g transform={transform}>
          <circle r="3.2" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <line x1="2.2" y1="-2.2" x2="7" y2="-7" stroke={accent} strokeWidth="1.5" />
          <line x1="-2.2" y1="2.2" x2="-7" y2="7" stroke={accent} strokeWidth="1.5" />
        </g>
      );
    case 'switch_intermediate':
      return (
        <g transform={transform}>
          <circle r="3.2" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <line x1="-6.5" y1="-6.5" x2="6.5" y2="6.5" stroke={accent} strokeWidth="1.4" />
          <line x1="-6.5" y1="6.5" x2="6.5" y2="-6.5" stroke={accent} strokeWidth="1.4" />
        </g>
      );
    case 'switch_multi':
      return (
        <g transform={transform}>
          <rect x="-8" y="-5" width="16" height="10" rx="1.5" fill={fill} stroke={stroke} strokeWidth="1.4" />
          <line x1="-3" y1="-5" x2="-3" y2="5" stroke={accent} strokeWidth="1.1" />
          <line x1="3" y1="-5" x2="3" y2="5" stroke={accent} strokeWidth="1.1" />
        </g>
      );
    case 'switch_bell':
      return (
        <g transform={transform}>
          <circle r="6.5" fill={fill} stroke={stroke} strokeWidth="1.4" />
          <circle r="2.5" fill={accent} />
        </g>
      );
    case 'fan_regulator':
      return (
        <g transform={transform}>
          <rect x="-6.5" y="-6.5" width="13" height="13" rx="2" fill={fill} stroke={stroke} strokeWidth="1.4" />
          <circle r="3.5" fill="none" stroke={accent} strokeWidth="1.3" />
          <line x1="0" y1="0" x2="2.5" y2="-2.5" stroke={accent} strokeWidth="1.4" />
        </g>
      );
    case 'dimmer':
      return (
        <g transform={transform}>
          <circle r="6.5" fill={fill} stroke={stroke} strokeWidth="1.4" />
          <line x1="-4.5" y1="4.5" x2="4.5" y2="-4.5" stroke={accent} strokeWidth="1.5" />
          <polygon points="4.8,-4.8 1.5,-4.5 4.5,-1.5" fill={accent} />
        </g>
      );
    case 'indicator':
      return (
        <g transform={transform}>
          <circle r="5.5" fill={fill} stroke={stroke} strokeWidth="1.4" />
          <circle r="2.6" fill="#F97316" />
        </g>
      );
    case 'socket_standard':
      return (
        <g transform={transform}>
          <path d="M -6.5 1 A 6.5 6.5 0 0 1 6.5 1" fill={fill} stroke={stroke} strokeWidth="1.6" />
          <line x1="-6.5" y1="1" x2="6.5" y2="1" stroke={stroke} strokeWidth="1.4" />
          <line x1="0" y1="1" x2="0" y2="7" stroke={accent} strokeWidth="1.6" />
        </g>
      );
    case 'socket_power':
      return (
        <g transform={transform}>
          <path d="M -7 1 A 7 7 0 0 1 7 1" fill={fill} stroke={accent} strokeWidth="1.8" />
          <line x1="-7" y1="1" x2="7" y2="1" stroke={accent} strokeWidth="1.6" />
          <line x1="-2.5" y1="1" x2="-2.5" y2="7" stroke={stroke} strokeWidth="1.5" />
          <line x1="2.5" y1="1" x2="2.5" y2="7" stroke={stroke} strokeWidth="1.5" />
        </g>
      );
    case 'socket_usb':
      return (
        <g transform={transform}>
          <rect x="-7" y="-5" width="14" height="10" rx="1.8" fill={fill} stroke={stroke} strokeWidth="1.4" />
          <rect x="-4" y="-1.5" width="8" height="3" fill={accent} />
        </g>
      );
    case 'modular_plate':
    case 'modular_box':
      return (
        <g transform={transform}>
          <rect x="-8" y="-5.5" width="16" height="11" rx="1.5" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <rect x="-5" y="-2.8" width="10" height="5.6" fill="none" stroke={accent} strokeWidth="1.1" strokeDasharray={symbol === 'modular_box' ? '2,1.5' : undefined} />
        </g>
      );

    // 2. Lighting
    case 'led_bulb':
      return (
        <g transform={transform}>
          <circle r="6.2" fill={fill} stroke="#FACC15" strokeWidth="1.5" />
          <line x1="-4.2" y1="-4.2" x2="4.2" y2="4.2" stroke="#FACC15" strokeWidth="1.4" />
          <line x1="-4.2" y1="4.2" x2="4.2" y2="-4.2" stroke="#FACC15" strokeWidth="1.4" />
        </g>
      );
    case 'led_panel':
      return (
        <g transform={transform}>
          <rect x="-7" y="-7" width="14" height="14" rx="1.5" fill={fill} stroke="#FACC15" strokeWidth="1.5" />
          <rect x="-4" y="-4" width="8" height="8" fill="#FACC15" fillOpacity="0.35" stroke="#FACC15" strokeWidth="1" />
        </g>
      );
    case 'led_downlight':
    case 'led_spotlight':
      return (
        <g transform={transform}>
          <circle r="6.2" fill={fill} stroke="#FACC15" strokeWidth="1.5" />
          <circle r="2.6" fill="#FACC15" />
          {symbol === 'led_spotlight' && (
            <line x1="0" y1="-6.2" x2="0" y2="-9" stroke="#FACC15" strokeWidth="1.4" />
          )}
        </g>
      );
    case 'led_strip':
      return (
        <g transform={transform}>
          <rect x="-8.5" y="-2.5" width="17" height="5" rx="2" fill={fill} stroke="#FACC15" strokeWidth="1.4" />
          <circle cx="-4.5" cy="0" r="1.1" fill="#FACC15" />
          <circle cx="0" cy="0" r="1.1" fill="#FACC15" />
          <circle cx="4.5" cy="0" r="1.1" fill="#FACC15" />
        </g>
      );
    case 'tube_batten':
      return (
        <g transform={transform}>
          <line x1="-9" y1="0" x2="9" y2="0" stroke="#FACC15" strokeWidth="2.4" />
          <line x1="-9" y1="-3" x2="-9" y2="3" stroke={stroke} strokeWidth="1.4" />
          <line x1="9" y1="-3" x2="9" y2="3" stroke={stroke} strokeWidth="1.4" />
        </g>
      );
    case 'pendant_light':
      return (
        <g transform={transform}>
          <circle r="6.5" fill={fill} stroke="#FACC15" strokeWidth="1.5" />
          <circle r="3.5" fill="none" stroke="#FACC15" strokeWidth="1.1" />
          <circle r="1.2" fill="#FACC15" />
        </g>
      );
    case 'wall_light':
      return (
        <g transform={transform}>
          <line x1="-7" y1="-5" x2="-7" y2="5" stroke={stroke} strokeWidth="1.8" />
          <circle cx="1" cy="0" r="5" fill={fill} stroke="#FACC15" strokeWidth="1.5" />
          <line x1="-2.2" y1="-3.2" x2="4.2" y2="3.2" stroke="#FACC15" strokeWidth="1.2" />
          <line x1="-2.2" y1="3.2" x2="4.2" y2="-3.2" stroke="#FACC15" strokeWidth="1.2" />
        </g>
      );
    case 'outdoor_light':
      return (
        <g transform={transform}>
          <polygon points="0,-7.5 7,0 0,7.5 -7,0" fill={fill} stroke="#FACC15" strokeWidth="1.5" />
          <circle r="2.2" fill="#FACC15" />
        </g>
      );
    case 'emergency_light':
      return (
        <g transform={transform}>
          <rect x="-7.5" y="-5" width="15" height="10" rx="1.5" fill={fill} stroke="#EF4444" strokeWidth="1.5" />
          <circle cx="-3" cy="0" r="2" fill="#FACC15" />
          <circle cx="3" cy="0" r="2" fill="#FACC15" />
        </g>
      );
    case 'sensor_light':
      return (
        <g transform={transform}>
          <circle r="5.5" fill={fill} stroke="#FACC15" strokeWidth="1.5" />
          <path d="M 5 -5 A 7 7 0 0 1 5 5" fill="none" stroke="#38BDF8" strokeWidth="1.3" />
          <circle r="1.8" fill="#FACC15" />
        </g>
      );

    // 3. Fans & Ventilation
    case 'ceiling_fan':
    case 'bldc_fan':
      return (
        <g transform={transform}>
          <circle r="2.2" fill={symbol === 'bldc_fan' ? '#2DD4BF' : '#38BDF8'} />
          <ellipse cx="0" cy="-5.2" rx="1.8" ry="3.8" fill="none" stroke={symbol === 'bldc_fan' ? '#2DD4BF' : stroke} strokeWidth="1.3" />
          <ellipse cx="4.5" cy="2.6" rx="1.8" ry="3.8" transform="rotate(120 4.5 2.6)" fill="none" stroke={symbol === 'bldc_fan' ? '#2DD4BF' : stroke} strokeWidth="1.3" />
          <ellipse cx="-4.5" cy="2.6" rx="1.8" ry="3.8" transform="rotate(240 -4.5 2.6)" fill="none" stroke={symbol === 'bldc_fan' ? '#2DD4BF' : stroke} strokeWidth="1.3" />
          {symbol === 'bldc_fan' && (
            <circle r="8.2" fill="none" stroke="#2DD4BF" strokeWidth="1" strokeDasharray="2.5,2" />
          )}
        </g>
      );
    case 'exhaust_fan':
    case 'wall_fan':
    case 'pedestal_fan':
      return (
        <g transform={transform}>
          <rect x="-7" y="-7" width="14" height="14" rx={symbol === 'exhaust_fan' ? '1.5' : '7'} fill={fill} stroke="#2DD4BF" strokeWidth="1.4" />
          <circle r="1.8" fill="#2DD4BF" />
          <line x1="-4.5" y1="-4.5" x2="4.5" y2="4.5" stroke="#2DD4BF" strokeWidth="1.3" />
          <line x1="-4.5" y1="4.5" x2="4.5" y2="-4.5" stroke="#2DD4BF" strokeWidth="1.3" />
        </g>
      );

    // 4. Distribution & Protection
    case 'db':
    case 'panel':
      return (
        <g transform={transform}>
          <rect x="-9" y="-6.5" width="18" height="13" rx="1.5" fill={fill} stroke="#38BDF8" strokeWidth="1.6" />
          <line x1="-9" y1="6.5" x2="9" y2="-6.5" stroke="#38BDF8" strokeWidth="1.4" />
          {symbol === 'panel' && <line x1="-9" y1="-6.5" x2="9" y2="6.5" stroke="#818CF8" strokeWidth="1.2" />}
        </g>
      );
    case 'mcb':
      return (
        <g transform={transform}>
          <rect x="-6.5" y="-7.5" width="13" height="15" rx="1.5" fill={fill} stroke="#60A5FA" strokeWidth="1.5" />
          <line x1="0" y1="-5" x2="0" y2="-1.5" stroke="#60A5FA" strokeWidth="1.4" />
          <line x1="0" y1="-1.5" x2="3.2" y2="2.5" stroke="#FACC15" strokeWidth="1.6" />
          <line x1="0" y1="3" x2="0" y2="5.5" stroke="#60A5FA" strokeWidth="1.4" />
        </g>
      );
    case 'rccb':
      return (
        <g transform={transform}>
          <rect x="-7.5" y="-7" width="15" height="14" rx="1.5" fill={fill} stroke="#60A5FA" strokeWidth="1.5" />
          <circle r="3.4" fill="none" stroke="#22C55E" strokeWidth="1.4" />
          <line x1="-4.5" y1="0" x2="4.5" y2="0" stroke="#60A5FA" strokeWidth="1.2" />
        </g>
      );
    case 'isolator':
    case 'changeover':
      return (
        <g transform={transform}>
          <rect x="-7.5" y="-6" width="15" height="12" rx="1.5" fill={fill} stroke="#60A5FA" strokeWidth="1.5" />
          <line x1="-4.5" y1="0" x2="3.5" y2="-3.5" stroke="#F97316" strokeWidth="1.6" />
          <circle cx="-4.5" cy="0" r="1.3" fill={stroke} />
          <circle cx="4.5" cy="0" r="1.3" fill={stroke} />
        </g>
      );
    case 'spd':
      return (
        <g transform={transform}>
          <rect x="-6.5" y="-7" width="13" height="14" rx="1.5" fill={fill} stroke="#22C55E" strokeWidth="1.5" />
          <polyline points="1,-4.5 -2.5,0.5 1,0.5 -1.5,5" fill="none" stroke="#FACC15" strokeWidth="1.5" />
        </g>
      );
    case 'fuse':
      return (
        <g transform={transform}>
          <line x1="-8.5" y1="0" x2="8.5" y2="0" stroke="#60A5FA" strokeWidth="1.4" />
          <rect x="-5" y="-3" width="10" height="6" fill={fill} stroke="#60A5FA" strokeWidth="1.5" />
        </g>
      );

    // 5. Wires & Cables
    case 'wire_single':
      return (
        <g transform={transform}>
          <path d="M -8 3 Q -3 -5 0 0 T 8 -3" fill="none" stroke="#F97316" strokeWidth="1.8" />
          <circle cx="-8" cy="3" r="1.5" fill="#F97316" />
          <circle cx="8" cy="-3" r="1.5" fill="#F97316" />
        </g>
      );
    case 'cable_multi':
      return (
        <g transform={transform}>
          <line x1="-8" y1="-3" x2="8" y2="-3" stroke="#EF4444" strokeWidth="1.5" />
          <line x1="-8" y1="0" x2="8" y2="0" stroke="#FACC15" strokeWidth="1.5" />
          <line x1="-8" y1="3" x2="8" y2="3" stroke="#38BDF8" strokeWidth="1.5" />
        </g>
      );
    case 'wire_earth':
      return (
        <g transform={transform}>
          <line x1="-8" y1="0" x2="8" y2="0" stroke="#22C55E" strokeWidth="2" strokeDasharray="3,2" />
          <circle cx="0" cy="0" r="2.2" fill="#22C55E" />
        </g>
      );
    case 'cable_data':
      return (
        <g transform={transform}>
          <path d="M -8 -2 L 8 -2 M -8 2 L 8 2" stroke="#C084FC" strokeWidth="1.4" strokeDasharray="2,1.5" />
          <rect x="-3" y="-4" width="6" height="8" rx="1" fill={fill} stroke="#C084FC" strokeWidth="1.3" />
        </g>
      );

    // 6. Earthing & Safety
    case 'earth_electrode':
    case 'earth_pit':
    case 'earth_busbar':
    case 'earth_clamp':
      return (
        <g transform={transform}>
          <circle r="7.5" fill={fill} stroke="#22C55E" strokeWidth="1.5" />
          <line x1="0" y1="-4.5" x2="0" y2="0.5" stroke="#4ADE80" strokeWidth="1.5" />
          <line x1="-4.5" y1="0.5" x2="4.5" y2="0.5" stroke="#4ADE80" strokeWidth="1.5" />
          <line x1="-3" y1="2.8" x2="3" y2="2.8" stroke="#4ADE80" strokeWidth="1.4" />
          <line x1="-1.5" y1="5" x2="1.5" y2="5" stroke="#4ADE80" strokeWidth="1.3" />
        </g>
      );
    case 'lightning_arrester':
      return (
        <g transform={transform}>
          <circle r="7" fill={fill} stroke="#22C55E" strokeWidth="1.4" />
          <polyline points="1.5,-5.5 -2.5,0 1,0 -1.5,5.5" fill="none" stroke="#FACC15" strokeWidth="1.7" />
        </g>
      );

    // 7. Conduits & Wiring Accessories
    case 'conduit':
      return (
        <g transform={transform}>
          <rect x="-8.5" y="-3" width="17" height="6" rx="3" fill={fill} stroke="#94A3B8" strokeWidth="1.5" />
          <circle cx="-5.5" cy="0" r="1.4" fill="#94A3B8" />
        </g>
      );
    case 'junction_box':
      return (
        <g transform={transform}>
          <rect x="-6.5" y="-6.5" width="13" height="13" rx="2" fill={fill} stroke="#94A3B8" strokeWidth="1.5" />
          <circle r="2.2" fill="#94A3B8" />
        </g>
      );
    case 'cable_tray':
      return (
        <g transform={transform}>
          <rect x="-8.5" y="-4" width="17" height="8" fill={fill} stroke="#94A3B8" strokeWidth="1.4" />
          <line x1="-4" y1="-4" x2="-4" y2="4" stroke="#94A3B8" strokeWidth="1.2" />
          <line x1="0" y1="-4" x2="0" y2="4" stroke="#94A3B8" strokeWidth="1.2" />
          <line x1="4" y1="-4" x2="4" y2="4" stroke="#94A3B8" strokeWidth="1.2" />
        </g>
      );
    case 'cable_accessory':
      return (
        <g transform={transform}>
          <polygon points="-6,-4 6,-4 8,0 6,4 -6,4 -8,0" fill={fill} stroke="#94A3B8" strokeWidth="1.4" />
          <circle r="2" fill="#94A3B8" />
        </g>
      );

    // 8. Appliances & Equipment
    case 'air_conditioner':
      return (
        <g transform={transform}>
          <rect x="-8.5" y="-5" width="17" height="10" rx="1.5" fill={fill} stroke="#FB923C" strokeWidth="1.5" />
          <line x1="-6" y1="1.5" x2="6" y2="1.5" stroke="#38BDF8" strokeWidth="1.4" />
          <line x1="-4" y1="-2" x2="4" y2="-2" stroke="#FB923C" strokeWidth="1.2" />
        </g>
      );
    case 'geyser':
      return (
        <g transform={transform}>
          <rect x="-5.5" y="-7.5" width="11" height="15" rx="3" fill={fill} stroke="#FB923C" strokeWidth="1.5" />
          <path d="M -2 -2 Q 0 -5 2 -2 T -2 3" fill="none" stroke="#EF4444" strokeWidth="1.4" />
        </g>
      );
    case 'refrigerator':
    case 'washing_machine':
    case 'microwave':
    case 'induction':
    case 'water_purifier':
      return (
        <g transform={transform}>
          <rect x="-7" y="-7" width="14" height="14" rx="1.5" fill={fill} stroke="#FB923C" strokeWidth="1.5" />
          {symbol === 'washing_machine' || symbol === 'induction' ? (
            <circle r="3.6" fill="none" stroke="#FB923C" strokeWidth="1.3" />
          ) : (
            <line x1="-7" y1="-1" x2="7" y2="-1" stroke="#FB923C" strokeWidth="1.3" />
          )}
        </g>
      );
    case 'doorbell':
    case 'cctv':
    case 'wifi_router':
    case 'tv_point':
      return (
        <g transform={transform}>
          <rect x="-7.5" y="-5.5" width="15" height="11" rx="2" fill={fill} stroke="#FB923C" strokeWidth="1.5" />
          <circle r="2.5" fill="#FB923C" />
        </g>
      );

    // 9. Low-Voltage & Smart Systems
    case 'pir_sensor':
    case 'smoke_detector':
      return (
        <g transform={transform}>
          <circle r="6.5" fill={fill} stroke="#C084FC" strokeWidth="1.5" />
          <circle r="2.6" fill={symbol === 'smoke_detector' ? '#EF4444' : '#C084FC'} />
        </g>
      );
    case 'smart_switch':
    case 'thermostat':
    case 'data_outlet':
    case 'video_door_phone':
    case 'fire_panel':
      return (
        <g transform={transform}>
          <rect x="-7.5" y="-6" width="15" height="12" rx="2" fill={fill} stroke={symbol === 'fire_panel' ? '#EF4444' : '#C084FC'} strokeWidth="1.5" />
          <circle cx="0" cy="0" r="2.4" fill="none" stroke={symbol === 'fire_panel' ? '#EF4444' : '#C084FC'} strokeWidth="1.3" />
        </g>
      );

    // 10. Electrical Panels & Equipment
    case 'meter_1ph':
    case 'meter_3ph':
      return (
        <g transform={transform}>
          <rect x="-7.5" y="-7" width="15" height="14" rx="2" fill={fill} stroke="#818CF8" strokeWidth="1.5" />
          <rect x="-4.8" y="-4" width="9.6" height="4" fill="#818CF8" fillOpacity="0.3" stroke="#818CF8" strokeWidth="1" />
          <circle cx="0" cy="3.5" r="1.4" fill="#818CF8" />
        </g>
      );
    case 'capacitor_bank':
      return (
        <g transform={transform}>
          <line x1="-8" y1="0" x2="-2" y2="0" stroke="#818CF8" strokeWidth="1.5" />
          <line x1="-2" y1="-6" x2="-2" y2="6" stroke="#818CF8" strokeWidth="1.8" />
          <line x1="2" y1="-6" x2="2" y2="6" stroke="#818CF8" strokeWidth="1.8" />
          <line x1="2" y1="0" x2="8" y2="0" stroke="#818CF8" strokeWidth="1.5" />
        </g>
      );
    case 'contactor_relay':
    case 'timer':
    case 'busbar':
    case 'motor_starter':
    case 'vfd':
    default:
      return (
        <g transform={transform}>
          <rect x="-7.5" y="-6" width="15" height="12" rx="1.5" fill={fill} stroke="#818CF8" strokeWidth="1.5" />
          <polyline points="-4,2 -1,-2 1,2 4,-2" fill="none" stroke="#818CF8" strokeWidth="1.4" />
        </g>
      );
  }
};

interface ElectricalSymbolIconProps {
  symbol: ElectricalSymbolKind;
  size?: number;
  className?: string;
}

export const ElectricalSymbolIcon: React.FC<ElectricalSymbolIconProps> = ({
  symbol,
  size = 20,
  className = 'shrink-0',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="-11 -11 22 22"
    className={className}
    aria-hidden="true"
  >
    <ElectricalSymbolGlyph symbol={symbol} />
  </svg>
);
