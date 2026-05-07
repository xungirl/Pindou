const DEFAULT_PALETTE =
  Array.isArray(window.PINDO_DEFAULT_PALETTE) && window.PINDO_DEFAULT_PALETTE.length
    ? window.PINDO_DEFAULT_PALETTE
    : [
        { code: "M001", name: "M001", rgb: [245, 245, 245] },
        { code: "M002", name: "M002", rgb: [30, 30, 30] }
      ];

const dom = {
  imageInput: document.getElementById("imageInput"),
  uploadDropArea: document.getElementById("uploadDropArea"),
  uploadDropText: document.getElementById("uploadDropText"),
  widthInput: document.getElementById("widthInput"),
  heightInput: document.getElementById("heightInput"),
  colorCountSlider: document.getElementById("colorCountSlider"),
  colorCountValue: document.getElementById("colorCountValue"),
  modeSelect: document.getElementById("modeSelect"),
  paletteInput: document.getElementById("paletteInput"),
  paletteImportBtn: document.getElementById("paletteImportBtn"),
  paletteFileName: document.getElementById("paletteFileName"),
  paletteResetBtn: document.getElementById("paletteResetBtn"),
  seriesModeSelect: document.getElementById("seriesModeSelect"),
  seriesPickerBtn: document.getElementById("seriesPickerBtn"),
  seriesMenu: document.getElementById("seriesMenu"),
  seriesMenuList: document.getElementById("seriesMenuList"),
  seriesCodesList: document.getElementById("seriesCodesList"),
  singleModeSelect: document.getElementById("singleModeSelect"),
  missingCodeInput: document.getElementById("missingCodeInput"),
  missingCodesList: document.getElementById("missingCodesList"),
  generateBtn: document.getElementById("generateBtn"),
  downloadPixelBtn: document.getElementById("downloadPixelBtn"),
  downloadPatternBtn: document.getElementById("downloadPatternBtn"),
  downloadCsvBtn: document.getElementById("downloadCsvBtn"),
  pixelCanvas: document.getElementById("pixelCanvas"),
  patternCanvas: document.getElementById("patternCanvas"),
  statsMeta: document.getElementById("statsMeta"),
  statsBody: document.getElementById("statsBody")
};

let palette = structuredClone(DEFAULT_PALETTE);
let sourceImage = null;
let lastCsvText = "";
const missingTokens = [];
const seriesTokens = [];
let sourceImageObjectUrl = null;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function parseHexToRgb(hex) {
  const h = hex.replace("#", "").trim();
  if (!(h.length === 3 || h.length === 6)) return null;
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = Number.parseInt(full, 16);
  if (Number.isNaN(n)) return null;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function parsePaletteCsv(text) {
  const lines = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (lines.length < 2) throw new Error("CSV 至少需要标题行和一行数据");

  const header = lines[0].split(",").map((x) => x.trim().toLowerCase());
  const col = Object.fromEntries(header.map((h, i) => [h, i]));
  const hasRGB = ["r", "g", "b"].every((k) => k in col);
  const hasHex = "hex" in col;
  if (!("code" in col) || !(hasRGB || hasHex)) {
    throw new Error("CSV 需要包含 code + (r,g,b 或 hex) 列");
  }

  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(",").map((x) => x.trim());
    const code = cells[col.code];
    const name = ("name" in col) ? cells[col.name] : code;
    if (!code) continue;

    let rgb = null;
    if (hasRGB) {
      const r = Number(cells[col.r]);
      const g = Number(cells[col.g]);
      const b = Number(cells[col.b]);
      if ([r, g, b].some((n) => Number.isNaN(n))) continue;
      rgb = [clamp(Math.round(r), 0, 255), clamp(Math.round(g), 0, 255), clamp(Math.round(b), 0, 255)];
    } else {
      rgb = parseHexToRgb(cells[col.hex]);
      if (!rgb) continue;
    }

    out.push({ code, name: name || code, rgb });
  }

  if (out.length === 0) throw new Error("CSV 中没有可用色号数据");
  return out;
}

async function loadPaletteFile(file) {
  const text = await file.text();
  if (file.name.toLowerCase().endsWith(".json")) {
    const raw = JSON.parse(text);
    if (!Array.isArray(raw)) throw new Error("JSON 必须是数组");
    const data = raw
      .map((d) => ({
        code: String(d.code || "").trim(),
        name: String(d.name || d.code || "").trim(),
        rgb: Array.isArray(d.rgb) ? d.rgb.slice(0, 3).map((n) => clamp(Number(n) || 0, 0, 255)) : null
      }))
      .filter((d) => d.code && d.rgb && d.rgb.length === 3);
    if (!data.length) throw new Error("JSON 无有效色号");
    return data;
  }

  if (file.name.toLowerCase().endsWith(".csv")) {
    return parsePaletteCsv(text);
  }

  throw new Error("仅支持 .json / .csv");
}

