# PAPERFORGE · 纸模智能生产系统 (Dark Command Center)

---

- 使用的AI工具

	- vscode + claude code插件 （主要做复杂算法层）

		- claude code调用模型：GPT-6.1-sol (High)

	- chatgpt桌面版中codex （主要做复杂算法层）

		- 调用模型：GPT-6.1-sol (High)

	- Antigravity CLI （主要配合skill做前端UI层）

		- 调用模型：Gemini 3.8 Flash (High) + Gemini 4 Argon

- AI对话记录：见仓库文件夹（chat-session）


---

基于 Figma 原型设计（[MuEDpT3CiYXiGc9AKLBPgJ](https://www.figma.com/design/MuEDpT3CiYXiGc9AKLBPgJ)）1:1 还原构建的低多边形（Low-Poly）3D 纸模生产级工作台。

> 📖 **核心技术演进规划**：深入剖析纸艺大师底层几何原理与系统五大工业级借鉴方案，详见 [纸艺大师面片与曲面展开借鉴方案.md](file:///D:/01/lastui/纸艺大师面片与曲面展开借鉴方案.md)。

---

## 🌟 核心特性与技术架构

- **技术栈**：Next.js (App Router) + TypeScript + Tailwind CSS + Three.js / React Three Fiber + Zustand
- **双向数据联动**：
  - 统一的 `Face ID`、`Part ID` 与 `Island ID` 数据结构；
  - 3D 视口中鼠标悬停/点击任意低多边形网格面，2D 展开纸样画布实时聚焦对应岛屿与多边形；
  - 2D 画布中选中任意面片或岛屿，3D 模型自动高亮对应面及拓扑轮廓。
- **真实交互工作台**：
  - **3D 视口**：自由平移、旋转、缩放、切换线框模式、复位视角；
  - **2D 展开画布**：多页纸张（P1-P6）切换、岛屿拖拽、旋转、山谷折痕与胶粘片（Flaps）配对标识显示；
  - **部件结构树**：头部、双耳、躯干、前肢、后肢、卷尾的显隐控制与面数统计；
  - **工作台 6 大流水线阶段**：
    1. `01 模型导入与修复`：OBJ/GLB 导入、几何检查、流形边诊断；
    2. `02 切缝编辑`：相邻边连接策略、折边宽度微调、操作历史记录；
    3. `03 质量检测`：可制作性综合评分 (92/100 A级)、最小尖角 (<18°) 警告定位、一键自动修复；
    4. `04 展开排版`：A3/A4 纸张排版、打印预检、利用率优化；
    5. `05 材质纹理`：赤柴棕金、内耳粉色等材质插槽即时调整、UV 烘焙；
    6. `06 拼装说明`：分步动画演示、边缘编码对齐（A3 ↔ B7）、版本快照管理与 PDF 导出。
- **页面路由**：
  - `/`：门户首页（00 · 客户门户首页 / PAPERFORGE）
  - `/projects`：项目库与版本管理（WORKSPACE · 07 我的项目库）
  - `/workspace`：创作工作台（WORKSPACE · 01 - 06 模式切换）
  - `/api/papercraft`：纸模算法后端预留契约接口

---

## 🚀 启动与运行

```bash
# 安装依赖
npm install

# 启动开发服务器
npm run dev

# 访问地址
http://localhost:3000
```
