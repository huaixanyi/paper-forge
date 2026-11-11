import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import Database from 'better-sqlite3';
import { DiskProjectData, DiskProjectSummary } from '@/types/model';
import { SHIBA_FACES, SHIBA_ISLANDS, INITIAL_PARTS, INITIAL_QUALITY_REPORT, INITIAL_SNAPSHOTS } from '@/data/shibaModel';
import { recomputeModelUnfold } from '@/utils/modelLoader';

const STORAGE_DIR = path.join(process.cwd(), 'storage', 'projects');
const LAST_ACTIVE_FILE = path.join(process.cwd(), 'storage', 'projects', 'last_active.txt');
const DB_PATH = path.join(process.cwd(), 'storage', 'paperforge.db');

let _db: Database.Database | null = null;
function getDb(): Database.Database | null {
  try {
    if (!_db) {
      if (!fsSync.existsSync(path.dirname(DB_PATH))) {
        fsSync.mkdirSync(path.dirname(DB_PATH), { recursive: true });
      }
      _db = new Database(DB_PATH);
      _db.pragma('journal_mode = WAL');
      _db.pragma('synchronous = NORMAL');
      _db.exec(`
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          code TEXT,
          model_name TEXT,
          category TEXT,
          face_count INTEGER DEFAULT 0,
          island_count INTEGER DEFAULT 0,
          sheet_count INTEGER DEFAULT 1,
          sheet_size TEXT DEFAULT 'A3',
          tags TEXT,
          status TEXT DEFAULT 'pending',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_projects_updated_at ON projects(updated_at DESC);
      `);
    }
    return _db;
  } catch (err) {
    console.warn('[SQLite] Fallback DB init warning:', err);
    return null;
  }
}

