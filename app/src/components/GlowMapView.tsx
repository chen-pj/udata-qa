import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Maximize2, Minimize2, RotateCcw } from 'lucide-react';
import type { CatalogColumn, SchoolMetricRow } from '../types';
import { DATA_BASE_URL, formatMetricValue } from '../utils/catalogUtils';
import counties from '../assets/taiwan-counties.json';

/**
 * 台灣光點地圖：每所學校是一顆浮在地圖上的光點。
 * 數值越高 → 越亮、越大、浮得越高；本校（焦點學校）為橘色並有脈動光圈。
 * 底圖：taiwan-atlas（MIT）縣市界；學校位置：Wikidata（CC0），找不到的放在所在縣市中心附近。
 */

interface Props {
  rows: SchoolMetricRow[];
  metricCol: CatalogColumn | null;
  year: string | number;
  peerGroupLabel: string;
  focusSchoolCode: string;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
}

type County = { name: string; polys: [number, number][][] };
const COUNTIES = counties as County[];

// 外島移近本島，避免地圖太空；畫面上用虛線框標示
const shiftLonLat = (lon: number, lat: number): [number, number] => {
  if (lon < 118.7) return [lon + 1.45, lat - 0.05]; // 金門
  if (lat > 25.8 && lon < 120.6) return [lon + 0.45, lat - 0.5]; // 連江
  return [lon, lat];
};
const LON0 = 120.9;
const LAT0 = 23.75;
const K = 4;
const COS = Math.cos((LAT0 * Math.PI) / 180);
const proj = (lon: number, lat: number): [number, number] => {
  const [a, b] = shiftLonLat(lon, lat);
  return [(a - LON0) * COS * K, (b - LAT0) * K];
};

let coordsPromise: Promise<Record<string, [number, number]>> | null = null;
function loadCoords() {
  coordsPromise ??= fetch(`${DATA_BASE_URL}/school_coords.json`)
    .then((r) => (r.ok ? r.json() : { coords: {} }))
    .then((j) => (j.coords || {}) as Record<string, [number, number]>)
    .catch(() => ({}));
  return coordsPromise;
}

const centroid = (() => {
  const m = new Map<string, [number, number]>();
  for (const c of COUNTIES) {
    // 取最大那塊多邊形的平均點
    const big = [...c.polys].sort((a, b) => b.length - a.length)[0];
    const lon = big.reduce((s, p) => s + p[0], 0) / big.length;
    const lat = big.reduce((s, p) => s + p[1], 0) / big.length;
    m.set(c.name, [lon, lat]);
  }
  return m;
})();
const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
};

const LOW = new THREE.Color('#3a7bd5');
const HIGH = new THREE.Color('#c8f6ff');
const FOCUS = new THREE.Color('#ff9a3c');

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.18, 'rgba(255,255,255,0.95)');
  grd.addColorStop(0.35, 'rgba(255,255,255,0.35)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface Dot {
  row: SchoolMetricRow;
  x: number;
  y: number;
  z: number;
  t: number;
  approx: boolean;
}


