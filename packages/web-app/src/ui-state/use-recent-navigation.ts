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
  createdAt?: string;
  to: RouteLocationRaw;
}

export function useRecentNavigation() {
  const { t } = useI18n();
  const app = inject(appKey)!;
  const recents = useRecentEntriesStore();
  const workspaces = computed(() => {
    const recentOrder = new Map(recents.entries.map((entry, index) =>
      [recentEntryKey(entry), { index, openedAt: entry.openedAt }]));
    return [...app.catalog.value?.workspaces ?? []].sort((a, b) => {
      const aVisit = recentOrder.get(`workspace:${a.id}`);
      const bVisit = recentOrder.get(`workspace:${b.id}`);
      const aCreated = Date.parse(a.createdAt);
      const bCreated = Date.parse(b.createdAt);
      const aTime = Math.max(aCreated, aVisit?.openedAt ?? aCreated);
      const bTime = Math.max(bCreated, bVisit?.openedAt ?? bCreated);
      return bTime - aTime
        || (aVisit?.index ?? recents.entries.length) - (bVisit?.index ?? recents.entries.length)
        || a.name.localeCompare(b.name);
    }).map((workspace): RecentNavigationRow => {
      const entry: RecentEntry = {
        kind: RecentEntryKind.workspace,
        id: workspace.id,
        openedAt: recentOrder.get(`workspace:${workspace.id}`)?.openedAt,
      };
      return {
        key: recentEntryKey(entry),
        entry,
        name: workspace.name,
        detail: t('workspace.projectCount', workspace.projectCount),
        createdAt: workspace.createdAt,
        to: { name: RouteName.workspace, params: { name: workspace.name } },
      };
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