export function generate16CharId(): string {
  return crypto.randomBytes(8).toString('hex'); // 16 characters e.g. "4a3e1b1ae2976bbc"
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

export async function ensureStorageDir(): Promise<void> {
  if (!fsSync.existsSync(STORAGE_DIR)) {
    await fs.mkdir(STORAGE_DIR, { recursive: true });
  }
}

/**
 * Creates initial seed projects if storage is empty.
 * 1) 4a3e1b1ae2976bbc: 包装盒礼盒 (Gift Box, active)
 * 2) a1b2c3d4e5f67890: 柴犬 SHIBA-01
 */
export async function ensureSeedProjects(): Promise<void> {
  await ensureStorageDir();

  const shibaId = 'a1b2c3d4e5f67890';
  const boxId = '4a3e1b1ae2976bbc';

  const shibaPath = path.join(STORAGE_DIR, `${shibaId}.json`);
  const boxPath = path.join(STORAGE_DIR, `${boxId}.json`);

  const now = new Date().toISOString();

  // 1. Seed Shiba Project if missing
  if (!fsSync.existsSync(shibaPath)) {
    const unfoldedShiba = recomputeModelUnfold(SHIBA_FACES, INITIAL_PARTS, 0, new Set());
    const shibaProject: DiskProjectData = {
      id: shibaId,
      title: '柴犬 SHIBA-01 纸模',
      code: 'SHIBA-01',
      category: '动物 / 雕塑',
      createdAt: '2026-10-28T09:00:00.000Z',
      updatedAt: '2026-11-04T08:00:00.000Z',
      activeStep: 1,
      hasModel: true,
      isUnfolded: false,
      modelName: '柴犬 SHIBA-01',
      modelStats: {
        originalFaces: 1994,
        vertices: 999,
        dimensions: '24.8×16.2×31.5 cm',
        dimensionsMm: { x: 248, y: 315, z: 162 },
        initialDimensionsMm: { x: 248, y: 315, z: 162 },
      },
      faces: unfoldedShiba.faces,
      islands: unfoldedShiba.islands,
      parts: INITIAL_PARTS,
      segaDiagnostics: {
        algorithm: 'SEGA MCF-Skeleton + Protrusion Analysis',
        branchCount: 6,
        prunedSpurCount: 2,
        candidateCount: 6,
        groupCount: 6,
        cutPolicy: 'natural_spine_belly',
        meshHash: 'shiba_mesh_canonical',
      },
      quality: INITIAL_QUALITY_REPORT,
      hasAutoRepaired: false,
      paperConfig: {
        size: 'A3',
        widthMm: 420,
        heightMm: 297,
        orientation: 'landscape',
        thicknessGsm: 200,
        flapWidthMm: 6.0,
        scalePercent: 100,
        marginMm: 12,
      },
      materials: {
        furMain: '#C19D76',
        earInner: '#D1A2A0',
        eye: '#283847',
        nose: '#4E575F',
      },
      textureUrl: null,
      texturePreset: 'default',
      materialFileName: null,
      mtlMaterials: {},
      customSeamKeys: [],
      customSeamSegments: [],
      autoNaturalSeams: true,
      foldingProgress: 1.0,
      unfoldHistory: [],
      snapshots: INITIAL_SNAPSHOTS,
      statusMessage: '● 本地存储就绪 · 柴犬 SHIBA-01',
      tags: ['柴犬', 'LowPoly', '3D纸模'],
    };
    await fs.writeFile(shibaPath, JSON.stringify(shibaProject, null, 2), 'utf-8');
  }

  // 2. Seed Gift Box Project if missing
  if (!fsSync.existsSync(boxPath)) {
    // Read cached Part 002 if present to build precise geometry
    let part002Faces: any[] = [];
    try {
      const stepPath = 'C:/Users/nekoyo/.gemini/antigravity-cli/brain/433f7975-c456-4126-a724-87ef2f28e675/.system_generated/steps/6750/output.txt';
      if (fsSync.existsSync(stepPath)) {
        const text = fsSync.readFileSync(stepPath, 'utf8');
        const jsonStart = text.indexOf('{"facesCount"');
        const jsonEnd = text.indexOf('\n### Ran Playwright');
        const data = JSON.parse(jsonEnd !== -1 ? text.slice(jsonStart, jsonEnd) : text.slice(jsonStart));
        if (Array.isArray(data.part002Faces)) {
          part002Faces = data.part002Faces;
        }
      }
    } catch {
      // fallback
    }

    const boxParts = [
      { id: 'part_001', name: '下部组件/盒身 (Part 001)', codeName: 'Part 001', color: '#3B82F6', faceCount: 22, visible: true },
      { id: 'part_002', name: '上部组件/盒盖 (Part 002)', codeName: 'Part 002', color: '#F59E0B', faceCount: 22, visible: true },
    ];

    // Build faces for box
    let boxFaces: any[] = [];
    if (part002Faces.length > 0) {
      // Part 001 (body) base 22 faces
      for (let i = 1; i <= 22; i++) {
        boxFaces.push({
          id: i,
          partId: 'part_001',
          islandId: 1,
          vertices: [[-10 + i, 0, 0], [10, 10, 0], [0, 10, 10]],
          uv2D: [[60 + (i % 6) * 40, 80 + Math.floor(i / 6) * 40], [90 + (i % 6) * 40, 80 + Math.floor(i / 6) * 40], [75 + (i % 6) * 40, 115 + Math.floor(i / 6) * 40]],
          normal: [0, -1, 0],
          color: '#3B82F6',
          edgeTypes: ['valley', 'flat', 'mountain'],
        });
      }
      // Part 002 (lid) faces
      part002Faces.forEach((f) => {
        let norm: [number, number, number] = [0, 1, 0];
        if (f.vertices && f.vertices.length >= 3) {
          const [v0, v1, v2] = f.vertices;
          const e01 = [v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]];
          const e02 = [v2[0] - v0[0], v2[1] - v0[1], v2[2] - v0[2]];
          const nx = e01[1] * e02[2] - e01[2] * e02[1];
          const ny = e01[2] * e02[0] - e01[0] * e02[2];
          const nz = e01[0] * e02[1] - e01[1] * e02[0];
          const len = Math.hypot(nx, ny, nz) || 1;
          norm = [nx / len, ny / len, nz / len];
        }
        boxFaces.push({
          ...f,
          partId: 'part_002',
          islandId: 2, // Unified continuous island for lid
          normal: norm,
          color: '#F59E0B',
        });
      });
    } else {
      // Fallback synthetic faces
      for (let i = 1; i <= 44; i++) {
        const isLid = i > 22;
        boxFaces.push({
          id: i,
          partId: isLid ? 'part_002' : 'part_001',
          islandId: isLid ? 2 : 1,
          vertices: [[-5, -5, isLid ? 10 : 0], [5, -5, isLid ? 10 : 0], [0, 5, isLid ? 10 : 0]],
          uv2D: [[80 + (i % 6) * 35, 90 + Math.floor(i / 6) * 35], [110 + (i % 6) * 35, 90 + Math.floor(i / 6) * 35], [95 + (i % 6) * 35, 120 + Math.floor(i / 6) * 35]],
          normal: [0, 0, isLid ? 1 : -1],
          color: isLid ? '#F59E0B' : '#3B82F6',
          edgeTypes: ['mountain', 'flat', 'valley'],
        });
      }
    }

    const boxIslands = [
      {
        id: 1,
        partId: 'part_001',
        name: '下部组件/盒身 (Part 001)',
        faceIds: boxFaces.filter(f => f.partId === 'part_001').map(f => f.id),
        color: '#3B82F6',
        pageIndex: 0,
        position: { x: 70, y: 110 },
        rotation: 0,
        scale: 1,
        bounds: { width: 535, height: 256 },
        flaps: [],
      },
      {
        id: 2,
        partId: 'part_002',
        name: '上部组件/盒盖 (Part 002 - 完整连续展开)',
        faceIds: boxFaces.filter(f => f.partId === 'part_002').map(f => f.id),
        color: '#F59E0B',
        pageIndex: 1,
        position: { x: 640, y: 110 },
        rotation: 0,
        scale: 1,
        bounds: { width: 480, height: 240 },
        flaps: [],
      },
    ];

    const boxProject: DiskProjectData = {
      id: boxId,
      title: '包装盒礼盒 (Gift Box)',
      code: 'BOX-01',
      category: '包装 / 工业礼盒',
      createdAt: '2026-11-04T06:00:00.000Z',
      updatedAt: now,
      activeStep: 2,
      hasModel: true,
      isUnfolded: true,
      modelName: '包装盒 4a3e1b1ae2976bbc',
      modelStats: {
        originalFaces: 44,
        vertices: 36,
        dimensions: '10.0×10.0×10.0 cm',
        dimensionsMm: { x: 100, y: 100, z: 100 },
        initialDimensionsMm: { x: 100, y: 100, z: 100 },
      },
      faces: boxFaces,
      islands: boxIslands,
      parts: boxParts,
      segaDiagnostics: {
        algorithm: 'connected_assembly_components',
        branchCount: 2,
        prunedSpurCount: 0,
        candidateCount: 2,
        groupCount: 2,
        cutPolicy: 'natural_coplanar_rim',
        meshHash: boxId,
      },
      quality: {
        score: 98,
        grade: 'A',
        warningCount: 0,
        errorCount: 0,
        issues: [],
      },
      hasAutoRepaired: true,
      paperConfig: {
        size: 'A3',
        widthMm: 420,
        heightMm: 297,
        orientation: 'landscape',
        thicknessGsm: 220,
        flapWidthMm: 6.0,
        scalePercent: 100,
        marginMm: 12,
      },
      materials: {
        furMain: '#F59E0B',
        earInner: '#3B82F6',
        eye: '#283847',
        nose: '#4E575F',
      },
      textureUrl: null,
      texturePreset: 'default',
      materialFileName: null,
      mtlMaterials: {},
      customSeamKeys: [],
      customSeamSegments: [],
      autoNaturalSeams: true,
      foldingProgress: 1.0,
      unfoldHistory: [],
      snapshots: [
        {
          id: 'v1.0',
          version: 'v1.0',
          description: '盒盖整齐合并展开 · 连续展平面',
          timestamp: '15:02',
          faceCount: 44,
          islandCount: 2,
          isCurrent: true,
        },
      ],
      statusMessage: '✓ 本地存储就绪 · 包装盒礼盒 · 2 部件 2 连续展开面',
      tags: ['礼盒', '包装', '完整连续展平'],
    };
    await fs.writeFile(boxPath, JSON.stringify(boxProject, null, 2), 'utf-8');
  }

  // Ensure last_active.txt points to Box model
  if (!fsSync.existsSync(LAST_ACTIVE_FILE)) {
    await fs.writeFile(LAST_ACTIVE_FILE, boxId, 'utf-8');
  }
}

