import {
  clamp,
  DEFAULT_CONFIG,
  MAX_RADIUS,
  MIN_RADIUS,
  type ElasticZone,
  type PhysicsConfig,
  type Settings,
} from './config';

type Mode = 'play' | 'edit';

interface Gesture {
  pointerId: number;
  zoneId: string;
  kind: 'play' | 'move' | 'resize';
  startClientX: number;
  startClientY: number;
  startX: number;
  startY: number;
  downTime: number;
  dragging: boolean;
  initialDx: number;
  initialDy: number;
  initialCx: number;
  initialCy: number;
  initialRx: number;
  initialRy: number;
  lastX: number;
  lastY: number;
  lastTime: number;
  velocityX: number;
  velocityY: number;
}

export interface EngineCallbacks {
  onSelect: (id: string | null) => void;
  onEdit: () => void;
  onRenderer: (renderer: 'webgl' | 'canvas') => void;
}

const VERTEX_SHADER = `
attribute vec2 a_position;
attribute vec2 a_uv;
varying vec2 v_uv;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
  v_uv = a_uv;
}`;

const FRAGMENT_SHADER = `
precision mediump float;
uniform sampler2D u_texture;
varying vec2 v_uv;
void main() {
  gl_FragColor = texture2D(u_texture, v_uv);
}`;

export const PADDING = 0.06;

