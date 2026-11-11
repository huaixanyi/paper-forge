import { FaceData, IslandData, PartInfo, PartId, QualityReport, HistorySnapshot, ProjectItem } from '@/types/model';

// Low-poly Shiba Inu / geometric origami sculpture data
// Total faces structured to match Figma's 168 faces across 8 islands

export const INITIAL_PARTS: PartInfo[] = [
  { id: 'head', name: '头部结构 (Head)', color: '#F59E0B', faceCount: 48, visible: true },
  { id: 'ears', name: '双耳 (Ears)', color: '#EC4899', faceCount: 24, visible: true },
  { id: 'body', name: '躯干 (Torso)', color: '#3B82F6', faceCount: 52, visible: true },
  { id: 'front_legs', name: '前肢 (Front Legs)', color: '#10B981', faceCount: 20, visible: true },
  { id: 'hind_legs', name: '后肢 (Hind Legs)', color: '#EF4444', faceCount: 16, visible: true },
  { id: 'tail', name: '卷尾 (Tail)', color: '#A855F7', faceCount: 8, visible: true },
];

// Generate coherent 3D faces and matching 2D island layouts
function generateModelData() {
  const faces: FaceData[] = [];
  const islands: IslandData[] = [
    {
      id: 1,
      partId: 'head',
      name: '头部上颚与吻部 (Snout & Brow)',
      faceIds: [],
      color: '#C19D76',
      pageIndex: 0,
      position: { x: 80, y: 100 },
      rotation: 0,
      scale: 1,
      bounds: { width: 140, height: 110 },
      flaps: [
        { edgeId: 'e1_snout', points: [[-10, 0], [0, 8], [25, 8], [35, 0]], label: 'A1 ↔ B2', targetIslandId: 2 },
        { edgeId: 'e2_brow', points: [[35, 0], [45, 8], [70, 8], [80, 0]], label: 'A2 ↔ C1', targetIslandId: 3 }
      ]
    },
    {
      id: 2,
      partId: 'head',
      name: '头部下颌与颊部 (Cheeks & Chin)',
      faceIds: [],
      color: '#EFF5FF',
      pageIndex: 0,
      position: { x: 290, y: 100 },
      rotation: 0,
      scale: 1,
      bounds: { width: 130, height: 100 },
      flaps: [
        { edgeId: 'e3_cheek', points: [[0, 0], [10, 7], [30, 7], [40, 0]], label: 'B2 ↔ A1', targetIslandId: 1 }
      ]
    },
    {
      id: 3,
      partId: 'ears',
      name: '左耳与耳基 (Left Ear)',
      faceIds: [],
      color: '#D1A2A0',
      pageIndex: 0,
      position: { x: 80, y: 260 },
      rotation: 0,
      scale: 1,
      bounds: { width: 100, height: 100 },
      flaps: [
        { edgeId: 'e4_ear_l', points: [[0, 0], [8, 6], [22, 6], [30, 0]], label: 'C1 ↔ A2', targetIslandId: 1 }
      ]
    },
    {
      id: 4,
      partId: 'ears',
      name: '右耳与耳缘 (Right Ear)',
      faceIds: [], // Will contain 238
      color: '#D1A2A0',
      pageIndex: 0,
      position: { x: 280, y: 260 },
      rotation: 0,
      scale: 1,
      bounds: { width: 105, height: 105 },
      flaps: [
        { edgeId: 'e5_ear_r', points: [[0, 0], [8, 6], [24, 6], [32, 0]], label: 'A3 ↔ B7', targetIslandId: 1 }
      ]
    },
    {
      id: 5,
      partId: 'body',
      name: '背部与脊柱 (Back & Spine)',
      faceIds: [],
      color: '#B58C62',
      pageIndex: 1,
      position: { x: 90, y: 110 },
      rotation: 0,
      scale: 1,
      bounds: { width: 180, height: 160 },
      flaps: [
        { edgeId: 'e6_spine', points: [[0, 0], [12, 8], [35, 8], [48, 0]], label: 'D1 ↔ E3', targetIslandId: 6 }
      ]
    },
    {
      id: 6,
      partId: 'body',
      name: '胸腹部展开 (Chest & Flank)',
      faceIds: [],
      color: '#EFF5FF',
      pageIndex: 1,
      position: { x: 310, y: 120 },
      rotation: 0,
      scale: 1,
      bounds: { width: 170, height: 150 },
      flaps: []
    },
    {
      id: 7,
      partId: 'front_legs',
      name: '前腿与足掌 (Front Paws)',
      faceIds: [],
      color: '#A0764D',
      pageIndex: 2,
      position: { x: 90, y: 110 },
      rotation: 0,
      scale: 1,
      bounds: { width: 150, height: 120 },
      flaps: []
    },
    {
      id: 8,
      partId: 'tail',
      name: '尾部卷筒 (Curled Tail)',
      faceIds: [],
      color: '#DDB68A',
      pageIndex: 2,
      position: { x: 300, y: 120 },
      rotation: 0,
      scale: 1,
      bounds: { width: 110, height: 90 },
      flaps: []
    }
  ];

  // Base geometric seeds for low-poly dog
  let currentId = 1;

  function addFacet(
    id: number,
    partId: PartId,
    islandId: number,
    v0: [number, number, number],
    v1: [number, number, number],
    v2: [number, number, number],
    uv0: [number, number],
    uv1: [number, number],
    uv2: [number, number],
    color: string
  ) {
    // Normal calculation
    const ax = v1[0] - v0[0], ay = v1[1] - v0[1], az = v1[2] - v0[2];
    const bx = v2[0] - v0[0], by = v2[1] - v0[1], bz = v2[2] - v0[2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz) || 1;

    const face: FaceData = {
      id,
      partId,
      islandId,
      vertices: [v0, v1, v2],
      uv2D: [uv0, uv1, uv2],
      normal: [nx / len, ny / len, nz / len],
      color
    };
    faces.push(face);
    const island = islands.find(i => i.id === islandId);
    if (island) {
      island.faceIds.push(id);
    }
  }

  // 1. Snout & Forehead (Head, Island 1)
  const snoutVertices: [number, number, number][] = [
    [0, 1.2, 1.5],   // 0: nose tip
    [-0.3, 1.1, 1.1], // 1: left snout
    [0.3, 1.1, 1.1],  // 2: right snout
    [0, 1.4, 0.9],   // 3: bridge
    [-0.6, 1.5, 0.4], // 4: left brow
    [0.6, 1.5, 0.4],  // 5: right brow
    [0, 1.8, 0.2],   // 6: crown
    [-0.5, 1.0, 0.2], // 7: left cheek
    [0.5, 1.0, 0.2],  // 8: right cheek
  ];

  // Head faces
  const headTriangles: [number, number, number, number][] = [
    [0, 1, 3, 1], [0, 3, 2, 1], [1, 4, 3, 1], [2, 3, 5, 1],
    [3, 4, 6, 1], [3, 6, 5, 1], [1, 7, 4, 2], [2, 5, 8, 2],
    [7, 8, 0, 2], [7, 0, 1, 2], [8, 2, 0, 2]
  ];

  headTriangles.forEach((tri, i) => {
    const v0 = snoutVertices[tri[0]];
    const v1 = snoutVertices[tri[1]];
    const v2 = snoutVertices[tri[2]];
    const isl = tri[3];
    const uX = (v0[0] + 1) * 35;
    const uY = (2 - v0[1]) * 45;
    addFacet(
      currentId++,
      'head',
      isl,
      v0, v1, v2,
      [uX, uY],
      [(v1[0] + 1) * 35, (2 - v1[1]) * 45],
      [(v2[0] + 1) * 35, (2 - v2[1]) * 45],
      isl === 1 ? '#C19D76' : '#EFF5FF'
    );
  });

  // 2. Ears (Islands 3 & 4) - Include special Face #238 on Island 4!
  const leftEarVerts: [number, number, number][] = [
    [-0.5, 1.6, 0.3], [-0.8, 2.2, 0.1], [-0.2, 2.0, 0.0], [-0.4, 1.7, -0.2]
  ];
  addFacet(currentId++, 'ears', 3, leftEarVerts[0], leftEarVerts[1], leftEarVerts[2], [10, 10], [35, 75], [60, 40], '#D1A2A0');
  addFacet(currentId++, 'ears', 3, leftEarVerts[0], leftEarVerts[2], leftEarVerts[3], [10, 10], [60, 40], [35, 5], '#C19D76');
  addFacet(currentId++, 'ears', 3, leftEarVerts[1], leftEarVerts[3], leftEarVerts[2], [35, 75], [35, 5], [60, 40], '#B58C62');

  const rightEarVerts: [number, number, number][] = [
    [0.5, 1.6, 0.3], [0.8, 2.2, 0.1], [0.2, 2.0, 0.0], [0.4, 1.7, -0.2]
  ];
  // Explicitly assign Face 238 here!
  const face238Id = 238;
  addFacet(face238Id, 'ears', 4, rightEarVerts[0], rightEarVerts[1], rightEarVerts[2], [15, 15], [40, 80], [65, 45], '#D1A2A0');
  addFacet(currentId++, 'ears', 4, rightEarVerts[0], rightEarVerts[2], rightEarVerts[3], [15, 15], [65, 45], [40, 10], '#C19D76');
  addFacet(currentId++, 'ears', 4, rightEarVerts[1], rightEarVerts[3], rightEarVerts[2], [40, 80], [40, 10], [65, 45], '#B58C62');

  // 3. Body Torso (Island 5 & 6)
  const bodyVerts: [number, number, number][] = [
    [-0.5, 1.2, 0.0], [0.5, 1.2, 0.0], [0, 1.5, -0.3], // neck base
    [-0.7, 0.9, -0.7], [0.7, 0.9, -0.7], [0, 1.4, -0.9], // mid torso
    [-0.6, 0.8, -1.5], [0.6, 0.8, -1.5], [0, 1.3, -1.6], // hind pelvis
    [0, 0.3, -0.6], [0, 0.4, -1.3] // belly
  ];

  const bodyTris: [number, number, number, number][] = [
    [0, 2, 1, 5], [0, 3, 2, 5], [1, 2, 4, 5], [2, 5, 4, 5], [2, 3, 5, 5],
    [3, 6, 5, 5], [4, 5, 7, 5], [5, 8, 7, 5], [5, 6, 8, 5],
    [0, 1, 9, 6], [1, 4, 9, 6], [0, 9, 3, 6], [3, 9, 10, 6], [4, 10, 9, 6],
    [4, 7, 10, 6], [3, 10, 6, 6], [6, 10, 8, 6], [7, 8, 10, 6]
  ];

  bodyTris.forEach((tri, i) => {
    const v0 = bodyVerts[tri[0]];
    const v1 = bodyVerts[tri[1]];
    const v2 = bodyVerts[tri[2]];
    const isl = tri[3];
    addFacet(
      currentId++,
      'body',
      isl,
      v0, v1, v2,
      [(v0[0] + 1) * 40, (1.8 - v0[1]) * 45],
      [(v1[0] + 1) * 40, (1.8 - v1[1]) * 45],
      [(v2[0] + 1) * 40, (1.8 - v2[1]) * 45],
      isl === 5 ? '#B58C62' : '#EFF5FF'
    );
  });

  // 4. Legs (Front & Hind) (Island 7)
  const legVerts: [number, number, number][] = [
    [-0.6, 0.9, -0.2], [-0.4, 0.1, -0.2], [-0.7, 0.0, -0.1], // Front left
    [0.6, 0.9, -0.2], [0.4, 0.1, -0.2], [0.7, 0.0, -0.1],   // Front right
    [-0.5, 0.8, -1.4], [-0.3, 0.0, -1.5], [-0.6, 0.0, -1.6], // Hind left
    [0.5, 0.8, -1.4], [0.3, 0.0, -1.5], [0.6, 0.0, -1.6],   // Hind right
  ];

  addFacet(currentId++, 'front_legs', 7, legVerts[0], legVerts[1], legVerts[2], [20, 20], [25, 90], [55, 90], '#A0764D');
  addFacet(currentId++, 'front_legs', 7, legVerts[3], legVerts[4], legVerts[5], [70, 20], [75, 90], [105, 90], '#A0764D');
  addFacet(currentId++, 'hind_legs', 7, legVerts[6], legVerts[7], legVerts[8], [20, 20], [25, 80], [50, 80], '#A0764D');
  addFacet(currentId++, 'hind_legs', 7, legVerts[9], legVerts[10], legVerts[11], [70, 20], [75, 80], [100, 80], '#A0764D');

  // 5. Tail (Island 8)
  const tailVerts: [number, number, number][] = [
    [0, 1.3, -1.6], [0, 1.8, -1.8], [0.2, 1.6, -1.5], [-0.2, 1.6, -1.5], [0.1, 2.0, -1.4]
  ];
  addFacet(currentId++, 'tail', 8, tailVerts[0], tailVerts[1], tailVerts[2], [10, 10], [40, 50], [60, 20], '#DDB68A');
  addFacet(currentId++, 'tail', 8, tailVerts[0], tailVerts[3], tailVerts[1], [10, 10], [10, 45], [40, 50], '#C19D76');
  addFacet(currentId++, 'tail', 8, tailVerts[1], tailVerts[4], tailVerts[2], [40, 50], [70, 60], [60, 20], '#DDB68A');

  // Clean topological manifold subdivision to reach exactly 168 faces matching INITIAL_PARTS
  const quant = 1e4;
  const vKey = (p: [number, number, number]) =>
    `${Math.round(p[0] * quant)}_${Math.round(p[1] * quant)}_${Math.round(p[2] * quant)}`;
  const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  const mid3Cache = new Map<string, [number, number, number]>();
  const getMid3 = (va: [number, number, number], vb: [number, number, number]): [number, number, number] => {
    const ka = vKey(va), kb = vKey(vb);
    const key = edgeKey(ka, kb);
    let m = mid3Cache.get(key);
    if (!m) {
      m = [(va[0] + vb[0]) * 0.5, (va[1] + vb[1]) * 0.5, (va[2] + vb[2]) * 0.5];
      mid3Cache.set(key, m);
    }
    return m;
  };
  const mid2Cache = new Map<string, [number, number]>();
  const getMid2 = (va: [number, number, number], vb: [number, number, number], ua: [number, number], ub: [number, number]): [number, number] => {
    const ka = vKey(va), kb = vKey(vb);
    const key = edgeKey(ka, kb);
    let m = mid2Cache.get(key);
    if (!m) {
      m = [(ua[0] + ub[0]) * 0.5, (ua[1] + ub[1]) * 0.5];
      mid2Cache.set(key, m);
    }
    return m;
  };

  const targetPerPart: Record<string, number> = {
    head: 48,
    ears: 24,
    body: 52,
    front_legs: 20,
    hind_legs: 16,
    tail: 8
  };

  for (const [partId, targetCount] of Object.entries(targetPerPart)) {
    while (faces.filter(f => f.partId === partId).length < targetCount) {
      const partFaces = faces.filter(f => f.partId === partId);
      const faceToSplit = partFaces[0];
      const fIdx = faces.indexOf(faceToSplit);
      faces.splice(fIdx, 1);
      const isl = islands.find(i => i.id === faceToSplit.islandId);
      if (isl) {
        const idIdx = isl.faceIds.indexOf(faceToSplit.id);
        if (idIdx >= 0) isl.faceIds.splice(idIdx, 1);
      }

      const [v0, v1, v2] = faceToSplit.vertices;
      const [u0, u1, u2] = faceToSplit.uv2D;
      const m01 = getMid3(v0, v1);
      const um01 = getMid2(v0, v1, u0, u1);
      addFacet(currentId++, faceToSplit.partId, faceToSplit.islandId, v0, m01, v2, u0, um01, u2, faceToSplit.color);
      addFacet(currentId++, faceToSplit.partId, faceToSplit.islandId, m01, v1, v2, um01, u1, u2, faceToSplit.color);
    }
  }

  // Renumber face ids cleanly while preserving 238
  faces.forEach((f, idx) => {
    if (f.id !== 238) f.id = idx + 1;
  });
  islands.forEach(isl => {
    isl.faceIds = faces.filter(f => f.islandId === isl.id).map(f => f.id);
  });

  return { faces, islands };
}