function smartCoverDraw(image, width, height, smoothing = true) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d");
  ctx.imageSmoothingEnabled = smoothing;

  const srcW = image.naturalWidth || image.width;
  const srcH = image.naturalHeight || image.height;
  const targetRatio = width / height;
  const srcRatio = srcW / srcH;

  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;

  if (srcRatio > targetRatio) {
    sw = Math.round(srcH * targetRatio);
    sx = Math.floor((srcW - sw) / 2);
  } else {
    sh = Math.round(srcW / targetRatio);
    sy = Math.floor((srcH - sh) / 2);
  }

  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, width, height);
  return c;
}

function getImageDataRGB(canvas) {
  const ctx = canvas.getContext("2d");
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

function putImageDataToCanvas(imgData) {
  const c = document.createElement("canvas");
  c.width = imgData.width;
  c.height = imgData.height;
  c.getContext("2d").putImageData(imgData, 0, 0);
  return c;
}

function autocontrastData(imgData, cutoff = 0.01) {
  const out = new ImageData(new Uint8ClampedArray(imgData.data), imgData.width, imgData.height);
  const ch = [[], [], []];
  for (let i = 0; i < out.data.length; i += 4) {
    ch[0].push(out.data[i]);
    ch[1].push(out.data[i + 1]);
    ch[2].push(out.data[i + 2]);
  }

  const bounds = ch.map((arr) => {
    arr.sort((a, b) => a - b);
    const lo = arr[Math.floor(arr.length * cutoff)];
    const hi = arr[Math.ceil(arr.length * (1 - cutoff)) - 1];
    return [lo, Math.max(lo + 1, hi)];
  });

  for (let i = 0; i < out.data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const lo = bounds[c][0];
      const hi = bounds[c][1];
      const v = out.data[i + c];
      out.data[i + c] = clamp(Math.round(((v - lo) * 255) / (hi - lo)), 0, 255);
    }
  }
  return out;
}

function calcEdgeMask(imgData, percentile = 82) {
  const { width: w, height: h, data } = imgData;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    gray[i] = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
  }

  const edge = new Float32Array(w * h);
  for (let y = 1; y < h; y++) {
    for (let x = 1; x < w; x++) {
      const i = y * w + x;
      edge[i] = Math.abs(gray[i] - gray[i - 1]) + Math.abs(gray[i] - gray[i - w]);
    }
  }

  const sorted = Array.from(edge).sort((a, b) => a - b);
  const th = sorted[Math.floor((percentile / 100) * (sorted.length - 1))];
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < edge.length; i++) {
    mask[i] = edge[i] >= th ? 1 : 0;
  }
  return mask;
}

function modeMedianBlend(baseCanvas, medianSize, blurPx, alpha) {
  const w = baseCanvas.width;
  const h = baseCanvas.height;

  const filtered = document.createElement("canvas");
  filtered.width = w;
  filtered.height = h;
  const fctx = filtered.getContext("2d");
  fctx.filter = `blur(${blurPx}px)`;
  fctx.drawImage(baseCanvas, 0, 0);
  fctx.filter = "none";

  const a = getImageDataRGB(baseCanvas);
  const b = getImageDataRGB(filtered);

  const out = new ImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    out.data[o] = clamp(Math.round(a.data[o] * (1 - alpha) + b.data[o] * alpha), 0, 255);
    out.data[o + 1] = clamp(Math.round(a.data[o + 1] * (1 - alpha) + b.data[o + 1] * alpha), 0, 255);
    out.data[o + 2] = clamp(Math.round(a.data[o + 2] * (1 - alpha) + b.data[o + 2] * alpha), 0, 255);
    out.data[o + 3] = 255;
  }

  return medianFilterData(out, medianSize);
}

