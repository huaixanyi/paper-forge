'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { HardDrive, Loader2 } from 'lucide-react';

export default function WorkspaceIndexRedirect() {
  const router = useRouter();
  const [status, setStatus] = useState('正在连接本地存储工作区...');

  useEffect(() => {
    let isCancelled = false;

    async function redirectWorkspace() {
      try {
        // Query local storage workspace list with NO CACHE
        const res = await fetch(`/api/workspace?_t=${Date.now()}`, {
          cache: 'no-store',
          headers: {
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'Pragma': 'no-cache',
          },
        });

        if (isCancelled) return;

        if (res.ok) {
          const data = await res.json();
          const targetId = data.lastActiveId || data.projects?.[0]?.id;
          if (targetId) {
            router.replace(`/workspace/${targetId}`);
            return;
          }
        }

        // If no project exists yet, create one
        setStatus('正在创建新的工作区工程...');
        const createRes = await fetch('/api/workspace', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
        });
        if (createRes.ok) {
          const createData = await createRes.json();
          if (createData.id) {
            router.replace(`/workspace/${createData.id}`);
            return;
          }
        }
      } catch (err: any) {
        console.error('Failed to resolve workspace:', err);
      }
    }

    redirectWorkspace();

    return () => {
      isCancelled = true;
    };
  }, [router]);

  return (
    <div className="h-screen w-screen flex flex-col items-center justify-center bg-[#0B0F19] text-[#EFF5FF] select-none font-sans">
      <div className="flex flex-col items-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-[#161D31] border border-[#222E4D] flex items-center justify-center shadow-[0_0_20px_rgba(139,92,246,0.15)]">
          <HardDrive className="w-7 h-7 text-[#A855F7] animate-pulse" />
        </div>
        <div className="flex items-center space-x-2 text-xs text-[#94A3B8]">
          <Loader2 className="w-4 h-4 animate-spin text-[#A855F7]" />
          <span>{status}</span>
        </div>
      </div>
    </div>
  );
}
