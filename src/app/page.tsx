'use client';

import React from 'react';
import Link from 'next/link';
import { 
  ArrowRight, Sparkles, Box, Scissors, 
  Layers, CheckCircle2, ArrowUpRight, 
  Printer, Play, ShieldCheck, Compass, FileCode2,
  HardDrive, Cpu
} from 'lucide-react';
import { LiquidGlassHero } from '@/components/home/LiquidGlassHero';

export default function LandingPage() {
  const showcaseItems = [
    {
      title: '几何柴犬 SHIBA-01',
      tag: 'SHIBA / LOW POLY',
      specs: '168 面 · 3 页 A3',
      color: '#C19D76',
      icon: '◈',
      desc: '自然脊背腹部切缝展开，附带专属装配编号',
    },
    {
      title: '工业礼品包装盒',
      tag: 'GIFT BOX / PACKAGING',
      specs: '44 面 · 2 页 A3',
      color: '#3B82F6',
      icon: '◈',
      desc: '盒身与盒盖 2 个完整连续展开岛面，边缘零重叠',
    },
    {
      title: '几何武士面具',
      tag: 'ARMOR / SCULPTURE',
      specs: '240 面 · 4 页 A3',
      color: '#EF4444',
      icon: '◈',
      desc: '精细五官与对称耳甲分割，适合硬卡纸拼装',
    },
    {
      title: '折纸猫头鹰摆件',
      tag: 'OWL / DESK DECOR',
      specs: '192 面 · 3 页 A3',
      color: '#53D6A9',
      icon: '◈',
      desc: '高曲率双翼与眼眶自适应骨骼分离',
    },
  ];

  const workflowSteps = [
    {
      step: '01',
      title: '导入 3D 模型',
      desc: '支持 OBJ / STL / GLB 及官方 Pepakura 6 (.pdo) 二进制工程。智能校验法线流形，自动修复非流形边缘。',
      icon: Box,
      color: '#38bdf8',
    },
    {
      step: '02',
      title: 'SEGA 骨骼拓扑展开',
      desc: '基于 Mean-Curvature-Flow 骨骼算法，沿自然轮廓智能求解最小形变切缝，一键生成平整无自交的二维网格。',
      icon: Scissors,
      color: '#c3a7fa',
    },
    {
      step: '03',
      title: '工业排版与生产导出',
      desc: '自动排布入 A3 / A4 / Letter 纸张，生成粘贴翼片与双向匹配编号，支持导出高分辨率 PDF、SVG 与 PDO。',
      icon: Layers,
      color: '#53D6A9',
    },
  ];

  return (
    <div className="min-h-screen bg-[#000000] text-[#EFF5FF] font-sans selection:bg-[#38bdf8] selection:text-[#000000]">
      {/* 1. Hero Section with Liquid Glass & Gravitational WebGL Lens */}
      <LiquidGlassHero />

      {/* 2. Technical Capabilities / Workflow (Figma + Modern Studio Style) */}
      <section className="relative z-10 max-w-6xl mx-auto px-6 py-24 border-t border-[#ffffff10]">
        <div className="text-center max-w-2xl mx-auto mb-16 space-y-3">
          <span className="text-xs font-mono font-bold tracking-widest text-[#38bdf8] uppercase">
            END-TO-END FABRICATION
          </span>
          <h2 className="text-3xl sm:text-4xl font-extrabold text-[#EFF5FF]">
            三步完成工业级纸模设计
          </h2>
          <p className="text-sm text-[#94a3b8]">
            从原始网格到裁切图纸，算法全程辅助，细节自由编辑。
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
          {workflowSteps.map((ws, idx) => {
            const Icon = ws.icon;
            return (
              <div
                key={idx}
                className="relative rounded-2xl bg-[#070b12] border border-[#1e2e46] p-7 flex flex-col justify-between hover:border-[#38bdf8]/40 transition-colors group"
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div
                      className="w-12 h-12 rounded-xl flex items-center justify-center border"
                      style={{
                        backgroundColor: `${ws.color}15`,
                        borderColor: `${ws.color}35`,
                        color: ws.color,
                      }}
                    >
                      <Icon className="w-6 h-6" />
                    </div>
                    <span className="font-mono text-2xl font-black text-[#1e2e46] group-hover:text-[#38bdf8]/40 transition-colors">
                      {ws.step}
                    </span>
                  </div>

                  <h3 className="text-xl font-bold text-[#EFF5FF] group-hover:text-[#38bdf8] transition-colors">
                    {ws.title}
                  </h3>

                  <p className="text-xs sm:text-sm text-[#94a3b8] leading-relaxed">
                    {ws.desc}
                  </p>
                </div>

                <div className="pt-6 mt-6 border-t border-[#ffffff0a] flex items-center text-xs font-semibold text-[#64748b] group-hover:text-[#38bdf8] transition-colors">
                  <span>了解算法细节</span>
                  <ArrowRight className="w-3.5 h-3.5 ml-1.5 group-hover:translate-x-1 transition-transform" />
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. Showcase Gallery: WHAT YOU CAN CREATE */}
      <section className="relative z-10 max-w-6xl mx-auto px-6 py-20 border-t border-[#ffffff10]">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between mb-12 gap-4">
          <div className="space-y-2">
            <span className="text-xs font-mono font-bold tracking-widest text-[#F3CA8B] uppercase">
              SHOWCASE GALLERY
            </span>
            <h2 className="text-3xl font-extrabold text-[#EFF5FF]">
              从数字模型，到实体手作
            </h2>
            <p className="text-sm text-[#94a3b8]">
              适用于雕塑摆件、潮玩手办、工业外壳与创意礼品设计
            </p>
          </div>

          <Link
            href="/projects"
            className="px-4 py-2 rounded-full bg-[#142034] hover:bg-[#1A2C3F] border border-[#2C3D57] text-[#EFF5FF] text-xs font-semibold flex items-center gap-1.5 transition-colors self-start sm:self-auto"
          >
            <span>进入作品库浏览更多</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
          {showcaseItems.map((item, idx) => (
            <div
              key={idx}
              className="rounded-2xl bg-[#070b12] border border-[#1e2e46] hover:border-[#38bdf8]/40 overflow-hidden transition-all duration-300 group flex flex-col justify-between"
            >
              {/* Preview Thumbnail */}
              <div className="h-48 bg-[#0c1422] relative flex items-center justify-center border-b border-[#1e2e46] overflow-hidden">
                <div className="absolute inset-0 bg-[radial-gradient(#38bdf8_1px,transparent_1px)] [background-size:14px_14px] opacity-15" />
                <div className="w-24 h-24 rounded-2xl bg-[#142034] border border-[#2C3D57] flex flex-col items-center justify-center transform group-hover:scale-105 group-hover:rotate-2 transition-transform shadow-lg">
                  <span className="text-4xl drop-shadow-md" style={{ color: item.color }}>
                    {item.icon}
                  </span>
                </div>
              </div>

              {/* Card Meta */}
              <div className="p-5 space-y-2 flex-1 flex flex-col justify-between">
                <div>
                  <div className="text-[10px] font-mono text-[#64748b] uppercase tracking-wider">
                    {item.tag}
                  </div>
                  <h3 className="font-bold text-base text-[#EFF5FF] group-hover:text-[#38bdf8] transition-colors mt-0.5">
                    {item.title}
                  </h3>
                  <p className="text-xs text-[#94a3b8] leading-relaxed mt-1">
                    {item.desc}
                  </p>
                </div>

                <div className="text-xs text-[#64748b] font-mono pt-3 border-t border-[#ffffff0a] flex items-center justify-between">
                  <span>{item.specs}</span>
                  <span className="text-[#38bdf8]">已验算 ✓</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 4. Bottom CTA Banner */}
      <section className="relative z-10 border-t border-b border-[#ffffff10] bg-[#070b12] py-16 px-6">
        <div className="max-w-6xl mx-auto flex flex-col md:flex-row items-center justify-between gap-8">
          <div className="space-y-2 text-center md:text-left">
            <h3 className="text-2xl sm:text-3xl font-extrabold text-[#EFF5FF]">
              准备好开始制作你的第一件 3D 纸模了吗？
            </h3>
            <p className="text-sm text-[#94a3b8]">
              接入本地 SQLite 高性能存储 · 每一个工程拥有专属哈希索引 · 永不丢失进度
            </p>
          </div>

          <div className="flex items-center gap-4 flex-shrink-0">
            <Link
              href="/projects"
              className="px-5 py-3 rounded-full bg-[#142034] hover:bg-[#1A2C3F] border border-[#2C3D57] text-[#EFF5FF] text-sm font-semibold transition-colors"
            >
              浏览历史作品
            </Link>
            <Link
              href="/workspace"
              className="px-6 py-3 rounded-full bg-[#FFFFFF] text-[#0A0D14] hover:bg-[#E2E8F0] font-bold text-sm transition-all shadow-lg hover:shadow-white/20 active:scale-95 flex items-center gap-2"
            >
              <span>立即进入工作台</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </section>

      {/* 5. Footer */}
      <footer className="relative z-10 max-w-6xl mx-auto px-6 py-10 flex flex-col sm:flex-row items-center justify-between text-xs text-[#64748b]">
        <div className="flex items-center space-x-2">
          <span className="text-sm text-[#c3a7fa]">〽</span>
          <span>© 2026 PAPERFORGE STUDIO · 工业级 3D 纸模智能生产系统</span>
        </div>
        <div className="flex space-x-6 mt-4 sm:mt-0">
          <Link href="/workspace" className="hover:text-[#EFF5FF] transition-colors">
            创作工作台
          </Link>
          <Link href="/projects" className="hover:text-[#EFF5FF] transition-colors">
            作品画廊
          </Link>
          <span className="hover:text-[#EFF5FF] transition-colors cursor-pointer">
            SEGA CGAL Engine
          </span>
          <span className="hover:text-[#EFF5FF] transition-colors cursor-pointer">
            隐私与服务条款
          </span>
        </div>
      </footer>
    </div>
  );
}