function medianFilterData(imgData, size = 3) {
  const r = Math.floor(size / 2);
  const { width: w, height: h, data } = imgData;
  const out = new ImageData(w, h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const rv = [];
      const gv = [];
      const bv = [];
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const nx = clamp(x + dx, 0, w - 1);
          const ny = clamp(y + dy, 0, h - 1);
          const o = (ny * w + nx) * 4;
          rv.push(data[o]);
          gv.push(data[o + 1]);
          bv.push(data[o + 2]);
        }
      }
      rv.sort((a, b) => a - b);
      gv.sort((a, b) => a - b);
      bv.sort((a, b) => a - b);
      const m = Math.floor(rv.length / 2);
      const o2 = (y * w + x) * 4;
      out.data[o2] = rv[m];
      out.data[o2 + 1] = gv[m];
      out.data[o2 + 2] = bv[m];
      out.data[o2 + 3] = 255;
    }
  }
  return out;
}

function medianOf(arr) {
  if (!arr.length) return 128;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function estimateBorderColor(imgData) {
  const { width: w, height: h, data } = imgData;
  const rs = [];
  const gs = [];
  const bs = [];

  for (let x = 0; x < w; x++) {
    let o = x * 4;
    rs.push(data[o]); gs.push(data[o + 1]); bs.push(data[o + 2]);
    o = ((h - 1) * w + x) * 4;
    rs.push(data[o]); gs.push(data[o + 1]); bs.push(data[o + 2]);
  }
  for (let y = 1; y < h - 1; y++) {
    let o = (y * w) * 4;
    rs.push(data[o]); gs.push(data[o + 1]); bs.push(data[o + 2]);
    o = (y * w + (w - 1)) * 4;
    rs.push(data[o]); gs.push(data[o + 1]); bs.push(data[o + 2]);
  }

  return [medianOf(rs), medianOf(gs), medianOf(bs)];
}

function enhanceContrastSaturation(imgData, contrastGain = 1.16, saturationGain = 1.2) {
  const out = new ImageData(new Uint8ClampedArray(imgData.data), imgData.width, imgData.height);
  for (let i = 0; i < out.data.length; i += 4) {
    let r = out.data[i];
    let g = out.data[i + 1];
    let b = out.data[i + 2];

    const m = (r + g + b) / 3;
    r = m + (r - m) * saturationGain;
    g = m + (g - m) * saturationGain;
    b = m + (b - m) * saturationGain;

    r = (r - 128) * contrastGain + 128;
    g = (g - 128) * contrastGain + 128;
    b = (b - 128) * contrastGain + 128;

    out.data[i] = clamp(Math.round(r), 0, 255);
    out.data[i + 1] = clamp(Math.round(g), 0, 255);
    out.data[i + 2] = clamp(Math.round(b), 0, 255);
    out.data[i + 3] = 255;
  }
  return out;
}

function flattenBackgroundAreas(imgData, edgeMask, strength = 0.82) {
  const out = new ImageData(new Uint8ClampedArray(imgData.data), imgData.width, imgData.height);
  const { width: w, height: h, data } = out;
  const bg = estimateBorderColor(out);
  const bgDistTh = 76;

  for (let i = 0; i < w * h; i++) {
    if (edgeMask && edgeMask[i]) continue;
    const o = i * 4;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    const dist = Math.sqrt((r - bg[0]) ** 2 + (g - bg[1]) ** 2 + (b - bg[2]) ** 2);
    if (dist > bgDistTh) continue;

    const t = ((bgDistTh - dist) / bgDistTh) * strength;
    data[o] = clamp(Math.round(r * (1 - t) + bg[0] * t), 0, 255);
    data[o + 1] = clamp(Math.round(g * (1 - t) + bg[1] * t), 0, 255);
    data[o + 2] = clamp(Math.round(b * (1 - t) + bg[2] * t), 0, 255);
    data[o + 3] = 255;
  }
  return out;
}

function collapseMinorColors(map, paletteData, maxColors) {
  const { w, h } = map;
  const freq = new Map();
  for (let i = 0; i < map.idx.length; i++) {
    const k = map.idx[i];
    freq.set(k, (freq.get(k) || 0) + 1);
  }
  const unique = [...freq.keys()];
  if (unique.length <= maxColors) return map;

  const keep = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxColors)
    .map(([k]) => k);
  const keepSet = new Set(keep);

  const out = new Uint16Array(map.idx);
  for (let i = 0; i < out.length; i++) {
    const cur = out[i];
    if (keepSet.has(cur)) continue;

    const c = paletteData[cur].rgb;
    let best = keep[0];
    let bestDist = Number.POSITIVE_INFINITY;
    for (const k of keep) {
      const p = paletteData[k].rgb;
      const d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2;
      if (d < bestDist) {
        best = k;
        bestDist = d;
      }
    }
    out[i] = best;
  }
  return { idx: out, w, h };
}

