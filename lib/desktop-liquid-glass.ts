/**
 * 桌面液态玻璃：图标方块、Dock、组件卡片、大号时间的数字。
 *
 * iPhone（WebKit）不认 backdrop-filter 里的 SVG 滤镜，所以不靠浏览器的模糊：
 * 把壁纸那一层（上传的图片 / 自定义 CSS 里的颜色和渐变）自己画成一张和屏幕一样大的图，
 * 用一块共用的 WebGL 画布按每块玻璃的形状去取色，越靠边越往外多取一段（最多约 6px），像光被玻璃边弯过来。
 * 不模糊、不泛白，中间到边上一套连续的弯曲，没有接缝。
 *
 * - 哪些元素是玻璃：React 在宿主元素上写 data-lg（图标方块 / Dock / 组件外壳），这里负责在里面垫一块画布。
 *   形状默认是宿主自己的圆角矩形；宿主里有 [data-lg-shape] 的元素就用它（"text" = 按里面那行字的字形做玻璃）。
 * - 真的画出来以后才给形状元素加 data-lg-on，CSS 靠它去掉原来的底色和磨砂；壁纸读不到或不支持 WebGL 时保持原样。
 * - 平时不跑循环：手指按下/移动、过渡动画、尺寸变化时才逐帧检查，位置不变的玻璃不重画，停下来约 0.2 秒后就歇着。
 */

const VERTEX = "attribute vec2 a_pos;varying vec2 v_uv;void main(){v_uv=a_pos*.5+.5;gl_Position=vec4(a_pos,0.,1.);}";

const FRAGMENT = [
  "precision highp float;",
  "uniform sampler2D u_bg;uniform sampler2D u_sdf;",
  "uniform vec2 u_size;uniform vec2 u_origin;uniform vec2 u_shell;",
  "uniform float u_radius;uniform float u_bezel;uniform float u_refract;uniform float u_dpr;uniform float u_mode;uniform float u_maxd;",
  "varying vec2 v_uv;",
  "float box(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}",
  // 形状到边的距离（里面为负）：圆角矩形直接算；字形从预先算好的距离图里读
  "float field(vec2 l){",
  "  if(u_mode<.5){vec2 h=u_size*.5;return box(l-h,h,min(u_radius,min(h.x,h.y)));}",
  "  return (texture2D(u_sdf,l/u_size).r-.5)*2.*u_maxd;",
  "}",
  "vec3 bg(vec2 p){return texture2D(u_bg,clamp(p/u_shell,0.,1.)).rgb;}",
  "void main(){",
  "  vec2 l=vec2(v_uv.x,1.-v_uv.y)*u_size;",
  "  float d=field(l);",
  "  vec2 n=vec2(field(l+vec2(.5,0.))-field(l-vec2(.5,0.)),field(l+vec2(0.,.5))-field(l-vec2(0.,.5)));",
  "  n/=max(length(n),1e-4);",
  // s：0 在玻璃正中（或笔画正中），1 在最边上；越靠边弯得越陡，中间没有分界
  "  float inset=max(-d,0.);float s=1.-clamp(inset/u_bezel,0.,1.);",
  "  float bend=u_refract*(.4*s*s+.6*(1.-sqrt(max(1.-s*s,0.))));",
  "  vec2 p=u_origin+l+n*bend;",
  // 不模糊、不泛白；最边上一点点色散
  "  vec3 col=bg(p);",
  "  col.r=bg(p+n*bend*.05).r;col.b=bg(p-n*bend*.05).b;",
  // 高光：左上一道亮边，右下淡一点；背光那边稍微压暗，显出厚度
  "  vec2 L=normalize(vec2(-.55,-.85));float f=dot(n,L);",
  "  float line=1.-smoothstep(0.,1.2,inset);float band=1.-smoothstep(0.,6.,inset);",
  "  col+=line*(.65*pow(max(f,0.),1.2)+.35*pow(max(-f,0.),1.5))+band*.03*max(f,0.);",
  "  col*=1.-band*.08*max(-f,0.);",
  "  float a=u_mode<.5?clamp(.5-d*u_dpr,0.,1.):texture2D(u_sdf,l/u_size).g;",
  "  gl_FragColor=vec4(clamp(col,0.,1.)*a,a);",
  "}",
].join("\n");

type Renderer = {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  u: Record<string, WebGLUniformLocation | null>;
  bgTexture: WebGLTexture;
  /** 这块 GL 画布上的壁纸是哪一版（换了画布要重新传） */
  bgVersion: number;
  maxSize: number;
};

let renderer: Renderer | null = null;
let glBroken = false;

function getRenderer(): Renderer | null {
  if (glBroken) return null;
  if (renderer && !renderer.gl.isContextLost()) return renderer;
  renderer = null;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
    if (!gl) { glBroken = true; return null; }
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type);
      if (!sh) throw new Error("shader");
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) || "shader");
      return sh;
    };
    const program = gl.createProgram();
    if (!program) throw new Error("program");
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || "link");
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    const u: Renderer["u"] = {};
    for (const name of ["u_bg", "u_sdf", "u_size", "u_origin", "u_shell", "u_radius", "u_bezel", "u_refract", "u_dpr", "u_mode", "u_maxd"]) {
      u[name] = gl.getUniformLocation(program, name);
    }
    gl.uniform1i(u.u_bg, 0);
    gl.uniform1i(u.u_sdf, 1);
    const bgTexture = makeTexture(gl);
    const maxSize = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, ...(gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array));
    const next: Renderer = { canvas, gl, u, bgTexture, bgVersion: -1, maxSize };
    // GPU 被系统收回（切后台久了）：下次重画时重建；各自的 2D 画布还留着上一帧
    canvas.addEventListener("webglcontextlost", event => {
      event.preventDefault();
      if (renderer === next) renderer = null;
    });
    renderer = next;
    return next;
  } catch (error) {
    glBroken = true;
    console.warn("[桌面液态玻璃] 不可用：", error);
    return null;
  }
}

function makeTexture(gl: WebGLRenderingContext): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error("texture");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

/* ───────────── 壁纸：把壁纸那一层自己画出来 ───────────── */

