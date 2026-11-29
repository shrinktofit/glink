export class GitDiffChangedError extends Error {
  constructor() {
    super('差异内容已变化，请刷新后重新选择差异块。');
    this.name = 'GitDiffChangedError';
  }
}