function getPaletteBudget(w, h, mode, paletteLen) {
  const scale = clamp((w * h) / 2500, 0.45, 2.2);
  let base = 60;
  let lo = 42;
  let hi = 140;
  if (mode === "rough") {
    base = 16;
    lo = 10;
    hi = 30;
  } else if (mode === "simple") {
    base = 24;
    lo = 16;
    hi = 64;
  }
  const budget = clamp(Math.round(base * scale), lo, hi);
  return clamp(budget, 2, paletteLen);
}

function quantizeToPalette(imgData, paletteData) {
  const w = imgData.width;
  const h = imgData.height;
  const idx = new Uint16Array(w * h);
  const p = paletteData;

  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    const r = imgData.data[o];
    const g = imgData.data[o + 1];
    const b = imgData.data[o + 2];

    let best = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let j = 0; j < p.length; j++) {
      const dr = r - p[j].rgb[0];
      const dg = g - p[j].rgb[1];
      const db = b - p[j].rgb[2];
      const dist = dr * dr + dg * dg + db * db;
      if (dist < bestDist) {
        bestDist = dist;
        best = j;
      }
    }
    idx[i] = best;
  }
  return { idx, w, h };
}

function quantizeWithBudget(imgData, paletteData, budget) {
  const full = quantizeToPalette(imgData, paletteData);
  const freq = new Map();
  for (let i = 0; i < full.idx.length; i++) {
    const k = full.idx[i];
    freq.set(k, (freq.get(k) || 0) + 1);
  }

  const unique = [...freq.keys()];
  if (unique.length <= budget) return full;

  const keep = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, budget)
    .map(([k]) => k);

  const out = new Uint16Array(full.idx.length);
  for (let i = 0; i < full.idx.length; i++) {
    const o = i * 4;
    const r = imgData.data[o];
    const g = imgData.data[o + 1];
    const b = imgData.data[o + 2];

    let best = keep[0];
    let bestDist = Number.POSITIVE_INFINITY;
    for (let j = 0; j < keep.length; j++) {
      const k = keep[j];
      const p = paletteData[k].rgb;
      const dr = r - p[0];
      const dg = g - p[1];
      const db = b - p[2];
      const dist = dr * dr + dg * dg + db * db;
      if (dist < bestDist) {
        bestDist = dist;
        best = k;
      }
    }
    out[i] = best;
  }

  return { idx: out, w: full.w, h: full.h };
}

function cleanupIsolated(map, passes, minSupport, edgeMask) {
  const { w, h } = map;
  let src = map.idx;

  for (let pass = 0; pass < passes; pass++) {
    const out = new Uint16Array(src.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (edgeMask && edgeMask[i]) {
          out[i] = src[i];
          continue;
        }

        const freq = new Map();
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = clamp(x + dx, 0, w - 1);
            const ny = clamp(y + dy, 0, h - 1);
            const v = src[ny * w + nx];
            freq.set(v, (freq.get(v) || 0) + 1);
          }
        }

        const cur = src[i];
        if ((freq.get(cur) || 0) >= minSupport) {
          out[i] = cur;
          continue;
        }

        let best = cur;
        let cnt = -1;
        for (const [k, c] of freq.entries()) {
          if (c > cnt) {
            best = k;
            cnt = c;
          }
        }
        out[i] = best;
      }
    }
    src = out;
  }

  return { idx: src, w, h };
}

function blockMajority(map, block) {
  if (block <= 1) return map;

  const { w, h } = map;
  const out = new Uint16Array(map.idx);

  for (let y0 = 0; y0 < h; y0 += block) {
    for (let x0 = 0; x0 < w; x0 += block) {
      const ys = Math.min(h, y0 + block);
      const xs = Math.min(w, x0 + block);
      const freq = new Map();

      for (let y = y0; y < ys; y++) {
        for (let x = x0; x < xs; x++) {
          const i = y * w + x;
          const v = out[i];
          freq.set(v, (freq.get(v) || 0) + 1);
        }
      }

      let maj = out[y0 * w + x0];
      let cnt = -1;
      for (const [k, c] of freq.entries()) {
        if (c > cnt) {
          maj = k;
          cnt = c;
        }
      }

      for (let y = y0; y < ys; y++) {
        for (let x = x0; x < xs; x++) {
          out[y * w + x] = maj;
        }
      }
    }
  }

  return { idx: out, w, h };
}

