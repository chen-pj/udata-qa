import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ChevronDown, ChevronUp, Maximize2, Minimize2, RotateCcw } from 'lucide-react';
import type { CatalogColumn, SchoolMetricRow } from '../types';
import { formatMetricValue } from '../utils/catalogUtils';

interface ThreeSceneViewProps {
  rows: SchoolMetricRow[];
  metricCol: CatalogColumn | null;
  secondaryCol: CatalogColumn | null;
  year: string | number;
  peerGroupLabel: string;
  focusSchoolCode: string;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
}

type CameraPreset = 'overview' | 'top' | 'focus_thu';

const _vec3 = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _color = new THREE.Color();

function createDialCanvasTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f2efe9';
  ctx.fillRect(0, 0, size, size);

  const cx = size / 2;
  const cy = size / 2;

  // Subtle architectural grid
  ctx.strokeStyle = 'rgba(31, 51, 80, 0.08)';
  ctx.lineWidth = 1;
  const step = size / 16;
  for (let i = 0; i <= 16; i++) {
    const p = i * step;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  // Concentric calibration rings
  const radii = [120, 220, 320, 420];
  radii.forEach((r, idx) => {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = idx === 3 ? 'rgba(201, 165, 76, 0.45)' : 'rgba(127, 156, 140, 0.35)';
    ctx.lineWidth = idx === 3 ? 3 : 1.5;
    ctx.stroke();
  });

  // Radial degree ticks
  for (let deg = 0; deg < 360; deg += 15) {
    const rad = (deg * Math.PI) / 180;
    const r0 = deg % 45 === 0 ? 402 : 410;
    const r1 = 420;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(rad) * r0, cy + Math.sin(rad) * r0);
    ctx.lineTo(cx + Math.cos(rad) * r1, cy + Math.sin(rad) * r1);
    ctx.strokeStyle = 'rgba(31, 51, 80, 0.35)';
    ctx.lineWidth = deg % 45 === 0 ? 2.5 : 1.2;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(
    size / 2,
    size / 2,
    4,
    size / 2,
    size / 2,
    size / 2,
  );
  grad.addColorStop(0, 'rgba(31, 51, 80, 0.42)');
  grad.addColorStop(0.55, 'rgba(31, 51, 80, 0.14)');
  grad.addColorStop(1, 'rgba(31, 51, 80, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCompositePlinth(
  dialTexture: THREE.CanvasTexture,
  shadowTexture: THREE.CanvasTexture,
): { group: THREE.Group; disposables: { dispose: () => void }[] } {
  const group = new THREE.Group();
  const disposables: { dispose: () => void }[] = [];

  // Part 1: Primary lower architectural base slab
  const baseGeo = new THREE.CylinderGeometry(16.2, 16.8, 0.6, 64);
  const baseMat = new THREE.MeshStandardMaterial({
    color: 0xe6e1d7,
    roughness: 0.85,
    metalness: 0.04,
  });
  const baseMesh = new THREE.Mesh(baseGeo, baseMat);
  baseMesh.position.y = -0.32;
  baseMesh.receiveShadow = true;
  group.add(baseMesh);

  // Part 2: Upper calibrated datum deck
  const deckGeo = new THREE.CylinderGeometry(15.2, 15.5, 0.18, 64);
  const deckMat = new THREE.MeshStandardMaterial({
    map: dialTexture,
    roughness: 0.72,
    metalness: 0.06,
  });
  const deckMesh = new THREE.Mesh(deckGeo, deckMat);
  deckMesh.position.y = -0.09;
  deckMesh.receiveShadow = true;
  group.add(deckMesh);

  // Part 3: Brushed gold outer bezel ring
  const rimGeo = new THREE.TorusGeometry(15.25, 0.12, 16, 96);
  rimGeo.rotateX(Math.PI / 2);
  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xc9a54c,
    roughness: 0.24,
    metalness: 0.88,
  });
  const rimMesh = new THREE.Mesh(rimGeo, brassMat);
  rimMesh.position.y = 0.02;
  group.add(rimMesh);

  // Part 4: Inner sage coordinate ring
  const innerRingGeo = new THREE.TorusGeometry(8.2, 0.05, 12, 72);
  innerRingGeo.rotateX(Math.PI / 2);
  const sageMat = new THREE.MeshStandardMaterial({
    color: 0x7f9c8c,
    roughness: 0.45,
    metalness: 0.35,
  });
  const innerRing = new THREE.Mesh(innerRingGeo, sageMat);
  innerRing.position.y = 0.03;
  group.add(innerRing);

  // Part 5: 4 Cardinal anchor markers
  const markerGeo = new THREE.BoxGeometry(0.45, 0.14, 1.1);
  const navyMat = new THREE.MeshStandardMaterial({
    color: 0x1f3350,
    roughness: 0.38,
    metalness: 0.55,
  });
  for (let i = 0; i < 4; i++) {
    const angle = (i * Math.PI) / 2;
    const marker = new THREE.Mesh(markerGeo, navyMat);
    marker.position.set(Math.cos(angle) * 15.2, 0.08, Math.sin(angle) * 15.2);
    marker.rotation.y = -angle + Math.PI / 2;
    group.add(marker);
  }

  // Part 6: Soft contact shadow disc under plinth
  const floorShadowGeo = new THREE.PlaneGeometry(38, 38);
  floorShadowGeo.rotateX(-Math.PI / 2);
  const floorShadowMat = new THREE.MeshBasicMaterial({
    map: shadowTexture,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  const floorShadow = new THREE.Mesh(floorShadowGeo, floorShadowMat);
  floorShadow.position.y = -0.63;
  group.add(floorShadow);

  disposables.push(
    baseGeo,
    baseMat,
    deckGeo,
    deckMat,
    rimGeo,
    brassMat,
    innerRingGeo,
    sageMat,
    markerGeo,
    navyMat,
    floorShadowGeo,
    floorShadowMat,
  );

  return { group, disposables };
}

function createCompositeFocusMonument(
  height: number,
  colorHex: number,
  isSoftwareGl: boolean,
  shadowTexture: THREE.CanvasTexture,
): { group: THREE.Group; disposables: { dispose: () => void }[] } {
  const group = new THREE.Group();
  const disposables: { dispose: () => void }[] = [];
  const safeHeight = Math.max(0.9, height);

  // Part 1: Contact shadow plane at y = 0.01
  const cShadowGeo = new THREE.PlaneGeometry(1.9, 1.9);
  cShadowGeo.rotateX(-Math.PI / 2);
  const cShadowMat = new THREE.MeshBasicMaterial({
    map: shadowTexture,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
  });
  const cShadow = new THREE.Mesh(cShadowGeo, cShadowMat);
  cShadow.position.y = 0.015;
  group.add(cShadow);

  // Part 2: Beveled octagonal plinth base (extruded)
  const octShape = new THREE.Shape();
  const r = 0.56;
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4 + Math.PI / 8;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) octShape.moveTo(x, y);
    else octShape.lineTo(x, y);
  }
  octShape.closePath();

  const plinthGeo = new THREE.ExtrudeGeometry(octShape, {
    depth: 0.2,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.04,
    bevelSegments: 2,
  });
  plinthGeo.rotateX(-Math.PI / 2);
  const plinthMat = new THREE.MeshStandardMaterial({
    color: 0x1f3350,
    roughness: 0.42,
    metalness: 0.45,
  });
  const plinthMesh = new THREE.Mesh(plinthGeo, plinthMat);
  plinthMesh.position.y = 0.04;
  plinthMesh.castShadow = !isSoftwareGl;
  plinthMesh.receiveShadow = true;
  group.add(plinthMesh);

  // Part 3: Primary tapered datum column
  const shaftH = Math.max(0.5, safeHeight - 0.5);
  const shaftGeo = new THREE.CylinderGeometry(0.28, 0.38, shaftH, 8);
  const shaftMat = new THREE.MeshStandardMaterial({
    color: colorHex,
    roughness: 0.34,
    metalness: 0.12,
  });
  const shaftMesh = new THREE.Mesh(shaftGeo, shaftMat);
  shaftMesh.position.y = 0.24 + shaftH / 2;
  shaftMesh.castShadow = !isSoftwareGl;
  shaftMesh.receiveShadow = true;
  group.add(shaftMesh);

  // Part 4: Brushed gold collar ring near top
  const collarGeo = new THREE.TorusGeometry(0.31, 0.045, 12, 32);
  collarGeo.rotateX(Math.PI / 2);
  const collarMat = new THREE.MeshStandardMaterial({
    color: 0xc9a54c,
    roughness: 0.18,
    metalness: 0.92,
  });
  const collarMesh = new THREE.Mesh(collarGeo, collarMat);
  collarMesh.position.y = 0.24 + shaftH;
  group.add(collarMesh);

  // Part 5: Physical crystal/lantern crown cap
  const crownGeo = new THREE.LatheGeometry(
    [
      new THREE.Vector2(0, 0),
      new THREE.Vector2(0.29, 0.02),
      new THREE.Vector2(0.22, 0.22),
      new THREE.Vector2(0.0, 0.38),
    ],
    24,
  );
  const crownMat = new THREE.MeshPhysicalMaterial({
    color: 0xfff6e5,
    roughness: 0.12,
    metalness: 0.05,
    transmission: isSoftwareGl ? 0 : 0.72,
    transparent: true,
    opacity: isSoftwareGl ? 0.55 : 1,
    ior: 1.52,
    thickness: 0.4,
    clearcoat: 1.0,
  });
  const crownMesh = new THREE.Mesh(crownGeo, crownMat);
  crownMesh.position.y = 0.24 + shaftH + 0.02;
  group.add(crownMesh);

  disposables.push(
    cShadowGeo,
    cShadowMat,
    plinthGeo,
    plinthMat,
    shaftGeo,
    shaftMat,
    collarGeo,
    collarMat,
    crownGeo,
    crownMat,
  );

  return { group, disposables };
}

