# SDS 图源与生成说明

本目录存放《Hesio 软件设计规格说明书 v1.0》的图源与中间产物。

- `figs/`：12 张设计图的 2 倍分辨率 PNG，由 `tools/sds_figs.py` 生成（SVG → Chrome 无头截图）。
- `toc_pages.json`：目录页码表，由 PDF 实测得到，供文档构建脚本写入目录。

## 重新生成

```bash
# 1. 生成插图（可选参数为图号，缺省全量）
python tools/sds_figs.py

# 2. 构建文档（第一遍：目录页码占位）
python tools/docx_build_sds.py
# 3. 转 PDF 后量出各标题页码，写入 toc_pages.json（见 tools 说明）
# 4. 第二遍：写入真实页码
python tools/docx_build_sds.py --pages docs/design/sds/toc_pages.json
```

模板位于 `docs/templates/软件设计规格说明书模板.docx`，正文内容块在 `tools/sds_content_1.py`～`sds_content_3.py`。