function prepareModeData(image, w, h, mode) {
  const base = smartCoverDraw(image, w, h, true);
  const baseData = autocontrastData(getImageDataRGB(base), 0.01);
  const baseCanvas = putImageDataToCanvas(baseData);

  if (mode === "fine") {
    const edgeMask = calcEdgeMask(baseData, 84);
    return { imgData: baseData, edgeMask };
  }

  if (mode === "simple") {
    const halfW = Math.max(1, Math.floor(w / 2));
    const halfH = Math.max(1, Math.floor(h / 2));
    const small = smartCoverDraw(image, halfW, halfH, true);
    const upCanvas = document.createElement("canvas");
    upCanvas.width = w;
    upCanvas.height = h;
    const upCtx = upCanvas.getContext("2d");
    upCtx.imageSmoothingEnabled = true;
    upCtx.drawImage(small, 0, 0, w, h);
    const upData = getImageDataRGB(upCanvas);
    const smoothed = medianFilterData(upData, 5);
    const out = new ImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      out.data[o]   = clamp(Math.round(baseData.data[o]   * 0.28 + smoothed.data[o]   * 0.72), 0, 255);
      out.data[o+1] = clamp(Math.round(baseData.data[o+1] * 0.28 + smoothed.data[o+1] * 0.72), 0, 255);
      out.data[o+2] = clamp(Math.round(baseData.data[o+2] * 0.28 + smoothed.data[o+2] * 0.72), 0, 255);
      out.data[o+3] = 255;
    }
    const edgeMask = calcEdgeMask(baseData, 78);
    return { imgData: out, edgeMask };
  }

  {
    const mixed = modeMedianBlend(baseCanvas, 3, 0.38, 0.42);
    const boosted = enhanceContrastSaturation(mixed, 1.18, 1.22);
    const baseEdge = calcEdgeMask(baseData, 78);
    const bgFlat = flattenBackgroundAreas(boosted, baseEdge, 0.86);
    return { imgData: bgFlat, edgeMask: baseEdge };
  }
}

function renderPixelCanvas(map, paletteData, canvas) {
  const scale = Math.max(8, Math.min(28, Math.floor(700 / Math.max(map.w, map.h))));
  canvas.width = map.w * scale;
  canvas.height = map.h * scale;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;

  for (let y = 0; y < map.h; y++) {
    for (let x = 0; x < map.w; x++) {
      const c = paletteData[map.idx[y * map.w + x]].rgb;
      ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
      ctx.fillRect(x * scale, y * scale, scale, scale);
    }
  }
}

