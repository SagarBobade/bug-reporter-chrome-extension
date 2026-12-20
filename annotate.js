// annotate.js — Screenshot annotation editor

const ANNOTATION_DATA_KEY = "bugReporterAnnotationData";

// ── State ────────────────────────────────────────────────────────────────────
const state = {
  originalImage: null,
  currentTool: "draw",
  color: "#EF4444", // Red — see PALETTE
  fontSize: 48,  // Set together with lineWidth — see SIZES
  lineWidth: 12,
  isDrawing: false,
  startX: 0,
  startY: 0,
  history: [],
  historyIndex: -1,
  cropStart: null,
  cropEnd: null,
  zoom: 1,
  clipboard: null,
  // New state for interactive annotations
  annotations: [],
  selectedAnnotation: null,
  resizeHandle: null,
  isDragging: false,
  dragOffset: { x: 0, y: 0 },
  currentStroke: [], // For freehand drawing
  initialEntry: "", // History entry of the untouched screenshot — see hasChanges()
  leaving: false, // Set once the user saved or confirmed, so closing doesn't ask again
};

// ── Geometry helpers ─────────────────────────────────────────────────────────
function pointInTriangle(px, py, p1, p2, p3) {
  const sign = (ax, ay, bx, by, cx, cy) => (ax - cx) * (by - cy) - (bx - cx) * (ay - cy);
  const d1 = sign(px, py, p1.x, p1.y, p2.x, p2.y);
  const d2 = sign(px, py, p2.x, p2.y, p3.x, p3.y);
  const d3 = sign(px, py, p3.x, p3.y, p1.x, p1.y);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

// ── Annotation Classes ──────────────────────────────────────────────────────
class Annotation {
  constructor(type, x, y, color, lineWidth) {
    this.type = type;
    this.x = x;
    this.y = y;
    this.color = color;
    this.lineWidth = lineWidth;
    this.selected = false;
    this.id = Date.now() + Math.random();
  }

  getBounds() {
    return { x: this.x, y: this.y, width: 0, height: 0 };
  }

  isPointInside(x, y) {
    const bounds = this.getBounds();
    return x >= bounds.x && x <= bounds.x + bounds.width &&
           y >= bounds.y && y <= bounds.y + bounds.height;
  }

  draw(ctx) {
    // Override in subclasses
  }

  drawSelection(ctx) {
    if (!this.selected) return;
    const bounds = this.getBounds();
    
    // Selection outline
    ctx.strokeStyle = "#4f46e5";
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 5]);
    ctx.strokeRect(bounds.x - 5, bounds.y - 5, bounds.width + 10, bounds.height + 10);
    ctx.setLineDash([]);

    // Resize handles
    const handles = this.getResizeHandles();
    handles.forEach(handle => {
      ctx.fillStyle = "#4f46e5";
      ctx.fillRect(handle.x - 4, handle.y - 4, 8, 8);
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1;
      ctx.strokeRect(handle.x - 4, handle.y - 4, 8, 8);
    });
  }

  getResizeHandles() {
    const bounds = this.getBounds();
    return [
      { x: bounds.x, y: bounds.y, type: 'nw' }, // northwest
      { x: bounds.x + bounds.width, y: bounds.y, type: 'ne' }, // northeast  
      { x: bounds.x, y: bounds.y + bounds.height, type: 'sw' }, // southwest
      { x: bounds.x + bounds.width, y: bounds.y + bounds.height, type: 'se' }, // southeast
    ];
  }

  getResizeHandleAt(x, y) {
    if (!this.selected) return null;
    const handles = this.getResizeHandles();
    // Tolerance is in canvas (full-resolution) coordinates, but the canvas is
    // usually displayed scaled down to fit the viewport — a fixed pixel
    // tolerance here would shrink to just 1-2 screen pixels on a large
    // screenshot, making handles nearly impossible to actually click (a miss
    // falls through to "start drawing a new shape" instead of resizing).
    // Scale the tolerance so it's a consistent ~10 screen pixels regardless
    // of the screenshot's resolution/zoom.
    const tolerance = 10 / (state.displayScale || 1);
    for (let handle of handles) {
      if (Math.hypot(x - handle.x, y - handle.y) <= tolerance) {
        return handle;
      }
    }
    return null;
  }
}

class RectAnnotation extends Annotation {
  constructor(x, y, width, height, color, lineWidth) {
    super('rect', x, y, color, lineWidth);
    this.width = width;
    this.height = height;
  }

  getBounds() {
    return { 
      x: Math.min(this.x, this.x + this.width),
      y: Math.min(this.y, this.y + this.height),
      width: Math.abs(this.width), 
      height: Math.abs(this.height) 
    };
  }

  draw(ctx) {
    ctx.strokeStyle = this.color;
    ctx.lineWidth = this.lineWidth;
    ctx.strokeRect(this.x, this.y, this.width, this.height);
  }

  resize(handle, deltaX, deltaY) {
    if (handle.type === 'se') {
      this.width += deltaX;
      this.height += deltaY;
    } else if (handle.type === 'nw') {
      this.x += deltaX;
      this.y += deltaY; 
      this.width -= deltaX;
      this.height -= deltaY;
    } else if (handle.type === 'ne') {
      this.y += deltaY;
      this.width += deltaX;
      this.height -= deltaY;
    } else if (handle.type === 'sw') {
      this.x += deltaX;
      this.width -= deltaX;
      this.height += deltaY;
    }
  }
}

// Box-based shapes that stretch from any corner *or edge*. Edge handles let a
// circle be pulled into an oval along one axis only. Geometry is kept
// normalized (x/y = top-left, positive width/height).
class BoxShapeAnnotation extends RectAnnotation {
  constructor(type, x, y, width, height, color, lineWidth) {
    super(x, y, width, height, color, lineWidth);
    this.type = type;
    this.normalize();
  }

  normalize() {
    const b = this.getBounds();
    this.x = b.x; this.y = b.y; this.width = b.width; this.height = b.height;
  }

  getResizeHandles() {
    const { x, y, width: w, height: h } = this.getBounds();
    return [
      { x, y, type: 'nw' }, { x: x + w, y, type: 'ne' },
      { x, y: y + h, type: 'sw' }, { x: x + w, y: y + h, type: 'se' },
      { x: x + w / 2, y, type: 'n' }, { x: x + w / 2, y: y + h, type: 's' },
      { x, y: y + h / 2, type: 'w' }, { x: x + w, y: y + h / 2, type: 'e' },
    ];
  }

  resize(handle, deltaX, deltaY) {
    let left = this.x, top = this.y, right = this.x + this.width, bottom = this.y + this.height;
    const t = handle.type;
    if (t.includes('w')) left += deltaX;
    if (t.includes('e')) right += deltaX;
    if (t.includes('n')) top += deltaY;
    if (t.includes('s')) bottom += deltaY;

    // Dragged past the opposite edge: flip, and keep the handle on the edge
    // being dragged (handle is state.resizeHandle, reused for the whole drag).
    if (left > right) {
      [left, right] = [right, left];
      handle.type = handle.type.replace(/[we]/, c => (c === 'w' ? 'e' : 'w'));
    }
    if (top > bottom) {
      [top, bottom] = [bottom, top];
      handle.type = handle.type.replace(/[ns]/, c => (c === 'n' ? 's' : 'n'));
    }
    this.x = left; this.y = top; this.width = right - left; this.height = bottom - top;
  }
}

class RoundRectAnnotation extends BoxShapeAnnotation {
  constructor(x, y, width, height, color, lineWidth) {
    super('roundrect', x, y, width, height, color, lineWidth);
  }

