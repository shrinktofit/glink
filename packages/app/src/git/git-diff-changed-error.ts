export class GitDiffChangedError extends Error {
  constructor(message = '差异内容已变化，请刷新后重新选择差异块。') {
    super(message);
    this.name = 'GitDiffChangedError';
  }
}