function renderPatternCanvas(map, paletteData, canvas, modeLabelText) {
  const cell = Math.max(18, map.w <= 30 && map.h <= 30 ? 34 : 24);
  const margin = 30;
  const chipGap = 8;
  const chipPad = 6;
  const chipSwatch = 22;
  const headerH = 30;
  const lineH = 30;
  const maxWidth = margin * 2 + map.w * cell;

  canvas.width = maxWidth;

  const ctx = canvas.getContext("2d");
  ctx.font = "12px Microsoft YaHei, sans-serif";

  const counts = new Map();
  for (let i = 0; i < map.idx.length; i++) {
    const k = map.idx[i];
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const maxInnerWidth = maxWidth - margin * 2;

  const chips = [];
  for (const [i, c] of sorted) {
    const label = `×${c}`;
    const labelW = Math.ceil(ctx.measureText(label).width);
    const chipW = chipPad + chipSwatch + 8 + labelW + chipPad;
    chips.push({ idx: i, count: c, label, w: chipW, h: chipSwatch + chipPad * 2 });
  }

  let xCursor = 0;
  let rows = 1;
  for (const chip of chips) {
    if (xCursor > 0 && xCursor + chip.w > maxInnerWidth) {
      rows++;
      xCursor = 0;
    }
    xCursor += chip.w + chipGap;
  }
  const footerH = headerH + rows * lineH + 8;

  canvas.height = margin * 2 + map.h * cell + 16 + footerH;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = "12px Microsoft YaHei, sans-serif";

  for (let y = 0; y < map.h; y++) {
    for (let x = 0; x < map.w; x++) {
      const idx = map.idx[y * map.w + x];
      const p = paletteData[idx];
      const x0 = margin + x * cell;
      const y0 = margin + y * cell;

      ctx.fillStyle = `rgb(${p.rgb[0]},${p.rgb[1]},${p.rgb[2]})`;
      ctx.fillRect(x0, y0, cell, cell);
      ctx.strokeStyle = "#999";
      ctx.strokeRect(x0, y0, cell, cell);

      const luminance = 0.299 * p.rgb[0] + 0.587 * p.rgb[1] + 0.114 * p.rgb[2];
      ctx.fillStyle = luminance > 145 ? "#111" : "#fff";
      const tw = ctx.measureText(p.code).width;
      ctx.fillText(p.code, x0 + (cell - tw) / 2, y0 + cell / 2 + 4);
    }
  }

  ctx.strokeStyle = "#555";
  ctx.lineWidth = 2;
  ctx.strokeRect(margin, margin, map.w * cell, map.h * cell);

  const y0 = margin + map.h * cell + 24;
  ctx.fillStyle = "#111";
  ctx.fillText(`尺寸: ${map.w}x${map.h}   模式: ${modeLabelText}   总颗数: ${map.w * map.h}`, margin, y0);

  let drawX = margin;
  let drawY = y0 + 10;
  for (const chip of chips) {
    if (drawX > margin && drawX + chip.w > maxWidth - margin) {
      drawX = margin;
      drawY += lineH;
    }

    const p = paletteData[chip.idx];
    const lum = 0.299 * p.rgb[0] + 0.587 * p.rgb[1] + 0.114 * p.rgb[2];
    const tColor = lum > 145 ? "#111" : "#fff";

    ctx.fillStyle = "#fff";
    ctx.strokeStyle = "#d0cabc";
    ctx.lineWidth = 1;
    ctx.fillRect(drawX, drawY, chip.w, chip.h);
    ctx.strokeRect(drawX, drawY, chip.w, chip.h);

    const swX = drawX + chipPad;
    const swY = drawY + chipPad;
    ctx.fillStyle = `rgb(${p.rgb[0]},${p.rgb[1]},${p.rgb[2]})`;
    ctx.fillRect(swX, swY, chipSwatch, chipSwatch);
    ctx.strokeStyle = "rgba(0,0,0,0.25)";
    ctx.strokeRect(swX, swY, chipSwatch, chipSwatch);
    ctx.fillStyle = tColor;
    const codeW = ctx.measureText(p.code).width;
    ctx.fillText(p.code, swX + (chipSwatch - codeW) / 2, swY + chipSwatch / 2 + 4);

    ctx.fillStyle = "#222";
    ctx.fillText(chip.label, swX + chipSwatch + 8, swY + chipSwatch / 2 + 4);
    drawX += chip.w + chipGap;
  }

  return sorted;
}

function updateStats(sorted, map, paletteData, modeLabelText) {
  dom.statsMeta.textContent = `尺寸 ${map.w}x${map.h} | 模式 ${modeLabelText} | 总颗数 ${map.w * map.h}`;
  dom.statsBody.innerHTML = "";
  const rows = [];

  for (const [i, count] of sorted) {
    const p = paletteData[i];
    const luminance = 0.299 * p.rgb[0] + 0.587 * p.rgb[1] + 0.114 * p.rgb[2];
    const textColor = luminance > 145 ? "#111" : "#fff";

    const chip = document.createElement("div");
    chip.className = "stat-chip";

    const swatch = document.createElement("div");
    swatch.className = "stat-swatch";
    swatch.style.backgroundColor = `rgb(${p.rgb[0]},${p.rgb[1]},${p.rgb[2]})`;
    swatch.style.color = textColor;
    swatch.textContent = p.code;

    const c = document.createElement("div");
    c.className = "stat-count";
    c.textContent = `×${count}`;

    chip.appendChild(swatch);
    chip.appendChild(c);
    dom.statsBody.appendChild(chip);
    rows.push(`${p.code},${csvEscape(p.name)},${count}`);
  }

  lastCsvText = `code,name,count\n${rows.join("\n")}`;
}

function csvEscape(s) {
  if (/[",\n]/.test(s)) return `"${s.replaceAll("\"", "\"\"")}"`;
  return s;
}

function downloadCanvas(canvas, name) {
  const a = document.createElement("a");
  a.href = canvas.toDataURL("image/png");
  a.download = name;
  a.click();
}

function downloadCsv(name) {
  const blob = new Blob([lastCsvText], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function modeLabel(mode) {
  if (mode === "fine") return "精细还原";
  if (mode === "simple") return "简单色彩";
  return "粗略还原";
}

function normalizeMissingToken(raw) {
  return String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
}

function getCodeSeries(code) {
  const m = String(code || "").toUpperCase().match(/^[A-Z]+/);
  return m ? m[0] : String(code || "").toUpperCase();
}

function getAvailableSeries() {
  const set = new Set();
  for (const p of palette) {
    set.add(getCodeSeries(p.code));
  }
  return [...set].sort((a, b) => {
    if (a.length !== b.length) return a.length - b.length;
    return a.localeCompare(b, "zh-CN");
  });
}

function updateSeriesPickerText() {
  if (!dom.seriesPickerBtn) return;
  if (!seriesTokens.length) {
    dom.seriesPickerBtn.textContent = "点击选择色系";
    return;
  }
  dom.seriesPickerBtn.textContent = `已选 ${seriesTokens.length} 个色系`;
}

function renderSeriesTokens() {
  dom.seriesCodesList.innerHTML = "";
  for (const token of seriesTokens) {
    const chip = document.createElement("div");
    chip.className = "missing-chip";
    chip.textContent = token;
    chip.title = "点击删除";
    chip.addEventListener("click", () => {
      const idx = seriesTokens.indexOf(token);
      if (idx >= 0) {
        seriesTokens.splice(idx, 1);
        renderSeriesMenu();
        renderSeriesTokens();
      }
    });
    dom.seriesCodesList.appendChild(chip);
  }
  updateSeriesPickerText();
}

function renderSeriesMenu() {
  const allSeries = getAvailableSeries();
  dom.seriesMenuList.innerHTML = "";
  for (const s of allSeries) {
    const label = document.createElement("label");
    label.className = "series-item";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = seriesTokens.includes(s);
    cb.addEventListener("change", () => {
      if (cb.checked) {
        if (!seriesTokens.includes(s)) seriesTokens.push(s);
      } else {
        const idx = seriesTokens.indexOf(s);
        if (idx >= 0) seriesTokens.splice(idx, 1);
      }
      renderSeriesTokens();
    });

    const span = document.createElement("span");
    span.textContent = s;
    label.appendChild(cb);
    label.appendChild(span);
    dom.seriesMenuList.appendChild(label);
  }
  renderSeriesTokens();
}

function renderMissingTokens() {
  dom.missingCodesList.innerHTML = "";
  for (const t of missingTokens) {
    const chip = document.createElement("div");
    chip.className = "missing-chip";
    chip.textContent = t;
    chip.title = "点击删除";
    chip.addEventListener("click", () => {
      const idx = missingTokens.indexOf(t);
      if (idx >= 0) {
        missingTokens.splice(idx, 1);
        renderMissingTokens();
      }
    });
    dom.missingCodesList.appendChild(chip);
  }
}

function isPaletteCodeBlocked(code, exactSet, prefixList) {
  if (exactSet.has(code)) return true;
  for (const pre of prefixList) {
    if (code.startsWith(pre)) return true;
  }
  return false;
}

function getWorkingPalette() {
  const singleSet = new Set(missingTokens);
  const seriesSet = new Set(seriesTokens);
  const seriesMode = dom.seriesModeSelect?.value || "no";
  const singleMode = dom.singleModeSelect?.value || "no";

  return palette.filter((p) => {
    const code = String(p.code || "").toUpperCase();
    const series = getCodeSeries(code);

    if (seriesSet.size > 0) {
      const inSeries = seriesSet.has(series);
      if (seriesMode === "has" && !inSeries) return false;
      if (seriesMode === "no" && inSeries) return false;
    }

    if (singleSet.size > 0) {
      const inSingle = singleSet.has(code);
      if (singleMode === "has" && !inSingle) return false;
      if (singleMode === "no" && inSingle) return false;
    }

    return true;
  });
}

function setSourceImageFromFile(file) {
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    alert("请选择图片文件。");
    return;
  }
  const img = new Image();
  img.onload = () => {
    sourceImage = img;
    if (dom.uploadDropText) {
      dom.uploadDropText.textContent = `已选择：${file.name}`;
    }
  };
  img.onerror = () => {
    alert("图片加载失败，请更换图片重试。");
  };
  if (sourceImageObjectUrl) URL.revokeObjectURL(sourceImageObjectUrl);
  sourceImageObjectUrl = URL.createObjectURL(file);
  img.src = sourceImageObjectUrl;
}

function getSize() {
  const w = clamp(Number(dom.widthInput?.value) || 50, 8, 200);
  const h = clamp(Number(dom.heightInput?.value) || 50, 8, 200);
  return { w, h };
}

dom.imageInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  setSourceImageFromFile(file);
});

dom.uploadDropArea.addEventListener("click", () => dom.imageInput.click());
dom.uploadDropArea.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    dom.imageInput.click();
  }
});