  // Corner radius scales with the box but is capped, so large boxes keep
  // gently rounded corners instead of turning into pills.
  getRadius() {
    const { width, height } = this.getBounds();
    return Math.min(Math.min(width, height) / 4, Math.max(16, this.lineWidth * 4));
  }

  draw(ctx) {
    const b = this.getBounds();
    ctx.strokeStyle = this.color;
    ctx.lineWidth = this.lineWidth;
    ctx.beginPath();
    ctx.roundRect(b.x, b.y, b.width, b.height, this.getRadius());
    ctx.stroke();
  }
}

class EllipseAnnotation extends BoxShapeAnnotation {
  constructor(x, y, width, height, color, lineWidth) {
    super('ellipse', x, y, width, height, color, lineWidth);
  }

  draw(ctx) {
    const b = this.getBounds();
    ctx.strokeStyle = this.color;
    ctx.lineWidth = this.lineWidth;
    ctx.beginPath();
    ctx.ellipse(b.x + b.width / 2, b.y + b.height / 2, b.width / 2, b.height / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Clickable area is the oval itself (plus the stroke), not its bounding box,
  // so clicking just outside an oval's curve doesn't grab it.
  isPointInside(x, y) {
    const b = this.getBounds();
    const rx = b.width / 2 + this.lineWidth, ry = b.height / 2 + this.lineWidth;
    const dx = (x - (b.x + b.width / 2)) / rx, dy = (y - (b.y + b.height / 2)) / ry;
    return dx * dx + dy * dy <= 1;
  }
}

// Pixelates whatever is under it on the base (baked) layer — for hiding emails,
// tokens and customer data before a screenshot goes to the AI or a ticket. The
// block size is large enough that text underneath can't be read back. It stays
// movable/resizable until committed, and the saved image only ever contains the
// pixelated pixels (the export is rendered from the canvas, not the original).
class BlurAnnotation extends BoxShapeAnnotation {
  constructor(x, y, width, height, color, lineWidth) {
    super('blur', x, y, width, height, color, lineWidth);
  }

  static blockSize(width, height) {
    return Math.max(14, Math.round(Math.min(width, height) / 6));
  }

  draw(ctx) {
    const src = baseCanvas;
    const b = this.getBounds();
    const x = Math.max(0, Math.floor(b.x));
    const y = Math.max(0, Math.floor(b.y));
    const w = Math.min(src.width, Math.ceil(b.x + b.width)) - x;
    const h = Math.min(src.height, Math.ceil(b.y + b.height)) - y;
    if (w < 1 || h < 1) return;

    const block = BlurAnnotation.blockSize(w, h);
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.ceil(w / block));
    small.height = Math.max(1, Math.ceil(h / block));
    const sctx = small.getContext('2d');
    sctx.drawImage(src, x, y, w, h, 0, 0, small.width, small.height);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, small.width, small.height, x, y, w, h);
    ctx.restore();
  }
}

// Builds the box shape for a drag from (x1,y1) to (x2,y2). The circle tool
// always starts as a perfect circle (size = larger drag axis); its handles then
// stretch it into an oval.
function createBoxShape(tool, x1, y1, x2, y2, color, lineWidth) {
  let w = x2 - x1, h = y2 - y1;
  if (tool === "ellipse") {
    const size = Math.max(Math.abs(w), Math.abs(h));
    w = (w < 0 ? -1 : 1) * size;
    h = (h < 0 ? -1 : 1) * size;
    return new EllipseAnnotation(x1, y1, w, h, color, lineWidth);
  }
  if (tool === "blur") return new BlurAnnotation(x1, y1, w, h, color, lineWidth);
  return new RoundRectAnnotation(x1, y1, w, h, color, lineWidth);
}

const BOX_SHAPE_TOOLS = ["roundrect", "ellipse", "blur"];

class ArrowAnnotation extends Annotation {
  constructor(x1, y1, x2, y2, color, lineWidth) {
    super('arrow', x1, y1, color, lineWidth);
    this.x2 = x2;
    this.y2 = y2;
  }

  getBounds() {
    return {
      x: Math.min(this.x, this.x2),
      y: Math.min(this.y, this.y2),
      width: Math.abs(this.x2 - this.x),
      height: Math.abs(this.y2 - this.y)
    };
  }

  // Hit-test the actual line (within a tolerance) plus the visible arrowhead
  // triangle — not the bounding box (clicking anywhere in the empty space
  // around a diagonal arrow shouldn't select it), but also not JUST the thin
  // shaft (the arrowhead is visually wide; a click anywhere on it should
  // still count as "clicking the arrow", not fall through to drawing a new one).
  isPointInside(x, y) {
    const dx = this.x2 - this.x, dy = this.y2 - this.y;
    const lengthSq = dx * dx + dy * dy;
    let t = lengthSq === 0 ? 0 : ((x - this.x) * dx + (y - this.y) * dy) / lengthSq;
    t = Math.max(0, Math.min(1, t));
    const closestX = this.x + t * dx, closestY = this.y + t * dy;
    const shaftDistance = Math.hypot(x - closestX, y - closestY);
    const shaftTolerance = Math.max(10, this.lineWidth);
    if (shaftDistance <= shaftTolerance) return true;

    const headLength = Math.max(8, this.lineWidth * 3);
    const angle = Math.atan2(dy, dx);
    const headP1 = { x: this.x2, y: this.y2 };
    const headP2 = {
      x: this.x2 - headLength * Math.cos(angle - Math.PI / 6),
      y: this.y2 - headLength * Math.sin(angle - Math.PI / 6)
    };
    const headP3 = {
      x: this.x2 - headLength * Math.cos(angle + Math.PI / 6),
      y: this.y2 - headLength * Math.sin(angle + Math.PI / 6)
    };
    return pointInTriangle(x, y, headP1, headP2, headP3);
  }

