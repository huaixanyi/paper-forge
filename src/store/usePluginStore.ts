import { create } from 'zustand';
import { useUserStore } from './useUserStore';

interface PluginUIState {
  activeModal: 'ai-retexture' | 'permission-lock' | null;
  targetPluginId: string | null;
  openPlugin: (pluginId: string) => void;
  closeModal: () => void;
}

export const usePluginStore = create<PluginUIState>((set) => ({
  activeModal: null,
  targetPluginId: null,

  openPlugin: (pluginId: string) => {
    if (pluginId === 'ai-retexture') {
      const hasPerm = useUserStore.getState().hasPermission('ai_retexture');
      if (hasPerm) {
        set({ activeModal: 'ai-retexture', targetPluginId: pluginId });
      } else {
        set({ activeModal: 'permission-lock', targetPluginId: pluginId });
      }
    }
  },

  closeModal: () => {
    set({ activeModal: null, targetPluginId: null });
  },
}));