["dragenter", "dragover"].forEach((evt) => {
  dom.uploadDropArea.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    dom.uploadDropArea.classList.add("dragover");
  });
});
["dragleave", "drop"].forEach((evt) => {
  dom.uploadDropArea.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    dom.uploadDropArea.classList.remove("dragover");
  });
});
dom.uploadDropArea.addEventListener("drop", (e) => {
  const file = e.dataTransfer?.files?.[0];
  setSourceImageFromFile(file);
});

dom.colorCountSlider.addEventListener("input", () => {
  const colors = clamp(Number(dom.colorCountSlider?.value) || 16, 4, 48);
  if (dom.colorCountValue) dom.colorCountValue.textContent = String(colors);
});

dom.paletteImportBtn.addEventListener("click", () => dom.paletteInput.click());

dom.paletteInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const data = await loadPaletteFile(file);
    palette = data;
    seriesTokens.length = 0;
    missingTokens.length = 0;
    renderSeriesMenu();
    renderMissingTokens();
    if (dom.paletteFileName) dom.paletteFileName.textContent = `已加载：${file.name}（${data.length} 色）`;
  } catch (err) {
    alert(`色板加载失败：${err.message}`);
  }
  dom.paletteInput.value = "";
});

dom.paletteResetBtn.addEventListener("click", () => {
  palette = structuredClone(DEFAULT_PALETTE);
  seriesTokens.length = 0;
  missingTokens.length = 0;
  renderSeriesMenu();
  renderMissingTokens();
  if (dom.paletteFileName) dom.paletteFileName.textContent = "";
});

