export type SocketType = 'pin' | 'sink' | 'cutout';
export type CarveMode = 'single' | 'radius' | 'connected';

export interface DeletedFaceRecord {
  timestamp: number;
  faceIds: number[];
  faces: any[];
  description: string;
}

export interface HardwareSocket {
  id: string;
  name: string;
  faceId: number;
  partId?: string;
  position: [number, number, number]; // 3D coordinates on surface [x, y, z]
  normal: [number, number, number];   // Surface normal vector [nx, ny, nz]
  diameterMm: number;                 // Diameter in mm (e.g. 6, 8, 10, 12, 16)
  socketType: SocketType;             // 'pin' (插脚安全眼), 'sink' (立体内凹眼窝), 'cutout' (全贯穿开孔)
  depthMm: number;                    // Depth for recessed socket (e.g. 2.5mm)
  beadColor: string;                  // Preview bead color
  beadMaterial: 'glass' | 'amber' | 'cyber' | 'emerald' | 'ruby';
  showBeadPreview: boolean;           // Show physical 3D bead preview in viewport
  barycentric: [number, number, number]; // [u, v, w] within face vertices
  createdAt: string;
}

export const BEAD_PRESETS = [
  { id: 'onyx', name: '曜石纯黑', color: '#111827', material: 'glass' as const },
  { id: 'amber', name: '柴犬琥珀', color: '#D97706', material: 'amber' as const },
  { id: 'cyber', name: '机甲晶蓝', color: '#38BDF8', material: 'cyber' as const },
  { id: 'emerald', name: '猫眼祖母绿', color: '#10B981', material: 'emerald' as const },
  { id: 'ruby', name: '绯红宝石', color: '#EF4444', material: 'ruby' as const },
];

export const DIAMETER_PRESETS = [6, 8, 10, 12, 16];