  drawPass(ctx, strokeStyle, fillStyle, lineWidth) {
    const headLength = Math.max(8, lineWidth * 3);
    const angle = Math.atan2(this.y2 - this.y, this.x2 - this.x);

    ctx.strokeStyle = strokeStyle;
    ctx.fillStyle = fillStyle;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = "round";

    ctx.beginPath();
    ctx.moveTo(this.x, this.y);
    ctx.lineTo(this.x2, this.y2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(this.x2, this.y2);
    ctx.lineTo(
      this.x2 - headLength * Math.cos(angle - Math.PI / 6),
      this.y2 - headLength * Math.sin(angle - Math.PI / 6)
    );
    ctx.lineTo(
      this.x2 - headLength * Math.cos(angle + Math.PI / 6),
      this.y2 - headLength * Math.sin(angle + Math.PI / 6)
    );
    ctx.closePath();
    ctx.fill();
  }

  draw(ctx) {
    // Dark halo pass first so the arrow stays legible over any background
    // color (light or dark screenshots), then the real colored arrow on top —
    // the same trick tools like Skitch/CleanShot use.
    this.drawPass(ctx, "rgba(0,0,0,0.35)", "rgba(0,0,0,0.35)", this.lineWidth + 4);
    this.drawPass(ctx, this.color, this.color, this.lineWidth);
  }

  // Two draggable endpoints (start/end) instead of the generic 4-corner
  // bounding-box handles — matches how Figma/PowerPoint let you drag either
  // end of a line directly, and is far more intuitive than corner-resize
  // semantics for a line shape.
  getResizeHandles() {
    return [
      { x: this.x, y: this.y, type: 'start' },
      { x: this.x2, y: this.y2, type: 'end' }
    ];
  }

  drawSelection(ctx) {
    if (!this.selected) return;
    this.getResizeHandles().forEach(handle => {
      ctx.beginPath();
      ctx.arc(handle.x, handle.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = "#4f46e5";
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.stroke();
    });
  }

  resize(handle, deltaX, deltaY) {
    if (handle.type === 'end') {
      this.x2 += deltaX;
      this.y2 += deltaY;
    } else if (handle.type === 'start') {
      this.x += deltaX;
      this.y += deltaY;
    }
  }
}

class DrawingAnnotation extends Annotation {
  constructor(color, lineWidth) {
    super('drawing', 0, 0, color, lineWidth);
    this.strokes = [];
    this.bounds = null;
  }

  addPoint(x, y) {
    this.strokes.push({ x, y });
    this.updateBounds();
  }

  updateBounds() {
    if (this.strokes.length === 0) return;
    
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    this.strokes.forEach(point => {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    });
    
    const padding = Math.max(5, this.lineWidth);
    this.bounds = { x: minX - padding, y: minY - padding, width: maxX - minX + padding * 2, height: maxY - minY + padding * 2 };
  }

  getBounds() {
    return this.bounds || { x: 0, y: 0, width: 0, height: 0 };
  }

  draw(ctx) {
    if (this.strokes.length < 2) return;
    
    ctx.strokeStyle = this.color;
    ctx.lineWidth = this.lineWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    
    ctx.beginPath();
    ctx.moveTo(this.strokes[0].x, this.strokes[0].y);
    for (let i = 1; i < this.strokes.length; i++) {
      ctx.lineTo(this.strokes[i].x, this.strokes[i].y);
    }
    ctx.stroke();
  }

  move(deltaX, deltaY) {
    this.strokes.forEach(stroke => {
      stroke.x += deltaX;
      stroke.y += deltaY;
    });
    this.updateBounds();
  }
}

class TextAnnotation extends Annotation {
  constructor(x, y, text, color, fontSize) {
    super('text', x, y, color, 1); // lineWidth not used for text
    this.text = text;
    this.fontSize = fontSize;
  }

  getBounds() {
    // Estimate text dimensions
    const width = this.text.length * this.fontSize * 0.6;
    const height = this.fontSize * 1.2;
    return { x: this.x, y: this.y - height + this.fontSize * 0.2, width, height };
  }

  isPointInside(x, y) {
    const bounds = this.getBounds();
    return x >= bounds.x && x <= bounds.x + bounds.width &&
           y >= bounds.y && y <= bounds.y + bounds.height;
  }

  draw(ctx) {
    if (this.editing) return; // being edited via the inline input overlay right now
    ctx.font = `${this.fontSize}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
    // Dark outline pass first so the text stays legible over any background —
    // plain fillText alone can vanish against a similarly-colored screenshot area.
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    ctx.lineWidth = Math.max(3, this.fontSize * 0.08);
    ctx.strokeStyle = isDarkColor(this.color) ? "rgba(255,255,255,0.75)" : "rgba(0,0,0,0.6)";
    ctx.strokeText(this.text, this.x, this.y);
    ctx.fillStyle = this.color;
    ctx.fillText(this.text, this.x, this.y);
  }

  move(deltaX, deltaY) {
    this.x += deltaX;
    this.y += deltaY;
  }

  // Single handle at the bottom-right scales font size on drag — lets you
  // resize text after placing it instead of only being able to move it.
  resize(handle, deltaX, deltaY) {
    if (handle.type === 'font') {
      this.fontSize = Math.round(Math.max(12, Math.min(160, this.fontSize + deltaX * 0.5)));
    }
  }

  getResizeHandles() {
    const bounds = this.getBounds();
    return [{ x: bounds.x + bounds.width, y: bounds.y + bounds.height, type: 'font' }];
  }
}

// ── Palette ──────────────────────────────────────────────────────────────────
// A fixed set of annotation colors instead of a free color picker: clear on
// typical screenshots, consistent across reports. Keys 1–9 and 0 pick them.
const PALETTE = [
  { name: "Red",    hex: "#EF4444", key: "1" },
  { name: "Orange", hex: "#F97316", key: "2" },
  { name: "Yellow", hex: "#FACC15", key: "3" },
  { name: "Green",  hex: "#22C55E", key: "4" },
  { name: "Teal",   hex: "#14B8A6", key: "5" },
  { name: "Blue",   hex: "#3B82F6", key: "6" },
  { name: "Purple", hex: "#8B5CF6", key: "7" },
  { name: "Pink",   hex: "#EC4899", key: "8" },
  { name: "Black",  hex: "#111827", key: "9" },
  { name: "White",  hex: "#FFFFFF", key: "0" },
];
const COLOR_STORAGE_KEY = "bugReporterAnnotateColor";

// Relative luminance check, used to pick a contrasting outline for text.
function isDarkColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return L < 0.2;
}

// ── Sizes ────────────────────────────────────────────────────────────────────
// One choice sets both line thickness and text size, in screenshot pixels.
const SIZES = [
  { id: "s", name: "Small", lineWidth: 4, fontSize: 24 },
  { id: "m", name: "Medium", lineWidth: 8, fontSize: 36 },
  { id: "l", name: "Large", lineWidth: 12, fontSize: 48 },
  { id: "xl", name: "Extra large", lineWidth: 20, fontSize: 72 },
];
const SIZE_STORAGE_KEY = "bugReporterAnnotateSize";

const TOOL_ICONS = {
  draw: icons.pencil,
  arrow: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19 19 5"></path><path d="M9 5h10v10"></path></svg>`,
  rect: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14"></rect></svg>`,
  roundrect: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="5"></rect></svg>`,
  ellipse: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8.5"></circle></svg>`,
  blur: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="M3 12h18M9 5v14M15 5v14" stroke-width="1.5"></path></svg>`,
  highlight: icons.highlighter,
  text: icons.type,
  crop: icons.crop,
};

const IS_MAC = /Mac/i.test(navigator.platform);
const KEYS = IS_MAC
  ? { undo: "⌘Z", redo: "⇧⌘Z", save: "⌘Return", enter: "Return" }
  : { undo: "Ctrl+Z", redo: "Ctrl+Y", save: "Ctrl+Enter", enter: "Enter" };

// ── DOM refs ─────────────────────────────────────────────────────────────────
const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");
const canvasWrapper = document.querySelector(".canvas-wrapper");
const swatchesEl = document.getElementById("swatches");
const cropOverlay = document.getElementById("crop-overlay");
const cropSelection = document.getElementById("crop-selection");
const instructions = document.getElementById("instructions");

// ── Base layer ───────────────────────────────────────────────────────────────
// Holds the "baked" pixels — the original screenshot plus every committed
// annotation (freehand strokes, highlights, and any shape/text once committed).
// redrawCanvas() always repaints from this layer, then draws the still-editable
// (uncommitted) annotations on top. Keeping this as an offscreen canvas (rather
// than reloading an Image via dataURL/onload) means every commit updates it
// synchronously — no async race where a fast second stroke could start before
// the previous one was baked in, which is what caused strokes to vanish.
const baseCanvas = document.createElement("canvas");
const baseCtx = baseCanvas.getContext("2d");

// ── Initialize ───────────────────────────────────────────────────────────────
async function init() {
  // Get screenshot data from storage
  const data = await getAnnotationData();
  if (!data || !data.screenshot) {
    showEmptyState();
    return;
  }

  // Load the image
  const img = new Image();
  img.onerror = () => showEmptyState("This screenshot couldn't be opened", "Go back to BugReporter and take it again.");
  img.onload = () => {
    state.originalImage = img;

    // Set canvas size to full image resolution for HD quality
    // Display scaled down with CSS to fit viewport
    const area = document.querySelector(".canvas-container");
    const maxWidth = area.clientWidth - 40;
    const maxHeight = area.clientHeight - 40;
    let displayScale = 1;

    if (img.width > maxWidth) displayScale = Math.min(displayScale, maxWidth / img.width);
    if (img.height > maxHeight) displayScale = Math.min(displayScale, maxHeight / img.height);

    // Canvas internal resolution = full image size (HD quality)
    canvas.width = img.width;
    canvas.height = img.height;

    // CSS display size = scaled to fit viewport
    state.displayScale = displayScale;
    const displayWidth = Math.round(img.width * displayScale);
    const displayHeight = Math.round(img.height * displayScale);
    canvas.style.width = displayWidth + "px";
    canvas.style.height = displayHeight + "px";

    // Lock wrapper size to prevent layout shifts from canvas intrinsic size
    canvasWrapper.style.width = displayWidth + "px";
    canvasWrapper.style.height = displayHeight + "px";

    // Draw original image at full resolution — both on the visible canvas and
    // the base layer that redraws/history are built from.
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    baseCanvas.width = canvas.width;
    baseCanvas.height = canvas.height;
    baseCtx.drawImage(img, 0, 0, canvas.width, canvas.height);

    // Initialize empty annotations array and save initial state
    state.annotations = [];
    saveHistory();
    state.initialEntry = state.history[0];
  };

  // Set up event listeners
  setupToolbar();
  setupCanvas();
  setupKeyboard();
  updateInstructions(); // before the image loads: its height decides the canvas size
  img.src = data.screenshot;
}

function showEmptyState(title, text) {
  document.body.classList.add("empty");
  if (title) document.getElementById("empty-title").textContent = title;
  if (text) document.getElementById("empty-text").textContent = text;
  document.getElementById("empty-state").hidden = false;
  document.getElementById("btn-close-empty").addEventListener("click", () => window.close());
}

// ── Unsaved changes ──────────────────────────────────────────────────────────
// True when the picture differs from the screenshot that was opened. Undoing or
// clearing everything makes it false again.
function hasChanges() {
  if (!state.initialEntry) return false;
  const typing = document.querySelector(".annotation-text-input");
  return !!typing?.value.trim() || state.history[state.historyIndex] !== state.initialEntry;
}

async function discardAndClose() {
  if (hasChanges()) {
    const dialog = document.getElementById("discard-dialog");
    if (dialog.open) return;
    dialog.returnValue = "";
    dialog.showModal();
    await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));
    if (dialog.returnValue !== "discard") return; // Keep editing, or Esc
  }
  state.leaving = true;
  await clearAnnotationData();
  window.close();
}

window.addEventListener("beforeunload", (e) => {
  if (!state.leaving && hasChanges()) e.preventDefault(); // Chrome asks "Leave site?"
});

// ── Storage ──────────────────────────────────────────────────────────────────
async function getAnnotationData() {
  return new Promise((resolve) => {
    chrome.storage.local.get(ANNOTATION_DATA_KEY, (result) => {
      resolve(result[ANNOTATION_DATA_KEY] || null);
    });
  });
}

async function saveAnnotationResult(dataUrl, editIndex, fromResultPanel) {
  return new Promise((resolve) => {
    chrome.storage.local.set({
      [ANNOTATION_DATA_KEY]: {
        result: dataUrl,
        completed: true,
        editIndex,
        fromResultPanel
      }
    }, resolve);
  });
}

async function clearAnnotationData() {
  return new Promise((resolve) => {
    chrome.storage.local.remove(ANNOTATION_DATA_KEY, resolve);
  });
}

// ── History (Undo/Redo) ──────────────────────────────────────────────────────
// Each entry captures the full state needed to restore this exact point: the
// baked pixel layer (as a dataURL), the canvas dimensions (these can change —
// e.g. after a crop), and the still-editable vector annotations on top of it.
function saveHistory() {
  // Remove any redo history beyond current point
  state.history = state.history.slice(0, state.historyIndex + 1);
  const historyData = {
    baseImage: baseCanvas.toDataURL("image/png"),
    width: canvas.width,
    height: canvas.height,
    annotations: JSON.parse(JSON.stringify(state.annotations))
  };
  state.history.push(JSON.stringify(historyData));
  state.historyIndex = state.history.length - 1;

  // Limit history size
  if (state.history.length > 30) {
    state.history.shift();
    state.historyIndex--;
  }
  updateHistoryButtons();
}

function updateHistoryButtons() {
  document.getElementById("btn-undo").disabled = state.historyIndex <= 0;
  document.getElementById("btn-redo").disabled = state.historyIndex >= state.history.length - 1;
}

function undo() {
  if (state.historyIndex > 0) {
    state.historyIndex--;
    loadHistoryState();
  }
}

function redo() {
  if (state.historyIndex < state.history.length - 1) {
    state.historyIndex++;
    loadHistoryState();
  }
}

function restoreAnnotationsFromHistory(historyData) {
  state.annotations = historyData.annotations.map(data => {
    let annotation;
    if (data.type === 'rect') {
      annotation = new RectAnnotation(data.x, data.y, data.width, data.height, data.color, data.lineWidth);
    } else if (data.type === 'roundrect') {
      annotation = new RoundRectAnnotation(data.x, data.y, data.width, data.height, data.color, data.lineWidth);
    } else if (data.type === 'ellipse') {
      annotation = new EllipseAnnotation(data.x, data.y, data.width, data.height, data.color, data.lineWidth);
    } else if (data.type === 'blur') {
      annotation = new BlurAnnotation(data.x, data.y, data.width, data.height, data.color, data.lineWidth);
    } else if (data.type === 'arrow') {
      annotation = new ArrowAnnotation(data.x, data.y, data.x2, data.y2, data.color, data.lineWidth);
    } else if (data.type === 'drawing') {
      annotation = new DrawingAnnotation(data.color, data.lineWidth);
      annotation.strokes = data.strokes;
      annotation.updateBounds();
    } else if (data.type === 'text') {
      annotation = new TextAnnotation(data.x, data.y, data.text, data.color, data.fontSize);
    }
    if (annotation) {
      annotation.id = data.id;
    }
    return annotation;
  }).filter(Boolean);
}

function loadHistoryState() {
  updateHistoryButtons();
  const historyData = JSON.parse(state.history[state.historyIndex]);

  const img = new Image();
  img.onload = () => {
    // Resize both layers to match this history entry (dimensions can differ
    // across a crop) before repainting the base layer from it.
    canvas.width = historyData.width;
    canvas.height = historyData.height;
    baseCanvas.width = historyData.width;
    baseCanvas.height = historyData.height;
    baseCtx.clearRect(0, 0, baseCanvas.width, baseCanvas.height);
    baseCtx.drawImage(img, 0, 0);

    const displayScale = state.displayScale || 1;
    const displayWidth = Math.round(historyData.width * displayScale) + "px";
    const displayHeight = Math.round(historyData.height * displayScale) + "px";
    canvas.style.width = displayWidth;
    canvas.style.height = displayHeight;
    canvasWrapper.style.width = displayWidth;
    canvasWrapper.style.height = displayHeight;

    restoreAnnotationsFromHistory(historyData);
    clearSelection();
    redrawCanvas();
  };
  img.src = historyData.baseImage;
}

function redrawCanvas() {
  if (!baseCanvas.width) return;

  // Clear and repaint from the baked layer
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(baseCanvas, 0, 0);

  // Draw all still-editable annotations
  state.annotations.forEach(annotation => {
    annotation.draw(ctx);
  });

  // Draw selections
  state.annotations.forEach(annotation => {
    annotation.drawSelection(ctx);
  });
}

function commitAnnotationToCanvas(annotation) {
  // Draw the annotation permanently — onto both the visible canvas and the
  // base layer, synchronously, so it's immediately part of every future
  // redraw (no async reload race that could make it vanish).
  annotation.draw(ctx);
  annotation.draw(baseCtx);
  // Remove from interactive annotations array since it's now part of the canvas
  const index = state.annotations.indexOf(annotation);
  if (index > -1) {
    state.annotations.splice(index, 1);
  }
  // Save the current state to history
  saveHistory();
  // Clear selection
  clearSelection();
}

// ── Toolbar Setup ────────────────────────────────────────────────────────────
function setupToolbar() {
  // Tool buttons
  const toolButtons = document.querySelectorAll(".tool-btn[data-tool]");
  toolButtons.forEach((btn) => {
    btn.innerHTML = TOOL_ICONS[btn.dataset.tool];
    btn.setAttribute("aria-pressed", String(btn.classList.contains("active")));
    btn.addEventListener("click", () => {
      toolButtons.forEach((b) => {
        b.classList.toggle("active", b === btn);
        b.setAttribute("aria-pressed", String(b === btn));
      });
      state.currentTool = btn.dataset.tool;
      updateInstructions();

      // Show/hide crop overlay
      if (state.currentTool === "crop") {
        cropOverlay.classList.add("active");
      } else {
        cropOverlay.classList.remove("active");
      }
    });
  });

  // Color palette
  renderSwatches();
  chrome.storage.local.get(COLOR_STORAGE_KEY).then((r) => {
    const saved = PALETTE.find((p) => p.hex === r?.[COLOR_STORAGE_KEY]);
    if (saved) setColor(saved.hex, { remember: false, recolorSelection: false });
  }).catch(() => {});

  // Line and text size
  renderSizes();
  chrome.storage.local.get(SIZE_STORAGE_KEY).then((r) => {
    const saved = SIZES.find((s) => s.id === r?.[SIZE_STORAGE_KEY]);
    if (saved) setSize(saved, { remember: false, resizeSelection: false });
  }).catch(() => {});

  // Undo/Redo buttons
  for (const [id, label, icon, key, run] of [
    ["btn-undo", "Undo", icons.undo, KEYS.undo, undo],
    ["btn-redo", "Redo", icons.redo, KEYS.redo, redo],
  ]) {
    const btn = document.getElementById(id);
    btn.innerHTML = icon;
    btn.title = `${label} (${key})`;
    btn.setAttribute("aria-label", label);
    btn.addEventListener("click", run);
  }
  document.getElementById("btn-clear").innerHTML = icons.trash;
  document.getElementById("btn-save").title = `Save (${KEYS.save})`;

  // Clear button
  document.getElementById("btn-clear").addEventListener("click", () => {
    // Clear all annotations and reset to the true original screenshot —
    // restoring its original dimensions too, in case a crop had shrunk the canvas.
    state.annotations = [];
    clearSelection();
    if (state.originalImage) {
      canvas.width = state.originalImage.width;
      canvas.height = state.originalImage.height;
      baseCanvas.width = state.originalImage.width;
      baseCanvas.height = state.originalImage.height;

      const displayScale = state.displayScale || 1;
      const displayWidth = Math.round(canvas.width * displayScale) + "px";
      const displayHeight = Math.round(canvas.height * displayScale) + "px";
      canvas.style.width = displayWidth;
      canvas.style.height = displayHeight;
      canvasWrapper.style.width = displayWidth;
      canvasWrapper.style.height = displayHeight;

      baseCtx.clearRect(0, 0, baseCanvas.width, baseCanvas.height);
      baseCtx.drawImage(state.originalImage, 0, 0, canvas.width, canvas.height);
      redrawCanvas();
      saveHistory();
    }
  });

  // Save button
  document.getElementById("btn-save").addEventListener("click", saveAndClose);

  // Discard button
  document.getElementById("btn-discard").addEventListener("click", discardAndClose);
}

// ── Annotation Management ───────────────────────────────────────────────────
function clearSelection() {
  state.annotations.forEach(annotation => annotation.selected = false);
  state.selectedAnnotation = null;
  state.resizeHandle = null;
  updateInstructions();
  updateCursor();
}

function selectAnnotation(annotation) {
  clearSelection();
  annotation.selected = true;
  state.selectedAnnotation = annotation;
  updateInstructions();
  redrawCanvas();
}

function getAnnotationAt(x, y) {
  // Check from top to bottom (reverse order)
  for (let i = state.annotations.length - 1; i >= 0; i--) {
    const annotation = state.annotations[i];
    if (annotation.isPointInside(x, y)) {
      return annotation;
    }
  }
  return null;
}

function updateCursor() {
  if (state.resizeHandle) {
    const cursors = {
      'nw': 'nw-resize',
      'ne': 'ne-resize',
      'sw': 'sw-resize',
      'se': 'se-resize',
      'n': 'ns-resize',
      's': 'ns-resize',
      'e': 'ew-resize',
      'w': 'ew-resize',
      'start': 'crosshair',
      'end': 'crosshair',
      'font': 'nwse-resize'
    };
    canvas.style.cursor = cursors[state.resizeHandle.type] || 'default';
  } else if (state.selectedAnnotation && !state.isDrawing) {
    canvas.style.cursor = 'move';
  } else if (state.currentTool === 'text') {
    canvas.style.cursor = 'text';
  } else {
    canvas.style.cursor = 'crosshair';
  }
}

function updateInstructions() {
  const toolInstructions = {
    draw: "Drag to draw freehand.",
    arrow: "Drag to draw an arrow. Hold Shift for straight angles.",
    rect: "Drag to draw a rectangle.",
    roundrect: "Drag to draw a rounded rectangle.",
    ellipse: "Drag to draw a circle, then drag its edges to stretch it into an oval.",
    highlight: "Drag to highlight an area.",
    blur: "Drag over private data (emails, tokens, names) to blur it.",
    text: "Click where the text should go, then type. Double-click text to change it.",
    crop: "Drag over the part you want to keep. Esc cancels."
  };

  // With a shape selected, say what can be done with it instead.
  const selected = state.selectedAnnotation;
  let instruction = toolInstructions[state.currentTool] || "";
  if (selected) {
    const adjust = selected.type === "text" ? "Drag to move, drag the corner to resize, double-click to change the text."
      : selected.type === "arrow" ? "Drag to move, or drag either end to point it elsewhere."
      : "Drag to move, or drag a handle to resize.";
    instruction = `${adjust} ${KEYS.enter} finishes it, Delete removes it, Esc deselects it.`;
  }
  if (instructions.textContent === instruction) return; // don't re-announce it

  instructions.textContent = instruction;
}

// ── Canvas Setup ─────────────────────────────────────────────────────────────
// ── Color palette ────────────────────────────────────────────────────────────
function renderSwatches() {
  swatchesEl.replaceChildren();
  for (const c of PALETTE) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "swatch";
    b.style.background = c.hex;
    b.dataset.hex = c.hex;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-label", c.name);
    b.title = `${c.name} (${c.key})`;
    b.addEventListener("click", () => setColor(c.hex));
    swatchesEl.appendChild(b);
  }
  markActiveSwatch();
}

function markActiveSwatch() {
  swatchesEl.querySelectorAll(".swatch").forEach((b) => {
    const on = b.dataset.hex === state.color;
    b.setAttribute("aria-checked", String(on));
    b.tabIndex = on ? 0 : -1;
  });
}

// Sets the color for new marks. With a shape selected, recolors it too.
function setColor(hex, { remember = true, recolorSelection = true } = {}) {
  state.color = hex;
  markActiveSwatch();
  if (remember) chrome.storage.local.set({ [COLOR_STORAGE_KEY]: hex }).catch(() => {});
  const sel = state.selectedAnnotation;
  if (recolorSelection && sel && sel.type !== "blur" && sel.color !== hex) {
    sel.color = hex;
    redrawCanvas();
    saveHistory();
  }
}

function renderSizes() {
  const group = document.getElementById("sizes");
  for (const size of SIZES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "size-btn";
    b.dataset.size = size.id;
    b.style.setProperty("--line", `${Math.max(2, size.lineWidth / 2)}px`);
    b.setAttribute("role", "radio");
    b.setAttribute("aria-label", `${size.name} lines and text`);
    b.title = `${size.name} lines and text ([ smaller, ] larger)`;
    b.addEventListener("click", () => setSize(size));
    group.appendChild(b);
  }
  markActiveSize();
}

const currentSizeIndex = () => SIZES.findIndex((s) => s.lineWidth === state.lineWidth);

function markActiveSize() {
  document.querySelectorAll(".size-btn").forEach((b, i) => {
    const on = i === currentSizeIndex();
    b.setAttribute("aria-checked", String(on));
    b.tabIndex = on ? 0 : -1;
  });
}

// Sets the size for new marks. With a shape or text selected, resizes it too.
function setSize(size, { remember = true, resizeSelection = true } = {}) {
  state.lineWidth = size.lineWidth;
  state.fontSize = size.fontSize;
  markActiveSize();
  if (remember) chrome.storage.local.set({ [SIZE_STORAGE_KEY]: size.id }).catch(() => {});
  const sel = state.selectedAnnotation;
  if (!resizeSelection || !sel || sel.type === "blur") return;
  const prop = sel.type === "text" ? "fontSize" : "lineWidth";
  if (sel[prop] === size[prop]) return;
  sel[prop] = size[prop];
  redrawCanvas();
  saveHistory();
}

function stepSize(by) {
  const next = SIZES[Math.max(0, Math.min(SIZES.length - 1, currentSizeIndex() + by))];
  setSize(next);
}

function isTextInputActive() {
  return document.activeElement && document.activeElement.tagName === "INPUT" && document.activeElement.classList.contains("annotation-text-input");
}

function setupCanvas() {
  canvas.addEventListener("mousedown", (e) => {
    if (isTextInputActive()) return;
    handleMouseDown(e);
  });
  canvas.addEventListener("mousemove", (e) => {
    if (isTextInputActive()) return;
    handleMouseMove(e);
  });
  canvas.addEventListener("mouseup", (e) => {
    if (isTextInputActive()) return;
    handleMouseUp(e);
  });
  canvas.addEventListener("mouseleave", (e) => {
    if (isTextInputActive()) return;
    handleMouseUp(e);
  });
  canvas.addEventListener("dblclick", (e) => {
    if (isTextInputActive()) return;
    const coords = getCanvasCoords(e);
    const annotation = getAnnotationAt(coords.x, coords.y);
    if (annotation && annotation.type === "text") {
      e.preventDefault();
      openTextEditor({ x: annotation.x, y: annotation.y, existing: annotation });
    }
  });

  // Crop overlay events
  cropOverlay.addEventListener("mousedown", handleCropStart);
  cropOverlay.addEventListener("mousemove", handleCropMove);
  cropOverlay.addEventListener("mouseup", handleCropEnd);
}

function getCanvasCoords(e) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  return {
    x: (e.clientX - rect.left) * scaleX,
    y: (e.clientY - rect.top) * scaleY
  };
}

function handleMouseDown(e) {
  const coords = getCanvasCoords(e);
  
  // Check if clicking on a resize handle first
  if (state.selectedAnnotation) {
    const handle = state.selectedAnnotation.getResizeHandleAt(coords.x, coords.y);
    if (handle) {
      state.resizeHandle = handle;
      state.isDrawing = true;
      state.startX = coords.x;
      state.startY = coords.y;
      return;
    }
  }
  
  // Check if clicking on an existing annotation
  const clickedAnnotation = getAnnotationAt(coords.x, coords.y);
  
  if (clickedAnnotation) {
    // Select and prepare for dragging existing annotation
    selectAnnotation(clickedAnnotation);
    state.isDragging = true;
    state.dragOffset = {
      x: coords.x - (clickedAnnotation.type === 'text' ? clickedAnnotation.x : clickedAnnotation.x),
      y: coords.y - (clickedAnnotation.type === 'text' ? clickedAnnotation.y : clickedAnnotation.y)
    };
    return;
  }
  
  // Clear selection if not clicking on annotation
  if (state.selectedAnnotation) {
    clearSelection();
    redrawCanvas();
  }
  
  // Only start drawing new shapes with specific tools
  if (state.currentTool !== 'draw' && state.currentTool !== 'highlight' && 
      state.currentTool !== 'rect' && state.currentTool !== 'arrow' && 
      state.currentTool !== 'text' && !BOX_SHAPE_TOOLS.includes(state.currentTool)) {
    return;
  }

  state.isDrawing = true;
  state.startX = coords.x;
  state.startY = coords.y;

  if (state.currentTool === "draw" || state.currentTool === "highlight") {
    // Start new drawing annotation
    const highlightLineWidth = state.currentTool === "highlight" ? Math.max(8, state.lineWidth * 3) : state.lineWidth;
    const drawingAnnotation = new DrawingAnnotation(
      state.currentTool === "highlight" ? state.color + "60" : state.color,
      highlightLineWidth
    );
    drawingAnnotation.addPoint(coords.x, coords.y);
    state.annotations.push(drawingAnnotation);
    state.currentStroke = drawingAnnotation;
  }

  if (state.currentTool === "text") {
    e.preventDefault();
    e.stopPropagation();
    openTextEditor({ x: coords.x, y: coords.y });
    state.isDrawing = false;
  }
}

// Shared inline text-input overlay, used both for placing new text and for
// double-click-to-edit on an existing TextAnnotation.
function openTextEditor({ x, y, existing }) {
  const fontSize = existing ? existing.fontSize : state.fontSize;
  const color = existing ? existing.color : state.color;

  const input = document.createElement("input");
  input.type = "text";
  input.className = "annotation-text-input";
  if (existing) input.value = existing.text;

  // Position in display (CSS) coordinates
  const displayScale = state.displayScale || 1;
  input.style.position = "absolute";
  input.style.left = (x / (canvas.width / canvas.getBoundingClientRect().width)) + "px";
  input.style.top = ((y - fontSize) / (canvas.height / canvas.getBoundingClientRect().height)) + "px";
  input.style.font = `${fontSize * displayScale}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
  input.style.color = color;
  input.style.background = "rgba(0,0,0,0.8)";
  input.style.border = "2px solid " + color;
  input.style.borderRadius = "4px";
  input.style.padding = "4px 8px";
  input.style.outline = "none";
  input.style.zIndex = "1000";
  input.style.minWidth = "200px";

  // Hide the existing annotation while its text is being edited so it isn't
  // drawn twice (once baked in the redraw, once live in the input overlay).
  if (existing) existing.editing = true;
  redrawCanvas();

  canvasWrapper.appendChild(input);
  input.focus();
  input.select();

  const commitText = () => {
    if (input._committed) return;
    input._committed = true;
    const text = input.value.trim();

    if (existing) {
      existing.editing = false;
      if (text) {
        existing.text = text;
      } else {
        const index = state.annotations.indexOf(existing);
        if (index > -1) state.annotations.splice(index, 1);
      }
      redrawCanvas();
      saveHistory();
    } else if (text) {
      const textAnnotation = new TextAnnotation(x, y, text, color, fontSize);
      state.annotations.push(textAnnotation);
      selectAnnotation(textAnnotation);
      redrawCanvas();
      saveHistory();
    }
    input.remove();
  };

  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      commitText();
    } else if (e.key === "Escape") {
      e.preventDefault();
      input._committed = true;
      if (existing) existing.editing = false;
      redrawCanvas();
      input.remove();
    }
  });

