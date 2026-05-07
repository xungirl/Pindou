# Pindo 拼豆图纸生成器

将图片转为像素图，并生成带 `mard` 色号标注的拼豆图纸。支持网页版（推荐）和 Python 桌面版。

## 功能

- 本地离线运行，不调用 API
- 自定义尺寸（宽 × 高，如 `30x40`、`50x50`）
- 三种生成模式：
  - `精细还原`：保留原图细节，适合复杂图案
  - `粗略还原`：轮廓清晰，适度简化色彩
  - `简单色彩`：大色块归纳，便于初学创作
- 每个方格标注 `mard` 色号
- 图纸底部生成色号统计色块
- 同时支持导出 `CSV` 色号用量清单
- 支持导入自定义色板（JSON / CSV 格式）

## 目录

```
Pindo/
├── app.py                  # Python 桌面版（Tkinter GUI）
├── palette_mard.json       # 默认色板（mard 290 色）
├── requirements.txt        # 桌面版依赖
├── web/
│   ├── index.html          # 网页版入口（双击打开）
│   ├── app.js              # 网页版逻辑
│   ├── style.css           # 网页版样式
│   └── palette.default.js  # 网页版默认色板
└── 示例/                   # 示例原图与生成结果
```

## 运行方式

### A. 网页版（推荐，无需安装）

直接双击 `web/index.html` 在浏览器中打开即可使用。

功能包括：
- 拖拽 / 点击上传原图
- 分别设置宽度和高度（格数）
- 选择生成模式
- 导入自定义色板（JSON / CSV）
- 色系 / 单色筛选
- 导出像素图、拼豆图纸、色号统计 CSV

### B. Python 桌面版

**macOS / Linux：**
```bash
cd Pindo
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python3 app.py
```

**Windows：**
```powershell
cd Pindo
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py
```

**macOS 注意：** 需要安装 Tk 支持：
```bash
brew install tcl-tk
brew install python-tk@3.14   # 按实际 Python 版本替换
```

## 色板导入格式（网页版）

### JSON

```json
[
  {"code": "A1", "name": "珍珠白", "rgb": [250, 244, 200]},
  {"code": "A2", "name": "淡黄", "rgb": [255, 255, 213]}
]
```

### CSV（两种格式均支持）

```csv
code,name,r,g,b
A1,珍珠白,250,244,200
A2,淡黄,255,255,213
```

```csv
code,name,hex
A1,珍珠白,#FAF4C8
A2,淡黄,#FFFFD5
```
