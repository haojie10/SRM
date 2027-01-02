# OrderSRM · 外贸订单全生命周期协同系统

基于 **monday.com 纯净效率风** 打造的外贸订单协同、品质双控与交付风控系统。

## 核心功能
1. **采购合同 PDF 精准解析与导入**：直接上传导出的 PDF 采购合同（动态支持单/多 SKU 行），自动提取合同头、SKU 明细、工厂交期、付款方式、下合同前审核结果与附件页测试项，并将内嵌产品图自动转存至 **腾讯云 COS**（未配 COS 时自动存本地 `uploads/`）。
2. **统一「预录差异确认」引擎（改单重导 & AI 智能体 MCP 共用）**：重新上传修改后的采购合同，或外部智能体（Antigravity / WorkBuddy）通过 MCP/API 提交进度更新时，系统自动保留原行所有已有数据并在下方生成橙色虚线「预录待确认行」，逐格高亮差异点（旧值 → 新值），经跟单确认后覆盖原行并全量留痕。
3. **客户级节点模板、手调锁定 & 红黄绿预警闭环**：跟单可按不同客户定制节点与提前天数；有 ETD 按 ETD 倒推，无 ETD 自动按工厂交期倒推；跟单手调节点计划日自动锁定（业务二次改 ETD 不覆写，若倒挂自动红灯提醒复核）。
4. **精细行级与岗位级权限切分 + 财务独立收口内控**：
   - **订单范围**：管理层、供管经理、跟单、品质、财务查看全公司订单；各业务分司严格按分司隔离（含订单看板、预警中心、每日异常预览、周会风险、拼柜、供方付款、供应商列表与 MCP）。
   - **岗位信息边界**：
     - **跟单 / 供管经理 / 管理层**：全公司全节点主控视角（看单价与总额）。
     - **业务**：本分司订单全节点信息（含品质、生产、财务交单、单价与总额），不越权看其他分司任何数据。
     - **品质端口（QA）**：全公司订单，仅看品质相关节点与预警（产前样、第三方检测、大货样、验货、特采），屏蔽采购单价/总价、供方付款、拼柜出运与财务节点。
     - **财务端口（Finance）**：全公司订单，仅看财务相关节点与信息（合同回签、出运交单、供方付款台账、采购单价与总额、拼柜出运页），屏蔽工艺单与品质/生产过程细节。
   - **财务独立收口内控逻辑（防人为篡改）**：`合同回签` 与 `出运交单` 作为财务独立收口节点——由跟单线下催回签合同、集齐全部出运单据后移交财务，**必须由财务在系统核对确认关闭**（跟单无权自点完成），确保线上状态与线下纸质/档案留痕严格一致。
5. **局域网共享路径闭环**：工艺单、产前样、第三方检测报告与验货报告均支持填报共享盘路径（如 `\\fileserver\share\...`），看板直接提供「一键复制路径」胶囊。
6. **拼柜出运、供方付款台账、归档与周会风险直出**：支持多合同拼柜、独立供方付款台账、订单闭环归档、每日 17:30 企微群异常日报推送，以及按岗位裁剪的周会风险直出页。
7. **内置个人权限 MCP Server（`/api/mcp`）**：每位员工可在「MCP / 账号」页一键复制专属配置接入外部 AI 智能体。
8. **PC + 手机端 H5 自适应**：外出/工厂手机访问自动切换为卡片流与横向节点胶囊。

---

## 本机快速启动

### 1. 配置账号花名册与初始密码（与 Git 解耦，保护隐私）
- 复制环境变量模板：
  ```bash
  cp backend/.env.example backend/.env
  ```
  在 `backend/.env` 中设置 `INITIAL_USER_PASSWORD`（初始密码）与 `JWT_SECRET_KEY`。
- 如需导入企业真实员工清单，请复制 `backend/roster.example.json` 为 `backend/roster.local.json` 并修改为实际人员信息（该文件已在 `.gitignore` 中忽略，**不会提交到 Git**）。

### 2. 启动后端（端口 8010）
```bash
cd backend
python -m uvicorn main:app --host 127.0.0.1 --port 8010 --reload
```

### 3. 启动前端（端口 5173）
```bash
cd frontend
npm run dev
```

浏览器打开 `http://localhost:5173` 登录使用（默认脱敏演示花名册见 `backend/roster.example.json`，初始密码由 `.env` 中 `INITIAL_USER_PASSWORD` 指定；登录后请及时在「账号」页修改个人密码）。

---

## 服务器 Docker 部署

1. 在 DNS 为你的域名（如 `srm.example.com`）添加 `A` 记录指向服务器公网 IP。
2. 将本项目部署至服务器（例如 `/opt/srm`），在根目录创建 `.env`（可参考 `.env.example`）：
   ```env
   APP_NAME=SRM 订单协同系统
   CORS_ORIGINS=https://srm.example.com
   POSTGRES_PASSWORD=换成你的强密码
   JWT_SECRET_KEY=换成64位随机密钥
   INITIAL_USER_PASSWORD=换成你的初始密码
   SEED_DEMO_ORDERS=false
   COS_SECRET_ID=你的腾讯云SecretId
   COS_SECRET_KEY=你的腾讯云SecretKey
   COS_REGION=ap-shanghai
   COS_BUCKET=你的COS存储桶名
   WECOM_WEBHOOK_URL=你的企微群机器人Webhook
   ```
3. 如使用私有员工花名册，将 `backend/roster.local.json` 上传至服务器并取消 `docker-compose.yml` 中的只读挂载注释。
4. 启动容器：
   ```bash
   cd /opt/srm
   docker compose up -d --build
   ```
5. 配置宿主机 Nginx（参考 `deploy/nginx-host.example.conf`）并使用 `certbot` 申请 HTTPS 证书。