export const ThreeSceneView: React.FC<ThreeSceneViewProps> = ({
  rows,
  metricCol,
  secondaryCol,
  year,
  peerGroupLabel,
  focusSchoolCode,
  isFullscreen,
  onToggleFullscreen,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [layoutMode, setLayoutMode] = useState<'spiral' | 'scatter'>('spiral');
  const [hovered, setHovered] = useState<{
    row: SchoolMetricRow;
    rank: number;
    x: number;
    y: number;
  } | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  const presetTriggerRef = useRef<{ preset: CameraPreset; seq: number }>({
    preset: 'overview',
    seq: 0,
  });
  const [presetSeq, setPresetSeq] = useState(0);

  const rowsWithLayout = useMemo(() => {
    if (rows.length === 0) return [];
    const sorted = [...rows].sort((a, b) => b.value - a.value);
    const maxVal = Math.max(...sorted.map((r) => r.value), 1e-6);
    const minVal = Math.min(...sorted.map((r) => r.value));
    const range = Math.max(maxVal - minVal, 1e-6);

    const hasSec =
      layoutMode === 'scatter' &&
      secondaryCol !== null &&
      sorted.some((r) => r.secondaryValue !== undefined);

    const secVals = hasSec
      ? sorted
          .map((r) => r.secondaryValue)
          .filter((v): v is number => v !== undefined)
      : [];
    const secMin = secVals.length ? Math.min(...secVals) : 0;
    const secMax = secVals.length ? Math.max(...secVals) : 1;
    const secRange = Math.max(secMax - secMin, 1e-6);

    return sorted.map((row, idx) => {
      const normY =
        minVal >= 0 && minVal / maxVal > 0.7
          ? 0.2 + ((row.value - minVal) / range) * 0.8
          : Math.max(0.08, (row.value - Math.min(0, minVal)) / (maxVal - Math.min(0, minVal)));
      const height = 0.6 + normY * 6.8;

      let x = 0;
      let z = 0;
      if (hasSec && row.secondaryValue !== undefined) {
        const nx = (row.secondaryValue - secMin) / secRange - 0.5;
        const nz = (row.value - minVal) / range - 0.5;
        x = nx * 20;
        z = -nz * 20;
      } else {
        // Golden-angle concentric rank distribution so higher rank sits closer to center
        const t = sorted.length > 1 ? idx / (sorted.length - 1) : 0;
        const radius = 2.4 + Math.sqrt(t) * 10.6;
        const angle = idx * 2.399963229728653;
        x = Math.cos(angle) * radius;
        z = Math.sin(angle) * radius;
      }

      return {
        row,
        rank: idx + 1,
        height,
        x,
        z,
      };
    });
  }, [rows, layoutMode, secondaryCol]);

  const thuEntry = useMemo(
    () =>
      rowsWithLayout.find((r) => r.row.isTunghai) ||
      rowsWithLayout.find((r) => r.row.schoolCode === focusSchoolCode) ||
      null,
    [rowsWithLayout, focusSchoolCode],
  );

  // Refs to keep Three.js callbacks fresh without tearing down WebGL canvas
  const dataRef = useRef(rowsWithLayout);
  dataRef.current = rowsWithLayout;

  const triggerPreset = (preset: CameraPreset) => {
    presetTriggerRef.current = { preset, seq: presetTriggerRef.current.seq + 1 };
    setPresetSeq((s) => s + 1);
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      const probe = document.createElement('canvas').getContext('webgl2');
      if (!probe) return true;
      const ext = probe.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
      const gpu = String(probe.getParameter(param));
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglError('瀏覽器無法初始化 WebGL 3D 繪圖環境。');
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(container.clientWidth || 800, container.clientHeight || 480);

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setWebglError('3D 繪圖環境暫時中斷，正在等待恢復。');
    };
    const handleContextRestored = () => {
      setWebglError(null);
      requestRender();
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf4f2ee);
    scene.fog = new THREE.FogExp2(0xf4f2ee, 0.0115);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envScene = new RoomEnvironment();
    const envTarget = pmremGenerator.fromScene(envScene, 0.04);
    scene.environment = envTarget.texture;
    pmremGenerator.dispose();

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 480;
    const camera = new THREE.PerspectiveCamera(44, width / height, 0.1, 180);
    camera.position.set(17, 13.5, 19);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.minDistance = 6;
    controls.maxDistance = 48;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.target.set(0, 2.2, 0);
    controls.update();

    // 3-Point Warm/Cool Lighting Rig
    const hemiLight = new THREE.HemisphereLight(0xdbe9f6, 0x8e8679, 0.78);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff1dc, 1.55);
    keyLight.position.set(18, 26, 16);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.width = 2048;
    keyLight.shadow.mapSize.height = 2048;
    keyLight.shadow.camera.near = 2;
    keyLight.shadow.camera.far = 75;
    keyLight.shadow.camera.left = -22;
    keyLight.shadow.camera.right = 22;
    keyLight.shadow.camera.top = 22;
    keyLight.shadow.camera.bottom = -22;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xc2d9f2, 0.55);
    rimLight.position.set(-18, 14, -16);
    scene.add(rimLight);

    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const dialTex = createDialCanvasTexture(maxAniso);
    const shadowTex = createContactShadowTexture();

    const { group: plinthGroup, disposables: plinthDisposables } = createCompositePlinth(
      dialTex,
      shadowTex,
    );
    scene.add(plinthGroup);

    const dataGroup = new THREE.Group();
    scene.add(dataGroup);

    // Reusable column geometry & material for peer institutions
    const peerGeo = new THREE.CylinderGeometry(0.24, 0.3, 1, 12);
    peerGeo.translate(0, 0.5, 0);
    const peerMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.14,
    });

    let instancedPeers: THREE.InstancedMesh | null = null;
    let peerLookup: { row: SchoolMetricRow; rank: number }[] = [];
    let focusGroupDisposables: { dispose: () => void }[] = [];
    let focusCollider: THREE.Mesh | null = null;
    let focusEntryData: { row: SchoolMetricRow; rank: number } | null = null;

    // Camera transition state
    let transitionActive = false;
    const camTargetPos = new THREE.Vector3(17, 13.5, 19);
    const ctrlTargetPos = new THREE.Vector3(0, 2.2, 0);
    let lastTime = performance.now();

    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function requestRender() {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        if (disposed) return;
        renderDirty = false;
        const now = performance.now();
        const dt = Math.min((now - lastTime) / 1000, 0.1);
        lastTime = now;

        if (transitionActive) {
          const factor = 1 - Math.exp(-6.5 * dt);
          camera.position.lerp(camTargetPos, factor);
          controls.target.lerp(ctrlTargetPos, factor);
          if (
            camera.position.distanceTo(camTargetPos) < 0.04 &&
            controls.target.distanceTo(ctrlTargetPos) < 0.04
          ) {
            camera.position.copy(camTargetPos);
            controls.target.copy(ctrlTargetPos);
            transitionActive = false;
          } else {
            renderDirty = true;
          }
        }

        controls.update();
        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    const rebuildSceneData = () => {
      // Clear previous data meshes
      while (dataGroup.children.length > 0) {
        dataGroup.remove(dataGroup.children[0]);
      }
      focusGroupDisposables.forEach((d) => d.dispose());
      focusGroupDisposables = [];
      instancedPeers = null;
      focusCollider = null;
      peerLookup = [];
      focusEntryData = null;

      const items = dataRef.current;
      if (items.length === 0) {
        requestRender();
        return;
      }

      const focusItem =
        items.find((it) => it.row.isTunghai) ||
        items.find((it) => it.row.isFocus) ||
        null;
      const peerItems = items.filter((it) => it !== focusItem);

      if (peerItems.length > 0) {
        instancedPeers = new THREE.InstancedMesh(peerGeo, peerMat, peerItems.length);
        instancedPeers.castShadow = !isSoftwareGl;
        instancedPeers.receiveShadow = true;
        instancedPeers.layers.enable(1);

        peerItems.forEach((item, i) => {
          _vec3.set(item.x, 0, item.z);
          _quat.identity();
          _scale.set(1, item.height, 1);
          _mat4.compose(_vec3, _quat, _scale);
          instancedPeers!.setMatrixAt(i, _mat4);
          _color.setHex(item.row.isFocus ? 0xc9a54c : 0x2f80ed);
          instancedPeers!.setColorAt(i, _color);
          peerLookup.push({ row: item.row, rank: item.rank });
        });

        instancedPeers.instanceMatrix.needsUpdate = true;
        if (instancedPeers.instanceColor) {
          instancedPeers.instanceColor.needsUpdate = true;
        }
        instancedPeers.computeBoundingSphere();
        dataGroup.add(instancedPeers);
      }

      if (focusItem) {
        const monColor = focusItem.row.isTunghai ? 0xe07a2e : 0xc9a54c;
        const { group: monGroup, disposables } = createCompositeFocusMonument(
          focusItem.height,
          monColor,
          isSoftwareGl,
          shadowTex,
        );
        monGroup.position.set(focusItem.x, 0, focusItem.z);
        dataGroup.add(monGroup);
        focusGroupDisposables = disposables;

        // Invisible simplified proxy for clean raycasting
        const colGeo = new THREE.CylinderGeometry(0.6, 0.6, focusItem.height + 0.5, 8);
        colGeo.translate(0, (focusItem.height + 0.5) / 2, 0);
        const colMat = new THREE.MeshBasicMaterial({ visible: false });
        focusCollider = new THREE.Mesh(colGeo, colMat);
        focusCollider.position.set(focusItem.x, 0, focusItem.z);
        focusCollider.layers.set(1);
        dataGroup.add(focusCollider);
        focusGroupDisposables.push(colGeo, colMat);
        focusEntryData = { row: focusItem.row, rank: focusItem.rank };
      }

      requestRender();
    };

    // Store rebuild hook on container element dataset/property
    (container as unknown as { __rebuild?: () => void }).__rebuild = rebuildSceneData;
    (
      container as unknown as { __applyPreset?: (p: CameraPreset) => void }
    ).__applyPreset = (preset: CameraPreset) => {
      if (preset === 'overview') {
        camTargetPos.set(17, 13.5, 19);
        ctrlTargetPos.set(0, 2.2, 0);
      } else if (preset === 'top') {
        camTargetPos.set(0.01, 29, 4.5);
        ctrlTargetPos.set(0, 0, 0);
      } else if (preset === 'focus_thu') {
        const focus =
          dataRef.current.find((d) => d.row.isTunghai) ||
          dataRef.current.find((d) => d.row.isFocus);
        if (focus) {
          camTargetPos.set(focus.x + 6.5, focus.height + 4.5, focus.z + 7.5);
          ctrlTargetPos.set(focus.x, focus.height * 0.55, focus.z);
        }
      }
      transitionActive = true;
      lastTime = performance.now();
      requestRender();
    };

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    rebuildSceneData();

    const onControlChange = () => requestRender();
    const onControlStart = () => {
      transitionActive = false;
    };
    controls.addEventListener('change', onControlChange);
    controls.addEventListener('start', onControlStart);

    // Raycasting on layer 1 (throttled)
    const raycaster = new THREE.Raycaster();
    raycaster.layers.set(1);
    const pointer = new THREE.Vector2();
    let lastCast = 0;

    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastCast < 45) return;
      lastCast = now;

      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const targets: THREE.Object3D[] = [];
      if (focusCollider) targets.push(focusCollider);
      if (instancedPeers) targets.push(instancedPeers);
      if (targets.length === 0) return;

      const hits = raycaster.intersectObjects(targets, false);
      if (hits.length > 0) {
        const hit = hits[0];
        if (hit.object === focusCollider && focusEntryData) {
          renderer.domElement.style.cursor = 'pointer';
          setHovered({
            row: focusEntryData.row,
            rank: focusEntryData.rank,
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
          });
          return;
        }
        if (
          hit.object === instancedPeers &&
          hit.instanceId !== undefined &&
          peerLookup[hit.instanceId]
        ) {
          renderer.domElement.style.cursor = 'pointer';
          setHovered({
            row: peerLookup[hit.instanceId].row,
            rank: peerLookup[hit.instanceId].rank,
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
          });
          return;
        }
      }

      renderer.domElement.style.cursor = 'grab';
      setHovered(null);
    };

    const onPointerLeave = () => {
      setHovered(null);
      renderer.domElement.style.cursor = 'grab';
    };

    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);

    const resizeObserver = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w <= 0 || h <= 0) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    });
    resizeObserver.observe(container);

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      controls.removeEventListener('change', onControlChange);
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);

      focusGroupDisposables.forEach((d) => d.dispose());
      plinthDisposables.forEach((d) => d.dispose());
      peerGeo.dispose();
      peerMat.dispose();
      dialTex.dispose();
      shadowTex.dispose();
      envTarget.dispose();
      renderer.dispose();
    };
  }, []);

  // Trigger scene data rebuild without tearing down canvas
  useEffect(() => {
    const container = mountRef.current as
      | (HTMLDivElement & { __rebuild?: () => void })
      | null;
    if (container && container.__rebuild) {
      container.__rebuild();
    }
  }, [rowsWithLayout]);

  // Trigger camera preset smoothly
  useEffect(() => {
    if (presetSeq === 0) return;
    const container = mountRef.current as
      | (HTMLDivElement & { __applyPreset?: (p: CameraPreset) => void })
      | null;
    if (container && container.__applyPreset) {
      container.__applyPreset(presetTriggerRef.current.preset);
    }
  }, [presetSeq]);

  const wrapperClass = isFullscreen
    ? 'fixed inset-0 z-50 w-screen h-screen bg-[#f4f2ee]'
    : 'relative w-full h-[460px] rounded-xl overflow-hidden border border-[#e5e1d8] bg-[#f4f2ee]';

  return (
    <div className={wrapperClass}>
      {/* Isolated WebGL canvas container */}
      <div ref={mountRef} className="w-full h-full" />

      {webglError && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#f4f2ee] p-6 text-center">
          <p className="text-sm text-[#1f3350]">{webglError}</p>
        </div>
      )}

      {/* Top-Left Minimal Legend Overlay (no backdrop-filter over WebGL) */}
      <div className="pointer-events-none absolute top-3 left-3 flex flex-wrap items-center gap-3 rounded-lg border border-[#e5e1d8] bg-[#ffffffeb] px-3 py-2 text-xs text-[#1f2937] shadow-sm">
        <span className="font-semibold text-[#1f3350]">
          {year} 學年度 · {peerGroupLabel}（{rowsWithLayout.length} 校）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[#e07a2e]" />
          東海大學
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[#2f80ed]" />
          比較學校
        </span>
        {thuEntry && (
          <span className="tabular-nums font-medium text-[#e07a2e]">
            第 {thuEntry.rank} 名 · {formatMetricValue(thuEntry.row.value, metricCol ?? undefined)}
          </span>
        )}
      </div>

      {/* Top-Right Fullscreen Toggle */}
      <button
        type="button"
        onClick={onToggleFullscreen}
        className="absolute top-3 right-3 inline-flex items-center gap-1.5 rounded-lg border border-[#e5e1d8] bg-[#fffffff0] px-3 py-2 text-xs font-medium text-[#1f3350] shadow-sm transition-colors hover:bg-[#1f3350] hover:text-white whitespace-nowrap shrink-0"
      >
        {isFullscreen ? (
          <>
            <Minimize2 className="h-3.5 w-3.5" />
            退出全螢幕
          </>
        ) : (
          <>
            <Maximize2 className="h-3.5 w-3.5" />
            全螢幕 3D
          </>
        )}
      </button>

      {/* Raycast Hover Tooltip */}
      {hovered && (
        <div
          className="pointer-events-none absolute z-20 rounded-lg border border-[#e5e1d8] bg-[#fffffffa] px-3 py-2 text-xs shadow-md"
          style={{
            left: Math.min(hovered.x + 14, (mountRef.current?.clientWidth || 600) - 210),
            top: Math.max(12, hovered.y - 54),
          }}
        >
          <div className="font-semibold text-[#1f3350]">
            {hovered.row.schoolName}
            {hovered.row.isTunghai ? '（東海）' : ''}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[#475569] tabular-nums">
            <span>第 {hovered.rank} 名</span>
            <span>·</span>
            <span
              className="font-semibold"
              style={{ color: hovered.row.isTunghai ? '#e07a2e' : '#2f80ed' }}
            >
              {formatMetricValue(hovered.row.value, metricCol ?? undefined)}
            </span>
          </div>
          {secondaryCol && hovered.row.secondaryValue !== undefined && (
            <div className="mt-0.5 text-[12.5px] text-[#64748b] tabular-nums">
              {secondaryCol.name}：{formatMetricValue(hovered.row.secondaryValue, secondaryCol)}
            </div>
          )}
        </div>
      )}

      {/* Empty data prompt inside 3D stage */}
      {rowsWithLayout.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="rounded-lg border border-[#e5e1d8] bg-[#fffffff0] px-4 py-2.5 text-xs text-[#64748b] shadow-sm">
            載入報表資料後，各校指標將呈現於 3D 座標舞台
          </div>
        </div>
      )}

      {/* Collapsible Bottom Control Dock (solid/rgba, no backdrop-filter, <= 15% height) */}
      <div className="pointer-events-auto absolute bottom-3 left-1/2 -translate-x-1/2 flex flex-col items-center max-w-[94%]">
        <button
          type="button"
          onClick={() => setDockCollapsed((v) => !v)}
          className="mb-1 inline-flex items-center gap-1 rounded-t-lg border border-[#e5e1d8] bg-[#fffffff2] px-3 py-1 text-[12.5px] font-medium text-[#1f3350] shadow-sm hover:bg-[#f4f2ee] whitespace-nowrap"
        >
          {dockCollapsed ? (
            <>
              <ChevronUp className="h-3 w-3" />
              展開 3D 控制列
            </>
          ) : (
            <>
              <ChevronDown className="h-3 w-3" />
              收合控制列
            </>
          )}
        </button>

        {!dockCollapsed && (
          <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-[#e5e1d8] bg-[#fffffff2] px-3 py-2 shadow-md">
            <div className="flex items-center gap-1 rounded-lg bg-[#f4f2ee] p-0.5">
              <button
                type="button"
                onClick={() => setLayoutMode('spiral')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  layoutMode === 'spiral'
                    ? 'bg-white text-[#1f3350] shadow-xs'
                    : 'text-[#64748b] hover:text-[#1f3350]'
                }`}
              >
                環形排名分布
              </button>
              <button
                type="button"
                disabled={!secondaryCol}
                onClick={() => setLayoutMode('scatter')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  !secondaryCol
                    ? 'cursor-not-allowed text-[#94a3b8]'
                    : layoutMode === 'scatter'
                      ? 'bg-white text-[#1f3350] shadow-xs'
                      : 'text-[#64748b] hover:text-[#1f3350]'
                }`}
              >
                雙指標平面定位
              </button>
            </div>

            <div className="h-4 w-px bg-[#e5e1d8]" />

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => triggerPreset('overview')}
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-[#1f3350] hover:bg-[#f4f2ee] whitespace-nowrap"
              >
                <RotateCcw className="h-3 w-3" />
                預設斜視
              </button>
              <button
                type="button"
                onClick={() => triggerPreset('top')}
                className="rounded-md px-2.5 py-1 text-xs font-medium text-[#1f3350] hover:bg-[#f4f2ee] whitespace-nowrap"
              >
                俯瞰全景
              </button>
              <button
                type="button"
                disabled={!thuEntry}
                onClick={() => triggerPreset('focus_thu')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                  thuEntry
                    ? 'bg-[#e07a2e]/12 text-[#e07a2e] hover:bg-[#e07a2e]/20'
                    : 'cursor-not-allowed text-[#94a3b8]'
                }`}
              >
                聚焦東海
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
