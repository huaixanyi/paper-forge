# SEGA：独立几何凸出分割项目

从当前纸模项目提取的模型分割实现，算法是 **CGAL 平均曲率流骨架 +
骨架分支/表面归属 + 根部切口校验**。只做几何切分，不识别“腿、头、尾巴”等语义名称。
切分结果使用编号分组，保留开放切口，供纸模展开阶段按组优先展开。

这个文件夹可以单独复制走。Python 代码不导入原项目的 `backend/app`，也不需要
FastAPI、前端、数据库、模型权重或联网服务。原项目的文件没有移动或改写；这是独立快照。

## 内容

```text
sega/
  run.py                         直接运行入口
  pyproject.toml                 可安装的 Python 项目和 sega-split 命令
  requirements.txt               Python 运行依赖
  extraction-sources.json        原始文件路径及提取时的 SHA-256
  PLAN.md                        提取计划与验证记录
  sega/
    segmentation.py             检测、分组 API
    protrusion_candidates.py    候选筛选、单闭环分隔校验及旧骨架回退
    protrusion_branches.py      表面归属、短刺剪枝、完整分支切分
    protrusion_worker.py        原生/WSL 骨架进程适配和响应校验
    topology.py                 独立网格边邻接工具
    mesh_io.py                  保序 OBJ 读取和开放部件导出
    cli.py                      命令行
    cgal-worker/
      CMakeLists.txt            只构建分割所需骨架程序
      src/protrusion_main.cpp   CGAL 骨架实现
  tests/                        算法、输入输出、进程和独立运行测试
```

## 当前实现如何分割

1. 读取闭合三角网格，保留 OBJ 原始顶点/三角面顺序，不按 UV 接缝复制顶点。
2. CGAL 检查连通性、流形性、自交等条件，再提取平均曲率流骨架，以及每个骨架节点
   对应的原始表面顶点。
3. 根据骨架到真实三角面的距离估计局部半径，剪掉短小骨架毛刺，以粗大区域作为根。
4. 按分支长径比、末端聚集程度和表面归属提取凸出区域。混合归属的根部三角面留在主体，
   避免四条腿同时切走后把主体割碎。
5. 要求候选自身连通、剩余主体连通、切口为单个闭环、候选互不重叠，并检查其他分支泄漏。
6. 所有原始三角面恰好归属一个编号组，导出开放部件，不移动顶点，不添加封口面。

完整表面归属可用时采用 `skeleton_attachment_v2`。低层 API 也保留旧版无完整归属骨架的
“分支 + 窄颈稳定区间”回退。实际 CGAL 入口始终要求骨架归属完整覆盖输入顶点。

## 安装 Python 依赖