  input.addEventListener("blur", commitText);
}

function handleMouseMove(e) {
  const coords = getCanvasCoords(e);
  
  if (!state.isDrawing && !state.isDragging) {
    // Update cursor based on what's under mouse
    if (state.selectedAnnotation) {
      const handle = state.selectedAnnotation.getResizeHandleAt(coords.x, coords.y);
      if (handle) {
        state.resizeHandle = handle;
        updateCursor();
        return;
      } else {
        state.resizeHandle = null;
      }
    }
    
    const annotation = getAnnotationAt(coords.x, coords.y);
    if (annotation) {
      canvas.style.cursor = 'pointer';
    } else {
      updateCursor();
    }
    return;
  }

  if (state.resizeHandle && state.selectedAnnotation) {
    // Handle resizing
    const deltaX = coords.x - state.startX;
    const deltaY = coords.y - state.startY;
    state.selectedAnnotation.resize(state.resizeHandle, deltaX, deltaY);
    state.startX = coords.x;
    state.startY = coords.y;
    redrawCanvas();
    return;
  }

  if (state.isDragging && state.selectedAnnotation) {
    // Handle dragging
    const newX = coords.x - state.dragOffset.x;
    const newY = coords.y - state.dragOffset.y;
    
    if (state.selectedAnnotation.type === 'drawing') {
      const deltaX = newX - state.selectedAnnotation.getBounds().x;
      const deltaY = newY - state.selectedAnnotation.getBounds().y;
      state.selectedAnnotation.move(deltaX, deltaY);
    } else if (state.selectedAnnotation.type === 'text') {
      state.selectedAnnotation.x = newX;
      state.selectedAnnotation.y = newY;
    } else {
      state.selectedAnnotation.x = newX;
      state.selectedAnnotation.y = newY;
    }
    redrawCanvas();
    return;
  }

  if (!state.isDrawing) return;

  if (state.currentTool === "draw" || state.currentTool === "highlight") {
    if (state.currentStroke) {
      const prevPoint = state.currentStroke.strokes[state.currentStroke.strokes.length - 1];
      state.currentStroke.addPoint(coords.x, coords.y);
      // Draw just the new segment instead of a full clear+redraw — cheaper,
      // and doesn't touch the base layer until the stroke is actually committed.
      if (prevPoint) {
        ctx.strokeStyle = state.currentStroke.color;
        ctx.lineWidth = state.currentStroke.lineWidth;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(prevPoint.x, prevPoint.y);
        ctx.lineTo(coords.x, coords.y);
        ctx.stroke();
      }
    }
    return;
  }

  if (BOX_SHAPE_TOOLS.includes(state.currentTool)) {
    redrawCanvas();
    createBoxShape(state.currentTool, state.startX, state.startY, coords.x, coords.y, state.color, state.lineWidth).draw(ctx);
    return;
  }

  if (state.currentTool === "rect" || state.currentTool === "arrow") {
    // Live preview while dragging out a new shape — previously the shape was
    // invisible until mouseup, so you were drawing "blind."
    redrawCanvas();
    let endX = coords.x, endY = coords.y;
    if (state.currentTool === "arrow" && e.shiftKey) {
      ({ x: endX, y: endY } = snapArrowAngle(state.startX, state.startY, coords.x, coords.y));
    }
    if (state.currentTool === "rect") {
      const preview = new RectAnnotation(state.startX, state.startY, endX - state.startX, endY - state.startY, state.color, state.lineWidth);
      preview.draw(ctx);
    } else {
      const preview = new ArrowAnnotation(state.startX, state.startY, endX, endY, state.color, state.lineWidth);
      preview.draw(ctx);
    }
  }
}

