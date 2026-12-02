# Merge editor

复用 `vendor/vscode` 的三路合并模型、冲突操作、编辑器视图、对齐和滚动同步。
上游提交与 `monaco-editor/package.json` 的 `vscodeRef` 一致。

构建时将所需源码复制到 `.generated`，应用 `patches/standalone.patch`，再生成独立包。
补丁替换 workbench 宿主和标题菜单，保留上游合并算法和编辑器交互。
Monaco 模块通过构建适配器引用应用已有实例；未随 Monaco 发布的内部实现和常量来自上游。
生成文件不提交，上游 MIT 许可证随产物保留。