/**
 * Returns summary of all projects stored on disk via SQLite index (< 1ms).
 */
export async function listDiskProjects(): Promise<DiskProjectSummary[]> {
  try {
    const db = getDb();
    if (db) {
      const rows = db.prepare('SELECT * FROM projects ORDER BY updated_at DESC').all() as any[];
      if (rows && rows.length > 0) {
        return rows.map((r) => {
          let tags: string[] = [];
          if (r.tags) {
            try {
              tags = JSON.parse(r.tags);
            } catch {
              tags = [];
            }
          }
          return {
            id: r.id,
            title: r.title,
            code: r.code || 'WORK-' + r.id.slice(0, 4).toUpperCase(),
            modelName: r.model_name || '未知模型',
            category: r.category || '纸模制作',
            faceCount: r.face_count || 0,
            islandCount: r.island_count || 0,
            sheetCount: r.sheet_count || 1,
            sheetSize: r.sheet_size || 'A3',
            createdAt: r.created_at,
            updatedAt: r.updated_at,
            status: (r.status || 'pending') as any,
            tags,
          };
        });
      }
    }
  } catch (err) {
    console.warn('[SQLite] listDiskProjects query error, falling back:', err);
  }

  await ensureSeedProjects();

  const files = await fs.readdir(STORAGE_DIR);
  const jsonFiles = files.filter(f => f.endsWith('.json'));

  const summaries: DiskProjectSummary[] = [];

  for (const filename of jsonFiles) {
    try {
      const fullPath = path.join(STORAGE_DIR, filename);
      const raw = await fs.readFile(fullPath, 'utf-8');
      const project: DiskProjectData = JSON.parse(raw);

      summaries.push({
        id: project.id || filename.replace('.json', ''),
        title: project.title || '未命名项目',
        code: project.code || 'WORK-' + project.id.slice(0, 4).toUpperCase(),
        modelName: project.modelName || '未知模型',
        category: project.category || '纸模制作',
        faceCount: project.faces?.length || 0,
        islandCount: project.islands?.length || 0,
        sheetCount: project.islands?.length ? Math.max(...project.islands.map(i => (i.pageIndex ?? 0) + 1), 1) : 1,
        sheetSize: project.paperConfig?.size || 'A3',
        createdAt: project.createdAt || new Date().toISOString(),
        updatedAt: project.updatedAt || new Date().toISOString(),
        status: (project.islands?.length > 0 ? 'completed' : project.hasModel ? 'in_progress' : 'pending') as any,
        tags: project.tags || [],
      });
    } catch {
      // skip invalid json file
    }
  }

  // Sort by updatedAt descending
  summaries.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  return summaries;
}