// Hold Shift while drawing an arrow to snap it to 45° increments — common in
// mainstream annotation tools (Figma, PowerPoint) for pointing precisely.
function snapArrowAngle(startX, startY, x, y) {
  const dx = x - startX, dy = y - startY;
  const distance = Math.hypot(dx, dy);
  if (distance === 0) return { x, y };
  const snapIncrement = Math.PI / 4; // 45°
  const angle = Math.round(Math.atan2(dy, dx) / snapIncrement) * snapIncrement;
  return {
    x: startX + Math.cos(angle) * distance,
    y: startY + Math.sin(angle) * distance
  };
}

function handleMouseUp(e) {
  if (state.isDragging) {
    state.isDragging = false;
    redrawCanvas(); // Update the visual state
    saveHistory(); // Save after moving annotation
    return;
  }

  if (state.resizeHandle) {
    state.resizeHandle = null;
    redrawCanvas(); // Update the visual state
    saveHistory(); // Save after resizing annotation
    updateCursor();
    return;
  }

  if (!state.isDrawing) return;
  state.isDrawing = false;

  const coords = getCanvasCoords(e);

  if (state.currentTool === "rect") {
    const width = coords.x - state.startX;
    const height = coords.y - state.startY;
    if (Math.abs(width) > 5 || Math.abs(height) > 5) {
      const rectAnnotation = new RectAnnotation(state.startX, state.startY, width, height, state.color, state.lineWidth);
      state.annotations.push(rectAnnotation);
      selectAnnotation(rectAnnotation);
      redrawCanvas();
      saveHistory();
    }
  } else if (BOX_SHAPE_TOOLS.includes(state.currentTool)) {
    const shape = createBoxShape(state.currentTool, state.startX, state.startY, coords.x, coords.y, state.color, state.lineWidth);
    // A plain click with no real drag would make an invisible zero-size shape
    if (shape.width > 5 || shape.height > 5) {
      state.annotations.push(shape);
      selectAnnotation(shape);
      redrawCanvas();
      saveHistory();
    } else {
      redrawCanvas();
    }
  } else if (state.currentTool === "arrow") {
    let endX = coords.x, endY = coords.y;
    if (e.shiftKey) {
      ({ x: endX, y: endY } = snapArrowAngle(state.startX, state.startY, coords.x, coords.y));
    }
    // A plain click with no real drag has nothing to point at — skip it
    // instead of leaving a zero-length arrow (just an arrowhead triangle).
    const dragDistance = Math.hypot(endX - state.startX, endY - state.startY);
    if (dragDistance > 5) {
      const arrowAnnotation = new ArrowAnnotation(state.startX, state.startY, endX, endY, state.color, state.lineWidth);
      state.annotations.push(arrowAnnotation);
      selectAnnotation(arrowAnnotation);
      redrawCanvas();
      saveHistory();
    } else {
      redrawCanvas();
    }
  } else if (state.currentTool === "draw" || state.currentTool === "highlight") {
    if (state.currentStroke && state.currentStroke.strokes.length > 1) {
      // Commit drawing immediately to canvas since it can't be edited
      commitAnnotationToCanvas(state.currentStroke);
    }
    state.currentStroke = null;
  }

  updateCursor();
}

