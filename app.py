import json
import os
import csv
from collections import Counter
from dataclasses import dataclass
from typing import List, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps
import tkinter as tk
from tkinter import ttk, filedialog, messagebox


@dataclass
class BeadColor:
    code: str
    name: str
    rgb: Tuple[int, int, int]


def load_palette(path: str) -> List[BeadColor]:
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    return [BeadColor(d["code"], d.get("name", d["code"]), tuple(d["rgb"])) for d in data]


def smart_resize_cover(img: Image.Image, width: int, height: int) -> Image.Image:
    """Keep aspect ratio by center-cropping to target ratio before resize."""
    src_w, src_h = img.size
    target_ratio = width / height
    src_ratio = src_w / src_h

    if src_ratio > target_ratio:
        new_w = int(src_h * target_ratio)
        x0 = (src_w - new_w) // 2
        crop = img.crop((x0, 0, x0 + new_w, src_h))
    else:
        new_h = int(src_w / target_ratio)
        y0 = (src_h - new_h) // 2
        crop = img.crop((0, y0, src_w, y0 + new_h))

    return crop.resize((width, height), Image.Resampling.LANCZOS)


def calc_edge_mask(rgb_arr: np.ndarray, percentile: float = 82.0) -> np.ndarray:
    gray = (0.299 * rgb_arr[:, :, 0] + 0.587 * rgb_arr[:, :, 1] + 0.114 * rgb_arr[:, :, 2]).astype(np.float32)
    gx = np.zeros_like(gray)
    gy = np.zeros_like(gray)
    gx[:, 1:] = np.abs(gray[:, 1:] - gray[:, :-1])
    gy[1:, :] = np.abs(gray[1:, :] - gray[:-1, :])
    edge = gx + gy
    th = np.percentile(edge, percentile)
    return edge >= th


def get_palette_budget(width: int, height: int, mode_name: str, palette_len: int) -> int:
    # 50x50 作为基准：在该尺寸下尽量保持可辨识主体。
    scale = (width * height) / 2500.0
    scale = max(0.45, min(2.2, scale))

    if mode_name == "fine":
        base = 60
        lo = 42
        hi = 140
    elif mode_name == "rough":
        base = 38
        lo = 26
        hi = 95
    else:
        base = 24
        lo = 16
        hi = 64

    budget = int(round(base * scale))
    budget = max(lo, min(hi, budget))
    return max(2, min(palette_len, budget))


def quantize_to_palette(rgb_arr: np.ndarray, palette: List[BeadColor]) -> np.ndarray:
    palette_rgb = np.array([c.rgb for c in palette], dtype=np.int16)
    pixels = rgb_arr.reshape(-1, 3).astype(np.int16)
    dists = ((pixels[:, None, :] - palette_rgb[None, :, :]) ** 2).sum(axis=2)
    idx = np.argmin(dists, axis=1)
    return idx.reshape(rgb_arr.shape[:2])


def quantize_with_budget(rgb_arr: np.ndarray, palette: List[BeadColor], budget: int) -> np.ndarray:
    full_map = quantize_to_palette(rgb_arr, palette)
    unique, counts = np.unique(full_map, return_counts=True)

    if unique.size <= budget:
        return full_map

    order = np.argsort(-counts)
    keep = unique[order[:budget]]

    subset_rgb = np.array([palette[int(i)].rgb for i in keep], dtype=np.int16)
    pixels = rgb_arr.reshape(-1, 3).astype(np.int16)
    dists = ((pixels[:, None, :] - subset_rgb[None, :, :]) ** 2).sum(axis=2)
    pick = np.argmin(dists, axis=1)
    mapped = keep[pick].reshape(rgb_arr.shape[:2])
    return mapped.astype(np.int32)


