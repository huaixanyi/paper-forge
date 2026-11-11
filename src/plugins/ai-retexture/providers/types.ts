export interface RetextureRequest {
  prompt: string;
  stylePreset?: string;
  resolution?: 1024 | 2048 | 4096;
  modelName?: string;
  modelUrl?: string; // Optional URL or base64 of the 3D model (OBJ/GLB) for native 3D mesh baking
  negativePrompt?: string;
  baseUrl?: string; // Custom Base URL (e.g. OpenAI proxy, OneAPI, local gateway)
  apiKey?: string;  // Optional custom API Key passed from user interface
  customModel?: string; // Model name, defaults to 'dall-e-3' for OpenAI
}

export interface PbrChannels {
  diffuseUrl: string;
  normalUrl?: string;
  roughnessUrl?: string;
  metallicUrl?: string;
  roughness: number;
  metallic: number;
}

export interface RetextureResponse {
  success: boolean;
  textureUrl: string;
  engine: string;
  pbr: PbrChannels;
  taskDurationMs?: number;
  prompt: string;
  resolution: number;
}