// ── Crop Handling ────────────────────────────────────────────────────────────
function handleCropStart(e) {
  const rect = canvas.getBoundingClientRect();
  const offsetX = cropOverlay.getBoundingClientRect().left;
  const offsetY = cropOverlay.getBoundingClientRect().top;

  state.cropStart = {
    x: e.clientX - rect.left,
    y: e.clientY - rect.top
  };
  state.isDrawing = true;

  cropSelection.style.left = state.cropStart.x + "px";
  cropSelection.style.top = state.cropStart.y + "px";
  cropSelection.style.width = "0";
  cropSelection.style.height = "0";
  cropSelection.style.display = "block";
}

function handleCropMove(e) {
  if (!state.isDrawing || !state.cropStart) return;

  const rect = canvas.getBoundingClientRect();
  const currentX = e.clientX - rect.left;
  const currentY = e.clientY - rect.top;

  const left = Math.min(state.cropStart.x, currentX);
  const top = Math.min(state.cropStart.y, currentY);
  const width = Math.abs(currentX - state.cropStart.x);
  const height = Math.abs(currentY - state.cropStart.y);

  cropSelection.style.left = left + "px";
  cropSelection.style.top = top + "px";
  cropSelection.style.width = width + "px";
  cropSelection.style.height = height + "px";
}