renderSeriesMenu();

dom.seriesPickerBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  dom.seriesMenu.classList.toggle("hidden");
});

document.addEventListener("click", (e) => {
  if (!dom.seriesMenu || !dom.seriesPickerBtn) return;
  if (dom.seriesMenu.classList.contains("hidden")) return;
  const target = e.target;
  const inMenu = dom.seriesMenu.contains(target);
  const onBtn = dom.seriesPickerBtn.contains(target);
  if (!inMenu && !onBtn) {
    dom.seriesMenu.classList.add("hidden");
  }
});

dom.missingCodeInput.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  const token = normalizeMissingToken(dom.missingCodeInput.value);
  if (!token) return;

  if (!/^[A-Z0-9]+$/.test(token)) {
    alert("色号格式仅支持字母和数字，例如 Y1 或 Y");
    return;
  }
  if (!missingTokens.includes(token)) {
    missingTokens.push(token);
    renderMissingTokens();
  }
  dom.missingCodeInput.value = "";
});

dom.generateBtn.addEventListener("click", () => {
  if (!sourceImage) {
    alert("请先选择原图");
    return;
  }

  const { w, h } = getSize();
  const targetColorCount = clamp(Number(dom.colorCountSlider.value) || 16, 4, 48);
  const mode = dom.modeSelect.value;
  const workingPalette = getWorkingPalette();
  if (!workingPalette.length) {
    alert("可用色号为空，请减少缺色输入。");
    return;
  }

  const prep = prepareModeData(sourceImage, w, h, mode);
  const budget = clamp(targetColorCount, 2, workingPalette.length);
  let map = quantizeWithBudget(prep.imgData, workingPalette, budget);

  if (mode === "fine") {
    map = cleanupIsolated(map, 1, 2, prep.edgeMask);
  } else if (mode === "rough") {
    map = cleanupIsolated(map, 1, 3, prep.edgeMask);
    map = collapseMinorColors(map, workingPalette, budget);
    map = cleanupIsolated(map, 1, 4, prep.edgeMask);
  } else if (mode === "simple") {
    const block = Math.min(w, h) >= 50 ? 2 : 3;
    map = blockMajority(map, block);
    map = cleanupIsolated(map, 1, 4, prep.edgeMask);
  }

  renderPixelCanvas(map, workingPalette, dom.pixelCanvas);
  const sorted = renderPatternCanvas(map, workingPalette, dom.patternCanvas, modeLabel(mode));
  updateStats(sorted, map, workingPalette, modeLabel(mode));

  dom.downloadPixelBtn.disabled = false;
  dom.downloadPatternBtn.disabled = false;
  dom.downloadCsvBtn.disabled = false;
});

dom.downloadPixelBtn.addEventListener("click", () => {
  downloadCanvas(dom.pixelCanvas, "pixel_preview.png");
});

dom.downloadPatternBtn.addEventListener("click", () => {
  downloadCanvas(dom.patternCanvas, "pindo_pattern.png");
});

dom.downloadCsvBtn.addEventListener("click", () => {
  downloadCsv("pindo_counts.csv");
});
