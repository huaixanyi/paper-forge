'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { 
  Play, Sparkles, ArrowRight, Percent, ChevronRight, X, RefreshCw, Scissors, 
  Box, UploadCloud, Image as ImageIcon, Loader2, Lock, AlertCircle, FileCode, Layers
} from 'lucide-react';

export const LiquidGlassHero: React.FC = () => {
  const router = useRouter();
  const heroRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const displacementRef = useRef<SVGFEImageElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [promptText, setPromptText] = useState('基于低多边形几何风格，将 3D 模型智能减面并自动生成 A3 纸模展开图纸...');
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [fileType, setFileType] = useState<'image' | 'model' | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStage, setProcessingStage] = useState('');
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isHovered, setIsHovered] = useState(false);
  const [lensStrength, setLensStrength] = useState(1.0);
  const [showGlow, setShowGlow] = useState(true);

  // WebGL Liquid Glass Lens & Cosmic Starfield Pipeline (from liquid-glass-v2)
  useEffect(() => {
    const canvas = canvasRef.current;
    const hero = heroRef.current;
    const panel = panelRef.current;
    if (!canvas || !hero || !panel) return;

    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      powerPreference: 'low-power',
    });
    if (!gl) return;

    let destroyed = false;
    let frameId = 0;
    let time = 0;
    let entry = 0;
    let lastTime = 0;
    let hoverVal = 0;
    let hoverTarget = 0;
    let strength = lensStrength;
    let mouse = [0, 0];
    let aim = [0, 0];
    let width = 1;
    let height = 1;
    let dpr = 1;
    let box = [0, 0, 0, 0];

    const CONFIG = {
      desktopStars: 3500,
      mobileStars: 1500,
      maxDpr: 1.5,
      entrySeconds: 4.4,
    };

    function compileShader(type: number, src: string): WebGLShader {
      const s = gl!.createShader(type);
      if (!s) throw new Error('Create shader failed');
      gl!.shaderSource(s, src);
      gl!.compileShader(s);
      if (!gl!.getShaderParameter(s, gl!.COMPILE_STATUS)) {
        const err = gl!.getShaderInfoLog(s);
        gl!.deleteShader(s);
        throw new Error(err || 'Compile error');
      }
      return s;
    }

    function createProgram(vsSrc: string, fsSrc: string): WebGLProgram {
      const p = gl!.createProgram();
      if (!p) throw new Error('Create program failed');
      const vs = compileShader(gl!.VERTEX_SHADER, vsSrc);
      const fs = compileShader(gl!.FRAGMENT_SHADER, fsSrc);
      gl!.attachShader(p, vs);
      gl!.attachShader(p, fs);
      gl!.linkProgram(p);
      gl!.deleteShader(vs);
      gl!.deleteShader(fs);
      if (!gl!.getProgramParameter(p, gl!.LINK_STATUS)) {
        throw new Error(gl!.getProgramInfoLog(p) || 'Link error');
      }
      return p;
    }

    const smooth = (a: number, b: number, x: number) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };

    // Pass 1: 3D Cosmic Starfield Shader
    const starsProgram = createProgram(
      `
      attribute vec3 aPosition;
      attribute vec3 aColor;
      attribute float aSize;
      uniform float uProgress, uTime, uHover, uAspect, uDpr;
      uniform vec2 uMouse;
      varying vec3 vColor;
      void main() {
        float angle = uProgress * 0.72 + uHover * 0.055;
        float distance = mix(6000.0, 800.0, uProgress) - uHover * 170.0;
        vec3 camera = vec3(sin(angle) * distance, sin(uProgress * 3.14159) * 150.0, -4500.0 + cos(angle) * distance);
        vec3 forward = normalize(vec3(0.0, 0.0, -4500.0) - camera);
        vec3 right = normalize(cross(forward, vec3(0.0, 1.0, 0.0)));
        vec3 up = cross(right, forward);
        vec3 p = aPosition - camera;
        float z = dot(p, forward);
        vec2 xy = vec2(dot(p, right), dot(p, up));
        xy += vec2(uMouse.x * 0.13, uMouse.y * 0.09) * z;
        xy += vec2(sin(uTime * 0.15) * 0.006, cos(uTime * 0.12) * 0.004) * z;
        float focal = 1.8;
        gl_Position = vec4(xy * vec2(focal / uAspect, focal), z * 0.999 - 40.0, z);
        gl_PointSize = clamp(aSize * 1800.0 / max(z, 1.0), 0.7, 8.0) * uDpr;
        vColor = aColor * (0.85 + 0.15 * sin(uTime * (0.5 + aSize) + aPosition.x));
        if (z < 40.0) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          gl_PointSize = 1.0;
        }
      }
      `,
      `
      precision mediump float;
      varying vec3 vColor;
      void main() {
        vec2 p = (gl_PointCoord - 0.5) * 2.0;
        float r = dot(p, p);
        float a = exp(-r * 7.0) + 0.09 * exp(-r * 2.0);
        gl_FragColor = vec4(vColor * a, a);
      }
      `
    );

    // Pass 2: Gravitational Lens SDF Shader with Chromatic Dispersion and Tangent Star Streaks
    const lensProgram = createProgram(
      `
      attribute vec2 aPosition;
      varying vec2 vUv;
      void main() {
        vUv = aPosition * 0.5 + 0.5;
        gl_Position = vec4(aPosition, 0.0, 1.0);
      }
      `,
      `
      precision highp float;
      varying vec2 vUv;
      uniform sampler2D uTexture;
      uniform vec2 uResolution;
      uniform vec4 uBox;
      uniform float uTime, uAmount, uHover, uProgress;
      uniform sampler2D uBackground;
      uniform vec2 uMouse;

      float roundedBox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + r;
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      }

      vec3 sampleStar(vec2 uv) {
        vec2 cover = vec2(1.0);
        float aspect = uResolution.x / uResolution.y;
        float imageAspect = 1280.0 / 731.0;
        if (aspect > imageAspect) cover.y = imageAspect / aspect;
        else cover.x = aspect / imageAspect;
        float zoom = mix(1.0, 1.28, uProgress) + sin(uTime * 0.13) * 0.012 + uHover * 0.035;
        vec2 imageUv = (uv - 0.5) * cover / zoom + 0.5 + uMouse * 0.018 + vec2(sin(uTime * 0.045) * 0.008, cos(uTime * 0.039) * 0.006);
        vec3 photo = texture2D(uBackground, clamp(imageUv, vec2(0.001), vec2(0.999))).rgb;
        vec3 foreground = texture2D(uTexture, clamp(uv, vec2(0.001), vec2(0.999))).rgb;
        return photo * 1.8 + foreground * 0.13;
      }

      void main() {
        vec2 p = vUv * uResolution - uBox.xy;
        float edge = roundedBox(p, uBox.zw, 28.0);
        vec2 direction = normalize(p / max(uBox.zw, vec2(1.0)) + vec2(0.0001));
        float horizon = max(uBox.w, 24.0);
        float impact = horizon + max(edge, 0.0);
        float einstein = horizon + 26.0 * (1.0 + uHover * 0.35);
        float source = impact - einstein * einstein / impact;
        vec2 bent = (uBox.xy + p * 0.45 + direction * source * 1.8) / uResolution;
        float influence = uAmount * (1.0 - smoothstep(45.0, 115.0, edge));
        vec2 uv = mix(vUv, bent, influence);
        vec2 dispersion = direction / uResolution * 1.4 * influence;
        vec3 light = vec3(sampleStar(uv + dispersion).r, sampleStar(uv).g, sampleStar(uv - dispersion).b);

        // Tangent star streaks around perimeter
        float ring = edge - 1.0;
        vec2 tangent = vec2(-direction.y, direction.x);
        if (abs(ring) < 3.0 && uAmount > 0.01) {
          vec3 arc = vec3(0.0);
          for (int i = -16; i <= 16; i++) {
            float k = float(i);
            float weight = exp(-pow(k / 9.0, 2.0));
            for (int j = -1; j <= 1; j++) {
              vec2 ray = bent + (tangent * k * 7.0 + direction * float(j) * 18.0 * (1.0 + uHover * 0.35)) / uResolution;
              arc += sampleStar(ray) * weight;
            }
          }
          float line = 1.0 - smoothstep(0.1, 0.8, abs(ring));
          light += arc * (line + exp(-abs(ring) / 0.6) * 0.3) * 1.8 * uAmount;
        }

        float orbit = atan(direction.y, direction.x) + uTime * 0.48;
        float flow = 0.25 + pow(0.5 + 0.3 * sin(orbit * 2.0) + 0.2 * sin(orbit * 5.0), 2.0);
        light += vec3(0.34, 0.57, 0.85) * exp(-max(edge, 0.0) / 19.0) * flow * 0.13 * uAmount * smoothstep(-1.0, 2.0, edge);

        vec2 quiet = (vUv - vec2(0.5, 0.65)) / vec2(0.4, 0.32);
        light *= mix(0.12, 1.0, smoothstep(0.15, 1.0, length(quiet)));
        light *= mix(1.0, smoothstep(-2.0, 2.0, edge), min(uAmount, 1.0));
        light = vec3(1.0) - exp(-light);
        gl_FragColor = vec4(light, 1.0);
      }
      `
    );

    // Random stars dataset
    let seed = 7326;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const count = window.innerWidth < 640 ? CONFIG.mobileStars : CONFIG.desktopStars;
    const starsData = new Float32Array(count * 7);
    for (let i = 0; i < count; i++) {
      const off = i * 7;
      const z = 1000 - rand() * 13500;
      const spread = 1500 + Math.abs(z) * 0.9;
      starsData[off] = (rand() - 0.5) * spread * 2;
      starsData[off + 1] = (rand() - 0.5) * spread * 1.4;
      starsData[off + 2] = z;
      const warm = rand() < 0.08;
      const brightness = 0.3 + rand() * 0.8;
      starsData[off + 3] = (warm ? 1.0 : 0.64) * brightness;
      starsData[off + 4] = (warm ? 0.75 : 0.82) * brightness;
      starsData[off + 5] = (warm ? 0.45 : 1.0) * brightness;
      starsData[off + 6] = 0.4 + Math.pow(rand(), 3) * 4.0;
    }

    const pointsBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pointsBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, starsData, gl.STATIC_DRAW);

    const quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    // Cosmic background texture
    const bgTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, bgTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 255])
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const bgImage = new Image();
    bgImage.onload = () => {
      if (destroyed || !gl) return;
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, bgTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bgImage);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.activeTexture(gl.TEXTURE0);
      renderScene();
    };
    bgImage.src = '/studio_bg.png';

    // Offscreen render target for stars
    const starsTexture = gl.createTexture();
    const starsFramebuffer = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, starsTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Uniform locations
    const loc = (p: WebGLProgram, n: string) => gl.getUniformLocation(p, n);
    const S = {
      Progress: loc(starsProgram, 'uProgress'),
      Time: loc(starsProgram, 'uTime'),
      Hover: loc(starsProgram, 'uHover'),
      Aspect: loc(starsProgram, 'uAspect'),
      Dpr: loc(starsProgram, 'uDpr'),
      Mouse: loc(starsProgram, 'uMouse'),
    };
    const L = {
      Texture: loc(lensProgram, 'uTexture'),
      Resolution: loc(lensProgram, 'uResolution'),
      Box: loc(lensProgram, 'uBox'),
      Time: loc(lensProgram, 'uTime'),
      Amount: loc(lensProgram, 'uAmount'),
      Hover: loc(lensProgram, 'uHover'),
      Background: loc(lensProgram, 'uBackground'),
      Progress: loc(lensProgram, 'uProgress'),
      Mouse: loc(lensProgram, 'uMouse'),
    };

    const starAttrs = ['aPosition', 'aColor', 'aSize'].map((n) =>
      gl.getAttribLocation(starsProgram, n)
    );
    const quadAttr = gl.getAttribLocation(lensProgram, 'aPosition');

    function resizeGPU() {
      if (!gl) return;
      gl.bindTexture(gl.TEXTURE_2D, starsTexture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        canvas!.width,
        canvas!.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, starsFramebuffer);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        starsTexture,
        0
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    function renderScene() {
      if (destroyed || !gl) return;
      const p = smooth(0, CONFIG.entrySeconds, entry);

      // Pass 1: Render stars into starsFramebuffer
      gl.viewport(0, 0, canvas!.width, canvas!.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, starsFramebuffer);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);

      gl.useProgram(starsProgram);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.bindBuffer(gl.ARRAY_BUFFER, pointsBuffer);
      starAttrs.forEach((a, i) => {
        gl.enableVertexAttribArray(a);
        gl.vertexAttribPointer(a, i === 2 ? 1 : 3, gl.FLOAT, false, 28, i === 0 ? 0 : i === 1 ? 12 : 24);
      });
      gl.uniform1f(S.Progress, p);
      gl.uniform1f(S.Time, time);
      gl.uniform1f(S.Hover, hoverVal);
      gl.uniform1f(S.Aspect, width / height);
      gl.uniform1f(S.Dpr, dpr);
      gl.uniform2fv(S.Mouse, mouse);
      gl.drawArrays(gl.POINTS, 0, count);
      starAttrs.forEach((a) => gl.disableVertexAttribArray(a));

      // Pass 2: Render Gravitational Lens onto screen
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.disable(gl.BLEND);
      gl.useProgram(lensProgram);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
      gl.enableVertexAttribArray(quadAttr);
      gl.vertexAttribPointer(quadAttr, 2, gl.FLOAT, false, 0, 0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, starsTexture);
      gl.uniform1i(L.Texture, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, bgTexture);
      gl.uniform1i(L.Background, 1);

      gl.uniform1f(L.Progress, p);
      gl.uniform2fv(L.Mouse, mouse);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform2f(L.Resolution, width, height);
      gl.uniform4fv(L.Box, box);
      gl.uniform1f(L.Time, time);
      gl.uniform1f(L.Amount, strength * smooth(1.5, 3.1, entry));
      gl.uniform1f(L.Hover, hoverVal);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.disableVertexAttribArray(quadAttr);
    }

    function measure() {
      if (!hero || !panel || !canvas) return;
      const h = hero.getBoundingClientRect();
      const p = panel.getBoundingClientRect();
      width = h.width;
      height = h.height;
      dpr = Math.min(window.devicePixelRatio || 1, CONFIG.maxDpr);
      const w = Math.round(width * dpr);
      const v = Math.round(height * dpr);
      if (canvas.width !== w || canvas.height !== v) {
        canvas.width = w;
        canvas.height = v;
        resizeGPU();
      }
      box = [p.left - h.left + p.width / 2, h.bottom - p.bottom + p.height / 2, p.width / 2, p.height / 2];

      // Update SVG displacement map for realistic micro-refraction
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${p.width}" height="${p.height}"><defs><linearGradient id="x"><stop stop-color="#ff0000"/><stop offset="1" stop-color="#000000"/></linearGradient><linearGradient id="y" x2="0" y2="1"><stop stop-color="#000000"/><stop offset="1" stop-color="#0000ff"/></linearGradient><filter id="s"><feGaussianBlur stdDeviation="8"/></filter></defs><rect width="100%" height="100%" rx="28" fill="url(#x)"/><rect width="100%" height="100%" rx="28" fill="url(#y)" style="mix-blend-mode:difference"/><rect x="18" y="18" width="${Math.max(1, p.width - 36)}" height="${Math.max(1, p.height - 36)}" rx="14" fill="#808080" filter="url(#s)"/></svg>`;
      const displacement = displacementRef.current || document.querySelector('#displacement');
      if (displacement) {
        displacement.setAttribute('href', 'data:image/svg+xml,' + encodeURIComponent(svg));
      }
      renderScene();
    }

    function tick(now: number) {
      if (destroyed || document.hidden) return;
      const dt = lastTime ? Math.min((now - lastTime) / 1000, 0.05) : 0;
      lastTime = now;
      time += dt;
      entry += dt;
      const k = 1 - Math.exp(-dt * 4);
      hoverVal += (hoverTarget - hoverVal) * k;
      mouse[0] += (aim[0] - mouse[0]) * k;
      mouse[1] += (aim[1] - mouse[1]) * k;
      renderScene();
      frameId = requestAnimationFrame(tick);
    }

    const onPointerMove = (e: PointerEvent) => {
      const r = hero.getBoundingClientRect();
      aim = [(e.clientX - r.left) / r.width - 0.5, 0.5 - (e.clientY - r.top) / r.height];
    };
    const onPointerLeave = () => {
      aim = [0, 0];
    };
    const onPanelEnter = () => {
      hoverTarget = 1;
      setIsHovered(true);
    };
    const onPanelLeave = () => {
      hoverTarget = 0;
      setIsHovered(false);
    };

    hero.addEventListener('pointermove', onPointerMove);
    hero.addEventListener('pointerleave', onPointerLeave);
    panel.addEventListener('pointerenter', onPanelEnter);
    panel.addEventListener('pointerleave', onPanelLeave);

    const observer = new ResizeObserver(() => measure());
    observer.observe(hero);
    observer.observe(panel);

    measure();
    frameId = requestAnimationFrame(tick);

    return () => {
      destroyed = true;
      cancelAnimationFrame(frameId);
      observer.disconnect();
      hero.removeEventListener('pointermove', onPointerMove);
      hero.removeEventListener('pointerleave', onPointerLeave);
      panel.removeEventListener('pointerenter', onPanelEnter);
      panel.removeEventListener('pointerleave', onPanelLeave);
      if (gl) {
        gl.deleteBuffer(pointsBuffer);
        gl.deleteBuffer(quadBuffer);
        gl.deleteTexture(bgTexture);
        gl.deleteTexture(starsTexture);
        gl.deleteFramebuffer(starsFramebuffer);
        gl.deleteProgram(starsProgram);
        gl.deleteProgram(lensProgram);
      }
    };
  }, [lensStrength]);

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const handleProcessFile = (file: File) => {
    setErrorMsg(null);
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const isImage = ['png', 'jpg', 'jpeg', 'webp', 'svg', 'bmp'].includes(ext);
    const isModel = ['obj', 'stl', 'glb', 'gltf', 'pdo'].includes(ext);

    if (!isImage && !isModel) {
      setErrorMsg(`不支持的文件格式 .${ext}，请上传图片 (PNG/JPG) 或 3D模型 (OBJ/STL/GLB/PDO)`);
      return;
    }

    if (isImage) {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const dataUrl = ev.target?.result as string;
        setImagePreviewUrl(dataUrl);
        setUploadedFile(file);
        setFileType('image');
      };
      reader.onerror = () => {
        setErrorMsg('图片读取失败，请重新选择');
      };
      reader.readAsDataURL(file);
    } else {
      setImagePreviewUrl(null);
      setUploadedFile(file);
      setFileType('model');
    }
  };

  const handleClearFile = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setUploadedFile(null);
    setFileType(null);
    setImagePreviewUrl(null);
    setErrorMsg(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleProcessFile(e.dataTransfer.files[0]);
    }
  };

  // 情况 3: 上传 3D 模型后直接进入纸模展开后台
  const handle3DModelStart = async (file: File) => {
    setIsProcessing(true);
    setProcessingStage(`正在读取 3D 模型文件「${file.name}」...`);
    try {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      if (ext === 'pdo') {
        const { importPdoFile } = await import('@/utils/pdoInterop');
        const pdoProject = await importPdoFile(file);
        const { useEditorStore } = await import('@/store/useEditorStore');
        useEditorStore.getState().loadImportedPdoProject(pdoProject);

        setProcessingStage('正在初始化 Pepakura 纸艺展开工程与刀版排版...');
        const res = await fetch('/api/workspace', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: `纸艺工程 · ${file.name}`,
            modelName: file.name,
            hasModel: true,
            isUnfolded: true,
            activeStep: 2,
            faces: pdoProject.faces,
            islands: pdoProject.islands,
            parts: pdoProject.parts,
            pdoMeta: pdoProject.pdoMeta,
          }),
        });
        const data = await res.json();
        const targetId = data?.id;
        if (targetId && typeof window !== 'undefined' && data.project) {
          sessionStorage.setItem(`paperforge_project_${targetId}`, JSON.stringify(data.project));
        }
        setProcessingStage('✓ 纸艺工程导入完成，进入展开后台...');
        await new Promise((r) => setTimeout(r, 300));
        router.push(targetId ? `/workspace/${targetId}` : '/workspace');
      } else {
        const { parseUploadedFile } = await import('@/utils/modelLoader');
        const parsed = await parseUploadedFile(file);
        const { useEditorStore } = await import('@/store/useEditorStore');
        useEditorStore.getState().loadUploadedModel(parsed);

        setProcessingStage('正在写入本地工程索引并构建纸模网格...');
        const res = await fetch('/api/workspace', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: `3D 导入 · ${file.name}`,
            modelName: file.name,
            hasModel: true,
            isUnfolded: false,
            activeStep: 1,
            faces: parsed.faces,
            parts: parsed.parts,
            objManufacturing: parsed.objManufacturing ?? null,
            segaDiagnostics: parsed.segaDiagnostics ?? null,
            modelStats: {
              originalFaces: parsed.originalFaceCount || parsed.faces.length,
              vertices: parsed.originalVertexCount || 0,
              dimensions: `${(parsed.dimensionsMm.x / 10).toFixed(1)}×${(parsed.dimensionsMm.z / 10).toFixed(1)}×${(parsed.dimensionsMm.y / 10).toFixed(1)} cm`,
              dimensionsMm: parsed.dimensionsMm,
            },
          }),
        });
        const data = await res.json();
        const targetId = data?.id;
        if (targetId && typeof window !== 'undefined' && data.project) {
          sessionStorage.setItem(`paperforge_project_${targetId}`, JSON.stringify(data.project));
        }
        setProcessingStage('✓ 3D 模型已就绪，直接进入纸模展开后台...');
        await new Promise((r) => setTimeout(r, 300));
        router.push(targetId ? `/workspace/${targetId}` : '/workspace');
      }
    } catch (err: any) {
      console.error('3D model load error:', err);
      setErrorMsg(err?.message || '3D 模型解析失败，请检查文件格式是否规范');
      setIsProcessing(false);
    }
  };

  // 情况 1: 文字后端进行 AI 建模并进入纸模展开后台
  const handleTextModelingStart = async () => {
    setIsProcessing(true);
    const prompt = promptText.trim() || '基于低多边形几何风格，将 3D 模型智能减面并自动生成 A3 纸模展开图纸...';
    
    setProcessingStage(`AI 正在解析文本描述「${prompt.length > 20 ? prompt.slice(0, 20) + '...' : prompt}」...`);
    await new Promise((r) => setTimeout(r, 500));

    setProcessingStage('后端正在根据描述进行 AI 3D 网格拓扑求解与几何闭合流形验证...');
    await new Promise((r) => setTimeout(r, 600));

    setProcessingStage('自动规划自然接缝、求解 A3 纸模排版与展开图纸...');

    try {
      const res = await fetch('/api/ai-modeling', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'text',
          prompt,
        }),
      });
      const data = await res.json();
      if (data.success && data.projectId) {
        if (typeof window !== 'undefined' && data.project) {
          sessionStorage.setItem(`paperforge_project_${data.projectId}`, JSON.stringify(data.project));
        }
        const { useEditorStore } = await import('@/store/useEditorStore');
        if (data.project) {
          useEditorStore.getState().loadProjectData(data.project);
        }
        setProcessingStage('✓ AI 文本建模完成，正在进入纸模展开后台...');
        await new Promise((r) => setTimeout(r, 350));
        router.push(`/workspace/${data.projectId}`);
      } else {
        throw new Error(data.error || 'AI 文本建模请求失败');
      }
    } catch (err: any) {
      console.error('Text modeling error:', err);
      setErrorMsg(err?.message || 'AI 文本建模服务响应失败，请重试');
      setIsProcessing(false);
    }
  };

  // 情况 2: 上传图片后后端进行 AI 建模并进入纸模展开后台
  const handleImageModelingStart = async () => {
    setIsProcessing(true);
    const prompt = promptText.trim();
    const fileName = uploadedFile?.name || '参考图片';

    setProcessingStage(`AI 正在解析上传图片「${fileName}」多视角轮廓与几何特征...`);
    await new Promise((r) => setTimeout(r, 550));

    setProcessingStage(prompt ? `结合文字引导「${prompt.length > 16 ? prompt.slice(0, 16) + '...' : prompt}」进行 3D 纸模网格重构...` : '后端神经场正在重构低多边形 3D 纸模模型...');
    await new Promise((r) => setTimeout(r, 650));

    setProcessingStage('自动映射表面纹理色彩，计算无重叠平面展平与装配翼片...');

    try {
      const res = await fetch('/api/ai-modeling', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'image',
          prompt,
          image: imagePreviewUrl,
          fileName,
        }),
      });
      const data = await res.json();
      if (data.success && data.projectId) {
        if (typeof window !== 'undefined' && data.project) {
          sessionStorage.setItem(`paperforge_project_${data.projectId}`, JSON.stringify(data.project));
        }
        const { useEditorStore } = await import('@/store/useEditorStore');
        if (data.project) {
          useEditorStore.getState().loadProjectData(data.project);
        }
        setProcessingStage('✓ AI 图像建模完成，正在进入纸模展开后台...');
        await new Promise((r) => setTimeout(r, 350));
        router.push(`/workspace/${data.projectId}`);
      } else {
        throw new Error(data.error || 'AI 图像建模生成失败');
      }
    } catch (err: any) {
      console.error('Image modeling error:', err);
      setErrorMsg(err?.message || 'AI 图像建模请求失败，请重试');
      setIsProcessing(false);
    }
  };

  // 开始制作纸模触发入口：根据 3 种情况分流执行
  const handleStartMakingPapercraft = async () => {
    if (isProcessing) return;
    setErrorMsg(null);

    if (fileType === 'model' && uploadedFile) {
      // 情况 3: 上传 3D 模型后直接进入纸模展开后台
      await handle3DModelStart(uploadedFile);
    } else if (fileType === 'image' && uploadedFile) {
      // 情况 2: 上传图片后后端进行 AI 建模并进入纸模展开后台 (可配合文字描述)
      await handleImageModelingStart();
    } else {
      // 情况 1: 未上传文件，纯文字后端进行 AI 建模并进入纸模展开后台
      await handleTextModelingStart();
    }
  };

  return (
    <div className="relative min-h-screen bg-[#000000] text-[#EFF5FF] selection:bg-[#38bdf8] selection:text-[#000000] font-sans overflow-x-hidden">
      {/* 1. 顶部导航栏：纸模工坊品牌与操作入口 */}
      <header className="relative z-30 h-[82px] px-6 sm:px-10 flex items-center justify-between border-b border-[#ffffff10] bg-black/40 backdrop-blur-md">
        {/* 品牌 Logo: 〽 paperforge studio · 纸模工坊 */}
        <Link href="/" className="flex items-center space-x-2.5 group">
          <span className="text-2xl text-[#c3a7fa] font-black group-hover:scale-105 transition-transform">
            〽
          </span>
          <span className="font-extrabold tracking-tight text-xl text-[#EFF5FF]">
            paperforge <span className="font-light text-[#92A2BA]">studio</span>
            <span className="ml-2 text-xs font-mono px-2 py-0.5 rounded-full bg-[#c3a7fa]/15 text-[#c3a7fa] border border-[#c3a7fa]/30 font-normal hidden sm:inline-block">
              纸模工坊
            </span>
          </span>
        </Link>

        {/* 右侧导航：规格方案、展开教程、开始制作纸模 */}
        <div className="flex items-center space-x-5 sm:space-x-8 text-sm">
          <div className="flex items-center space-x-1.5 cursor-pointer text-[#dbe0e6] hover:text-[#FFFFFF] transition-colors">
            <span className="font-normal text-xs sm:text-sm">专业版功能</span>
            <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-semibold bg-[#38bdf8]/15 text-[#38bdf8] border border-[#38bdf8]/30">
              <Percent className="w-2.5 h-2.5" />
              49% OFF
            </span>
          </div>

          <Link href="/projects" className="text-[#dbe0e6] hover:text-[#FFFFFF] transition-colors text-xs sm:text-sm">
            展开教程
          </Link>

          <Link
            href="/workspace"
            className="px-5 py-2.5 rounded-full bg-[#FFFFFF] text-[#0A0D14] hover:bg-[#E2E8F0] font-bold text-xs sm:text-sm transition-all shadow-md active:scale-95 flex items-center gap-1.5"
          >
            <Scissors className="w-3.5 h-3.5" />
            <span>开始制作纸模</span>
          </Link>
        </div>
      </header>

      {/* 2. Hero 核心展示区：3D 纸模主标题与 Liquid Glass 中心卡片 */}
      <main
        ref={heroRef}
        className="relative min-h-[740px] lg:min-h-[820px] flex flex-col items-center justify-start pt-12 md:pt-16 pb-24 px-4 sm:px-6 overflow-hidden select-none"
      >
        {/* 背景深空星野静态降级层 */}
        <div
          className="absolute inset-0 bg-cover bg-center pointer-events-none opacity-40"
          style={{ backgroundImage: 'url(/studio_bg.png)' }}
          aria-hidden="true"
        />

        {/* WebGL Canvas 动态星野与爱因斯坦引力折射透镜 */}
        <canvas
          ref={canvasRef}
          className="absolute inset-0 w-full h-full pointer-events-none z-0"
          aria-hidden="true"
        />

        {/* 居中 Hero 文本：纸模专业主题与视觉韵律 */}
        <div className="relative z-10 max-w-4xl mx-auto text-center space-y-5">
          {/* 顶部胶囊徽章 */}
          <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-[#06090b]/80 border border-[#ffffff24] text-xs text-[#dbe0e6] shadow-md backdrop-blur-md">
            <span className="text-white text-[11px]">▶</span>
            <span className="font-medium">观看 3D 纸模展开演示</span>
            <span className="text-[#7e8896]">· 2:32</span>
          </div>

          {/* 纯正现代几何粗体主标题：MAKE YOUR PAPERCRAFT LOOK DESIGNED */}
          <h1 className="text-4xl sm:text-6xl lg:text-[68px] font-black tracking-[-0.055em] text-[#FFFFFF] leading-[1.08] uppercase max-w-4xl mx-auto transform scale-x-[1.05]">
            MAKE YOUR PAPERCRAFT
            <br />
            <span>LOOK DESIGNED.</span>
          </h1>

          {/* 副标题：3D 网格折叠至现实纸艺 */}
          <p className="text-base sm:text-lg text-[#bfc5cf] max-w-2xl mx-auto leading-relaxed font-normal">
            导入任意 3D 模型。AI 与 SEGA 骨骼拓扑算法智能减面、自动求解折痕与无交叠平面，
            <br className="hidden sm:inline" />
            一键导出高清刀版、粘合翼片与装配图纸。
          </p>
        </div>

        {/* 核心 Liquid Glass 液体玻璃卡片 */}
        <div className="relative z-10 w-full max-w-[880px] mt-10">
          <div ref={panelRef} className="relative rounded-[28px] group">
            {/* 玻璃主体容器 */}
            <div className="liquid-glass-card p-4 sm:p-5 flex flex-col md:flex-row items-center gap-5 md:gap-6 relative overflow-hidden">
              
              {/* 左侧：文件上传与预览区（支持上传图片、3D模型，或留空直接输入文字） */}
              <div
                onClick={() => {
                  if (!uploadedFile && !isProcessing) {
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                className={`w-full md:w-[274px] h-[160px] rounded-2xl relative overflow-hidden flex-shrink-0 shadow-2xl transition-all duration-300 ${
                  !uploadedFile
                    ? `border-2 border-dashed ${
                        isDraggingOver
                          ? 'border-[#38bdf8] bg-[#0c2438]/90 scale-[1.01]'
                          : 'border-[#38bdf8]/35 hover:border-[#38bdf8]/80 bg-[#040e18]/80 hover:bg-[#071728]/80'
                      } cursor-pointer flex flex-col items-center justify-center p-3 text-center`
                    : fileType === 'image'
                      ? 'border border-[#38bdf8]/50 bg-[#020b14]'
                      : 'border border-[#38bdf8]/50 bg-gradient-to-br from-[#0c2038] via-[#061424] to-[#02070e] p-3.5 flex flex-col justify-between'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,.svg,.bmp,.obj,.stl,.glb,.gltf,.pdo"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleProcessFile(file);
                  }}
                  className="hidden"
                />

                {/* 状态 1: 未上传文件 (可上传图片/3D模型，或留空直接输入右侧文字) */}
                {!uploadedFile && (
                  <div className="flex flex-col items-center justify-center space-y-2 select-none pointer-events-none">
                    <div className="w-10 h-10 rounded-xl bg-[#38bdf8]/10 border border-[#38bdf8]/25 flex items-center justify-center text-[#38bdf8] shadow-inner">
                      <UploadCloud className="w-5 h-5 text-[#38bdf8]" />
                    </div>
                    <div className="space-y-0.5">
                      <div className="text-[13px] font-semibold text-[#EFF5FF] flex items-center justify-center gap-1.5">
                        <span>点击或拖拽上传</span>
                        <span className="text-[10px] font-normal px-1.5 py-0.2 rounded bg-[#38bdf8]/20 text-[#38bdf8]">
                          可选
                        </span>
                      </div>
                      <div className="text-[10px] text-[#869ab3] font-mono">
                        图片 (PNG/JPG) · 3D模型 (OBJ/STL/GLB/PDO)
                      </div>
                    </div>
                    <div className="text-[10px] text-[#546b85]">
                      也可留空，直接输入右侧文字
                    </div>
                  </div>
                )}

                {/* 状态 2: 已上传图片文件 (图生 3D AI 建模模式) */}
                {uploadedFile && fileType === 'image' && (
                  <div className="relative w-full h-full group/img">
                    <img
                      src={imagePreviewUrl || ''}
                      alt={uploadedFile.name}
                      className="w-full h-full object-cover rounded-xl"
                    />
                    <div className="absolute inset-0 bg-gradient-to-b from-black/60 via-transparent to-black/80 pointer-events-none" />

                    {/* 顶部标签 */}
                    <div className="absolute top-2.5 left-2.5 flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/65 backdrop-blur-md border border-[#38bdf8]/40 text-[10px] font-mono text-[#38bdf8]">
                      <ImageIcon className="w-3 h-3 text-[#38bdf8]" />
                      <span>参考图片已载入</span>
                    </div>

                    {/* 右上角删除/切回空状态按钮 */}
                    <button
                      onClick={handleClearFile}
                      className="absolute top-2.5 right-2.5 w-6 h-6 rounded-full bg-black/60 hover:bg-red-500/90 text-white flex items-center justify-center transition-all cursor-pointer shadow-md"
                      title="移除图片并恢复未上传状态"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>

                    {/* 底部信息栏 */}
                    <div className="absolute bottom-2 left-2.5 right-2.5 flex items-center justify-between text-[10px] font-mono pointer-events-none">
                      <span className="text-white truncate max-w-[150px] font-medium drop-shadow">
                        {uploadedFile.name}
                      </span>
                      <span className="text-[#38bdf8] font-bold drop-shadow">
                        {formatFileSize(uploadedFile.size)}
                      </span>
                    </div>
                  </div>
                )}

                {/* 状态 3: 已上传 3D 模型文件 (模型直接展开模式) */}
                {uploadedFile && fileType === 'model' && (
                  <div className="relative w-full h-full flex flex-col justify-between">
                    {/* 顶部状态与删除按钮 */}
                    <div className="flex items-center justify-between text-[11px] font-mono text-[#38bdf8]">
                      <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#38bdf8]/15 border border-[#38bdf8]/30">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#53D6A9] animate-pulse" />
                        <span className="font-bold">3D 模型已就绪</span>
                      </span>
                      <button
                        onClick={handleClearFile}
                        className="w-6 h-6 rounded-full bg-black/60 hover:bg-red-500/90 text-white flex items-center justify-center transition-all cursor-pointer shadow-md"
                        title="移除 3D 模型并恢复未上传状态"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* 中心 3D 图标与模型信息 */}
                    <div className="my-auto flex items-center justify-center gap-3">
                      <div className="w-12 h-12 rounded-xl bg-gradient-to-tr from-[#162a45] via-[#203c62] to-[#38bdf8]/30 border border-[#38bdf8]/40 flex items-center justify-center shadow-lg">
                        <Box className="w-6 h-6 text-[#38bdf8]" />
                      </div>
                      <div className="text-left overflow-hidden">
                        <div className="text-xs font-bold text-[#EFF5FF] truncate max-w-[150px]" title={uploadedFile.name}>
                          {uploadedFile.name}
                        </div>
                        <div className="text-[10px] text-[#94a3b8] font-mono mt-0.5">
                          {formatFileSize(uploadedFile.size)} · {uploadedFile.name.split('.').pop()?.toUpperCase()}
                        </div>
                      </div>
                    </div>

                    {/* 底部展开标签 */}
                    <div className="flex items-center justify-between text-[10px] font-mono border-t border-[#ffffff15] pt-1.5">
                      <span className="text-[#94a3b8]">直接进入展开后台</span>
                      <span className="text-[#53D6A9] font-bold">READY TO UNFOLD</span>
                    </div>
                  </div>
                )}
              </div>

              {/* 右侧：交互式纸模创意输入与操作按钮组 */}
              <div className="flex-1 w-full flex flex-col justify-between h-full min-h-[160px]">
                {/* 纸模创意输入文本框 / 锁定提示 */}
                <div className="pt-1">
                  {fileType === 'model' ? (
                    /* 情况 3: 上传 3D 模型后进入纸模展开后台，此时文字输入不能填 */
                    <div className="relative rounded-xl p-3 bg-[#06101d]/60 border border-[#38bdf8]/20 select-none">
                      <div className="flex items-center gap-1.5 text-xs text-[#38bdf8] font-medium mb-1.5">
                        <Lock className="w-3.5 h-3.5 text-[#38bdf8]" />
                        <span>已载入 3D 模型文件 · 文字输入不可填</span>
                      </div>
                      <div className="text-xs text-[#7d8fa3] leading-relaxed">
                        检测到已直接上传 3D 模型文件，无需 AI 文本建模。右侧文字输入已禁用，点击下方「开始制作纸模」将直接进入纸模展开后台。
                      </div>
                    </div>
                  ) : (
                    /* 情况 1 与 情况 2: 可输入文字描述帮助建模 */
                    <div className="space-y-1">
                      <textarea
                        value={promptText}
                        onChange={(e) => setPromptText(e.target.value)}
                        disabled={isProcessing}
                        placeholder={
                          fileType === 'image'
                            ? "可输入文字描述帮助建模（如：低多边形几何风格、强调耳朵与肢体结构、保留色彩）..."
                            : "输入文字描述，后端 AI 将基于提示词建模并进入展开后台（如：基于低多边形几何风格，将 3D 模型智能减面并自动生成 A3 纸模展开图纸...）"
                        }
                        rows={3}
                        className="w-full bg-transparent border-0 outline-none resize-none text-base sm:text-[16px] text-[#FFFFFF] placeholder-[#677587] leading-relaxed pt-1"
                      />
                      {errorMsg && (
                        <div className="flex items-center gap-1.5 text-xs text-rose-400 bg-rose-500/10 px-2.5 py-1 rounded-md border border-rose-500/20">
                          <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                          <span>{errorMsg}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* 底部按钮栏：已移除“浏览纸模图纸库”和“导入 3D 模型”，仅显示模式胶囊和开始制作纸模 */}
                <div className="pt-3 border-t border-[#ffffff15] flex flex-wrap items-center justify-between gap-3">
                  {/* 左侧：3 种情况的模式说明标签 */}
                  <div className="flex items-center">
                    {fileType === 'model' ? (
                      <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#53D6A9]/15 border border-[#53D6A9]/30 text-xs font-mono text-[#53D6A9]">
                        <Box className="w-3.5 h-3.5" />
                        <span>模式：3D 模型直接展开</span>
                      </div>
                    ) : fileType === 'image' ? (
                      <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#a78bfa]/15 border border-[#a78bfa]/30 text-xs font-mono text-[#c3a7fa]">
                        <ImageIcon className="w-3.5 h-3.5" />
                        <span>模式：图生 3D 建模 (可输入文字引导)</span>
                      </div>
                    ) : (
                      <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#38bdf8]/15 border border-[#38bdf8]/30 text-xs font-mono text-[#38bdf8]">
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>模式：文本 AI 建模 (输入文字帮助建模)</span>
                      </div>
                    )}
                  </div>

                  {/* 右侧：开始制作纸模主要按钮 */}
                  <button
                    onClick={handleStartMakingPapercraft}
                    disabled={isProcessing}
                    className="px-6 py-2.5 rounded-full bg-[#FFFFFF] text-[#101820] hover:bg-[#E2E8F0] disabled:bg-[#334155] disabled:text-[#94a3b8] font-bold text-xs sm:text-sm flex items-center gap-2 transition-all shadow-lg hover:shadow-white/20 active:scale-95 cursor-pointer"
                  >
                    {isProcessing ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-[#0A0D14]" />
                        <span>{fileType === 'model' ? '正在进入后台...' : 'AI 建模生成中...'}</span>
                      </>
                    ) : (
                      <>
                        <span>开始制作纸模</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* 建模中遮罩提示 */}
              {isProcessing && (
                <div className="absolute inset-0 z-40 bg-black/85 backdrop-blur-md flex flex-col items-center justify-center p-6 text-center animate-fadeIn">
                  <div className="w-12 h-12 rounded-2xl bg-[#38bdf8]/15 border border-[#38bdf8]/40 flex items-center justify-center text-[#38bdf8] mb-3 shadow-xl">
                    <Loader2 className="w-6 h-6 animate-spin text-[#38bdf8]" />
                  </div>
                  <div className="text-base font-bold text-[#EFF5FF] tracking-tight">
                    {fileType === 'model'
                      ? '正在载入 3D 模型并进入纸模展开后台...'
                      : fileType === 'image'
                        ? 'AI 正在根据上传图片与文字进行 3D 建模...'
                        : 'AI 正在根据文本描述进行 3D 建模...'}
                  </div>
                  <div className="text-xs text-[#94a3b8] font-mono mt-2 max-w-md animate-pulse">
                    {processingStage || '正在连接纸模展开后台...'}
                  </div>
                </div>
              )}
            </div>

            {/* 环绕流光动画 */}
            {showGlow && <div className="liquid-streak" />}
          </div>
        </div>

        {/* 3. 底部两大纸模功能卡片（修复原图重复文本，采用无文字背景） */}
        <div className="relative z-10 w-full max-w-[1240px] mt-24 md:mt-28">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 lg:gap-7">
            {/* 卡片 1: 3D 模型拓扑减面 */}
            <Link
              href="/workspace"
              className="group relative rounded-[28px] overflow-hidden border border-[#ffffff15] hover:border-[#38bdf8]/50 transition-all duration-300 min-h-[220px] sm:min-h-[250px] shadow-2xl bg-[#080b0e]"
            >
              <img
                src="/card_restyle_clean.png"
                alt="3D 模型拓扑减面"
                className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 opacity-70"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-black/30" />
              <div className="relative z-10 p-7 sm:p-9 flex flex-col justify-between h-full min-h-[220px] sm:min-h-[250px]">
                <div className="space-y-2">
                  <div className="text-xs font-mono font-bold text-[#38bdf8] uppercase tracking-wider">
                    SEGA Topology Remesh
                  </div>
                  <h3 className="text-2xl sm:text-3xl font-extrabold text-[#FFFFFF] tracking-tight">
                    3D 模型智能减面
                  </h3>
                  <p className="text-xs sm:text-sm text-[#94a3b8] max-w-md leading-relaxed">
                    基于 Mean-Curvature-Flow 骨骼算法，将高精度网格智能精简为适合折叠制作的低多边形组件。
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs font-semibold text-[#38bdf8] opacity-90 group-hover:opacity-100 transition-opacity">
                  <span>进入拓扑减面工作台</span>
                  <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                </div>
              </div>
            </Link>

            {/* 卡片 2: 从经典纸模库起步 */}
            <Link
              href="/projects"
              className="group relative rounded-[28px] overflow-hidden border border-[#ffffff15] hover:border-[#F3CA8B]/50 transition-all duration-300 min-h-[220px] sm:min-h-[250px] shadow-2xl bg-[#080b0e]"
            >
              <img
                src="/card_design_clean.png"
                alt="从经典纸模库起步"
                className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 opacity-70"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-black/30" />
              <div className="relative z-10 p-7 sm:p-9 flex flex-col justify-between h-full min-h-[220px] sm:min-h-[250px]">
                <div className="space-y-2">
                  <div className="text-xs font-mono font-bold text-[#F3CA8B] uppercase tracking-wider">
                    Papercraft Blueprints
                  </div>
                  <h3 className="text-2xl sm:text-3xl font-extrabold text-[#FFFFFF] tracking-tight">
                    从经典纸模库起步
                  </h3>
                  <p className="text-xs sm:text-sm text-[#94a3b8] max-w-md leading-relaxed">
                    内置柴犬雕塑、工业礼盒、机甲面具等已验算无交叉重叠刀版，支持 A4/A3 自动排版与即开即造。
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs font-semibold text-[#F3CA8B] opacity-90 group-hover:opacity-100 transition-opacity">
                  <span>浏览本地已持久化作品画廊</span>
                  <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                </div>
              </div>
            </Link>
          </div>
        </div>
      </main>

      {/* SVG Chromatic Dispersion Filters from liquid-glass-v2 */}
      <svg className="absolute w-0 h-0 overflow-hidden" aria-hidden="true">
        <defs>
          <filter id="glass-filter" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
            <feImage
              ref={displacementRef}
              id="displacement"
              width="100%"
              height="100%"
              preserveAspectRatio="none"
              result="map"
            />
            <feDisplacementMap in="SourceGraphic" in2="map" scale="-22" xChannelSelector="R" yChannelSelector="B" result="r" />
            <feColorMatrix in="r" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="red" />
            <feDisplacementMap in="SourceGraphic" in2="map" scale="-20" xChannelSelector="R" yChannelSelector="B" result="g" />
            <feColorMatrix in="g" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="green" />
            <feDisplacementMap in="SourceGraphic" in2="map" scale="-18" xChannelSelector="R" yChannelSelector="B" result="b" />
            <feColorMatrix in="b" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="blue" />
            <feBlend in="red" in2="green" mode="screen" result="rg" />
            <feBlend in="rg" in2="blue" mode="screen" />
          </filter>
        </defs>
      </svg>
    </div>
  );
};