'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import { WorkspaceView } from '@/components/workbench/WorkspaceView';

export default function DynamicWorkspacePage({ params }: { params?: { id?: string } }) {
  const routeParams = useParams();
  const id = (params?.id || (routeParams?.id as string) || '').trim();

  return <WorkspaceView projectId={id} />;
}