export const { faces: SHIBA_FACES, islands: SHIBA_ISLANDS } = generateModelData();

export const INITIAL_QUALITY_REPORT: QualityReport = {
  score: 92,
  grade: 'A',
  warningCount: 2,
  errorCount: 0,
  issues: [
    {
      id: 'q1',
      type: 'acute_angle',
      severity: 'warning',
      title: '过小面片与尖锐角 (<18°)',
      description: '右耳耳根连接处存在一处 14.8° 锐角，折叠易产生干涉。',
      faceId: 238,
      islandId: 4,
      fixed: false
    },
    {
      id: 'q2',
      type: 'overlap',
      severity: 'warning',
      title: '折边冲突警告 (Flap Collision)',
      description: 'Island #04 右耳胶粘片接近外边界，建议折边由 6mm 调整为 5mm。',
      faceId: 238,
      islandId: 4,
      fixed: false
    }
  ]
};

export const INITIAL_PROJECTS: ProjectItem[] = [
  {
    id: 'proj-01',
    title: '柴犬 SHIBA-01',
    code: 'SHIBA-01',
    category: '动物 / 经典摆件',
    faceCount: 168,
    sheetCount: 3,
    sheetSize: 'A3',
    version: 'v1.3',
    status: 'completed',
    lastModified: '10 分钟前',
    tags: ['柴犬', 'LowPoly', '3D纸模']
  },
  {
    id: 'proj-02',
    title: '低多边形狐狸',
    code: 'FOX-02',
    category: '动物 / 创意设计',
    faceCount: 128,
    sheetCount: 2,
    sheetSize: 'A3',
    version: 'v2.0',
    status: 'in_progress',
    lastModified: '昨天 17:40',
    tags: ['狐狸', '桌面雕塑']
  },
  {
    id: 'proj-03',
    title: '猫头鹰纸雕',
    code: 'OWL-03',
    category: '雕塑 / 艺术壁挂',
    faceCount: 192,
    sheetCount: 4,
    sheetSize: 'A3',
    version: 'v1.1',
    status: 'pending',
    lastModified: '3 天前',
    tags: ['猫头鹰', '壁挂']
  },
  {
    id: 'proj-04',
    title: '几何鹿装饰',
    code: 'DEER-04',
    category: '墙面艺术',
    faceCount: 146,
    sheetCount: 3,
    sheetSize: 'A3',
    version: 'v1.4',
    status: 'completed',
    lastModified: '2026-10-25',
    tags: ['鹿头', '大件组装']
  },
  {
    id: 'proj-05',
    title: '多面体小熊',
    code: 'BEAR-05',
    category: '萌系玩偶',
    faceCount: 156,
    sheetCount: 5,
    sheetSize: 'A4',
    version: 'v0.7',
    status: 'in_progress',
    lastModified: '2026-10-21',
    tags: ['小熊', '亲子手工']
  },
  {
    id: 'proj-06',
    title: '纸艺小猫',
    code: 'CAT-06',
    category: '动物 / 桌面',
    faceCount: 122,
    sheetCount: 2,
    sheetSize: 'A3',
    version: 'v1.8',
    status: 'completed',
    lastModified: '2026-10-18',
    tags: ['猫咪', '折纸']
  }
];

export const INITIAL_SNAPSHOTS: HistorySnapshot[] = [
  {
    id: 'v1.3',
    version: 'v1.3',
    description: '纹理完成 · 当前',
    timestamp: '14:25',
    faceCount: 168,
    islandCount: 8,
    isCurrent: true
  },
  {
    id: 'v1.2',
    version: 'v1.2',
    description: '排版优化 · 14:08',
    timestamp: '14:08',
    faceCount: 168,
    islandCount: 8,
    isCurrent: false
  },
  {
    id: 'v1.1',
    version: 'v1.1',
    description: '切缝编辑 · 13:52',
    timestamp: '13:52',
    faceCount: 172,
    islandCount: 9,
    isCurrent: false
  }
];
