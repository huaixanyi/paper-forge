import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'PAPERFORGE · 纸模智能生产系统 | Dark Command Center',
  description: '将任意 3D 模型转化为真实可制作的低多边形纸模。智能减面、切缝展开、纸张排版，一站式完成。',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN">
      <body className="antialiased min-h-screen bg-[#0B0F19] text-[#EFF5FF]">
        {children}
      </body>
    </html>
  );
}
