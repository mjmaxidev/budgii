export interface ElasticZone {
  id: string;
  label?: string;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  dx: number;
  dy: number;
  vx: number;
  vy: number;
}

export interface PhysicsConfig {
  stiffness: number;
  damping: number;
  maxPull: number;
  tapImpulse: number;
  coupling: number;
  bulgeStrength: number;
}

export interface Settings {
  zones: ElasticZone[];
  config: PhysicsConfig;
}

export const DEFAULT_CONFIG: PhysicsConfig = {
  stiffness: 220,
  damping: 9,
  maxPull: 0.42,
  tapImpulse: 4.5,
  coupling: 0.25,
  bulgeStrength: 0.08,
};

export const LIMITS: Record<keyof PhysicsConfig, [number, number]> = {
  stiffness: [80, 450],
  damping: [3, 22],
  maxPull: [0.05, 1],
  tapImpulse: [0, 10],
  coupling: [0, 0.6],
  bulgeStrength: [0, 0.5],
};

export const MAX_ZONES = 30;
export const MIN_RADIUS = 0.03;
export const MAX_RADIUS = 1;

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export function makeZone(cx: number, cy: number, rx = 0.18, ry = rx, label?: string): ElasticZone {
  return {
    id: globalThis.crypto?.randomUUID?.() ?? `zone-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    label,
    cx,
    cy,
    rx,
    ry,
    dx: 0,
    dy: 0,
    vx: 0,
    vy: 0,
  };
}

export function defaultZones(): ElasticZone[] {
  return [
    { ...makeZone(0.285, 0.525, 0.25, 0.25, '左側水球'), id: 'left' },
    { ...makeZone(0.715, 0.525, 0.25, 0.25, '右側水球'), id: 'right' },
  ];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function number(value: unknown, min: number, max: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`JSON 中的 ${name} 必須介於 ${min} 到 ${max} 之間。`);
  }
  return value;
}

export function parseSettings(text: string): Settings {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('無法讀取 JSON，請確認檔案格式。');
  }
  if (!record(data) || !Array.isArray(data.zones) || !record(data.config)) {
    throw new Error('JSON 必須包含 zones 區域清單與 config 物理參數。');
  }
  if (data.version !== undefined && data.version !== 1) {
    throw new Error('不支援這個 JSON 設定檔版本。');
  }
  if (data.zones.length > MAX_ZONES) {
    throw new Error(`最多只能設定 ${MAX_ZONES} 個互動區域。`);
  }
  const ids = new Set<string>();
  const zones = data.zones.map((raw, index) => {
    if (!record(raw)) throw new Error(`第 ${index + 1} 個區域格式不正確。`);
    const prefix = `zones[${index}]`;
    const id = raw.id;
    if (typeof id !== 'string' || !id || id.length > 200 || ids.has(id)) {
      throw new Error(`${prefix}.id 必須是唯一且非空的文字。`);
    }
    ids.add(id);
    if (raw.label !== undefined && (typeof raw.label !== 'string' || raw.label.length > 200)) {
      throw new Error(`${prefix}.label 格式不正確。`);
    }
    const zone = makeZone(
      number(raw.cx, 0, 1, `${prefix}.cx`),
      number(raw.cy, 0, 1, `${prefix}.cy`),
      number(raw.rx, MIN_RADIUS, MAX_RADIUS, `${prefix}.rx`),
      number(raw.ry, MIN_RADIUS, MAX_RADIUS, `${prefix}.ry`),
      raw.label as string | undefined,
    );
    zone.id = id;
    return zone;
  });
  const config = { ...DEFAULT_CONFIG };
  for (const key of Object.keys(DEFAULT_CONFIG) as (keyof PhysicsConfig)[]) {
    const value = data.config[key];
    if (value !== undefined) {
      config[key] = number(value, LIMITS[key][0], LIMITS[key][1], `config.${key}`);
    }
  }
  return { zones, config };
}

export function serializeSettings(settings: Settings): string {
  return JSON.stringify(
    {
      version: 1,
      zones: settings.zones.map(({ id, label, cx, cy, rx, ry }) => ({
        id,
        ...(label !== undefined ? { label } : {}),
        cx,
        cy,
        rx,
        ry,
      })),
      config: settings.config,
    },
    null,
    2,
  );
}

export function zonesForImage(image: HTMLImageElement): ElasticZone[] {
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  const scale = Math.min(1, 160 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  let left = 0;
  let top = 0;
  let right = 1;
  let bottom = 1;
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let minX = canvas.width;
      let minY = canvas.height;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (data[(y * canvas.width + x) * 4 + 3] > 24) {
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
          }
        }
      }
      if (maxX >= minX && maxY >= minY) {
        left = minX / canvas.width;
        right = (maxX + 1) / canvas.width;
        top = minY / canvas.height;
        bottom = (maxY + 1) / canvas.height;
      }
    }
  } catch {
    // Use a centered zone when pixel inspection is unavailable.
  }
  const rx = clamp((right - left) * 0.5, MIN_RADIUS, MAX_RADIUS);
  const ry = clamp((bottom - top) * (height / width) * 0.5, MIN_RADIUS, MAX_RADIUS);
  return [makeZone((left + right) / 2, (top + bottom) / 2, rx, ry, '水球')];
}
