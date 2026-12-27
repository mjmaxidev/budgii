import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  clamp,
  DEFAULT_CONFIG,
  defaultZones,
  makeZone,
  MAX_RADIUS,
  MAX_ZONES,
  MIN_RADIUS,
  parseSettings,
  serializeSettings,
  zonesForImage,
  type ElasticZone,
  type PhysicsConfig,
} from './config';
import { ElasticEngine, PADDING } from './engine';

type Mode = 'play' | 'edit';

async function decodeImage(src: string) {
  const image = new Image();
  image.src = src;
  await image.decode();
  if (!(image.naturalWidth || image.width) || !(image.naturalHeight || image.height)) {
    throw new Error('圖片尺寸無效。');
  }
  return image;
}

function supportedImage(file: File) {
  return ['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
    (!file.type && /\.(png|jpe?g|webp)$/i.test(file.name));
}

export default function App() {
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<ElasticEngine | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const jsonInput = useRef<HTMLInputElement>(null);
  const loadVersion = useRef(0);
  const [zones, setZones] = useState<ElasticZone[]>([]);
  const [config, setConfig] = useState<PhysicsConfig>({ ...DEFAULT_CONFIG });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('play');
  const [showOutlines, setShowOutlines] = useState(false);
  const [aspect, setAspect] = useState(1000 / 800);
  const [imageName, setImageName] = useState('預設水球');
  const [isDefault, setIsDefault] = useState(true);
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [draggingFile, setDraggingFile] = useState(false);

  const sync = () => {
    const engine = engineRef.current;
    if (!engine) return;
    const snapshot = engine.snapshot();
    setZones(snapshot.zones);
    setConfig(snapshot.config);
    setAspect(engine.aspect);
  };

  const loadDefault = async () => {
    const engine = engineRef.current;
    if (!engine) return;
    const version = ++loadVersion.current;
    setLoading(true);
    try {
      const image = await decodeImage(`${import.meta.env.BASE_URL}water-balloons.svg`);
      if (version !== loadVersion.current || engineRef.current !== engine) return;
      const initial = defaultZones();
      engine.setImage(image, null, initial);
      setSelectedId(initial[0].id);
      setImageName('預設水球');
      setIsDefault(true);
      setReady(true);
      sync();
    } catch {
      if (version === loadVersion.current) {
        setMessage({ text: '無法載入預設圖片，請上傳水球圖片。', error: true });
      }
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  };

  useEffect(() => {
    const engine = new ElasticEngine(stageRef.current!, frameRef.current!, {
      onSelect: setSelectedId,
      onEdit: sync,
      onRenderer: (renderer) => {
        if (frameRef.current) frameRef.current.dataset.renderer = renderer;
      },
    });
    engineRef.current = engine;
    void loadDefault();
    return () => {
      loadVersion.current++;
      engine.dispose();
      engineRef.current = null;
    };
    // The engine lives for the lifetime of the mounted canvas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!message || message.error) return;
    const timer = window.setTimeout(() => setMessage(null), 3500);
    return () => window.clearTimeout(timer);
  }, [message]);

  const uploadImage = async (file: File) => {
    const engine = engineRef.current;
    if (!engine) return;
    if (!supportedImage(file)) {
      setMessage({ text: '請選擇 PNG、JPG 或 WebP 圖片。', error: true });
      return;
    }
    const version = ++loadVersion.current;
    const url = URL.createObjectURL(file);
    setLoading(true);
    setMessage(null);
    let transferred = false;
    try {
      const image = await decodeImage(url);
      if (version !== loadVersion.current || engineRef.current !== engine) return;
      const initial = zonesForImage(image);
      engine.setImage(image, url, initial);
      transferred = true;
      setSelectedId(initial[0].id);
      setImageName(file.name);
      setIsDefault(false);
      setReady(true);
      sync();
      setMessage({ text: '圖片已載入。輕點或拖動水球即可互動，也可以切換到「調整區域」修改範圍。' });
    } catch {
      if (version === loadVersion.current) {
        setMessage({ text: '無法讀取這張圖片，請換一張 PNG、JPG 或 WebP 圖片。', error: true });
      }
    } finally {
      if (!transferred) URL.revokeObjectURL(url);
      if (version === loadVersion.current) setLoading(false);
    }
  };

  const changeMode = (next: Mode) => {
    if (next === mode) return;
    engineRef.current?.setMode(next);
    setMode(next);
    setShowOutlines(next === 'edit');
    if (next === 'edit' && !zones.some((z) => z.id === selectedId)) {
      setSelectedId(zones[0]?.id ?? null);
    }
    sync();
  };

  const selected = zones.find((z) => z.id === selectedId) ?? null;

  const updateConfig = (key: keyof PhysicsConfig, value: number) => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.config[key] = value;
    setConfig({ ...engine.config });
    engine.requestFrame();
  };

  const resizeZone = (value: number) => {
    const engine = engineRef.current;
    const zone = engine?.zones.find((z) => z.id === selectedId);
    if (!engine || !zone) return;
    const ratio = value / zone.rx;
    const minRatio = Math.max(MIN_RADIUS / zone.rx, MIN_RADIUS / zone.ry);
    const maxRatio = Math.min(MAX_RADIUS / zone.rx, MAX_RADIUS / zone.ry);
    const scale = clamp(ratio, minRatio, maxRatio);
    zone.rx *= scale;
    zone.ry *= scale;
    sync();
    engine.requestFrame();
  };

  const addZone = () => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.zones.length >= MAX_ZONES) {
      setMessage({ text: `最多只能設定 ${MAX_ZONES} 個互動區域。`, error: true });
      return;
    }
    const offset = (engine.zones.length % 5) * 0.04;
    const zone = makeZone(0.5 + offset - 0.08, 0.5, 0.15, 0.15, `區域 ${engine.zones.length + 1}`);
    engine.setSettings({ zones: [...engine.zones, zone], config: engine.config });
    setSelectedId(zone.id);
    setShowOutlines(true);
    sync();
  };

  const deleteZone = () => {
    const engine = engineRef.current;
    if (!engine || !selectedId) return;
    const remaining = engine.zones.filter((z) => z.id !== selectedId);
    engine.setSettings({ zones: remaining, config: engine.config });
    setSelectedId(remaining[0]?.id ?? null);
    sync();
  };

  const exportJson = () => {
    const engine = engineRef.current;
    if (!engine) return;
    const blob = new Blob([serializeSettings(engine.snapshot())], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'water-balloon-settings.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const importJson = async (file: File) => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      if (file.size > 1024 * 1024) throw new Error('JSON 設定檔過大，請選擇小於 1 MB 的檔案。');
      const settings = parseSettings(await file.text());
      if (engineRef.current !== engine) return;
      engine.setSettings(settings);
      setSelectedId(settings.zones[0]?.id ?? null);
      sync();
      setMessage({ text: '已匯入區域與物理設定。' });
    } catch (error) {
      setMessage({
        text: error instanceof Error ? error.message : '無法匯入 JSON 設定檔。',
        error: true,
      });
    }
  };

  const onFile = (event: ChangeEvent<HTMLInputElement>, handler: (file: File) => Promise<void>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void handler(file);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDraggingFile(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void uploadImage(file);
  };

  const frameWidth = 1 + 2 * PADDING;
  const frameHeight = 1 / aspect + 2 * PADDING;

  return (
    <main
      className="app"
      onDragOver={(event) => {
        event.preventDefault();
        setDraggingFile(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingFile(false);
      }}
      onDrop={onDrop}
    >
      <header className="header">
        <div className="brand">
          <span className="brand-icon" aria-hidden="true">
            <svg viewBox="0 0 32 32"><path d="M16 3c4 6 10 11.5 10 17a10 10 0 0 1-20 0C6 14.5 12 9 16 3Z" /></svg>
          </span>
          <div>
            <h1>水球互動</h1>
            <p>讓每一顆水球都彈起來</p>
          </div>
        </div>
        <div className="modes" role="group" aria-label="操作模式">
          <button aria-pressed={mode === 'play'} className={mode === 'play' ? 'active' : ''} onClick={() => changeMode('play')}>互動模式</button>
          <button aria-pressed={mode === 'edit'} className={mode === 'edit' ? 'active' : ''} onClick={() => changeMode('edit')}>調整區域</button>
        </div>
      </header>

      <section className="stage-wrap" aria-label="互動區域">
        <div className="stage" ref={stageRef}>
          <div className={`image-frame ${mode === 'edit' ? 'editing' : ''}`} ref={frameRef}>
            <div className="overlay">
              {(showOutlines || mode === 'edit') && zones.map((zone, index) => (
                <div
                  key={zone.id}
                  className={`zone ${selectedId === zone.id && mode === 'edit' ? 'selected' : ''} ${showOutlines ? '' : 'hide-outline'}`}
                  style={{
                    left: `${((zone.cx + PADDING) / frameWidth) * 100}%`,
                    top: `${((zone.cy / aspect + PADDING) / frameHeight) * 100}%`,
                    width: `${((zone.rx * 2) / frameWidth) * 100}%`,
                    height: `${((zone.ry * 2) / frameHeight) * 100}%`,
                  }}
                >
                  <div className="zone-outline" />
                  {mode === 'edit' && (
                    <>
                      <button
                        className="zone-center"
                        aria-label={`移動${zone.label || `區域 ${index + 1}`}`}
                        onPointerDown={(event) => engineRef.current?.beginEdit(event, zone.id, 'move')}
                        onClick={() => setSelectedId(zone.id)}
                        onKeyDown={(event) => {
                          const engine = engineRef.current;
                          const target = engine?.zones.find((z) => z.id === zone.id);
                          if (!engine || !target) return;
                          const step = event.shiftKey ? 0.05 : 0.01;
                          if (event.key === 'ArrowLeft') target.cx = clamp(target.cx - step, 0, 1);
                          else if (event.key === 'ArrowRight') target.cx = clamp(target.cx + step, 0, 1);
                          else if (event.key === 'ArrowUp') target.cy = clamp(target.cy - step, 0, 1);
                          else if (event.key === 'ArrowDown') target.cy = clamp(target.cy + step, 0, 1);
                          else return;
                          event.preventDefault();
                          setSelectedId(zone.id);
                          sync();
                        }}
                      >{index + 1}</button>
                      {selectedId === zone.id && (
                        <button
                          className="zone-resize"
                          aria-label={`調整${zone.label || `區域 ${index + 1}`}大小`}
                          onPointerDown={(event) => engineRef.current?.beginEdit(event, zone.id, 'resize')}
                        />
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
          {!ready && loading && <div className="loading">正在載入圖片…</div>}
          {draggingFile && <div className="drop-overlay">放開以上傳水球圖片</div>}
        </div>
        <div className="stage-caption">
          <span className="image-name" title={imageName}>{imageName}</span>
          <span>{mode === 'play' ? '輕點彈跳 · 按住拖動' : '拖動中心點移動區域，拖動邊緣點調整大小'}</span>
        </div>
      </section>

      <section className="controls" aria-label="控制面板">
        {message && (
          <div className={`message ${message.error ? 'error' : ''}`} role={message.error ? 'alert' : 'status'}>
            <span>{message.text}</span>
            <button aria-label="關閉訊息" onClick={() => setMessage(null)}>×</button>
          </div>
        )}

        {mode === 'edit' && (
          <div className="edit-bar">
            <div className="zone-list" aria-label="選擇互動區域">
              {zones.map((zone, index) => (
                <button
                  key={zone.id}
                  className={zone.id === selectedId ? 'chip active' : 'chip'}
                  aria-pressed={zone.id === selectedId}
                  onClick={() => setSelectedId(zone.id)}
                >
                  {index + 1}. {zone.label || `區域 ${index + 1}`}
                </button>
              ))}
              {zones.length === 0 && <span className="muted">目前沒有互動區域</span>}
            </div>
            <div className="edit-actions">
              <button onClick={addZone} disabled={!ready || zones.length >= MAX_ZONES}>＋ 新增區域</button>
              <button className="danger" onClick={deleteZone} disabled={!selected}>刪除區域</button>
            </div>
          </div>
        )}

        <div className="actions">
          <button className="primary" onClick={() => imageInput.current?.click()}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m0 0L7 9m5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></svg>
            {loading && ready ? '載入中…' : '上傳圖片'}
          </button>
          <button onClick={() => engineRef.current?.shake()} disabled={!ready || zones.length === 0 || mode === 'edit'}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h3l3-7 5 14 3-7h4" /></svg>
            輕晃一下
          </button>
          <button onClick={exportJson} disabled={!ready}>匯出 JSON</button>
          <button onClick={() => jsonInput.current?.click()} disabled={!ready || loading}>匯入 JSON</button>
        </div>

        <input
          ref={imageInput}
          className="file-input"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          aria-label="選擇水球圖片"
          onChange={(event) => onFile(event, uploadImage)}
        />
        <input
          ref={jsonInput}
          className="file-input"
          type="file"
          accept="application/json,.json"
          aria-label="選擇 JSON 設定檔"
          onChange={(event) => onFile(event, importJson)}
        />

        <details className="settings">
          <summary>調整彈性與區域參數</summary>
          <div className="settings-grid">
            <label>
              <span>彈性強度 <output>{config.stiffness}</output></span>
              <input type="range" min="80" max="450" step="1" value={config.stiffness} onChange={(e) => updateConfig('stiffness', Number(e.target.value))} />
            </label>
            <label>
              <span>晃動阻尼 <output>{config.damping}</output></span>
              <input type="range" min="3" max="22" step="0.5" value={config.damping} onChange={(e) => updateConfig('damping', Number(e.target.value))} />
            </label>
            <label>
              <span>最大拉扯幅度 <output>{Math.round(config.maxPull * 100)}%</output></span>
              <input type="range" min="0.05" max="1" step="0.01" value={config.maxPull} onChange={(e) => updateConfig('maxPull', Number(e.target.value))} />
            </label>
            <label>
              <span>區域大小 <output>{selected ? `${Math.round(selected.rx * 100)}%` : '—'}</output></span>
              <input
                type="range"
                min={MIN_RADIUS}
                max={MAX_RADIUS}
                step="0.01"
                disabled={!selected}
                value={selected?.rx ?? 0.18}
                onChange={(e) => resizeZone(Number(e.target.value))}
              />
            </label>
            <label className="toggle">
              <input type="checkbox" checked={showOutlines} onChange={(e) => setShowOutlines(e.target.checked)} />
              <span>顯示區域框線</span>
            </label>
            <div className="reset-actions">
              <button onClick={() => {
                if (engineRef.current) {
                  engineRef.current.config = { ...DEFAULT_CONFIG };
                  sync();
                }
              }}>重設物理參數</button>
              {!isDefault && <button onClick={() => { setMessage(null); void loadDefault(); }}>恢復預設水球</button>}
            </div>
          </div>
        </details>
        <p className="privacy">支援 PNG、JPG、WebP。圖片只在你的瀏覽器中處理，不會上傳到伺服器。</p>
      </section>
    </main>
  );
}
