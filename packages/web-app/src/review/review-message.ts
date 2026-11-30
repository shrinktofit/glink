import { DiffSide } from '../diff/diff-selection.js';
import {
  reviewComparisonLabels,
  type ReviewComment,
  type ReviewScope,
} from './review-types.js';

function codeBlock(content: string) {
  const runs = content.match(/`+/g) ?? [];
  const fence = '`'.repeat(Math.max(3, ...runs.map((run) => run.length + 1)));
  return `${fence}\n${content}\n${fence}`;
}

export function formatReviewMessage(
  scope: ReviewScope, summary: string, comments: readonly ReviewComment[],
) {
  const parts = [`请逐条分析并回答下面的代码评论。代码引用是保存评论时的快照。`,
    `工作区 / 工作树：${scope.name}`];
  if (summary.trim()) {
    parts.push(`总说明：\n${summary.trim()}`);
  }
  comments.forEach((comment, index) => {
    const { source, selection } = comment.quote;
    const side = selection.side === DiffSide.original ? '旧版' : '新版';
    const range = selection.range;
    parts.push([
      `## 评论 ${index + 1}：${source.projectName} / ${source.path}`,
      `工作树：${source.worktreePath}`,
      `比较：${reviewComparisonLabels[source.comparison]}`
      + (source.commit
        ? ` ${source.baseCommit ? `${source.baseCommit} → ` : ''}${source.commit}`
        : source.head ? `（HEAD ${source.head}）` : ''),
      `选区：${side} L${range.startLineNumber}:${range.startColumn}`
      + `–L${range.endLineNumber}:${range.endColumn}`,
      comment.body,
      `选中内容：\n${codeBlock(selection.text)}`,
      `旧版上下文（从 L${selection.original.startLineNumber} 开始）：\n`
      + codeBlock(selection.original.text),
      `新版上下文（从 L${selection.modified.startLineNumber} 开始）：\n`
      + codeBlock(selection.modified.text),
    ].join('\n\n'));
  });
  return parts.join('\n\n');
}
