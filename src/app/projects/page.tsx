'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { 
  Plus, Search, Filter, FolderKanban, Layers, 
  Clock, ArrowUpRight, CheckCircle2, ChevronDown, 
  Trash2, Star, BookOpen, HardDrive, Compass, Hash,
  Loader2, AlertCircle
} from 'lucide-react';
import { DiskProjectSummary } from '@/types/model';

export default function ProjectsPage() {
  const router = useRouter();
  const [projects, setProjects] = useState<DiskProjectSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activeNav, setActiveNav] = useState('mine');
  const [searchQuery, setSearchQuery] = useState('');
  const [filterType, setFilterType] = useState('all');
  const [isCreating, setIsCreating] = useState(false);

  // Fetch real projects from SQLite index / Python backend
  const fetchProjects = async () => {
    try {
      const res = await fetch(`/api/workspace?_t=${Date.now()}`, {
        cache: 'no-store',
        headers: {
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Pragma': 'no-cache',
        },
      });
      if (res.ok) {
        const data = await res.json();
        if (data.projects) {
          setProjects(data.projects);
          try {
            localStorage.setItem('paperforge_projects_cache', JSON.stringify(data.projects));
          } catch {
            // ignore quota
          }
        }
      }
    } catch (err) {
      console.error('Failed to fetch projects:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    try {
      const cached = localStorage.getItem('paperforge_projects_cache');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setProjects(parsed);
          setIsLoading(false);
        }
      }
    } catch {
      // ignore
    }
    fetchProjects();
  }, []);

  const handleCreateNew = async () => {
    setIsCreating(true);
    try {
      const res = await fetch('/api/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (data.id) {
          // Cache the created project data into sessionStorage for instant zero-latency workspace entry
          if (data.project) {
            try {
              sessionStorage.setItem(`paperforge_project_${data.id}`, JSON.stringify(data.project));
            } catch {
              // ignore quota
            }
          }
          router.push(`/workspace/${data.id}`);
          return; // Keep isCreating = true to preserve button loading state during navigation
        }
      }
    } catch (err) {
      console.error('Failed to create project:', err);
    }
    setIsCreating(false);
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm(`确定要从本地磁盘删除工程 [${id}] 吗？`)) return;

    try {
      const res = await fetch(`/api/workspace/${id}`, {
        method: 'DELETE',
        cache: 'no-store',
      });
      if (res.ok) {
        setProjects((prev) => prev.filter((p) => p.id !== id));
      }
    } catch (err) {
      console.error('Failed to delete project:', err);
    }
  };

  const filteredProjects = projects.filter((p) => {
    const matchSearch =
      (p.title && p.title.toLowerCase().includes(searchQuery.toLowerCase())) ||
      (p.code && p.code.toLowerCase().includes(searchQuery.toLowerCase())) ||
      (p.id && p.id.toLowerCase().includes(searchQuery.toLowerCase())) ||
      (p.tags && p.tags.some((t) => t.toLowerCase().includes(searchQuery.toLowerCase())));
    return matchSearch;
  });

  return (
    <div className="min-h-screen bg-[#0B0F19] text-[#EFF5FF] flex flex-col font-sans select-none">
      {/* Top Header Navbar */}
      <header className="h-[64px] bg-[#0D111F] border-b border-[#1C2640] px-6 flex items-center justify-between z-20">
        <div className="flex items-center space-x-3">
          <Link href="/" className="flex items-center space-x-2.5">
            <div className="w-7 h-7 rounded-lg bg-gradient-to-tr from-[#8B5CF6] to-[#6D28D9] flex items-center justify-center text-white shadow-[0_0_12px_rgba(139,92,246,0.4)]">
              <span className="text-base font-bold leading-none">◇</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-extrabold tracking-wider text-base text-[#EFF5FF]">
                PAPERFORGE
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#2A1745] text-[#C084FC] border border-[#58258A]/60 font-medium">
                纸模项目管理
              </span>
            </div>
          </Link>
          <span className="text-[#28375C]">/</span>
          <span className="text-[#94A3B8] text-sm font-medium">我的创作</span>
        </div>

        <nav className="flex items-center space-x-6 text-sm text-[#94A3B8]">
          <Link href="/" className="hover:text-[#EFF5FF] transition-colors">
            门户首页
          </Link>
          <Link href="/workspace" className="text-[#C084FC] hover:text-white transition-colors flex items-center gap-1 font-semibold">
            <span>进入工作台</span>
            <ArrowUpRight className="w-4 h-4" />
          </Link>
          <span className="hover:text-[#EFF5FF] cursor-pointer transition-colors">
            探索作品
          </span>
          <span className="hover:text-[#EFF5FF] cursor-pointer transition-colors">
            帮助中心
          </span>
          <div className="w-8 h-8 rounded-full bg-[#2A1745] border border-[#58258A]/60 flex items-center justify-center text-xs font-mono text-[#C084FC]">
            PF
          </div>
        </nav>
      </header>

      {/* Main Container: Sidebar + Content */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left Navigation Sidebar (228px) */}
        <aside className="w-[228px] bg-[#0D111F] border-r border-[#1C2640] p-4 flex flex-col justify-between">
          <div className="space-y-1">
            <div className="text-[11px] font-bold text-[#64748B] uppercase tracking-wider px-3 mb-2">
              项目管理
            </div>

            {[
              { id: 'overview', label: '工作台总览', icon: '◈' },
              { id: 'mine', label: '我的作品', icon: '◈' },
              { id: 'recent', label: '最近编辑', icon: '◈' },
              { id: 'exported', label: '已导出文件', icon: '◈' },
              { id: 'templates', label: '收藏模板', icon: '◈' },
              { id: 'trash', label: '回收站', icon: '◈' },
            ].map((nav) => {
              const isActive = activeNav === nav.id;
              return (
                <button
                  key={nav.id}
                  onClick={() => setActiveNav(nav.id)}
                  className={`w-full flex items-center space-x-2.5 px-3 py-2.5 rounded-lg text-sm text-left transition-all ${
                    isActive
                      ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-semibold shadow-[0_0_14px_rgba(139,92,246,0.35)]'
                      : 'text-[#94A3B8] hover:bg-[#161D31] hover:text-[#EFF5FF]'
                  }`}
                >
                  <span className={`text-xs ${isActive ? 'text-white' : 'text-[#A855F7]'}`}>{nav.icon}</span>
                  <span>{nav.label}</span>
                </button>
              );
            })}
          </div>

          <div className="bg-[#161D31] p-3 rounded-xl border border-[#222E4D] text-xs space-y-1">
            <div className="flex items-center gap-1.5 text-[#34D399] font-semibold">
              <HardDrive className="w-3.5 h-3.5" />
              <span>本地磁盘存储</span>
            </div>
            <div className="text-[#94A3B8] text-[11px]">
              已持久化 {projects.length} 个本地工程
            </div>
          </div>
        </aside>

        {/* Right Main Projects List Area */}
        <main className="flex-1 overflow-y-auto p-8 bg-[#0B0F19]">
          {/* Page Title & Action Bar */}
          <div className="flex items-center justify-between mb-6">
            <div>
              <h1 className="text-2xl font-extrabold text-[#EFF5FF]">
                我的项目
              </h1>
              <p className="text-sm text-[#94A3B8] mt-1">
                接入本地存储 · 每一个作品拥有唯一专属索引 · 永不丢失进度
              </p>
            </div>

            <button
              onClick={handleCreateNew}
              disabled={isCreating}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] hover:from-[#9333EA] hover:to-[#A855F7] text-white font-bold text-sm transition-all flex items-center gap-2 shadow-[0_0_16px_rgba(139,92,246,0.35)] disabled:opacity-75 cursor-pointer"
            >
              {isCreating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>正在创建并进入工作台...</span>
                </>
              ) : (
                <>
                  <Plus className="w-4 h-4" />
                  <span>新建纸模项目</span>
                </>
              )}
            </button>
          </div>

          {/* Search & Filters */}
          <div className="bg-[#13192B] border border-[#1C2640] rounded-xl p-3 mb-6 flex items-center justify-between">
            <div className="flex items-center space-x-2 flex-1 max-w-md bg-[#161D31] border border-[#222E4D] rounded-lg px-3 py-1.5">
              <Search className="w-4 h-4 text-[#64748B]" />
              <input
                type="text"
                placeholder="搜索项目名称 / 索引 ID / 标签..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="bg-transparent border-none outline-none text-xs text-[#EFF5FF] placeholder-[#64748B] w-full"
              />
            </div>

            <div className="flex items-center space-x-3 text-xs text-[#94A3B8]">
              <div className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-[#161D31] border border-[#222E4D]">
                <span>共 {filteredProjects.length} 个作品</span>
              </div>
            </div>
          </div>

          {/* Projects Card Grid */}
          {isLoading ? (
            <div className="py-20 flex flex-col items-center justify-center space-y-3 text-[#94A3B8]">
              <Loader2 className="w-8 h-8 animate-spin text-[#A855F7]" />
              <p className="text-xs">正在从本地磁盘检索工程列表...</p>
            </div>
          ) : filteredProjects.length === 0 ? (
            <div className="py-20 text-center space-y-3">
              <div className="w-16 h-16 rounded-2xl bg-[#161D31] border border-[#222E4D] flex items-center justify-center mx-auto text-[#64748B]">
                <FolderKanban className="w-8 h-8" />
              </div>
              <p className="text-sm text-[#94A3B8]">暂无工程，点击上方按钮创建新工程</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredProjects.map((p) => {
                const isCompleted = p.status === 'completed';
                const isInProgress = p.status === 'in_progress';

                return (
                  <div
                    key={p.id}
                    className="bg-[#13192B] border border-[#1C2640] hover:border-[#8B5CF6]/50 rounded-2xl overflow-hidden transition-all hover:shadow-[0_4px_24px_rgba(0,0,0,0.5)] group flex flex-col justify-between"
                  >
                    {/* Thumbnail Visualizer Header */}
                    <div className="h-44 bg-[#161D31] relative flex items-center justify-center border-b border-[#1C2640] overflow-hidden">
                      <div className="absolute inset-0 opacity-15 bg-[radial-gradient(#8B5CF6_1px,transparent_1px)] [background-size:16px_16px]" />

                      {/* Geometric Polygonal Symbol */}
                      <div className="w-24 h-24 rounded-2xl bg-[#1C253D] border border-[#28375C] flex flex-col items-center justify-center transform group-hover:scale-105 transition-transform shadow-inner">
                        <span className="text-3xl text-[#C084FC]">◈</span>
                        <span className="text-[10px] text-[#94A3B8] font-mono mt-1">
                          {p.code}
                        </span>
                      </div>

                      {/* Status Pill Badge */}
                      <div className="absolute top-3 right-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                            isCompleted
                              ? 'bg-[#10B981]/15 text-[#34D399] border-[#10B981]/30'
                              : isInProgress
                              ? 'bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/30'
                              : 'bg-[#2A1745] text-[#C084FC] border-[#58258A]/50'
                          }`}
                        >
                          {isCompleted ? '已展开完成' : isInProgress ? '制作中' : '待展开'}
                        </span>
                      </div>

                      {/* 16-Char Unique Work Index Pill */}
                      <div className="absolute top-3 left-3 bg-[#0D111F]/90 px-2 py-0.5 rounded text-[10px] font-mono text-[#38BDF8] border border-[#1C2640] flex items-center gap-1">
                        <Hash className="w-2.5 h-2.5 text-[#64748B]" />
                        <span>{p.id}</span>
                      </div>
                    </div>

                    {/* Card Body */}
                    <div className="p-4 space-y-3 flex-1 flex flex-col justify-between">
                      <div>
                        <div className="flex items-start justify-between">
                          <div>
                            <h3 className="font-bold text-base text-[#EFF5FF] group-hover:text-[#A855F7] transition-colors">
                              {p.title}
                            </h3>
                            <p className="text-xs text-[#94A3B8] mt-0.5">
                              {p.modelName} · {p.category}
                            </p>
                          </div>
                          <button
                            onClick={(e) => handleDelete(p.id, e)}
                            title="从本地磁盘删除工程"
                            className="p-1 rounded text-[#64748B] hover:text-[#EF4444] transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-2 mt-2 border-t border-[#1C2640] font-mono">
                          <span className="text-[#38BDF8]">{p.faceCount} 面</span>
                          <span className="text-[#64748B]">
                            {p.sheetSize} × {p.sheetCount} · {new Date(p.updatedAt).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                      </div>

                      {/* Actions */}
                      <div className="pt-2 flex items-center justify-between border-t border-[#1C2640]/70">
                        <div className="flex items-center space-x-1.5 flex-wrap gap-y-1">
                          {p.tags?.map((t, idx) => (
                            <span
                              key={idx}
                              className="bg-[#1C253D] px-1.5 py-0.5 rounded text-[10px] text-[#A5B4FC]"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>

                        <Link
                          href={`/workspace/${p.id}`}
                          className="px-3 py-1.5 rounded-lg bg-[#2A1745] hover:bg-gradient-to-r hover:from-[#8B5CF6] hover:to-[#9333EA] text-[#C084FC] hover:text-white border border-[#58258A]/60 text-xs font-semibold flex items-center gap-1 transition-all flex-shrink-0 shadow-sm"
                        >
                          <span>进入工作台</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Bottom Bar matching VideoReach AI style */}
          <div className="mt-10 py-3 border-t border-[#1C2640] flex items-center justify-between text-xs text-[#64748B]">
            <span>本地磁盘持久化 · 总计 {filteredProjects.length} 个作品 · 零浏览器缓存依赖</span>
            <span className="font-mono text-[#8B5CF6]/80">PAPERFORGE ENGINE v2.0</span>
          </div>
        </main>
      </div>
    </div>
  );
}