/** 按最外层逗号切开（括号里的逗号不算） */
function splitTopLevel(value: string, separator = ","): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0 && (separator === " " ? /\s/.test(ch) : ch === separator)) {
      const part = value.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const last = value.slice(start).trim();
  if (last) out.push(last);
  return out;
}

function lengthOf(token: string | undefined, full: number, fallback: number): number {
  if (!token) return fallback;
  if (token.endsWith("%")) return full * parseFloat(token) / 100;
  const v = parseFloat(token);
  return Number.isFinite(v) ? v : fallback;
}

function angleOf(token: string): number | null {
  const m = /^(-?[\d.]+)(deg|rad|turn|grad)$/.exec(token.trim());
  if (!m) return null;
  const v = parseFloat(m[1]);
  if (m[2] === "rad") return v;
  if (m[2] === "turn") return v * Math.PI * 2;
  if (m[2] === "grad") return v * Math.PI / 200;
  return v * Math.PI / 180;
}

/** 位置关键字 / 百分比 / 像素 → 盒子里的坐标 */
function positionOf(tokens: string[], w: number, h: number): [number, number] {
  const words: Record<string, [number | null, number | null]> = {
    left: [0, null], right: [1, null], top: [null, 0], bottom: [null, 1], center: [null, null],
  };
  let x: number | null = null;
  let y: number | null = null;
  const loose: string[] = [];
  for (const t of tokens) {
    if (t in words) {
      const [wx, wy] = words[t];
      if (wx !== null) x = wx * w;
      else if (wy !== null) y = wy * h;
      else loose.push(t);
    } else loose.push(t);
  }
  const rest = loose.filter(t => t !== "center");
  if (x === null && rest.length) x = lengthOf(rest.shift(), w, w / 2);
  if (y === null && rest.length) y = lengthOf(rest.shift(), h, h / 2);
  return [x ?? w / 2, y ?? h / 2];
}

type Stop = { color: string; at: number | null };

/** 色标：颜色交给 canvas 自己认（rgb / color() / oklab 都行），位置换成 0~1 */
function parseStops(parts: string[], length: number): Stop[] {
  const stops: Stop[] = [];
  for (const part of parts) {
    const tokens = splitTopLevel(part, " ");
    const positions = tokens.filter(t => /^-?[\d.]+(%|px)?$/.test(t));
    const color = tokens.filter(t => !positions.includes(t)).join(" ");
    if (!color) continue; // 只有位置的「过渡提示」先不管
    if (!positions.length) stops.push({ color, at: null });
    for (const p of positions) stops.push({ color, at: p.endsWith("%") ? parseFloat(p) / 100 : parseFloat(p) / Math.max(1, length) });
  }
  if (!stops.length) return stops;
  if (stops[0].at === null) stops[0].at = 0;
  if (stops[stops.length - 1].at === null) stops[stops.length - 1].at = 1;
  // 没写位置的平均分；位置不许往回走
  for (let i = 1; i < stops.length; i++) {
    if (stops[i].at !== null) continue;
    let j = i;
    while (stops[j].at === null) j++;
    const from = stops[i - 1].at as number;
    const to = stops[j].at as number;
    for (let k = i; k < j; k++) stops[k].at = from + (to - from) * (k - i + 1) / (j - i + 1);
  }
  let max = -Infinity;
  for (const s of stops) { max = Math.max(max, s.at as number); s.at = max; }
  return stops;
}

type Rgba = [number, number, number, number];
type ColorReader = (color: string) => Rgba;

/**
 * 色标写进 canvas 渐变。两处和 CSS 不一样，要补：
 * - canvas 只收 0~1 的位置：超出去的部分在 0 和 1 处补上插好的颜色；
 * - canvas 按「不预乘」插值，CSS 按预乘：往透明过渡时 canvas 会发灰。所以每段中间按预乘补几个颜色，
 *   完全透明的那头借用另一头的颜色（预乘下透明色的 rgb 本来就不起作用）。
 */