function smoothstep(a: number, b: number, value: number) {
  const t = clamp((value - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

export class ElasticEngine {
  zones: ElasticZone[] = [];
  config: PhysicsConfig = { ...DEFAULT_CONFIG };
  mode: Mode = 'play';

  private canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private program: WebGLProgram | null = null;
  private vertexBuffer: WebGLBuffer | null = null;
  private indexBuffer: WebGLBuffer | null = null;
  private texture: WebGLTexture | null = null;
  private image: HTMLImageElement | null = null;
  private imageUrl: string | null = null;
  private columns = 48;
  private rows = 48;
  private vertices = new Float32Array(0);
  private indices = new Uint16Array(0);
  private positions = new Float32Array(0);
  private observer: ResizeObserver;
  private frameId = 0;
  private lastTime = 0;
  private gesture: Gesture | null = null;
  private holdTimer = 0;
  private lost = false;
  private disposed = false;
  private imageWidth = 1;
  private imageHeight = 1;

  constructor(
    private stage: HTMLElement,
    private frame: HTMLElement,
    private callbacks: EngineCallbacks,
  ) {
    this.canvas = this.createCanvas();
    this.initRenderer();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(stage);
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('resize', this.resize);
  }

  private createCanvas() {
    const canvas = document.createElement('canvas');
    canvas.className = 'elastic-canvas';
    canvas.setAttribute('aria-label', '水球互動畫布');
    canvas.setAttribute('role', 'img');
    this.frame.prepend(canvas);
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    canvas.addEventListener('lostpointercapture', this.onLostCapture);
    canvas.addEventListener('contextmenu', this.preventContextMenu);
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    return canvas;
  }

  private removeCanvas() {
    const c = this.canvas;
    c.removeEventListener('pointerdown', this.onPointerDown);
    c.removeEventListener('pointermove', this.onPointerMove);
    c.removeEventListener('pointerup', this.onPointerUp);
    c.removeEventListener('pointercancel', this.onPointerCancel);
    c.removeEventListener('lostpointercapture', this.onLostCapture);
    c.removeEventListener('contextmenu', this.preventContextMenu);
    c.removeEventListener('webglcontextlost', this.onContextLost);
    c.removeEventListener('webglcontextrestored', this.onContextRestored);
    c.remove();
  }

  private initRenderer() {
    try {
      this.gl = this.canvas.getContext('webgl', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: true,
        preserveDrawingBuffer: false,
      });
      if (!this.gl) throw new Error('WebGL unavailable');
      this.initGL();
      this.callbacks.onRenderer('webgl');
    } catch {
      this.useFallback();
    }
  }

  private useFallback() {
    this.releaseGL();
    this.gl = null;
    this.lost = false;
    this.removeCanvas();
    this.canvas = this.createCanvas();
    this.ctx = this.canvas.getContext('2d');
    this.callbacks.onRenderer('canvas');
    this.resize();
  }

  private compile(type: number, source: string) {
    const gl = this.gl!;
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Unable to create shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(message || 'Shader compilation failed');
    }
    return shader;
  }

  private initGL() {
    const gl = this.gl!;
    const vs = this.compile(gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = this.compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = gl.createProgram();
    if (!program) throw new Error('Unable to create program');
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, 'a_position');
    gl.bindAttribLocation(program, 1, 'a_uv');
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'Program link failed');
    }
    this.program = program;
    this.vertexBuffer = gl.createBuffer();
    this.indexBuffer = gl.createBuffer();
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.uniform1i(gl.getUniformLocation(program, 'u_texture'), 0);
    gl.clearColor(0, 0, 0, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.uploadMesh();
    if (this.image) this.uploadTexture(this.image);
  }

  private uploadTexture(image: HTMLImageElement) {
    const gl = this.gl;
    if (!gl || this.lost) return;
    const texture = gl.createTexture();
    if (!texture) throw new Error('Unable to create texture');
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

    const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    try {
      if (width > maxSize || height > maxSize) {
        const scale = maxSize / Math.max(width, height);
        const resized = document.createElement('canvas');
        resized.width = Math.max(1, Math.floor(width * scale));
        resized.height = Math.max(1, Math.floor(height * scale));
        resized.getContext('2d')!.drawImage(image, 0, 0, resized.width, resized.height);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, resized);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      }
    } catch (error) {
      gl.deleteTexture(texture);
      if (this.texture) gl.bindTexture(gl.TEXTURE_2D, this.texture);
      throw error;
    }
    if (this.texture) gl.deleteTexture(this.texture);
    this.texture = texture;
  }

  setImage(image: HTMLImageElement, url: string | null, zones?: ElasticZone[]) {
    this.cancelGesture();
    const previousImage = this.image;
    const previousColumns = this.columns;
    const previousRows = this.rows;
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    try {
      this.uploadTexture(image);
    } catch (error) {
      if (this.gl && !this.lost) {
        // Fall back if the browser cannot upload this image through WebGL.
        this.image = image;
        this.buildMesh(width, height);
        this.useFallback();
        if (!this.ctx) {
          this.image = previousImage;
          this.columns = previousColumns;
          this.rows = previousRows;
          throw error;
        }
      } else {
        throw error;
      }
    }
    if (this.imageUrl && this.imageUrl !== url) URL.revokeObjectURL(this.imageUrl);
    this.image = image;
    this.imageUrl = url;
    this.buildMesh(width, height);
    if (zones) this.zones = zones;
    this.resetPhysics();
    this.resize();
    this.requestFrame();
  }

  private buildMesh(width: number, height: number) {
    this.columns = 48;
    this.rows = clamp(Math.round((48 * height) / width), 1, 88);
    const count = (this.columns + 1) * (this.rows + 1);
    this.vertices = new Float32Array(count * 4);
    this.positions = new Float32Array(count * 2);
    this.indices = new Uint16Array(this.columns * this.rows * 6);
    let index = 0;
    for (let row = 0; row <= this.rows; row++) {
      for (let col = 0; col <= this.columns; col++) {
        const i = row * (this.columns + 1) + col;
        this.vertices[i * 4 + 2] = col / this.columns;
        this.vertices[i * 4 + 3] = row / this.rows;
        if (row < this.rows && col < this.columns) {
          const next = i + this.columns + 1;
          this.indices[index++] = i;
          this.indices[index++] = next;
          this.indices[index++] = i + 1;
          this.indices[index++] = i + 1;
          this.indices[index++] = next;
          this.indices[index++] = next + 1;
        }
      }
    }
    this.uploadMesh();
  }

  private uploadMesh() {
    const gl = this.gl;
    if (!gl || this.lost || !this.vertexBuffer) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.vertices, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.indices, gl.STATIC_DRAW);
  }

  get aspect() {
    if (!this.image) return 1;
    return (this.image.naturalWidth || this.image.width) / (this.image.naturalHeight || this.image.height);
  }

  snapshot(): Settings {
    return {
      zones: this.zones.map((zone) => ({ ...zone })),
      config: { ...this.config },
    };
  }

  setMode(mode: Mode) {
    this.cancelGesture();
    this.mode = mode;
    if (mode === 'edit') this.resetPhysics();
    this.requestFrame();
  }

  setSettings(settings: Settings) {
    this.cancelGesture();
    this.zones = settings.zones.map((z) => ({ ...z }));
    this.config = { ...settings.config };
    this.resetPhysics();
    this.requestFrame();
  }

  resetPhysics() {
    for (const z of this.zones) {
      z.dx = 0;
      z.dy = 0;
      z.vx = 0;
      z.vy = 0;
    }
  }

  shake() {
    for (const z of this.zones) {
      z.vy += this.config.tapImpulse * z.rx * 0.8;
      z.vx += this.config.tapImpulse * z.rx * 0.2;
    }
    this.requestFrame();
  }

  private resize = () => {
    if (this.disposed || !this.image) return;
    const availableWidth = this.stage.clientWidth;
    const availableHeight = this.stage.clientHeight;
    if (availableWidth <= 0 || availableHeight <= 0) return;
    const aspect = this.aspect;
    const width = Math.min(
      availableWidth / (1 + 2 * PADDING),
      availableHeight / (1 / aspect + 2 * PADDING),
    );
    this.imageWidth = width;
    this.imageHeight = width / aspect;
    const frameWidth = width * (1 + 2 * PADDING);
    const frameHeight = this.imageHeight + width * 2 * PADDING;
    this.frame.style.width = `${frameWidth}px`;
    this.frame.style.height = `${frameHeight}px`;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.max(1, Math.round(frameWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(frameHeight * dpr));
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
    this.render();
  };

  private distance(z: ElasticZone, u: number, v: number) {
    return Math.hypot((u - z.cx) / z.rx, (v - z.cy) / (z.ry * this.aspect));
  }

  private point(event: PointerEvent) {
    const rect = this.canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * (1 + 2 * PADDING) - PADDING;
    const frameHeightInWidths = 1 / this.aspect + 2 * PADDING;
    const y = (((event.clientY - rect.top) / rect.height) * frameHeightInWidths - PADDING) * this.aspect;
    return { x, y };
  }

  beginEdit(event: React.PointerEvent<HTMLElement>, id: string, kind: 'move' | 'resize') {
    if (this.mode !== 'edit' || this.gesture) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const zone = this.zones.find((z) => z.id === id);
    if (!zone) return;
    event.preventDefault();
    event.stopPropagation();
    this.callbacks.onSelect(id);
    this.startGesture(event.nativeEvent, zone, kind);
  }

  private startGesture(event: PointerEvent, zone: ElasticZone, kind: Gesture['kind']) {
    const p = this.point(event);
    const now = performance.now();
    this.gesture = {
      pointerId: event.pointerId,
      zoneId: zone.id,
      kind,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startX: p.x,
      startY: p.y,
      downTime: now,
      dragging: false,
      initialDx: zone.dx,
      initialDy: zone.dy,
      initialCx: zone.cx,
      initialCy: zone.cy,
      initialRx: zone.rx,
      initialRy: zone.ry,
      lastX: zone.dx,
      lastY: zone.dy,
      lastTime: now,
      velocityX: 0,
      velocityY: 0,
    };
    this.canvas.setPointerCapture(event.pointerId);
    if (kind === 'play') {
      this.holdTimer = window.setTimeout(() => {
        if (this.gesture?.pointerId === event.pointerId) {
          this.enterDrag(this.gesture, zone);
        }
      }, 120);
    }
    this.requestFrame();
  }

  private enterDrag(g: Gesture, z: ElasticZone) {
    if (g.dragging) return;
    g.dragging = true;
    z.vx = 0;
    z.vy = 0;
    this.canvas.style.cursor = 'grabbing';
  }

  private onPointerDown = (event: PointerEvent) => {
    if (this.gesture || !this.image) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const p = this.point(event);
    let selected: ElasticZone | null = null;
    let nearest = Infinity;
    for (const z of this.zones) {
      const r = this.distance(z, p.x, p.y);
      if (r <= 1.35 && r < nearest) {
        nearest = r;
        selected = z;
      }
    }
    if (this.mode === 'edit') {
      this.callbacks.onSelect(selected?.id ?? null);
      if (selected) this.startGesture(event, selected, 'move');
      return;
    }
    if (selected) {
      event.preventDefault();
      this.startGesture(event, selected, 'play');
    }
  };

  private onPointerMove = (event: PointerEvent) => {
    const g = this.gesture;
    const p = this.point(event);
    if (!g) {
      if (event.pointerType === 'mouse') {
        const hit = this.zones.some((z) => this.distance(z, p.x, p.y) <= 1.35);
        this.canvas.style.cursor = hit ? (this.mode === 'edit' ? 'move' : 'grab') : 'default';
      }
      return;
    }
    if (event.pointerId !== g.pointerId) return;
    const z = this.zones.find((zone) => zone.id === g.zoneId);
    if (!z) return;
    const rawDx = p.x - g.startX;
    const rawDy = (p.y - g.startY) / this.aspect;

    if (g.kind === 'move') {
      z.cx = clamp(g.initialCx + rawDx, 0, 1);
      z.cy = clamp(g.initialCy + rawDy * this.aspect, 0, 1);
      this.callbacks.onEdit();
      return;
    }
    if (g.kind === 'resize') {
      const distance = Math.hypot(p.x - z.cx, (p.y - z.cy) / this.aspect);
      const initialDistance = Math.hypot(g.startX - z.cx, (g.startY - z.cy) / this.aspect);
      if (initialDistance > 1e-6) {
        const ratio = distance / initialDistance;
        const minRatio = Math.max(MIN_RADIUS / g.initialRx, MIN_RADIUS / g.initialRy);
        const maxRatio = Math.min(MAX_RADIUS / g.initialRx, MAX_RADIUS / g.initialRy);
        const scale = clamp(ratio, minRatio, maxRatio);
        z.rx = g.initialRx * scale;
        z.ry = g.initialRy * scale;
      }
      this.callbacks.onEdit();
      return;
    }

    const now = performance.now();
    const moved = Math.hypot(event.clientX - g.startClientX, event.clientY - g.startClientY);
    if (moved > 6 || now - g.downTime > 120) this.enterDrag(g, z);
    if (!g.dragging) return;

    const limit = z.rx * this.config.maxPull;
    const dist = Math.hypot(rawDx, rawDy);
    const scale = dist > 1e-5 ? (limit * Math.tanh(dist / limit)) / dist : 0;
    let targetDx = g.initialDx + rawDx * scale;
    let targetDy = g.initialDy + rawDy * scale;
    const length = Math.hypot(targetDx, targetDy);
    const maxLength = Math.max(limit, Math.hypot(g.initialDx, g.initialDy));
    if (length > maxLength && length > 0) {
      targetDx *= maxLength / length;
      targetDy *= maxLength / length;
    }
    const elapsed = Math.max(1, now - g.lastTime) / 1000;
    const vx = (targetDx - g.lastX) / elapsed;
    const vy = (targetDy - g.lastY) / elapsed;
    const alpha = 1 - Math.exp(-elapsed / 0.035);
    g.velocityX += (vx - g.velocityX) * alpha;
    g.velocityY += (vy - g.velocityY) * alpha;
    g.lastX = targetDx;
    g.lastY = targetDy;
    g.lastTime = now;
    z.dx = targetDx;
    z.dy = targetDy;
    this.requestFrame();
  };

  private onPointerUp = (event: PointerEvent) => {
    if (this.gesture?.pointerId !== event.pointerId) return;
    const g = this.gesture;
    const z = this.zones.find((zone) => zone.id === g.zoneId);
    if (z && g.kind === 'play') {
      const now = performance.now();
      if (!g.dragging && now - g.downTime <= 120) {
        const p = this.point(event);
        const horizontal = (p.x - z.cx) / z.rx;
        const dirX = Math.abs(horizontal) > 0.05 ? clamp(horizontal, -1, 1) : 0.35;
        const vx = dirX * 0.35 * this.config.tapImpulse * z.rx;
        const vy = this.config.tapImpulse * z.rx;
        z.vx += vx;
        z.vy += vy;
        for (const other of this.zones) {
          if (other.id === z.id) continue;
          const distance = Math.hypot(other.cx - z.cx, (other.cy - z.cy) / this.aspect);
          const reach = (z.rx + other.rx) * 2.2;
          if (distance <= reach) {
            const ratio = other.rx / z.rx;
            other.vx += vx * this.config.coupling * ratio;
            other.vy += vy * this.config.coupling * ratio;
          }
        }
      } else {
        const idle = Math.max(0, now - g.lastTime) / 1000;
        const decay = Math.exp(-idle / 0.06);
        const maxVelocity = z.rx * 12;
        z.vx = clamp(g.velocityX * 0.65 * decay, -maxVelocity, maxVelocity);
        z.vy = clamp(g.velocityY * 0.65 * decay, -maxVelocity, maxVelocity);
      }
    }
    this.finishGesture();
  };

  private onPointerCancel = (event: PointerEvent) => {
    if (this.gesture?.pointerId === event.pointerId) this.cancelGesture();
  };

  private onLostCapture = (event: PointerEvent) => {
    if (this.gesture?.pointerId === event.pointerId) this.cancelGesture();
  };

  private cancelGesture() {
    if (!this.gesture) return;
    const z = this.zones.find((zone) => zone.id === this.gesture?.zoneId);
    if (z && this.gesture.kind === 'play') {
      z.vx = 0;
      z.vy = 0;
    }
    this.finishGesture();
  }

  private finishGesture() {
    const g = this.gesture;
    this.gesture = null;
    window.clearTimeout(this.holdTimer);
    if (g && this.canvas.hasPointerCapture(g.pointerId)) {
      this.canvas.releasePointerCapture(g.pointerId);
    }
    this.canvas.style.cursor = 'default';
    this.requestFrame();
  }

  private preventContextMenu = (event: Event) => event.preventDefault();

  private onContextLost = (event: Event) => {
    event.preventDefault();
    this.lost = true;
    this.cancelGesture();
  };

  private onContextRestored = () => {
    if (this.disposed) return;
    this.lost = false;
    this.program = null;
    this.vertexBuffer = null;
    this.indexBuffer = null;
    this.texture = null;
    try {
      this.initGL();
      this.resize();
      this.requestFrame();
    } catch {
      this.useFallback();
    }
  };

  private onVisibility = () => {
    if (document.hidden) {
      this.cancelGesture();
    } else {
      this.lastTime = performance.now();
      this.resize();
      this.requestFrame();
    }
  };

  requestFrame() {
    if (this.disposed || this.frameId) return;
    this.lastTime = performance.now();
    this.frameId = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.frameId = 0;
    if (this.disposed) return;
    const dt = clamp((now - this.lastTime) / 1000, 0, 0.033);
    this.lastTime = now;
    const h = dt / 2;
    const active = this.gesture?.kind === 'play' && this.gesture.dragging ? this.gesture.zoneId : null;
    let moving = false;

    for (let step = 0; step < 2; step++) {
      for (const z of this.zones) {
        if (z.id !== active) {
          const ax = -this.config.stiffness * z.dx - this.config.damping * z.vx;
          const ay = -this.config.stiffness * z.dy - this.config.damping * z.vy;
          z.vx += ax * h;
          z.vy += ay * h;
          z.dx += z.vx * h;
          z.dy += z.vy * h;
        }
        if (![z.dx, z.dy, z.vx, z.vy].every(Number.isFinite)) {
          z.dx = z.dy = z.vx = z.vy = 0;
        }
        const limit = Math.max(0.05, z.rx * 1.5);
        z.dx = clamp(z.dx, -limit, limit);
        z.dy = clamp(z.dy, -limit, limit);
        z.vx = clamp(z.vx, -20, 20);
        z.vy = clamp(z.vy, -20, 20);
      }
    }

    for (const z of this.zones) {
      if (z.id === active) continue;
      if (Math.abs(z.dx) + Math.abs(z.dy) < 0.00001 && Math.abs(z.vx) + Math.abs(z.vy) < 0.0001) {
        z.dx = z.dy = z.vx = z.vy = 0;
      } else {
        moving = true;
      }
    }
    this.render();
    if (moving || this.gesture?.kind === 'play') {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  private deform() {
    const aspect = this.aspect;
    const active = this.zones.filter((z) => z.dx !== 0 || z.dy !== 0);
    for (let i = 0; i < this.positions.length / 2; i++) {
      const u = this.vertices[i * 4 + 2];
      const v = this.vertices[i * 4 + 3];
      let offsetX = 0;
      let offsetY = 0;
      for (const z of active) {
        const nx = (u - z.cx) / z.rx;
        const ny = (v - z.cy) / (z.ry * aspect);
        const r2 = nx * nx + ny * ny;
        if (r2 >= 4.84) continue;
        const r = Math.sqrt(r2);
        const w = Math.exp(-r2 * 1.15) * (1 - smoothstep(1.4, 2.2, r));
        offsetX += w * z.dx;
        offsetY += w * z.dy;

        const magnitude = Math.hypot(z.dx, z.dy);
        if (magnitude > 1e-8 && this.config.bulgeStrength > 0) {
          const px = -z.dy / magnitude;
          const py = z.dx / magnitude;
          const lx = u - z.cx;
          const ly = (v - z.cy) / aspect;
          const perpendicular = lx * px + ly * py;
          const bulge = this.config.bulgeStrength * Math.min(1, magnitude / z.rx) * w;
          offsetX += px * perpendicular * bulge;
          offsetY += py * perpendicular * bulge;
        }
      }
      this.positions[i * 2] = u + offsetX;
      this.positions[i * 2 + 1] = v + offsetY * aspect;
    }
  }

  private render() {
    if (!this.image || this.disposed) return;
    this.deform();
    const frameW = 1 + 2 * PADDING;
    const frameH = 1 / this.aspect + 2 * PADDING;
    if (this.gl) {
      if (this.lost) return;
      const gl = this.gl;
      for (let i = 0; i < this.positions.length / 2; i++) {
        const x = this.positions[i * 2] + PADDING;
        const y = this.positions[i * 2 + 1] / this.aspect + PADDING;
        this.vertices[i * 4] = (x / frameW) * 2 - 1;
        this.vertices[i * 4 + 1] = 1 - (y / frameH) * 2;
      }
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(this.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.vertices);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
      gl.drawElements(gl.TRIANGLES, this.indices.length, gl.UNSIGNED_SHORT, 0);
    } else if (this.ctx) {
      this.renderCanvas();
    }
  }

  private renderCanvas() {
    const ctx = this.ctx!;
    const image = this.image!;
    const canvas = this.canvas;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const scale = canvas.width / (1 + 2 * PADDING);
    const pad = PADDING * scale;
    const width = this.imageWidth * (canvas.width / (this.imageWidth * (1 + 2 * PADDING)));
    const height = this.imageHeight * (canvas.width / (this.imageWidth * (1 + 2 * PADDING)));

    if (!this.zones.some((z) => z.dx !== 0 || z.dy !== 0)) {
      ctx.drawImage(image, pad, pad, width, height);
      return;
    }

    const sourceW = image.naturalWidth || image.width;
    const sourceH = image.naturalHeight || image.height;
    const point = (i: number) => ({
      x: pad + this.positions[i * 2] * width,
      y: pad + this.positions[i * 2 + 1] * height,
      u: this.vertices[i * 4 + 2] * sourceW,
      v: this.vertices[i * 4 + 3] * sourceH,
    });

    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col < this.columns; col++) {
        const i = row * (this.columns + 1) + col;
        const next = i + this.columns + 1;
        this.drawTriangle(ctx, image, point(i), point(next), point(i + 1));
        this.drawTriangle(ctx, image, point(i + 1), point(next), point(next + 1));
      }
    }
  }

  private drawTriangle(
    ctx: CanvasRenderingContext2D,
    image: HTMLImageElement,
    p0: { x: number; y: number; u: number; v: number },
    p1: { x: number; y: number; u: number; v: number },
    p2: { x: number; y: number; u: number; v: number },
  ) {
    const du1 = p1.u - p0.u;
    const dv1 = p1.v - p0.v;
    const du2 = p2.u - p0.u;
    const dv2 = p2.v - p0.v;
    const dx1 = p1.x - p0.x;
    const dy1 = p1.y - p0.y;
    const dx2 = p2.x - p0.x;
    const dy2 = p2.y - p0.y;
    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) < 1e-10) return;
    const a = (dx1 * dv2 - dx2 * dv1) / det;
    const c = (du1 * dx2 - du2 * dx1) / det;
    const b = (dy1 * dv2 - dy2 * dv1) / det;
    const d = (du1 * dy2 - du2 * dy1) / det;
    const e = p0.x - a * p0.u - c * p0.v;
    const f = p0.y - b * p0.u - d * p0.v;

    const cx = (p0.x + p1.x + p2.x) / 3;
    const cy = (p0.y + p1.y + p2.y) / 3;
    ctx.save();
    ctx.beginPath();
    [p0, p1, p2].forEach((p, index) => {
      const length = Math.hypot(p.x - cx, p.y - cy) || 1;
      const x = p.x + ((p.x - cx) / length) * 0.8;
      const y = p.y + ((p.y - cy) / length) * 0.8;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.clip();
    ctx.setTransform(a, b, c, d, e, f);
    const minU = Math.max(0, Math.min(p0.u, p1.u, p2.u) - 1);
    const minV = Math.max(0, Math.min(p0.v, p1.v, p2.v) - 1);
    const maxU = Math.min(image.naturalWidth || image.width, Math.max(p0.u, p1.u, p2.u) + 1);
    const maxV = Math.min(image.naturalHeight || image.height, Math.max(p0.v, p1.v, p2.v) + 1);
    ctx.drawImage(image, minU, minV, maxU - minU, maxV - minV, minU, minV, maxU - minU, maxV - minV);
    ctx.restore();
  }

  private releaseGL() {
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return;
    if (this.texture) gl.deleteTexture(this.texture);
    if (this.vertexBuffer) gl.deleteBuffer(this.vertexBuffer);
    if (this.indexBuffer) gl.deleteBuffer(this.indexBuffer);
    if (this.program) gl.deleteProgram(this.program);
    this.texture = null;
    this.vertexBuffer = null;
    this.indexBuffer = null;
    this.program = null;
  }

  dispose() {
    this.cancelGesture();
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    this.observer.disconnect();
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('resize', this.resize);
    this.releaseGL();
    this.removeCanvas();
    if (this.imageUrl) URL.revokeObjectURL(this.imageUrl);
    this.imageUrl = null;
  }
}
