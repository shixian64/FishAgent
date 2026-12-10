# FishAgent

**面向闲鱼卖家的自托管运营平台，集成 AI 客服、商品管理与自动发货。**

[快速开始](#快速开始) · [部署与文档](#部署与文档) · [Star 趋势](#star-趋势)

## 核心能力

| 能力 | 使用场景 |
| --- | --- |
| AI 客服 | 按需查询买家对话、商品知识库与订单后生成回复，支持人工接管、运行记录和主备模型切换。 |
| Workspace | 用自然语言查询经营数据，准备商品发布、卡密导入或规则调整，按权限和策略确认后执行。 |
| 商品与订单 | 同步商品和订单，维护商品资料与知识库，集中查看订单状态和交付结果。 |
| 自动发货 | 按商品规则在付款后交付文本、卡密、图片或 API 返回的内容，支持库存预留和交付去重。 |
| 账号与协作 | 支持扫码、账号密码和 Cookie 登录。管理员可通过邀请码开放使用，业务数据按用户和授权账号隔离。 |

## 快速开始

需要 Node.js `>=24.12.0 <25`、npm `>=11.6.0 <12` 和 Docker Compose。真实账号登录与验证需要正式版 Google Chrome。

在仓库根目录执行以下命令，已有的 `.env` 会保留。

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm run deps:ci
```

在 `.env` 中配置长期保存的 `CREDENTIAL_ENCRYPTION_KEY`。已有加密数据的实例需继续使用原密钥。启动 Docker 后运行以下命令。

```powershell
npm run dev
```

开发命令会准备 PostgreSQL、Redis 和 MinIO，执行迁移并启动 API、Worker 和 Web。打开终端输出的 Web 地址，首次访问时初始化管理员，再在「账号管理」绑定闲鱼账号，在「设置」配置模型与自动回复。

默认使用真实闲鱼模式，回复发送模式为 `live`。模拟发送可将 `AUTO_REPLY_SEND_MODE` 设为 `simulate`。停止开发服务可运行 `npm run dev:stop`。

## 部署与文档

自托管部署使用 `compose.prod.yml`。环境配置、数据库迁移、备份与回滚见 [生产部署指南](docs/operations/production-deployment.md)。

- [自动回复 Agent](docs/agent/auto-reply/design.md) · [模型主备切换](docs/model-provider-failover-v2.md)
- [Workspace 能力与权限](docs/agent/workspace/WS-VS-05-platform-takeover.md) · [邀请码与用户隔离](docs/invite-registration/PLAN.md)
- [密码登录与授权恢复](docs/operations/password-login-investigation-20261105.md) · [自动化交付运维](docs/automation/delivery-cutover-runbook.md)

### 系统用户 ID 池

系统按发送方 ID 识别平台通知，命中的消息保留在会话中并跳过 AI 回复。运行配置保存后自动生效。初始化、格式和故障处理见 [系统用户 ID 池运维说明](docs/operations/xianyu-system-users.md)。

## 开发

`apps/web/` 是 React + Vite 前端，`apps/api/` 包含 TypeScript API、Worker 和数据库迁移。项目协作流程见 [AGENTS.md](AGENTS.md)。

```powershell
npm run typecheck
npm test
npm run build
```

## 许可证

FishAgent 采用 AGPL-3.0-only 发布。详见 [许可证](LICENSE) 和 [第三方声明](apps/api/THIRD_PARTY_NOTICES.md)。

[友情链接 · Linux Do](https://linux.do/)

## Star 趋势

[![XianYuAgent 的 GitHub Star 累计趋势](https://api.star-history.com/svg?repos=chemmhi/XianYuAgent&type=Date)](https://www.star-history.com/#chemmhi/XianYuAgent&type=date)

### 商品管理：删除旧商品并修改后重发

如果只是想让同一账号里的闲置商品不参与 AI 回复，不需要删除商品，也不用接入闲管家。见[按商品关闭自动回复，以及原生编辑、同步和发布的区别](docs/operations/product-reply-controls.md)。

在商品管理点击**商品标题**。从「从闲鱼删除」预览将保存的完整描述（图文或原文不可读取时须手工补齐），输入原商品编号并确认，平台接受后原记录归档，不删除本地订单、草稿或配置。再点「复制并修改后发布」，修改标题、描述、价格，重新选图、核对运费并确认发布。也可以在删除前先复制并保存新品草稿。图片文件不会随草稿保存，请备份原图。重发沿用原商品的自动回复开关；发布结果不明时，刷新后也不会自动再发，可按实际新品编号核对并关联。新品使用新的闲鱼链接，原收藏和自动发货配置不会迁移。

- 删除是人工操作，不会因为同步、重试或发布新品而自动触发。账号或远端卖家无法核对时不发送请求。
- 显示「删除结果待核对」时，先到闲鱼检查旧链接。网络超时、进程中断或结果不明时会保留占用状态；不要重发删除请求，也不要仅凭列表缺项认定已删除。点击「核对原商品是否仍在售」可用同一卖家的在线详情解除占用；只有已在官方卖家端人工核实永久删除时才可选择人工归档。两者均不会再次向闲鱼提交删除请求。
- 升级先应用迁移 `084_listing_delete_state.sql` 和 `085_listing_republish.sql`。回滚应用时保留该列和旧记录，旧版本不识别删除状态，应暂停旧版商品同步直至升级恢复。本地备份不能恢复平台已删除的链接。
- 隔离回归：配置专用 `INVITE_TEST_DATABASE_URL`（需要创建临时测试库的权限），运行 `node --import tsx --test apps/api/scripts/listing-delete.test.mjs` 和 `node --import tsx apps/web/scripts/e2e-listing-republish.mjs`。后者使用本机 Chrome，可通过 `CHROME_PATH` 指定路径。两者均替换闲鱼写接口，不使用真实卖家账号。

**商品查询：** 默认保留闲鱼列表顺序，点击「创建时间」可切换新到旧、旧到新。商品目录搜索支持标题和外部编号；单独搜索 `%`、`_` 等符号不会匹配整个目录，复制标题时常见的空格、标点差异仍可匹配。隔离回归：设置专用 `INVITE_TEST_DATABASE_URL` 和 `CATALOG_QUERY_E2E=1`，从仓库根目录运行 `node --import tsx apps/web/scripts/e2e-listing-republish.mjs`（本机 Chrome；不使用真实闲鱼账号）。

**批量配置自动化：** 先勾选本页商品，再勾选要调整的规则。切换搜索、状态、排序或页码会清空勾选；提交前可展开商品清单核对标题和编号。启用批量改价时必须明确填写所选商品统一使用的订单目标价（元）；关闭不会清空原目标价。批量切换发货、赠品或求评价时沿用每件商品原有的卡券和文案，不会将一个商品的设置复制给其他商品。

**只改描述，不用删除重发，也不需要付费服务。** 点击商品标题 →「编辑闲鱼描述」→「保存草稿」→「复制待更新文案」。在闲鱼卖家端打开同一件商品，粘贴并保存，再回 FishAgent 点「重新读取并核对」。如果浏览器不允许自动复制，编辑器会选中修改稿供手动复制。遇到线上原文已变化的提示时，先对照新旧内容，不要覆盖他人的修改。保存本地草稿或成功复制都不代表闲鱼已更新。

已有第三方授权的部署可另见[闲管家接入说明](docs/xgj-product-management.md)；上述手动流程不依赖它。
