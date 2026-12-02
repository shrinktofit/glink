import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';
import type { RouteLocationRaw } from 'vue-router';
import { appKey } from '../app-context.ts';
import { RouteName } from '../router.ts';
import {
  RecentEntryKind,
  recentEntryKey,
  useRecentEntriesStore,
  type RecentEntry,
} from './recent-entries-store.ts';

export interface RecentNavigationRow {
  key: string;
  entry: RecentEntry;
  name: string;
  detail: string;
  to: RouteLocationRaw;
}

export function useRecentNavigation() {
  const { t } = useI18n();
  const app = inject(appKey)!;
  const recents = useRecentEntriesStore();
  const workspaces = computed(() => {
    const recentOrder = new Map(recents.entries.map((entry, index) =>
      [recentEntryKey(entry), index]));
    return (app.catalog.value?.workspaces ?? []).map((workspace): RecentNavigationRow => {
      const entry: RecentEntry = { kind: RecentEntryKind.workspace, id: workspace.id };
      return {
        key: recentEntryKey(entry),
        entry,
        name: workspace.name,
        detail: t('workspace.projectCount', workspace.projectCount),
        to: { name: RouteName.workspace, params: { name: workspace.name } },
      };
    }).sort((a, b) => {
      const aRank = recentOrder.get(a.key) ?? recents.entries.length;
      const bRank = recentOrder.get(b.key) ?? recents.entries.length;
      return aRank - bRank || a.name.localeCompare(b.name);
    });
  });
  const rows = computed(() => recents.entries.flatMap((entry): RecentNavigationRow[] => {
    const key = recentEntryKey(entry);
    if (entry.kind === RecentEntryKind.workspace) {
      const workspace = workspaces.value.find((row) => row.key === key);
      return workspace ? [workspace] : [];
    }
    return [{
      key,
      entry,
      name: entry.path.split('/').filter(Boolean).at(-1) ?? entry.path,
      detail: entry.path,
      to: { name: RouteName.worktree, params: { worktreePath: entry.path } },
    }];
  }));

  return { recents, rows, workspaces };
}
