import { RetextureRequest, RetextureResponse } from './types';

export function runProceduralEngine(req: RetextureRequest): RetextureResponse {
  const { stylePreset = 'cyberpunk', prompt = '', resolution = 2048 } = req;
  const style = stylePreset;

  let svg = '';
  let roughness = 0.6;
  let metallic = 0.1;

  if (style === 'washi' || prompt.includes('和纸') || prompt.includes('水彩')) {
    roughness = 0.85;
    metallic = 0.05;
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${resolution}" height="${resolution}">
      <defs>
        <filter id="noise"><feTurbulence type="fractalNoise" baseFrequency="0.04" numOctaves="4" result="noise"/><feColorMatrix type="matrix" values="0 0 0 0 0.96  0 0 0 0 0.94  0 0 0 0 0.88  0 0 0 1 0"/></filter>
        <radialGradient id="gold" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#F3CA8B" stop-opacity="0.85"/><stop offset="100%" stop-color="#C19D76" stop-opacity="0.2"/></radialGradient>
      </defs>
      <rect width="100%" height="100%" fill="#FAF7F0"/>
      <rect width="100%" height="100%" filter="url(#noise)" opacity="0.4"/>
      <circle cx="28%" cy="24%" r="18%" fill="url(#gold)"/>
      <circle cx="75%" cy="68%" r="22%" fill="url(#gold)"/>
      <circle cx="48%" cy="80%" r="14%" fill="url(#gold)"/>
      <path d="M 0 100 Q 250 50 500 150 T 1024 100" stroke="#C19D76" stroke-width="3" fill="none" opacity="0.5"/>
      <path d="M 100 0 Q 300 400 200 800 T 500 1024" stroke="#F3CA8B" stroke-width="2.5" fill="none" opacity="0.4"/>
    </svg>`;
  } else if (style === 'cyberpunk' || prompt.includes('机甲') || prompt.includes('赛博')) {
    roughness = 0.35;
    metallic = 0.85;
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${resolution}" height="${resolution}">
      <defs>
        <pattern id="hex" width="60" height="104" patternUnits="userSpaceOnUse">
          <path d="M30 0 L60 17.3 L60 52 L30 69.3 L0 52 L0 17.3 Z" fill="#121D2F" stroke="#253C59" stroke-width="2"/>
          <path d="M30 104 L60 86.7 L60 52 L30 69.3 L0 52 L0 86.7 Z" fill="#0C1524" stroke="#253C59" stroke-width="2"/>
          <circle cx="30" cy="52" r="3" fill="#48D8E6" opacity="0.75"/>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="#0A101C"/>
      <rect width="100%" height="100%" fill="url(#hex)"/>
      <line x1="0" y1="50%" x2="100%" y2="50%" stroke="#F3CA8B" stroke-width="6" stroke-dasharray="24 12" opacity="0.7"/>
      <line x1="50%" y1="0" x2="50%" y2="100%" stroke="#48D8E6" stroke-width="5" stroke-dasharray="20 10" opacity="0.6"/>
    </svg>`;
  } else if (style === 'wood' || prompt.includes('木') || prompt.includes('复古')) {
    roughness = 0.8;
    metallic = 0.05;
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${resolution}" height="${resolution}">
      <defs>
        <filter id="woodgrain"><feTurbulence type="fractalNoise" baseFrequency="0.01 0.15" numOctaves="3" result="noise"/><feColorMatrix type="matrix" values="0.6 0 0 0 0.45  0 0.4 0 0 0.28  0 0 0.2 0 0.15  0 0 0 1 0"/></filter>
      </defs>
      <rect width="100%" height="100%" fill="#6B4423"/>
      <rect width="100%" height="100%" filter="url(#woodgrain)" opacity="0.85"/>
    </svg>`;
  } else if (style === 'porcelain' || prompt.includes('青花瓷') || prompt.includes('陶瓷')) {
    roughness = 0.15;
    metallic = 0.1;
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${resolution}" height="${resolution}">
      <defs>
        <radialGradient id="glaze" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#FFFFFF"/><stop offset="100%" stop-color="#E8F0F8"/></radialGradient>
      </defs>
      <rect width="100%" height="100%" fill="url(#glaze)"/>
      <circle cx="50%" cy="50%" r="35%" stroke="#1D4ED8" stroke-width="10" fill="none" opacity="0.85"/>
      <circle cx="50%" cy="50%" r="30%" stroke="#2563EB" stroke-width="4" stroke-dasharray="14 7" fill="none" opacity="0.75"/>
      <path d="M 50% 25% C 40% 35% 40% 45% 50% 50% C 60% 55% 60% 65% 50% 75%" stroke="#1E40AF" stroke-width="8" fill="none"/>
    </svg>`;
  } else {
    roughness = 0.7;
    metallic = 0.05;
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${resolution}" height="${resolution}">
      <defs>
        <filter id="furgrain"><feTurbulence type="fractalNoise" baseFrequency="0.08" numOctaves="3" result="noise"/><feColorMatrix type="matrix" values="0.75 0 0 0 0.6  0 0.6 0 0 0.45  0 0 0.45 0 0.3  0 0 0 1 0"/></filter>
      </defs>
      <rect width="100%" height="100%" fill="#C19D76"/>
      <rect width="100%" height="100%" filter="url(#furgrain)" opacity="0.55"/>
    </svg>`;
  }

  const textureUrl = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;

  return {
    success: true,
    textureUrl,
    engine: 'PAPERFORGE 内置高保真材质引擎 (即开即用)',
    prompt,
    resolution,
    pbr: {
      diffuseUrl: textureUrl,
      roughness,
      metallic,
    },
  };
}