function applyStops(gradient: CanvasGradient, stops: Stop[], read: ColorReader): void {
  const list = stops.map(s => ({ at: s.at as number, c: read(s.color) }));
  const mix = (a: Rgba, b: Rgba, t: number): Rgba => {
    const alpha = a[3] + (b[3] - a[3]) * t;
    if (alpha <= 0) return [a[0], a[1], a[2], 0];
    const c = [0, 1, 2].map(i => (a[i] * a[3] + (b[i] * b[3] - a[i] * a[3]) * t) / alpha);
    return [c[0], c[1], c[2], alpha];
  };
  const colorAt = (t: number): Rgba => {
    if (t <= list[0].at) return list[0].c;
    for (let i = 1; i < list.length; i++) {
      if (t <= list[i].at) {
        const span = list[i].at - list[i - 1].at;
        return span <= 0 ? list[i].c : mix(list[i - 1].c, list[i].c, (t - list[i - 1].at) / span);
      }
    }
    return list[list.length - 1].c;
  };
  // 先裁到 0~1
  const clipped: Array<{ at: number; c: Rgba }> = [{ at: 0, c: colorAt(0) }];
  for (const s of list) if (s.at > 0 && s.at < 1) clipped.push(s);
  clipped.push({ at: 1, c: colorAt(1) });
  const css = (c: Rgba) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${Math.max(0, Math.min(1, c[3])).toFixed(4)})`;
  for (let i = 0; i < clipped.length - 1; i++) {
    const a = clipped[i];
    const b = clipped[i + 1];
    const from: Rgba = a.c[3] > 0 ? a.c : [b.c[0], b.c[1], b.c[2], 0];
    const to: Rgba = b.c[3] > 0 ? b.c : [a.c[0], a.c[1], a.c[2], 0];
    gradient.addColorStop(a.at, css(from));
    if (Math.abs(from[3] - to[3]) > .001 && b.at > a.at) {
      for (let j = 1; j < 6; j++) gradient.addColorStop(a.at + (b.at - a.at) * j / 6, css(mix(from, to, j / 6)));
    }
    gradient.addColorStop(b.at, css(to));
  }
}

/** 把任意 CSS 颜色读成 rgba 数字（用一个 1×1 画布读回来） */
function makeColorReader(): ColorReader {
  const probe = document.createElement("canvas");
  probe.width = probe.height = 1;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  const cache = new Map<string, Rgba>();
  return color => {
    const hit = cache.get(color);
    if (hit) return hit;
    let out: Rgba = [0, 0, 0, 0];
    if (ctx) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0,0,0,0)";
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      out = [d[0], d[1], d[2], d[3] / 255];
    }
    cache.set(color, out);
    return out;
  };
}

type ImageInfo = { source: CanvasImageSource; w: number; h: number };
const imageCache = new Map<string, Promise<ImageInfo | null>>();

function loadImage(url: string): Promise<ImageInfo | null> {
  const cached = imageCache.get(url);
  if (cached) return cached;
  const job = new Promise<ImageInfo | null>(resolve => {
    const img = new Image();
    try {
      const at = new URL(url, location.href);
      if (/^https?:$/.test(at.protocol) && at.origin !== location.origin) img.crossOrigin = "anonymous";
    } catch { /* 不是网址就按原样加载 */ }
    img.onload = () => resolve(img.naturalWidth && img.naturalHeight ? { source: img, w: img.naturalWidth, h: img.naturalHeight } : null);
    img.onerror = () => resolve(null);
    img.decoding = "async";
    img.src = url;
  });
  imageCache.set(url, job);
  if (imageCache.size > 6) imageCache.delete(imageCache.keys().next().value as string);
  return job;
}

type BoxStyle = {
  color: string;
  images: string[];
  sizes: string[];
  positions: string[];
  repeats: string[];
};

function readBoxStyle(cs: CSSStyleDeclaration): BoxStyle {
  return {
    color: cs.backgroundColor,
    images: cs.backgroundImage && cs.backgroundImage !== "none" ? splitTopLevel(cs.backgroundImage) : [],
    sizes: splitTopLevel(cs.backgroundSize || "auto"),
    positions: splitTopLevel(cs.backgroundPosition || "0% 0%"),
    repeats: splitTopLevel(cs.backgroundRepeat || "repeat"),
  };
}

/** 把一个元素的背景（底色 + 各层图片/渐变）画进 ctx 里 (x, y, w, h) 这块；有读不到的图片就返回 false */
async function paintBackground(ctx: CanvasRenderingContext2D, style: BoxStyle, x: number, y: number, w: number, h: number, read: ColorReader): Promise<boolean> {
  const pick = (list: string[], i: number, fallback: string) => list.length ? list[i % list.length] : fallback;
  const layers = await Promise.all(style.images.map(async layer => {
    const url = /^url\(\s*(["']?)(.*?)\1\s*\)$/.exec(layer);
    if (!url) return { layer, image: null as ImageInfo | null, ok: true };
    const image = await loadImage(url[2]);
    return { layer, image, ok: Boolean(image) };
  }));
  if (layers.some(l => !l.ok)) return false;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  if (style.color && !/rgba\(0, 0, 0, 0\)|transparent/.test(style.color)) {
    ctx.fillStyle = style.color;
    ctx.fillRect(x, y, w, h);
  }
  // 第一层在最上面，所以倒着画
  for (let i = layers.length - 1; i >= 0; i--) {
    const { layer, image } = layers[i];
    const size = splitTopLevel(pick(style.sizes, i, "auto"), " ");
    const position = splitTopLevel(pick(style.positions, i, "0% 0%"), " ");
    const repeat = pick(style.repeats, i, "repeat");
    // 这一层的大小：渐变没有固有尺寸，默认铺满盒子
    const natural: [number, number] = image ? [image.w, image.h] : [w, h];
    let tw: number;
    let th: number;
    if (size[0] === "cover" || size[0] === "contain") {
      const s = (size[0] === "cover" ? Math.max : Math.min)(w / natural[0], h / natural[1]);
      tw = natural[0] * s;
      th = natural[1] * s;
    } else {
      const a = size[0] && size[0] !== "auto" ? lengthOf(size[0], w, natural[0]) : null;
      const b = size[1] && size[1] !== "auto" ? lengthOf(size[1], h, natural[1]) : null;
      if (a === null && b === null) { tw = natural[0]; th = natural[1]; }
      else if (a === null) { th = b as number; tw = image ? th * natural[0] / natural[1] : w; }
      else if (b === null) { tw = a; th = image ? tw * natural[1] / natural[0] : h; }
      else { tw = a; th = b; }
    }
    // 位置：百分比是「图片的那一点对齐盒子的那一点」
    const at = (token: string | undefined, free: number, full: number) => {
      if (!token) return 0;
      if (token === "left" || token === "top") return 0;
      if (token === "right" || token === "bottom") return free;
      if (token === "center") return free / 2;
      if (token.endsWith("%")) return free * parseFloat(token) / 100;
      return lengthOf(token, full, 0);
    };
    const [px = "0%", py = "0%"] = position.length === 1 ? [position[0], "50%"] : position;
    const ox = x + at(px, w - tw, w);
    const oy = y + at(py, h - th, h);
    const repeatX = !/no-repeat|repeat-y/.test(repeat) && !/^(space|round)/.test(repeat);
    const repeatY = !/no-repeat|repeat-x/.test(repeat) && !/^(space|round)/.test(repeat);
    const tiles: Array<[number, number]> = [];
    const xs = repeatX && tw > 0.5 ? range(ox, tw, x, x + w) : [ox];
    const ys = repeatY && th > 0.5 ? range(oy, th, y, y + h) : [oy];
    for (const tx of xs) for (const ty of ys) tiles.push([tx, ty]);
    for (const [tx, ty] of tiles) {
      if (image) {
        drawClamped(ctx, image, tx, ty, tw, th);
      } else {
        paintGradient(ctx, layer, tx, ty, tw, th, read);
      }
    }
  }
  ctx.restore();
  return true;
}

function range(origin: number, step: number, from: number, to: number): number[] {
  const out: number[] = [];
  let start = origin - Math.ceil((origin - from) / step) * step;
  for (; start < to && out.length < 400; start += step) out.push(start);
  return out;
}

/** Safari 的 drawImage 源矩形超出图片时整张不画：这里只按目标矩形画，不裁源 */
function drawClamped(ctx: CanvasRenderingContext2D, image: ImageInfo, x: number, y: number, w: number, h: number): void {
  if (w <= 0 || h <= 0) return;
  ctx.drawImage(image.source, 0, 0, image.w, image.h, x, y, w, h);
}

function paintGradient(ctx: CanvasRenderingContext2D, layer: string, x: number, y: number, w: number, h: number, read: ColorReader): void {
  const m = /^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/s.exec(layer.trim());
  if (!m) return;
  const kind = m[2];
  const args = splitTopLevel(m[3]);
  if (!args.length) return;
  let gradient: CanvasGradient | null = null;
  ctx.save();
  if (kind === "linear") {
    let angle = Math.PI; // 默认从上到下
    const first = args[0];
    if (first.startsWith("to ")) {
      const dir = first.slice(3).split(/\s+/);
      const dx = dir.includes("left") ? -1 : dir.includes("right") ? 1 : 0;
      const dy = dir.includes("top") ? -1 : dir.includes("bottom") ? 1 : 0;
      if (dx && dy) angle = Math.atan2(dx * h, -dy * w);
      else angle = Math.atan2(dx, -dy);
      args.shift();
    } else {
      const a = angleOf(first);
      if (a !== null) { angle = a; args.shift(); }
    }
    const sin = Math.sin(angle);
    const cos = Math.cos(angle);
    const len = Math.abs(w * sin) + Math.abs(h * cos);
    const cx = x + w / 2;
    const cy = y + h / 2;
    gradient = ctx.createLinearGradient(cx - sin * len / 2, cy + cos * len / 2, cx + sin * len / 2, cy - cos * len / 2);
    const stops = parseStops(args, len);
    if (stops.length) applyStops(gradient, stops, read);
    ctx.fillStyle = gradient;
    ctx.fillRect(x, y, w, h);
  } else if (kind === "radial") {
    let shape = "ellipse";
    let sizeWord = "farthest-corner";
    let explicit: string[] = [];
    let center: [number, number] = [w / 2, h / 2];
    const first = args[0];
    const looksLikeStop = (s: string) => {
      const t = splitTopLevel(s, " ");
      return !t.some(v => /^(circle|ellipse|at|closest-side|closest-corner|farthest-side|farthest-corner)$/.test(v)) && !(t.length <= 2 && t.every(v => /^-?[\d.]+(%|px)$/.test(v)));
    };
    if (!looksLikeStop(first)) {
      args.shift();
      const tokens = splitTopLevel(first, " ");
      const atIndex = tokens.indexOf("at");
      const head = atIndex >= 0 ? tokens.slice(0, atIndex) : tokens;
      if (atIndex >= 0) center = positionOf(tokens.slice(atIndex + 1), w, h);
      for (const t of head) {
        if (t === "circle" || t === "ellipse") shape = t;
        else if (/^(closest|farthest)-(side|corner)$/.test(t)) sizeWord = t;
        else explicit.push(t);
      }
      if (explicit.length === 1 && shape === "ellipse" && !head.includes("ellipse")) shape = "circle";
    }
    const [cx, cy] = center;
    const sideX = [cx, w - cx];
    const sideY = [cy, h - cy];
    let rx: number;
    let ry: number;
    if (explicit.length) {
      rx = lengthOf(explicit[0], w, w / 2);
      ry = shape === "circle" ? rx : lengthOf(explicit[1] ?? explicit[0], h, rx);
    } else if (shape === "circle") {
      const corners = [[0, 0], [w, 0], [0, h], [w, h]].map(([px, py]) => Math.hypot(px - cx, py - cy));
      rx = ry = sizeWord === "closest-side" ? Math.min(...sideX, ...sideY)
        : sizeWord === "farthest-side" ? Math.max(...sideX, ...sideY)
          : sizeWord === "closest-corner" ? Math.min(...corners) : Math.max(...corners);
    } else {
      const far = sizeWord.startsWith("farthest");
      rx = far ? Math.max(...sideX) : Math.min(...sideX);
      ry = far ? Math.max(...sideY) : Math.min(...sideY);
      if (sizeWord.endsWith("corner")) { rx *= Math.SQRT2; ry *= Math.SQRT2; }
    }
    rx = Math.max(rx, 0.01);
    ry = Math.max(ry, 0.01);
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.translate(x + cx, y + cy);
    ctx.scale(1, ry / rx);
    gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    const stops = parseStops(args, rx);
    if (stops.length) applyStops(gradient, stops, read);
    ctx.fillStyle = gradient;
    ctx.fillRect(-x - cx - 1, (-y - cy) * rx / ry - 1, w + 2 + Math.abs(x) * 2, (h + 2 + Math.abs(y) * 2) * rx / ry);
  } else if (kind === "conic" && "createConicGradient" in ctx) {
    let from = 0;
    let center: [number, number] = [w / 2, h / 2];
    const first = args[0];
    if (/^(from|at)\b/.test(first)) {
      args.shift();
      const tokens = splitTopLevel(first, " ");
      const fromIndex = tokens.indexOf("from");
      if (fromIndex >= 0) from = angleOf(tokens[fromIndex + 1] || "0deg") ?? 0;
      const atIndex = tokens.indexOf("at");
      if (atIndex >= 0) center = positionOf(tokens.slice(atIndex + 1), w, h);
    }
    // canvas 的锥形渐变从 3 点钟方向开始，CSS 从 12 点
    gradient = ctx.createConicGradient(from - Math.PI / 2, x + center[0], y + center[1]);
    const stops = parseStops(args.map(a => a.replace(/(-?[\d.]+)(deg|turn|rad|grad)/g, (_, v: string, unit: string) => `${((angleOf(v + unit) ?? 0) / (Math.PI * 2)) * 100}%`)), 1);
    if (stops.length) applyStops(gradient, stops, read);
    ctx.fillStyle = gradient;
    ctx.fillRect(x, y, w, h);
  }
  ctx.restore();
}

/** 一维平方距离变换（Felzenszwalb） */
function edt1d(f: Float32Array, n: number, d: Float32Array, v: Int32Array, z: Float32Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/** 到最近「目标像素」的距离（像素） */
function distanceTo(target: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e20;
  const grid = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) grid[i] = target[i] ? 0 : INF;
  const n = Math.max(w, h);
  const f = new Float32Array(n);
  const d = new Float32Array(n);
  const v = new Int32Array(n);
  const z = new Float32Array(n + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[y * w + x] = Math.sqrt(d[x]);
  }
  return grid;
}

/* ───────────── 玻璃块 ───────────── */

type Part = {
  host: HTMLElement;
  shape: HTMLElement;
  mode: "box" | "text";
  canvas: HTMLCanvasElement;
  /** 上次画的大小等（变了才重画）和位置（屏幕坐标，CSS 像素） */
  drawn: string;
  x: number;
  y: number;
  /** 字形玻璃：字的形状（距离图）+ 画布范围 */
  text?: { key: string; texture: WebGLTexture | null; data: Uint8Array; tw: number; th: number; maxd: number; bezel: number; left: number; top: number; w: number; h: number; renderer: Renderer | null };
};

export type DesktopGlassHandle = {
  /** 布局/开关变了：重新找一遍玻璃元素 */
  sync(): void;
  destroy(): void;
};

export type DesktopGlassOptions = {
  /** 画得出来（true）/ 画不出来（没有 WebGL、壁纸读不到，false）；变了才通知 */
  onStatus?: (ok: boolean) => void;
};

export function installDesktopGlass(shell: HTMLElement, options: DesktopGlassOptions = {}): DesktopGlassHandle {
  let closed = false;
  let lastStatus: boolean | null = null;
  const report = (ok: boolean) => {
    if (closed || ok === lastStatus) return;
    lastStatus = ok;
    options.onStatus?.(ok);
  };
  let frame = 0;
  let idleFrames = 0;
  const parts = new Map<HTMLElement, Part>();
  let bgCanvas: HTMLCanvasElement | null = null;
  let bgVersion = 0;
  let bgSignature = "";
  let bgReady = false;
  let bgJob = 0;
  let reader: ColorReader | null = null;
  const atlas = document.createElement("canvas");
  const atlasCtx = atlas.getContext("2d");

  const wallpaper = () => shell.querySelector<HTMLElement>(":scope > .phone-wallpaper");

  /* 壁纸签名：样式或大小一变就重画那张图 */
  const readSignature = () => {
    const wall = wallpaper();
    const shellStyle = getComputedStyle(shell);
    const parts: string[] = [shell.clientWidth + "x" + shell.clientHeight, shellStyle.backgroundColor, shellStyle.backgroundImage];
    if (wall) {
      const cs = getComputedStyle(wall);
      parts.push(cs.display, cs.visibility, cs.opacity, cs.filter, cs.backgroundColor, cs.backgroundImage, cs.backgroundSize, cs.backgroundPosition, cs.backgroundRepeat,
        String(wall.offsetLeft), String(wall.offsetTop), String(wall.offsetWidth), String(wall.offsetHeight));
    }
    return parts.join("|");
  };

  const rebuildBackdrop = async () => {
    const signature = readSignature();
    if (signature === bgSignature) return;
    bgSignature = signature;
    const job = ++bgJob;
    const W = shell.clientWidth;
    const H = shell.clientHeight;
    if (!W || !H) { bgReady = false; return; }
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const maxSide = renderer?.maxSize ?? 2048;
    const scale = Math.min(dpr, Math.min(2048, maxSide) / Math.max(W, H));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(W * scale));
    canvas.height = Math.max(1, Math.round(H * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) { bgReady = false; return; }
    reader ??= makeColorReader();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    // 先画屏幕底色（壁纸半透明或没盖满时露出来的那层）
    const shellOk = await paintBackground(ctx, readBoxStyle(getComputedStyle(shell)), 0, 0, W, H, reader);
    let ok = shellOk;
    const wall = wallpaper();
    if (ok && wall) {
      const cs = getComputedStyle(wall);
      const opacity = parseFloat(cs.opacity);
      if (cs.display !== "none" && cs.visibility !== "hidden" && opacity > 0) {
        const blur = /blur\(\s*([\d.]+)px\s*\)/.exec(cs.filter || "");
        const radius = blur ? parseFloat(blur[1]) : 0;
        const layer = document.createElement("canvas");
        layer.width = canvas.width;
        layer.height = canvas.height;
        const lctx = layer.getContext("2d");
        if (lctx) {
          lctx.setTransform(scale, 0, 0, scale, 0, 0);
          ok = await paintBackground(lctx, readBoxStyle(cs), wall.offsetLeft, wall.offsetTop, wall.offsetWidth, wall.offsetHeight, reader);
          if (ok) {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalAlpha = Math.min(1, opacity);
            ctx.drawImage(radius > 0 ? blurred(layer, radius * scale) : layer, 0, 0);
            ctx.globalAlpha = 1;
          }
        }
      }
    }
    if (job !== bgJob || closed) return;
    // 跨站图片没开跨域会把画布弄脏，传不进 WebGL：当作读不到
    try { ctx.getImageData(0, 0, 1, 1); } catch { ok = false; }
    bgCanvas = ok ? canvas : null;
    bgReady = ok;
    bgVersion++;
    report(ok && Boolean(getRenderer()));
    for (const part of parts.values()) part.drawn = "";
    kick();
  };

  const ensureTextShape = (part: Part) => {
    const el = part.shape;
    const cs = getComputedStyle(el);
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    const w = el.clientWidth;
    const h = el.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const key = [text, cs.fontStyle, cs.fontWeight, cs.fontSize, cs.fontFamily, cs.letterSpacing, cs.textAlign, cs.lineHeight, cs.paddingLeft, cs.paddingTop, w, h, dpr].join("|");
    if (part.text && part.text.key === key) return part.text;
    const fontSize = parseFloat(cs.fontSize) || 16;
    const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const probe = document.createElement("canvas").getContext("2d");
    if (!probe) return null;
    probe.font = font;
    const spacing = parseFloat(cs.letterSpacing) || 0;
    const chars = Array.from(text);
    const advances = chars.map(ch => probe.measureText(ch).width + spacing);
    const textW = probe.measureText(text).width + spacing * chars.length;
    const metrics = probe.measureText(text || "0");
    const ascent = metrics.fontBoundingBoxAscent || metrics.actualBoundingBoxAscent || fontSize * .9;
    const descent = metrics.fontBoundingBoxDescent || metrics.actualBoundingBoxDescent || fontSize * .25;
    const lineHeight = cs.lineHeight === "normal" ? ascent + descent : parseFloat(cs.lineHeight) || ascent + descent;
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    const padT = parseFloat(cs.paddingTop) || 0;
    const contentW = w - padL - padR;
    const align = cs.textAlign;
    const x0 = padL + (align === "center" ? (contentW - textW) / 2 : align === "right" || align === "end" ? contentW - textW : 0);
    const baseline = padT + (lineHeight - (ascent + descent)) / 2 + ascent;
    // 画布只要盖住字形；往外取色靠壁纸那张图，不受画布大小限制
    const reach = 6;
    const margin = 3;
    const left = -margin;
    const top = -margin;
    const areaW = w + margin * 2;
    const areaH = h + margin * 2;
    const sc = dpr;
    const tw = Math.max(1, Math.ceil(areaW * sc));
    const th = Math.max(1, Math.ceil(areaH * sc));
    const mask = document.createElement("canvas");
    mask.width = tw;
    mask.height = th;
    const mctx = mask.getContext("2d", { willReadFrequently: true });
    if (!mctx) return null;
    mctx.setTransform(sc, 0, 0, sc, -left * sc, -top * sc);
    mctx.font = font;
    mctx.fillStyle = "#fff";
    mctx.textBaseline = "alphabetic";
    const spaced = mctx as CanvasRenderingContext2D & { letterSpacing?: string };
    if (spacing && "letterSpacing" in spaced) spaced.letterSpacing = `${spacing}px`;
    if (!spacing || spaced.letterSpacing === `${spacing}px`) {
      mctx.fillText(text, x0, baseline);
    } else {
      // 不认 letterSpacing 的浏览器：一个字一个字摆
      let x = x0;
      chars.forEach((ch, i) => { mctx.fillText(ch, x, baseline); x += advances[i]; });
    }
    const pixels = mctx.getImageData(0, 0, tw, th).data;
    const inside = new Uint8Array(tw * th);
    const outside = new Uint8Array(tw * th);
    for (let i = 0; i < tw * th; i++) {
      const on = pixels[i * 4 + 3] >= 128;
      inside[i] = on ? 1 : 0;
      outside[i] = on ? 0 : 1;
    }
    const toInside = distanceTo(inside, tw, th);
    const toOutside = distanceTo(outside, tw, th);
    // 有符号距离（CSS 像素，里面为负）；最粗处的一半就是整条笔画弯曲的宽度
    let thickest = 0;
    const signed = new Float32Array(tw * th);
    for (let i = 0; i < tw * th; i++) {
      const d = inside[i] ? -(toOutside[i] - .5) / sc : (toInside[i] - .5) / sc;
      signed[i] = d;
      if (-d > thickest) thickest = -d;
    }
    const bezel = Math.max(2, thickest);
    const maxd = Math.max(bezel, reach) + 2;
    const data = new Uint8Array(tw * th * 4);
    for (let i = 0; i < tw * th; i++) {
      data[i * 4] = Math.round(Math.max(0, Math.min(1, signed[i] / maxd * .5 + .5)) * 255);
      data[i * 4 + 1] = pixels[i * 4 + 3];
      data[i * 4 + 3] = 255;
    }
    if (part.text?.texture && part.text.renderer && !part.text.renderer.gl.isContextLost()) part.text.renderer.gl.deleteTexture(part.text.texture);
    part.text = { key, texture: null, data, tw, th, maxd, bezel, left, top, w: areaW, h: areaH, renderer: null };
    return part.text;
  };

  const attach = (host: HTMLElement): Part | null => {
    const explicit = host.querySelector<HTMLElement>("[data-lg-shape]");
    const shape = explicit ?? (host.classList.contains("widget-glass") ? host.firstElementChild as HTMLElement | null : host);
    if (!shape) return null;
    const mode = shape.dataset.lgShape === "text" ? "text" : "box";
    // 拖拽时的克隆体会把画布一起抄过来（空的），直接接着用
    let canvas = shape.querySelector<HTMLCanvasElement>(":scope > canvas.desktop-lg-canvas");
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.className = "desktop-lg-canvas";
      canvas.setAttribute("aria-hidden", "true");
      shape.prepend(canvas);
    }
    return { host, shape, mode, canvas, drawn: "", x: 0, y: 0 };
  };

  const detach = (part: Part) => {
    delete part.shape.dataset.lgOn;
    part.canvas.remove();
    if (part.text?.texture && part.text.renderer && !part.text.renderer.gl.isContextLost()) part.text.renderer.gl.deleteTexture(part.text.texture);
  };

  const sync = () => {
    if (closed) return;
    const wanted = new Set(shell.querySelectorAll<HTMLElement>("[data-lg]"));
    for (const [host, part] of parts) {
      const shapeGone = !part.shape.isConnected || !host.contains(part.shape);
      if (!wanted.has(host) || !host.isConnected || shapeGone) { detach(part); parts.delete(host); }
    }
    for (const host of wanted) {
      if (parts.has(host)) continue;
      const part = attach(host);
      if (part) parts.set(host, part);
    }
    void rebuildBackdrop();
    kick();
  };

  const kick = () => {
    idleFrames = 0;
    if (!closed && !frame) frame = requestAnimationFrame(tick);
  };

  const tick = () => {
    frame = 0;
    if (closed) return;
    const changed = render();
    idleFrames = changed ? 0 : idleFrames + 1;
    if (idleFrames < 12) frame = requestAnimationFrame(tick);
  };

  /** 画这一帧；有玻璃块换了位置/大小返回 true */
  const render = (): boolean => {
    if (document.hidden || !parts.size) return false;
    const gl = bgReady && bgCanvas ? getRenderer() : null;
    if (bgReady && !gl) report(false);
    if (!gl || !bgCanvas) {
      for (const part of parts.values()) {
        if (part.shape.dataset.lgOn !== undefined) delete part.shape.dataset.lgOn;
      }
      return false;
    }
    const shellRect = shell.getBoundingClientRect();
    const k = shellRect.width / (shell.offsetWidth || shellRect.width) || 1;
    const W = shell.clientWidth;
    const H = shell.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const strength = (() => {
      const v = parseFloat(getComputedStyle(shell).getPropertyValue("--desktop-lg-refract"));
      return Number.isFinite(v) ? Math.max(0, Math.min(3, v)) : 1;
    })();
    type Job = { part: Part; x: number; y: number; w: number; h: number; cw: number; ch: number; radius: number; bezel: number; refract: number; ax: number; ay: number };
    const jobs: Job[] = [];
    let moved = false;
    for (const part of parts.values()) {
      const shape = part.shape;
      const w = shape.offsetWidth;
      const h = shape.offsetHeight;
      if (w < 4 || h < 4 || !shape.offsetParent && getComputedStyle(shape).position !== "fixed") continue;
      const r = shape.getBoundingClientRect();
      // 只量中心、大小用排版尺寸：抖动（旋转）和按下回弹（缩放）不改中心，画布本身跟着元素一起转/缩
      const cx = (r.left + r.width / 2 - shellRect.left) / k - shell.clientLeft;
      const cy = (r.top + r.height / 2 - shellRect.top) / k - shell.clientTop;
      let x = cx - w / 2;
      let y = cy - h / 2;
      // 完全在屏幕外（别的页）先不画，回来时位置一变自然会画
      if (x > W || y > H || x + w < 0 || y + h < 0) continue;
      let cw = w;
      let ch = h;
      let radius = 0;
      let bezel: number;
      let refract: number;
      if (part.mode === "text") {
        const t = ensureTextShape(part);
        if (!t) continue;
        x += t.left;
        y += t.top;
        cw = t.w;
        ch = t.h;
        bezel = t.bezel;
        refract = Math.max(2, Math.min(6, t.bezel * .9)) * strength;
      } else {
        const raw = getComputedStyle(shape).borderTopLeftRadius || "0";
        radius = raw.endsWith("%") ? Math.min(w, h) * parseFloat(raw) / 100 : parseFloat(raw) || 0;
        bezel = Math.max(6, Math.min(28, Math.min(w, h) / 2));
        // 边上最多往玻璃外取约 6px：取远了，离得很远的东西也会被弯进边上
        refract = Math.max(3, Math.min(6, Math.min(w, h) * .14)) * strength;
      }
      // 挪了不到半个像素（抖动带来的那点晃）不重画
      const key = `${cw},${ch},${radius},${refract},${dpr},${bgVersion},${part.text?.key ?? ""}`;
      if (part.drawn === key && Math.abs(part.x - x) < .5 && Math.abs(part.y - y) < .5 && part.shape.dataset.lgOn !== undefined) continue;
      part.drawn = key;
      part.x = x;
      part.y = y;
      moved = true;
      jobs.push({ part, x, y, w: cw, h: ch, cw: Math.max(1, Math.round(cw * dpr)), ch: Math.max(1, Math.round(ch * dpr)), radius, bezel, refract, ax: 0, ay: 0 });
    }
    if (!jobs.length) return moved;

    // 所有要重画的玻璃排进一张图集：GL 画一遍，整张抄进 2D 一次，再分给各自的画布
    const limit = gl.maxSize;
    let rowX = 0;
    let rowY = 0;
    let rowH = 0;
    let atlasW = 0;
    for (const job of jobs.sort((a, b) => b.ch - a.ch)) {
      if (job.cw > limit || job.ch > limit) { job.ax = -1; continue; }
      if (rowX + job.cw > limit) { rowY += rowH; rowX = 0; rowH = 0; }
      job.ax = rowX;
      job.ay = rowY;
      rowX += job.cw;
      rowH = Math.max(rowH, job.ch);
      atlasW = Math.max(atlasW, rowX);
    }
    const atlasH = Math.min(limit, rowY + rowH);
    const { gl: ctx, u, canvas } = gl;
    if (canvas.width < atlasW || canvas.height < atlasH) {
      canvas.width = Math.max(canvas.width, atlasW);
      canvas.height = Math.max(canvas.height, atlasH);
    }
    if (gl.bgVersion !== bgVersion) {
      ctx.activeTexture(ctx.TEXTURE0);
      ctx.bindTexture(ctx.TEXTURE_2D, gl.bgTexture);
      ctx.pixelStorei(ctx.UNPACK_FLIP_Y_WEBGL, false);
      ctx.pixelStorei(ctx.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      try {
        ctx.texImage2D(ctx.TEXTURE_2D, 0, ctx.RGBA, ctx.RGBA, ctx.UNSIGNED_BYTE, bgCanvas);
      } catch {
        bgReady = false;
        report(false);
        return false;
      }
      gl.bgVersion = bgVersion;
    }
    // 0 号槽固定放壁纸，1 号槽放字形距离图
    ctx.activeTexture(ctx.TEXTURE0);
    ctx.bindTexture(ctx.TEXTURE_2D, gl.bgTexture);
    ctx.viewport(0, 0, canvas.width, canvas.height);
    ctx.clearColor(0, 0, 0, 0);
    ctx.clear(ctx.COLOR_BUFFER_BIT);
    ctx.uniform2f(u.u_shell, W, H);
    ctx.uniform1f(u.u_dpr, dpr);
    for (const job of jobs) {
      if (job.ax < 0 || job.ay + job.ch > atlasH) continue;
      const t = job.part.text;
      if (job.part.mode === "text" && t) {
        if (!t.texture || t.renderer !== gl) {
          ctx.activeTexture(ctx.TEXTURE1);
          t.texture = makeTexture(ctx);
          t.renderer = gl;
          ctx.pixelStorei(ctx.UNPACK_FLIP_Y_WEBGL, false);
          ctx.pixelStorei(ctx.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          ctx.texImage2D(ctx.TEXTURE_2D, 0, ctx.RGBA, t.tw, t.th, 0, ctx.RGBA, ctx.UNSIGNED_BYTE, t.data);
        }
        ctx.activeTexture(ctx.TEXTURE1);
        ctx.bindTexture(ctx.TEXTURE_2D, t.texture);
        ctx.uniform1f(u.u_mode, 1);
        ctx.uniform1f(u.u_maxd, t.maxd);
      } else {
        ctx.uniform1f(u.u_mode, 0);
      }
      ctx.viewport(job.ax, canvas.height - job.ay - job.ch, job.cw, job.ch);
      ctx.uniform2f(u.u_size, job.w, job.h);
      ctx.uniform2f(u.u_origin, job.x, job.y);
      ctx.uniform1f(u.u_radius, job.radius);
      ctx.uniform1f(u.u_bezel, job.bezel);
      ctx.uniform1f(u.u_refract, job.refract);
      ctx.drawArrays(ctx.TRIANGLE_STRIP, 0, 4);
    }
    if (!atlasCtx) return moved;
    if (atlas.width < atlasW || atlas.height < atlasH) {
      atlas.width = Math.max(atlas.width, atlasW);
      atlas.height = Math.max(atlas.height, atlasH);
    }
    atlasCtx.clearRect(0, 0, atlasW, atlasH);
    atlasCtx.drawImage(canvas, 0, 0, atlasW, atlasH, 0, 0, atlasW, atlasH);
    for (const job of jobs) {
      if (job.ax < 0 || job.ay + job.ch > atlasH) continue;
      const out = job.part.canvas;
      if (out.width !== job.cw) out.width = job.cw;
      if (out.height !== job.ch) out.height = job.ch;
      if (job.part.mode === "text" && job.part.text) {
        const t = job.part.text;
        const style = `${t.left}px,${t.top}px,${t.w}px,${t.h}px`;
        if (out.dataset.box !== style) {
          out.dataset.box = style;
          Object.assign(out.style, { left: `${t.left}px`, top: `${t.top}px`, width: `${t.w}px`, height: `${t.h}px` });
        }
      }
      const octx = out.getContext("2d");
      if (!octx) continue;
      octx.clearRect(0, 0, job.cw, job.ch);
      octx.drawImage(atlas, job.ax, job.ay, job.cw, job.ch, 0, 0, job.cw, job.ch);
      const mode = job.part.mode;
      if (job.part.shape.dataset.lgOn !== mode) job.part.shape.dataset.lgOn = mode;
    }
    return moved;
  };

  // 什么时候需要逐帧看一看：手指在动、有过渡动画、尺寸变了
  const onPointer = () => kick();
  const events: Array<[EventTarget, string, EventListener, AddEventListenerOptions | boolean]> = [
    [shell, "pointerdown", onPointer, { capture: true, passive: true }],
    [shell, "pointermove", onPointer, { capture: true, passive: true }],
    [shell, "pointerup", onPointer, { capture: true, passive: true }],
    [shell, "pointercancel", onPointer, { capture: true, passive: true }],
    [shell, "transitionrun", onPointer, true],
    [shell, "transitionend", onPointer, true],
    [shell, "animationstart", onPointer, true],
    [window, "resize", () => { sync(); }, false],
    [document, "visibilitychange", onPointer, false],
  ];
  for (const [target, type, fn, opts] of events) target.addEventListener(type, fn, opts);
  const resize = new ResizeObserver(() => sync());
  resize.observe(shell);
  // 加减图标/组件、开关玻璃、进出编辑态；字形玻璃里的字变了（时间每分钟一次）
  const isOwnCanvas = (node: Node) => node instanceof HTMLCanvasElement && node.classList.contains("desktop-lg-canvas");
  const mutations = new MutationObserver(records => {
    let structural = false;
    let moved = false;
    for (const record of records) {
      if (record.type === "characterData") {
        const el = record.target.parentElement;
        for (const part of parts.values()) {
          if (part.mode === "text" && el && part.shape.contains(el)) { part.drawn = ""; moved = true; }
        }
        continue;
      }
      if (record.type === "attributes") {
        if (isOwnCanvas(record.target)) continue;
        if (record.attributeName === "data-lg") structural = true;
        else if (record.target === wallpaper()) void rebuildBackdrop();
        else moved = true;
        continue;
      }
      if ([...record.addedNodes, ...record.removedNodes].every(isOwnCanvas)) continue;
      structural = true;
    }
    if (structural) sync();
    else if (moved) kick();
  });
  // style 只为了翻页（--swipe-page）、拖拽中的克隆体、壁纸换了；class 不看（进出编辑态不挪位置）
  mutations.observe(shell, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["data-lg", "style"] });
  // 自定义 CSS 改了（壁纸可能跟着变）、夜间模式切换
  const headWatch = new MutationObserver(() => { void rebuildBackdrop(); kick(); });
  headWatch.observe(document.head, { childList: true, subtree: true, characterData: true });
  headWatch.observe(document.documentElement, { attributes: true });
  sync();

  return {
    sync,
    destroy() {
      if (closed) return;
      closed = true;
      cancelAnimationFrame(frame);
      for (const [target, type, fn, opts] of events) target.removeEventListener(type, fn, opts);
      resize.disconnect();
      mutations.disconnect();
      headWatch.disconnect();
      for (const part of parts.values()) detach(part);
      parts.clear();
    },
  };
}

/** 壁纸设了模糊：在小图上做三遍盒式模糊再放大（canvas 的 filter Safari 不一定认） */
function blurred(source: HTMLCanvasElement, radius: number): HTMLCanvasElement {
  const factor = Math.max(1, radius / 3);
  const w = Math.max(1, Math.round(source.width / factor));
  const h = Math.max(1, Math.round(source.height / factor));
  const small = document.createElement("canvas");
  small.width = w;
  small.height = h;
  const sctx = small.getContext("2d", { willReadFrequently: true });
  if (!sctx) return source;
  sctx.drawImage(source, 0, 0, w, h);
  const image = sctx.getImageData(0, 0, w, h);
  const r = Math.max(1, Math.round(radius / factor / 1.7));
  const data = image.data;
  const temp = new Float32Array(data.length);
  const pass = (from: Uint8ClampedArray | Float32Array, to: Uint8ClampedArray | Float32Array, horizontal: boolean) => {
    const outer = horizontal ? h : w;
    const inner = horizontal ? w : h;
    for (let o = 0; o < outer; o++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        const at = (i: number) => {
          const clamped = Math.max(0, Math.min(inner - 1, i));
          return (horizontal ? o * w + clamped : clamped * w + o) * 4 + c;
        };
        for (let i = -r; i <= r; i++) sum += from[at(i)];
        for (let i = 0; i < inner; i++) {
          to[at(i)] = sum / (2 * r + 1);
          sum += from[at(i + r + 1)] - from[at(i - r)];
        }
      }
    }
  };
  for (let n = 0; n < 3; n++) {
    pass(data, temp, true);
    pass(temp, data, false);
  }
  sctx.putImageData(image, 0, 0);
  const out = document.createElement("canvas");
  out.width = source.width;
  out.height = source.height;
  const octx = out.getContext("2d");
  if (!octx) return source;
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = "high";
  octx.drawImage(small, 0, 0, out.width, out.height);
  return out;
}