function handleCropEnd(e) {
  if (!state.isDrawing || !state.cropStart) return;
  state.isDrawing = false;

  const rect = canvas.getBoundingClientRect();
  const endX = e.clientX - rect.left;
  const endY = e.clientY - rect.top;

  const left = Math.min(state.cropStart.x, endX);
  const top = Math.min(state.cropStart.y, endY);
  const width = Math.abs(endX - state.cropStart.x);
  const height = Math.abs(endY - state.cropStart.y);

  if (width > 10 && height > 10) {
    // The outline and handles of a selected shape are drawn on this canvas:
    // remove them first, or they become part of the picture.
    clearSelection();
    redrawCanvas();

    // Scale display coords to canvas (full resolution) coords
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const canvasLeft = Math.round(left * scaleX);
    const canvasTop = Math.round(top * scaleY);
    const canvasWidth = Math.round(width * scaleX);
    const canvasHeight = Math.round(height * scaleY);

    // Get the cropped area at full resolution
    const imageData = ctx.getImageData(canvasLeft, canvasTop, canvasWidth, canvasHeight);

    // Resize canvas to crop size
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;

    // Update CSS display size
    const displayScale = state.displayScale || 1;
    const cropDisplayW = Math.round(canvasWidth * displayScale) + "px";
    const cropDisplayH = Math.round(canvasHeight * displayScale) + "px";
    canvas.style.width = cropDisplayW;
    canvas.style.height = cropDisplayH;
    canvasWrapper.style.width = cropDisplayW;
    canvasWrapper.style.height = cropDisplayH;

    // Draw cropped image onto both the visible canvas and the base layer,
    // synchronously — no async reload needed, so there's no window where a
    // fast follow-up action could run against stale (pre-crop) dimensions.
    ctx.putImageData(imageData, 0, 0);
    baseCanvas.width = canvasWidth;
    baseCanvas.height = canvasHeight;
    baseCtx.putImageData(imageData, 0, 0);

    // Any uncommitted annotations were positioned relative to the old,
    // uncropped canvas — their coordinates no longer make sense, so drop them.
    state.annotations = [];
    clearSelection();

    saveHistory();
    redrawCanvas();
    showToast(`Cropped. ${KEYS.undo} brings the rest back.`, "success");
  }

  leaveCrop();
}