def cleanup_isolated(index_map: np.ndarray, passes: int, min_support: int, edge_mask: np.ndarray = None) -> np.ndarray:
    out = index_map.copy()
    h, w = out.shape

    for _ in range(passes):
        padded = np.pad(out, ((1, 1), (1, 1)), mode="edge")
        nxt = out.copy()
        for y in range(h):
            for x in range(w):
                if edge_mask is not None and edge_mask[y, x]:
                    continue
                block = padded[y:y + 3, x:x + 3].reshape(-1).tolist()
                freq = Counter(block)
                cur = int(out[y, x])
                if freq.get(cur, 0) >= min_support:
                    continue
                nxt[y, x] = freq.most_common(1)[0][0]
        out = nxt

    return out


def block_majority(index_map: np.ndarray, block: int) -> np.ndarray:
    if block <= 1:
        return index_map

    out = index_map.copy()
    h, w = out.shape
    for y0 in range(0, h, block):
        for x0 in range(0, w, block):
            ys = min(h, y0 + block)
            xs = min(w, x0 + block)
            part = out[y0:ys, x0:xs].reshape(-1).tolist()
            maj = Counter(part).most_common(1)[0][0]
            out[y0:ys, x0:xs] = maj
    return out


def to_rgb_from_index(index_map: np.ndarray, palette: List[BeadColor]) -> np.ndarray:
    palette_rgb = np.array([c.rgb for c in palette], dtype=np.uint8)
    return palette_rgb[index_map]


