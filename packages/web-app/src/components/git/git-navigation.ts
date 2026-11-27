import type { GitReference } from '@glink/protocol/git';

/** Graph labels retain their namespace so equal branch/tag names stay distinct. */
export interface GitReferenceLabel extends GitReference {
  ref: string;
}

export enum GitView {
  localChanges = 'local-changes',
  history = 'history',
}