function leaveCrop() {
  cropSelection.style.display = "none";
  cropOverlay.classList.remove("active");
  state.cropStart = null;
  state.isDrawing = false;

  // Switch back to draw tool
  document.querySelector('[data-tool="draw"]').click();
}

// ── Keyboard Shortcuts ───────────────────────────────────────────────────────
function setupKeyboard() {
  document.addEventListener("keydown", (e) => {
    if (isTextInputActive()) return;
    if (document.getElementById("discard-dialog").open) return; // it handles its own keys

    // 1–9, 0 pick a palette color (no modifiers, so Ctrl/Cmd shortcuts are untouched)
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      const c = PALETTE.find((p) => p.key === e.key);
      if (c) { e.preventDefault(); setColor(c.hex); return; }
    }
    // [ and ] step through the sizes
    if ((e.key === "[" || e.key === "]") && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      stepSize(e.key === "]" ? 1 : -1);
      return;
    }
    if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && document.activeElement?.classList.contains("size-btn")) {
      e.preventDefault();
      stepSize(e.key === "ArrowRight" ? 1 : -1);
      document.querySelector('.size-btn[aria-checked="true"]')?.focus();
      return;
    }
    // ←/→ move between swatches when one has focus (radio-group behaviour)
    if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && document.activeElement?.classList.contains("swatch")) {
      e.preventDefault();
      const i = PALETTE.findIndex((p) => p.hex === state.color);
      const next = PALETTE[(i + (e.key === "ArrowRight" ? 1 : PALETTE.length - 1)) % PALETTE.length];
      setColor(next.hex);
      swatchesEl.querySelector(`[data-hex="${next.hex}"]`)?.focus();
      return;
    }

    // Ctrl+Z or Cmd+Z for undo
    if ((e.ctrlKey || e.metaKey) && e.key === "z" && !e.shiftKey) {
      e.preventDefault();
      undo();
    }
    // Ctrl+Y or Cmd+Shift+Z for redo
    if ((e.ctrlKey || e.metaKey) && (e.key === "y" || (e.key === "z" && e.shiftKey))) {
      e.preventDefault();
      redo();
    }
    // Delete or Backspace to remove selected annotation
    if ((e.key === "Delete" || e.key === "Backspace") && state.selectedAnnotation) {
      e.preventDefault();
      const index = state.annotations.indexOf(state.selectedAnnotation);
      if (index > -1) {
        state.annotations.splice(index, 1);
        clearSelection();
        redrawCanvas();
        saveHistory();
      }
    }
    // Enter to commit selected annotation to canvas
    if (e.key === "Enter" && state.selectedAnnotation) {
      e.preventDefault();
      commitAnnotationToCanvas(state.selectedAnnotation);
    }
    // Escape only steps back (selection, then crop). It never closes the tab.
    if (e.key === "Escape") {
      if (state.currentTool === "crop") {
        leaveCrop();
      } else if (state.selectedAnnotation) {
        clearSelection();
        redrawCanvas();
      }
    }
    // Ctrl/Cmd+Enter to save
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      saveAndClose();
    }
  });
}

// ── Save and Close ───────────────────────────────────────────────────────────
async function saveAndClose() {
  if (!state.originalImage || state.leaving) return;
  state.leaving = true;
  document.getElementById("btn-save").disabled = true;
  document.getElementById("btn-discard").disabled = true;

  // Clear selection before saving
  clearSelection();
  redrawCanvas();
  
  const dataUrl = canvas.toDataURL("image/png");

  // Get return tab ID and edit tracking info before updating storage
  const data = await getAnnotationData();
  const returnTabId = data?.returnTabId;

  await saveAnnotationResult(dataUrl, data?.editIndex, data?.fromResultPanel);
  // Extensions can't reliably reopen their own popup, so say what to do next.
  showToast("Saved. Click the BugReporter icon to continue.", "success", 0);

  setTimeout(async () => {
    // Focus on the original tab if available
    if (returnTabId) {
      try {
        await chrome.tabs.update(returnTabId, { active: true });
      } catch (e) {
        // Tab might be closed, that's okay
      }
    }
    // Close this annotation tab
    window.close();
  }, 1800); // long enough to read the message
}

// ── Start ────────────────────────────────────────────────────────────────────
init();