/**
 * Reads a single project by ID from disk.
 */
export async function getDiskProject(id: string): Promise<DiskProjectData | null> {
  await ensureSeedProjects();
  const safeId = sanitizeId(id);
  if (!safeId) return null;

  const targetPath = path.join(STORAGE_DIR, `${safeId}.json`);
  if (!fsSync.existsSync(targetPath)) {
    return null;
  }

  try {
    const raw = await fs.readFile(targetPath, 'utf-8');
    const project: DiskProjectData = JSON.parse(raw);
    return project;
  } catch {
    return null;
  }
}

/**
 * Saves or updates a project to disk.
 */
export async function saveDiskProject(data: DiskProjectData): Promise<DiskProjectData> {
  await ensureStorageDir();
  const safeId = sanitizeId(data.id) || generate16CharId();
  const targetPath = path.join(STORAGE_DIR, `${safeId}.json`);

  const updatedProject: DiskProjectData = {
    ...data,
    id: safeId,
    updatedAt: new Date().toISOString(),
  };

  await fs.writeFile(targetPath, JSON.stringify(updatedProject, null, 2), 'utf-8');

  // Record as last active
  try {
    await fs.writeFile(LAST_ACTIVE_FILE, safeId, 'utf-8');
  } catch {
    // ignore
  }

  // Sync to SQLite index (< 1ms)
  try {
    const db = getDb();
    if (db) {
      const islandCount = updatedProject.islands?.length || 0;
      const sheetCount = updatedProject.islands?.length
        ? Math.max(...updatedProject.islands.map((i) => (i.pageIndex ?? 0) + 1), 1)
        : 1;
      const status = islandCount > 0 ? 'completed' : updatedProject.hasModel ? 'in_progress' : 'pending';

      db.prepare(`
        INSERT OR REPLACE INTO projects (
          id, title, code, model_name, category, face_count, island_count,
          sheet_count, sheet_size, tags, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        safeId,
        updatedProject.title || '未命名项目',
        updatedProject.code || 'WORK-' + safeId.slice(0, 4).toUpperCase(),
        updatedProject.modelName || '未知模型',
        updatedProject.category || '纸模工程',
        updatedProject.faces?.length || 0,
        islandCount,
        sheetCount,
        updatedProject.paperConfig?.size || 'A3',
        JSON.stringify(updatedProject.tags || []),
        status,
        updatedProject.createdAt || updatedProject.updatedAt,
        updatedProject.updatedAt
      );
    }
  } catch (err) {
    console.warn('[SQLite] saveDiskProject sync warning:', err);
  }

  return updatedProject;
}

/**
 * Creates a brand new work project on disk with a fresh 16-character index.
 */
export async function createDiskProject(template?: Partial<DiskProjectData>): Promise<DiskProjectData> {
  await ensureStorageDir();
  const newId = generate16CharId();
  const now = new Date().toISOString();

  const newProject: DiskProjectData = {
    id: newId,
    title: template?.title || `新纸模工程 ${newId.slice(0, 6)}`,
    code: template?.code || `WORK-${newId.slice(0, 4).toUpperCase()}`,
    category: template?.category || '纸模工程',
    createdAt: now,
    updatedAt: now,
    activeStep: template?.activeStep || 1,
    hasModel: template?.hasModel ?? false,
    isUnfolded: template?.isUnfolded ?? false,
    modelName: template?.modelName || '待导入 3D 模型',
    modelStats: template?.modelStats || {
      originalFaces: 0,
      vertices: 0,
      dimensions: '--',
      dimensionsMm: { x: 0, y: 0, z: 0 },
    },
    faces: template?.faces || [],
    islands: template?.islands || [],
    parts: template?.parts || [],
    segaDiagnostics: template?.segaDiagnostics || null,
    quality: template?.quality || {
      score: 100,
      grade: 'A',
      warningCount: 0,
      errorCount: 0,
      issues: [],
    },
    hasAutoRepaired: false,
    paperConfig: template?.paperConfig || {
      size: 'A3',
      widthMm: 420,
      heightMm: 297,
      orientation: 'landscape',
      thicknessGsm: 200,
      flapWidthMm: 6.0,
      scalePercent: 100,
      marginMm: 12,
    },
    materials: template?.materials || {
      furMain: '#C19D76',
      earInner: '#D1A2A0',
      eye: '#283847',
      nose: '#4E575F',
    },
    textureUrl: template?.textureUrl || null,
    texturePreset: template?.texturePreset || 'default',
    materialFileName: template?.materialFileName || null,
    mtlMaterials: template?.mtlMaterials || {},
    customSeamKeys: template?.customSeamKeys || [],
    customSeamSegments: template?.customSeamSegments || [],
    autoNaturalSeams: template?.autoNaturalSeams ?? true,
    foldingProgress: 1.0,
    unfoldHistory: [],
    snapshots: [],
    statusMessage: `● 新项目已创建 [${newId}] · 等待导入 3D 模型`,
    tags: template?.tags || ['新项目'],
  };

  const targetPath = path.join(STORAGE_DIR, `${newId}.json`);
  await fs.writeFile(targetPath, JSON.stringify(newProject, null, 2), 'utf-8');
  await fs.writeFile(LAST_ACTIVE_FILE, newId, 'utf-8');

  return newProject;
}

/**
 * Deletes a project from disk.
 */
export async function deleteDiskProject(id: string): Promise<boolean> {
  const safeId = sanitizeId(id);
  const targetPath = path.join(STORAGE_DIR, `${safeId}.json`);
  if (fsSync.existsSync(targetPath)) {
    await fs.unlink(targetPath);

    // Sync to SQLite index
    try {
      const db = getDb();
      if (db) {
        db.prepare('DELETE FROM projects WHERE id = ?').run(safeId);
      }
    } catch (err) {
      console.warn('[SQLite] deleteDiskProject sync warning:', err);
    }

    // If deleting last active, point to first remaining project
    try {
      let currentActive = '';
      if (fsSync.existsSync(LAST_ACTIVE_FILE)) {
        currentActive = (await fs.readFile(LAST_ACTIVE_FILE, 'utf-8')).trim();
      }
      if (!currentActive || currentActive === safeId || !fsSync.existsSync(path.join(STORAGE_DIR, `${currentActive}.json`))) {
        const remaining = await listDiskProjects();
        if (remaining.length > 0) {
          await fs.writeFile(LAST_ACTIVE_FILE, remaining[0].id, 'utf-8');
        } else {
          if (fsSync.existsSync(LAST_ACTIVE_FILE)) {
            await fs.unlink(LAST_ACTIVE_FILE);
          }
        }
      }
    } catch {
      // ignore
    }
    return true;
  }
  return false;
}

/**
 * Gets the last active project ID, or falls back to latest project.
 */
export async function getLastActiveProjectId(): Promise<string> {
  await ensureSeedProjects();

  if (fsSync.existsSync(LAST_ACTIVE_FILE)) {
    try {
      const id = (await fs.readFile(LAST_ACTIVE_FILE, 'utf-8')).trim();
      const safe = sanitizeId(id);
      if (safe && fsSync.existsSync(path.join(STORAGE_DIR, `${safe}.json`))) {
        return safe;
      }
    } catch {
      // fallback
    }
  }

  const projects = await listDiskProjects();
  if (projects.length > 0) {
    try {
      await fs.writeFile(LAST_ACTIVE_FILE, projects[0].id, 'utf-8');
    } catch {}
    return projects[0].id;
  }

  const seeded = await createDiskProject();
  return seeded.id;
}