需要 Python 3.10 或更新版本。在这个文件夹内执行（PowerShell）：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e .
.\.venv\Scripts\python.exe run.py --help
```

Linux 使用 `.venv/bin/python`。不想安装项目本身时，可以安装 `requirements.txt` 后直接
运行 `run.py`；从任意工作目录用入口文件的绝对路径运行也可以。

Python 依赖只有 NumPy、SciPy、trimesh、networkx、rtree。**自动提取骨架还需要下述
原生程序**；只有 Python 依赖不能替代 CGAL 骨架提取。

## 构建或复用骨架程序

### 当前 Windows + 已安装 WSL 的环境

本机已有 Ubuntu-22.04 和 CGAL/Eigen 开发依赖，可直接构建本项目附带的源代码，
不需要重新安装 WSL。下面路径对应当前项目位置；复制到其他位置后需替换 `/mnt/d/...`：

```powershell
wsl --distribution Ubuntu-22.04 --exec cmake -S /mnt/d/model-paper-open/sega/sega/cgal-worker -B /mnt/d/model-paper-open/sega/sega/cgal-worker/build -DCMAKE_BUILD_TYPE=Release
wsl --distribution Ubuntu-22.04 --exec cmake --build /mnt/d/model-paper-open/sega/sega/cgal-worker/build --parallel 1
$env:SEGA_WSL_DISTRO = "Ubuntu-22.04"
```

构建完成后 Python 入口自动查找 `sega/cgal-worker/build/mmesh-protrusion-worker`，
通过 WSL 执行并转换 Windows 盘符路径。输入 OBJ 和程序应位于 WSL 可映射的本地磁盘。
骨架计算有 Python 和 Linux `timeout` 两层时间限制。

也可以通过 `--worker` 复用任意位置已有的兼容骨架程序，不必再次编译：

```powershell
.\.venv\Scripts\python.exe run.py "D:\models\dog.obj" --worker "D:\model-paper-open\cgal-worker\build\mmesh-protrusion-worker" -o "D:\models\dog_parts"
```

### 原生 Linux / Windows

本项目 CMake 需要 C++17 编译器、CGAL、Eigen3 及其开发依赖。Linux 示例：

```sh
cmake -S sega/cgal-worker -B sega/cgal-worker/build -DCMAKE_BUILD_TYPE=Release
cmake --build sega/cgal-worker/build --parallel 1
```

Windows 可以用已配置好 CGAL/Eigen 的 MSVC/vcpkg 工具链构建，并以 `--worker` 指定 `.exe`。
原生 `.exe` 或原生 Linux 环境不使用 WSL。本次实机验证使用 WSL，未验证 Windows 原生编译。

查找顺序：`--worker` / `SEGA_SKELETON_WORKER` → 包内 Windows 程序 → 原生 PATH → 包内 Linux 程序。
也兼容原项目的 `MMESH_PROTRUSION_WORKER`、`MMESH_PROTRUSION_WSL_DISTRO` 环境变量；
新的 `SEGA_*` 变量优先。安装为 wheel 时也包含 C++ 源代码和 CMake 文件，二进制需自行构建或指定。

## 运行

```powershell
.\.venv\Scripts\python.exe run.py "D:\models\dog.obj" -o "D:\models\dog_parts"
```

安装项目后也可以使用：

```powershell
.\.venv\Scripts\python.exe -m sega "D:\models\dog.obj" -o "D:\models\dog_parts"
.\.venv\Scripts\sega-split.exe "D:\models\dog.obj" -o "D:\models\dog_parts"
```

`--timeout 120` 指定骨架进程的秒数。省略 `-o` 时，输出到输入模型旁的 `模型名_sega`。
输出目录必须不存在，防止覆盖以前的结果。没有有效凸出候选时仍导出完整主体组，
`rejected` 中记录原因，不会伪造部件。
骨架是数值计算结果，不强制固定的候选数量；不同运行可能有细微切口差异或不同数量的候选。
同一模型和同一骨架输入下，提取后的候选算法与原实现一致。

输出内容：

- `result.json`：全部候选、拒绝原因、分组、`face_region_ids`、每组原始面编号、
  `locked_region_edges`、输入文件哈希和 `cut_policy: "open"`。
- `grouped.obj`：整个模型，使用 OBJ `g part_001` 等记录分组；保留原始顶点坐标和三角面顺序。
- `parts/part_001.obj` 等：各编号部件，保留原坐标，局部重编号顶点，**切口不封闭**。
- `skeleton.json`：骨架节点、边、原始顶点归属及输入哈希。

独立 OBJ 输出仅包含几何和编号，不带原始贴图、材质、法线或 UV。原始面编号均为从零开始。
整体 OBJ 的 `g` 可能重复出现，以保留三角面顺序；各部件文件可用于不支持 OBJ 分组的软件。

## Python API

```python
from sega import segment_file
from sega.mesh_io import export_result

mesh, result, skeleton = segment_file("dog.obj", timeout_seconds=120)
export_result(mesh, result, "dog_parts", skeleton=skeleton)
```

只需要算法、已有可靠骨架时：

```python
from sega import detect_protrusion_candidates, group_candidates

# mesh 为 trimesh.Trimesh；graph 为与这个网格顶点顺序严格一致的骨架数据。
detected = detect_protrusion_candidates(mesh, graph)
groups = group_candidates(mesh, detected["candidates"])
# 也可传 candidate_ids=[...] 只采用部分候选，未选择的源面留在主体。
```

在纸模项目中，使用 `face_region_ids` 作为每个源面的分组标记，并把 `locked_region_edges`
作为展开不可跨越的分组边界。这样每组独立展开，纸张仍可放入多个组。

## 输入限制与范围

输入为闭合、连通、方向一致、无自交、无退化面的三角 OBJ。不进行隐式焊点、自动三角化、
减面、修复、单位缩放或补面，以免破坏原始面映射。不合格输入会明确报错；需要修复时先使用
原项目的清洗/网格修复流程，再运行此工具。STL、GLB 等请先转换为合格三角 OBJ。

本项目提取的是“模型凸出部分分割”，不包括 QEM、模型清洗、语义识别、岛面切割、胶舌、
纸张排版或 PDF 渲染。原项目仍使用原来的代码，这份独立快照以后不会自动同步其修改。

## 测试

```powershell
.\.venv\Scripts\python.exe -m pip install -e ".[test]"
.\.venv\Scripts\python.exe -m pytest -q
```

未构建骨架程序时，真实 CGAL 测试会跳过，Python 几何和进程协议测试仍运行。
设置 `MMESH_REQUIRE_SKELETON_WORKER=1` 可要求真实程序必须可用。
提取来源和实机验证记录见 `extraction-sources.json`、`PLAN.md`。
