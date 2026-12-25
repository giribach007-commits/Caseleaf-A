import type { WorkspaceStore } from './auth-types.ts';
import { isSupabaseConfigured } from './env.ts';
import { PreviewStore } from './preview-store.ts';
import { SupabaseStore } from './supabase-store.ts';

export const previewStore = new PreviewStore();
export const supabaseStore = new SupabaseStore();

export function getStore(): WorkspaceStore {
  return isSupabaseConfigured() ? supabaseStore : previewStore;
}
