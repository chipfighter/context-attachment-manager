# Context Attachment Manager

CAM 在发送请求时管理多模态上下文。**原始对话和素材始终只读**。真实会话、素材及其衍生数据只留在本机 `local/` 或 CAM 数据目录，禁止提交。仓库不写个人绝对路径。

按任务选读。工作树、发布标签和拟议方案可能处在不同阶段。

- 判断功能边界和验收看[产品规格](docs/spec.md)。定位代码、数据流和回归测试看[技术设计](docs/design.md)。
- 开发环境、文档分工和[方案状态](docs/README.md#plans)见[维护指南](docs/README.md)。提交贡献看 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 验证改动看[测试指南](spike/README.md)。离线测试不需要模型账号。评估性能看[评测方法](eval/benchmarks/README_CN.md)。