/** 瀏覽器沒有 WebGL（例如關閉了硬體加速）時改用的 2D 版本：同樣是暗色台灣地圖＋發光光點 */
const BOUNDS = (() => {
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (const c of COUNTIES) for (const poly of c.polys) for (const [lon, lat] of poly) {
    const [x, y] = proj(lon, lat);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return { x0, x1, y0, y1 };
})();
function lerpHex(a: THREE.Color, b: THREE.Color, t: number) {
  return `#${a.clone().lerp(b, t).getHexString()}`;
}
function Glow2D({ dots, focusCode, onHover, onFocusPos }: {
  dots: Dot[];
  focusCode: string;
  onHover: (h: { dot: Dot; x: number; y: number } | null) => void;
  onFocusPos: (p: { x: number; y: number } | null) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const layout = useRef<{ sx: (x: number) => number; sy: (y: number) => number; pts: { dot: Dot; px: number; py: number }[] }>({ sx: (x) => x, sy: (y) => y, pts: [] });
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const draw = () => {
      const w = cv.clientWidth, h = cv.clientHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = w * dpr; cv.height = h * dpr;
      const ctx = cv.getContext('2d')!;
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#0b1526';
      ctx.fillRect(0, 0, w, h);
      const padT = 90, padB = 40, padX = 30;
      const k = Math.min((w - padX * 2) / (BOUNDS.x1 - BOUNDS.x0), (h - padT - padB) / (BOUNDS.y1 - BOUNDS.y0));
      const ox = (w - (BOUNDS.x1 - BOUNDS.x0) * k) / 2, oy = padT + ((h - padT - padB) - (BOUNDS.y1 - BOUNDS.y0) * k) / 2;
      const sx = (x: number) => ox + (x - BOUNDS.x0) * k;
      const sy = (y: number) => oy + (BOUNDS.y1 - y) * k;
      ctx.lineWidth = 1;
      ctx.fillStyle = '#17294a';
      ctx.strokeStyle = 'rgba(63,106,168,.6)';
      for (const c of COUNTIES) for (const poly of c.polys) {
        ctx.beginPath();
        poly.forEach(([lon, lat], i) => { const [x, y] = proj(lon, lat); i ? ctx.lineTo(sx(x), sy(y)) : ctx.moveTo(sx(x), sy(y)); });
        ctx.closePath(); ctx.fill(); ctx.stroke();
      }
      const sorted = [...dots].sort((a, b) => a.t - b.t);
      ctx.globalCompositeOperation = 'lighter';
      for (const d of sorted) {
        const isF = d.row.schoolCode === focusCode;
        const r = isF ? 22 : 7 + d.t * 15;
        const col = isF ? '#ff9a3c' : lerpHex(LOW, HIGH, d.t);
        const g = ctx.createRadialGradient(sx(d.x), sy(d.y), 0, sx(d.x), sy(d.y), r);
        g.addColorStop(0, col); g.addColorStop(0.25, col + 'aa'); g.addColorStop(1, col + '00');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(sx(d.x), sy(d.y), r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      const f = dots.find((d) => d.row.schoolCode === focusCode);
      if (f) {
        ctx.strokeStyle = '#ff9a3c'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(sx(f.x), sy(f.y), 9, 0, Math.PI * 2); ctx.stroke();
        onFocusPos({ x: sx(f.x), y: sy(f.y) });
      } else onFocusPos(null);
      layout.current = { sx, sy, pts: dots.map((d) => ({ dot: d, px: sx(d.x), py: sy(d.y) })) };
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(cv);
    return () => ro.disconnect();
  }, [dots, focusCode, onFocusPos]);
  return (
    <canvas
      ref={ref}
      className="h-full w-full"
      onPointerMove={(e) => {
        const r = ref.current!.getBoundingClientRect();
        const mx = e.clientX - r.left, my = e.clientY - r.top;
        let best: { dot: Dot; d: number } | null = null;
        for (const p of layout.current.pts) {
          const d = Math.hypot(p.px - mx, p.py - my);
          if (d < 16 && (!best || d < best.d)) best = { dot: p.dot, d };
        }
        onHover(best ? { dot: best.dot, x: e.clientX, y: e.clientY } : null);
      }}
      onPointerLeave={() => onHover(null)}
    />
  );
}

export function GlowMapView({ rows, metricCol, year, peerGroupLabel, focusSchoolCode, isFullscreen, onToggleFullscreen }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<Record<string, [number, number]> | null>(null);
  const [hover, setHover] = useState<{ dot: Dot; x: number; y: number } | null>(null);
  const [focusLabel, setFocusLabel] = useState<{ x: number; y: number } | null>(null);
  const [glError, setGlError] = useState(false);
  const apiRef = useRef<{ reset: (top?: boolean) => void } | null>(null);

  useEffect(() => {
    loadCoords().then(setCoords);
  }, []);

  const fmt = (v: number) => formatMetricValue(v, metricCol || undefined);

  const { dots, lo, hi, approxCount } = useMemo(() => {
    if (!coords) return { dots: [] as Dot[], lo: 0, hi: 0, approxCount: 0 };
    const vals = rows.map((r) => r.value);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    let approxCount = 0;
    const seen = new Map<string, number>();
    const dots = rows.map((row) => {
      // 用名次百分位決定亮度：數值擠在一起（例如註冊率多在 90% 以上）時也分得出高低
      const below = vals.filter((v) => v < row.value).length;
      const t = vals.length > 1 ? below / (vals.length - 1) : 0.6;
      let ll = coords[row.schoolCode];
      const approx = !ll;
      if (!ll) {
        approxCount++;
        const c = centroid.get((row.city || '').replace('台', '臺')) || [120.9, 23.7];
        const a = hash(row.schoolCode) * Math.PI * 2;
        const r = 0.03 + hash(row.schoolCode + 'r') * 0.06;
        ll = [c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r];
      }
      let [x, y] = proj(ll[0], ll[1]);
      // 同一校多個系（或座標重疊）稍微錯開
      const key = `${x.toFixed(2)},${y.toFixed(2)}`;
      const n = seen.get(key) || 0;
      seen.set(key, n + 1);
      if (n) {
        x += Math.cos(n * 2.4) * 0.03 * Math.sqrt(n);
        y += Math.sin(n * 2.4) * 0.03 * Math.sqrt(n);
      }
      return { row, x, y, z: 0.08 + t * 0.55, t, approx };
    });
    return { dots, lo, hi, approxCount };
  }, [rows, coords]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || dots.length === 0) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    } catch {
      setGlError(true);
      return;
    }
    const W = () => mount.clientWidth;
    const H = () => mount.clientHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(W(), H());
    renderer.setClearColor('#0b1526');
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog('#0b1526', 30, 70);
    const camera = new THREE.PerspectiveCamera(38, W() / H(), 0.1, 200);
    camera.up.set(0, 0, 1); // 地圖平放在 xy 平面，z 朝上；要在建立 OrbitControls 之前設定
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI * 0.42;
    controls.minDistance = 3;
    controls.maxDistance = 40;
    const reset = (top = false) => {
      controls.target.set(0.2, 0.9, 0);
      if (top) camera.position.set(0.2, 0.3, 19);
      else camera.position.set(0.5, -11.8, 12.2);
      controls.update();
    };
    reset();
    apiRef.current = { reset };

    scene.add(new THREE.AmbientLight('#8fb3e6', 1.1));
    const sun = new THREE.DirectionalLight('#ffffff', 1.2);
    sun.position.set(-6, -8, 12);
    scene.add(sun);

    // 底圖：縣市稍微立體、邊界淡藍線
    const landMat = new THREE.MeshStandardMaterial({ color: '#17294a', roughness: 0.9, metalness: 0.05 });
    const edgeMat = new THREE.LineBasicMaterial({ color: '#3f6aa8', transparent: true, opacity: 0.55 });
    const disposables: { dispose: () => void }[] = [landMat, edgeMat];
    for (const c of COUNTIES) {
      for (const poly of c.polys) {
        const pts = poly.map(([lon, lat]) => new THREE.Vector2(...proj(lon, lat)));
        const shape = new THREE.Shape(pts);
        const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.08, bevelEnabled: false });
        geo.translate(0, 0, -0.08);
        const mesh = new THREE.Mesh(geo, landMat);
        scene.add(mesh);
        const lg = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p.x, p.y, 0.002)));
        const line = new THREE.LineLoop(lg, edgeMat);
        scene.add(line);
        disposables.push(geo, lg);
      }
    }
    // 外島虛線框
    const boxMat = new THREE.LineDashedMaterial({ color: '#4d6c96', dashSize: 0.06, gapSize: 0.04, transparent: true, opacity: 0.7 });
    disposables.push(boxMat);
    const addBox = (lonA: number, latA: number, lonB: number, latB: number) => {
      const [x1, y1] = proj(lonA, latA);
      const [x2, y2] = proj(lonB, latB);
      const g = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(x1, y1, 0), new THREE.Vector3(x2, y1, 0), new THREE.Vector3(x2, y2, 0), new THREE.Vector3(x1, y2, 0), new THREE.Vector3(x1, y1, 0),
      ]);
      const l = new THREE.Line(g, boxMat);
      l.computeLineDistances();
      scene.add(l);
      disposables.push(g);
    };
    addBox(118.15, 24.35, 118.55, 24.56); // 金門
    addBox(119.85, 25.9, 120.05, 26.35); // 連江

    // 光點
    const tex = glowTexture();
    disposables.push(tex);
    const pos = new Float32Array(dots.length * 3);
    const col = new Float32Array(dots.length * 3);
    const size = new Float32Array(dots.length);
    const shadowPos = new Float32Array(dots.length * 3);
    dots.forEach((d, i) => {
      const c = d.row.schoolCode === focusSchoolCode ? FOCUS : LOW.clone().lerp(HIGH, d.t);
      pos.set([d.x, d.y, d.z], i * 3);
      shadowPos.set([d.x, d.y, 0.01], i * 3);
      col.set([c.r, c.g, c.b], i * 3);
      size[i] = (d.row.schoolCode === focusSchoolCode ? 1.0 : 0.5 + d.t * 0.45) * (d.approx ? 0.85 : 1);
    });
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    pg.setAttribute('color', new THREE.BufferAttribute(col, 3));
    pg.setAttribute('size', new THREE.BufferAttribute(size, 1));
    const pm = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, scale: { value: renderer.getPixelRatio() * H() * 0.9 } },
      vertexShader: `uniform float scale; attribute float size; varying vec3 vColor;
        void main(){ vColor = color; vec4 mv = modelViewMatrix * vec4(position,1.0);
          gl_PointSize = size * scale / -mv.z * 1.1; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D map; varying vec3 vColor;
        void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vColor * t.a * 1.25, t.a); }`,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const points = new THREE.Points(pg, pm);
    scene.add(points);
    // 地面上的淡影子，讓人看得出光點浮在哪個位置
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(shadowPos, 3));
    const sm = new THREE.PointsMaterial({ color: '#5b8ad0', size: 0.035, transparent: true, opacity: 0.5, depthWrite: false });
    scene.add(new THREE.Points(sg, sm));
    disposables.push(pg, pm, sg, sm);

    // 本校的脈動光圈
    const fi = dots.findIndex((d) => d.row.schoolCode === focusSchoolCode);
    let ring: THREE.Mesh | null = null;
    if (fi >= 0) {
      const rg = new THREE.RingGeometry(0.07, 0.09, 48);
      const rm = new THREE.MeshBasicMaterial({ color: FOCUS, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false });
      ring = new THREE.Mesh(rg, rm);
      ring.position.set(dots[fi].x, dots[fi].y, 0.015);
      scene.add(ring);
      disposables.push(rg, rm);
    }

    // 滑鼠：找螢幕上最近的光點（比射線好點）
    const v = new THREE.Vector3();
    const screenOf = (d: Dot) => {
      v.set(d.x, d.y, d.z).project(camera);
      const r = renderer.domElement.getBoundingClientRect();
      return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
    };
    const onMove = (e: PointerEvent) => {
      let best: Dot | null = null;
      let bd = 18 * 18;
      for (const d of dots) {
        const s = screenOf(d);
        const dd = (s.x - e.clientX) ** 2 + (s.y - e.clientY) ** 2;
        if (dd < bd) {
          bd = dd;
          best = d;
        }
      }
      setHover(best ? { dot: best, x: e.clientX, y: e.clientY } : null);
      renderer.domElement.style.cursor = best ? 'pointer' : 'grab';
    };
    const onLeave = () => setHover(null);
    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('pointerleave', onLeave);

    const ro = new ResizeObserver(() => {
      renderer.setSize(W(), H());
      camera.aspect = W() / H();
      camera.updateProjectionMatrix();
      pm.uniforms.scale.value = renderer.getPixelRatio() * H() * 0.9;
    });
    ro.observe(mount);

    const t0 = performance.now();
    let lastLabel = '';
    renderer.setAnimationLoop(() => {
      controls.update();
      if (ring) {
        const k = (((performance.now() - t0) / 1000) % 2) / 2;
        ring.scale.setScalar(1 + k * 2.2);
        (ring.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - k);
      }
      renderer.render(scene, camera);
      if (fi >= 0) {
        const s = screenOf(dots[fi]);
        const r = mount.getBoundingClientRect();
        const lx = Math.round(s.x - r.left);
        const ly = Math.round(s.y - r.top);
        const key = `${lx},${ly}`;
        if (key !== lastLabel) {
          lastLabel = key;
          setFocusLabel({ x: lx, y: ly });
        }
      }
    });

    return () => {
      renderer.setAnimationLoop(null);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerleave', onLeave);
      controls.dispose();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      mount.removeChild(renderer.domElement);
      apiRef.current = null;
    };
  }, [dots, focusSchoolCode]);

  const focusDot = dots.find((d) => d.row.schoolCode === focusSchoolCode);
  const wrapper = isFullscreen ? 'fixed inset-0 z-[60] bg-[#0b1526]' : 'relative h-[560px] overflow-hidden rounded-xl bg-[#0b1526]';
  const btn = 'inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-1.5 text-[14px] text-white/90 backdrop-blur hover:bg-white/20';
  const low = `#${LOW.getHexString()}`;
  const high = `#${HIGH.getHexString()}`;

  return (
    <div className={wrapper}>
      {glError ? (
        <Glow2D dots={dots} focusCode={focusSchoolCode} onHover={setHover} onFocusPos={setFocusLabel} />
      ) : (
        <div ref={mountRef} className="h-full w-full" />
      )}
      {!coords && <div className="absolute inset-0 flex items-center justify-center text-[15px] text-white/70">載入地圖中…</div>}

      {/* 左上：說明與圖例 */}
      <div className="pointer-events-none absolute left-4 top-4 max-w-[340px] rounded-xl border border-white/10 bg-[#0b1526]/75 px-4 py-3 text-white backdrop-blur">
        <div className="text-[14px] text-white/60">{year} 學年度・{peerGroupLabel}・{dots.length} 校</div>
        <div className="mt-0.5 text-[16px] font-bold">{metricCol?.name}</div>
        <div className="mt-2 flex items-center gap-2 text-[13px] text-white/75">
          <span className="tabular-nums">{fmt(lo)}</span>
          <span className="h-2 w-28 rounded-full" style={{ background: `linear-gradient(90deg, ${low}, ${high})` }} />
          <span className="tabular-nums">{fmt(hi)}</span>
        </div>
        <div className="mt-1 text-[12.5px] text-white/55">越亮、越大、浮得越高 = 排名越前面</div>
      </div>

      {/* 右上：操作 */}
      <div className="absolute right-4 top-4 flex gap-2">
        {!glError && (
          <>
            <button type="button" className={btn} onClick={() => apiRef.current?.reset(false)}>
              <RotateCcw className="h-4 w-4" /> 斜視
            </button>
            <button type="button" className={btn} onClick={() => apiRef.current?.reset(true)}>
              俯視
            </button>
          </>
        )}
        <button type="button" className={btn} onClick={onToggleFullscreen}>
          {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          {isFullscreen ? '離開全螢幕' : '全螢幕'}
        </button>
      </div>

      {/* 本校標籤 */}
      {focusDot && focusLabel && (
        <div className="pointer-events-none absolute -translate-x-1/2 whitespace-nowrap rounded-md bg-[#ff9a3c] px-2 py-0.5 text-[13.5px] font-bold text-[#1a1206] shadow-lg"
          style={{ left: focusLabel.x, top: focusLabel.y - 34 }}>
          ★ {focusDot.row.schoolName.replace(/^.*學校財團法人/, '')} {fmt(focusDot.row.value)}
        </div>
      )}

      {/* 下方註記 */}
      <div className="pointer-events-none absolute bottom-3 left-4 right-4 text-[12px] text-white/45">
        {glError ? '簡易 2D 版（這個瀏覽器沒開 WebGL）｜' : '拖曳旋轉・滾輪縮放・右鍵平移｜'}金門、連江已移近本島（虛線框）｜學校位置：Wikidata
        {approxCount > 0 ? `；${approxCount} 校無座標，以縣市中心附近概略標示` : ''}｜底圖：taiwan-atlas
      </div>

      {hover && (
        <div className="pointer-events-none fixed z-[70] rounded-lg border border-white/15 bg-[#0f1d33]/95 px-3 py-2 text-[14px] text-white shadow-xl"
          style={{ left: hover.x + 14, top: hover.y + 12 }}>
          <div className="font-bold">{hover.dot.row.schoolName.replace(/^.*學校財團法人/, '')}{hover.dot.row.deptNames ? `｜${hover.dot.row.deptNames}` : ''}</div>
          <div className="mt-0.5 text-[15px] tabular-nums" style={{ color: hover.dot.row.schoolCode === focusSchoolCode ? '#ff9a3c' : high }}>
            {fmt(hover.dot.row.value)}
          </div>
          <div className="text-[12.5px] text-white/55">
            {hover.dot.row.city}・{hover.dot.row.ownership}
            {hover.dot.approx ? '・位置為概略' : ''}
          </div>
        </div>
      )}
    </div>
  );
}