def prepare_mode_rgb(img: Image.Image, width: int, height: int, mode_name: str) -> Tuple[np.ndarray, np.ndarray]:
    base = smart_resize_cover(img, width, height).convert("RGB")
    base = ImageOps.autocontrast(base, cutoff=1)

    if mode_name == "fine":
        proc = base.filter(ImageFilter.UnsharpMask(radius=1.2, percent=130, threshold=2))
        arr = np.array(proc, dtype=np.uint8)
        edge_mask = calc_edge_mask(np.array(base, dtype=np.uint8), percentile=84)
        return arr, edge_mask

    if mode_name == "rough":
        # 保留主体边界，轻度简化局部纹理。
        smooth = base.filter(ImageFilter.MedianFilter(size=3)).filter(ImageFilter.GaussianBlur(radius=0.45))
        proc = Image.blend(base, smooth, alpha=0.58).filter(ImageFilter.UnsharpMask(radius=0.9, percent=120, threshold=2))
        arr = np.array(proc, dtype=np.uint8)
        edge_mask = calc_edge_mask(np.array(base, dtype=np.uint8), percentile=80)
        return arr, edge_mask

    # simple: 面向创作的大色块，但保留可识别轮廓。
    down = base.resize((max(1, width // 2), max(1, height // 2)), Image.Resampling.BOX)
    up = down.resize((width, height), Image.Resampling.BILINEAR)
    smooth = up.filter(ImageFilter.MedianFilter(size=5))
    proc = Image.blend(base, smooth, alpha=0.72)
    arr = np.array(proc, dtype=np.uint8)
    edge_mask = calc_edge_mask(np.array(base, dtype=np.uint8), percentile=78)
    return arr, edge_mask


def render_pattern(index_map: np.ndarray, palette: List[BeadColor], title: str, mode_zh: str) -> Image.Image:
    h, w = index_map.shape
    cell = 34 if max(h, w) <= 30 else 26
    margin = 30
    footer_line_h = 26

    counts = Counter(index_map.reshape(-1).tolist())
    sorted_counts = sorted(counts.items(), key=lambda x: (-x[1], palette[x[0]].code))
    footer_lines = [
        f"尺寸: {w}x{h}   模式: {mode_zh}   总颗数: {w * h}",
        "色号统计: " + "  |  ".join([f"{palette[i].code}({palette[i].name}): {c}" for i, c in sorted_counts])
    ]

    width_px = margin * 2 + w * cell
    height_px = margin * 2 + h * cell + 18 + footer_line_h * len(footer_lines)

    canvas = Image.new("RGB", (width_px, height_px), (255, 255, 255))
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.load_default()

    draw.text((margin, 8), title, fill=(20, 20, 20), font=font)

    for y in range(h):
        for x in range(w):
            idx = int(index_map[y, x])
            color = palette[idx].rgb
            code = palette[idx].code

            x0 = margin + x * cell
            y0 = margin + y * cell
            x1 = x0 + cell
            y1 = y0 + cell

            draw.rectangle([x0, y0, x1, y1], fill=color, outline=(140, 140, 140), width=1)
            luminance = (0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2])
            text_color = (0, 0, 0) if luminance > 145 else (255, 255, 255)
            tw = draw.textlength(code, font=font)
            th = 10
            draw.text((x0 + (cell - tw) / 2, y0 + (cell - th) / 2), code, fill=text_color, font=font)

    grid_top = margin
    grid_left = margin
    grid_right = margin + w * cell
    grid_bottom = margin + h * cell
    draw.rectangle([grid_left, grid_top, grid_right, grid_bottom], outline=(90, 90, 90), width=2)

    y_text = grid_bottom + 18
    for line in footer_lines:
        draw.text((margin, y_text), line, fill=(20, 20, 20), font=font)
        y_text += footer_line_h

    return canvas


def save_counts_csv(path: str, index_map: np.ndarray, palette: List[BeadColor]) -> None:
    counts = Counter(index_map.reshape(-1).tolist())
    rows = sorted(counts.items(), key=lambda x: (-x[1], palette[x[0]].code))
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["code", "name", "count"])
        for i, c in rows:
            writer.writerow([palette[i].code, palette[i].name, c])


class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Pindo 拼豆图纸生成器")
        self.geometry("720x370")

        self.palette_path = os.path.join(os.path.dirname(__file__), "palette_mard.json")
        self.palette = load_palette(self.palette_path)

        self.image_path_var = tk.StringVar()
        self.output_dir_var = tk.StringVar(value=os.path.dirname(__file__))
        self.width_var = tk.IntVar(value=30)
        self.height_var = tk.IntVar(value=30)
        self.mode_var = tk.StringVar(value="精细还原")

        self._build_ui()

    def _build_ui(self):
        pad = {"padx": 10, "pady": 8}

        ttk.Label(self, text="原图路径").grid(row=0, column=0, sticky="w", **pad)
        ttk.Entry(self, textvariable=self.image_path_var, width=62).grid(row=0, column=1, sticky="we", **pad)
        ttk.Button(self, text="选择图片", command=self.pick_image).grid(row=0, column=2, **pad)

        ttk.Label(self, text="输出目录").grid(row=1, column=0, sticky="w", **pad)
        ttk.Entry(self, textvariable=self.output_dir_var, width=62).grid(row=1, column=1, sticky="we", **pad)
        ttk.Button(self, text="选择目录", command=self.pick_output_dir).grid(row=1, column=2, **pad)

        ttk.Label(self, text="宽度(格)").grid(row=2, column=0, sticky="w", **pad)
        ttk.Spinbox(self, from_=8, to=200, textvariable=self.width_var, width=10).grid(row=2, column=1, sticky="w", **pad)

        ttk.Label(self, text="高度(格)").grid(row=3, column=0, sticky="w", **pad)
        ttk.Spinbox(self, from_=8, to=200, textvariable=self.height_var, width=10).grid(row=3, column=1, sticky="w", **pad)

        ttk.Label(self, text="生成模式").grid(row=4, column=0, sticky="w", **pad)
        mode_box = ttk.Combobox(self, textvariable=self.mode_var, state="readonly", width=18)
        mode_box["values"] = ["精细还原", "大致还原", "简单色彩"]
        mode_box.grid(row=4, column=1, sticky="w", **pad)

        tips = (
            "模式说明:\n"
            "1) 精细还原: 细节优先，自动增强关键结构\n"
            "2) 大致还原: 轮廓清晰，适度压缩色彩复杂度\n"
            "3) 简单色彩: 大色块表达，保留主体可识别性"
        )
        ttk.Label(self, text=tips, foreground="#333").grid(row=5, column=0, columnspan=3, sticky="w", padx=10, pady=14)

        ttk.Button(self, text="生成拼豆图纸", command=self.generate, width=22).grid(row=6, column=1, sticky="w", padx=10, pady=12)

        self.columnconfigure(1, weight=1)

    def pick_image(self):
        path = filedialog.askopenfilename(
            title="选择原图",
            filetypes=[("Image Files", "*.png;*.jpg;*.jpeg;*.bmp;*.webp")]
        )
        if path:
            self.image_path_var.set(path)

    def pick_output_dir(self):
        path = filedialog.askdirectory(title="选择输出目录")
        if path:
            self.output_dir_var.set(path)

    def generate(self):
        image_path = self.image_path_var.get().strip()
        output_dir = self.output_dir_var.get().strip()

        if not image_path or not os.path.isfile(image_path):
            messagebox.showerror("错误", "请选择有效的原图文件")
            return

        if not output_dir:
            messagebox.showerror("错误", "请选择输出目录")
            return

        os.makedirs(output_dir, exist_ok=True)

        width = int(self.width_var.get())
        height = int(self.height_var.get())
        mode_zh = self.mode_var.get()
        mode_map = {
            "精细还原": "fine",
            "大致还原": "rough",
            "简单色彩": "simple"
        }
        mode_name = mode_map[mode_zh]

        try:
            img = Image.open(image_path).convert("RGB")
            arr, edge_mask = prepare_mode_rgb(img, width, height, mode_name)

            budget = get_palette_budget(width, height, mode_name, len(self.palette))
            index_map = quantize_with_budget(arr, self.palette, budget)

            if mode_name == "fine":
                index_map = cleanup_isolated(index_map, passes=1, min_support=2, edge_mask=edge_mask)
            elif mode_name == "rough":
                index_map = cleanup_isolated(index_map, passes=1, min_support=3, edge_mask=edge_mask)
            else:
                block = 2 if min(width, height) >= 50 else 3
                index_map = block_majority(index_map, block=block)
                index_map = cleanup_isolated(index_map, passes=1, min_support=4, edge_mask=edge_mask)

            pixel_rgb = to_rgb_from_index(index_map, self.palette)
            pixel_img = Image.fromarray(pixel_rgb, mode="RGB")

            scale = max(8, min(28, 700 // max(width, height)))
            pixel_preview = pixel_img.resize((width * scale, height * scale), Image.Resampling.NEAREST)

            base_name = os.path.splitext(os.path.basename(image_path))[0]
            safe_mode = {"fine": "fine", "rough": "rough", "simple": "simple"}[mode_name]

            preview_path = os.path.join(output_dir, f"{base_name}_{width}x{height}_{safe_mode}_pixel.png")
            pattern_path = os.path.join(output_dir, f"{base_name}_{width}x{height}_{safe_mode}_pattern.png")
            csv_path = os.path.join(output_dir, f"{base_name}_{width}x{height}_{safe_mode}_counts.csv")

            pixel_preview.save(preview_path)

            title = f"拼豆图纸 | {base_name} | {width}x{height}"
            pattern_img = render_pattern(index_map, self.palette, title, mode_zh)
            pattern_img.save(pattern_path)

            save_counts_csv(csv_path, index_map, self.palette)

            messagebox.showinfo(
                "完成",
                "生成成功:\n"
                f"1) 像素预览: {preview_path}\n"
                f"2) 图纸: {pattern_path}\n"
                f"3) 色号统计: {csv_path}"
            )
        except Exception as e:
            messagebox.showerror("错误", f"生成失败: {e}")


if __name__ == "__main__":
    app = App()
    app.mainloop()
