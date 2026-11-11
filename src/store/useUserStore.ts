import { create } from 'zustand';
import { PermissionKey, UserProfile, UserRole } from '@/types/permission';

interface UserState {
  user: UserProfile;
  hasPermission: (permission: PermissionKey) => boolean;
  setRole: (role: UserRole) => void;
  togglePermission: (permission: PermissionKey) => void;
  grantPermission: (permission: PermissionKey) => void;
  revokePermission: (permission: PermissionKey) => void;
}

const DEFAULT_PERMISSIONS_BY_ROLE: Record<UserRole, PermissionKey[]> = {
  free: [],
  pro: ['ai_retexture', 'batch_export', 'pro_wasm_simplify'],
  enterprise: ['ai_retexture', 'batch_export', 'pro_wasm_simplify', 'custom_watermark'],
};

export const useUserStore = create<UserState>((set, get) => ({
  user: {
    id: 'usr_paperforge_creator',
    name: 'Paperforge 创作者',
    role: 'free', // Default to free to demonstrate the permission gating
    permissions: [],
    quota: {
      aiRetextureRemaining: 0,
      aiRetextureTotal: 50,
    },
  },

  hasPermission: (permission: PermissionKey) => {
    const permissions = get().user.permissions;
    return permissions.includes(permission);
  },

  setRole: (role: UserRole) => {
    const rolePermissions = DEFAULT_PERMISSIONS_BY_ROLE[role] || [];
    set((state) => ({
      user: {
        ...state.user,
        role,
        permissions: rolePermissions,
        quota: {
          ...state.user.quota,
          aiRetextureRemaining: role === 'free' ? 0 : 50,
        },
      },
    }));
  },

  togglePermission: (permission: PermissionKey) => {
    const { user } = get();
    const exists = user.permissions.includes(permission);
    const newPerms = exists
      ? user.permissions.filter((p) => p !== permission)
      : [...user.permissions, permission];

    set((state) => ({
      user: {
        ...state.user,
        permissions: newPerms,
        role: newPerms.includes('ai_retexture') ? 'pro' : 'free',
        quota: {
          ...state.user.quota,
          aiRetextureRemaining: newPerms.includes('ai_retexture') ? 50 : 0,
        },
      },
    }));
  },

  grantPermission: (permission: PermissionKey) => {
    const { user } = get();
    if (!user.permissions.includes(permission)) {
      set((state) => ({
        user: {
          ...state.user,
          permissions: [...state.user.permissions, permission],
          role: 'pro',
          quota: {
            ...state.user.quota,
            aiRetextureRemaining: 50,
          },
        },
      }));
    }
  },

  revokePermission: (permission: PermissionKey) => {
    set((state) => ({
      user: {
        ...state.user,
        permissions: state.user.permissions.filter((p) => p !== permission),
      },
    }));
  },
}));
