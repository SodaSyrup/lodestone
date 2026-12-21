import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { BlockModelElement, BlockModelPart, ResolvedBlockModel } from "@lodestone/protocol";
import {
  AmbientLight, BoxGeometry, CanvasTexture, DirectionalLight, GridHelper, Group, Mesh, MeshBasicMaterial,
  MeshLambertMaterial, NearestFilter, PerspectiveCamera, PointLight, Scene, SRGBColorSpace, TextureLoader, Vector3, WebGLRenderer, type Texture,
} from "three";
import { AssetRevision } from "./visuals";

const quarterTurn = Math.PI / 2;
const initialOrbit = { pitch: 0.5, yaw: -0.65 };
const initialZoom = 1;
const faces = ["right", "left", "top", "bottom", "front", "back"] as const;

function texturePaths(id: string, lit: boolean) {
  const [namespace, name = namespace] = id.split(":");
  const prefix = `${id.includes(":") ? namespace : "minecraft"}:block/${name}`;
  return faces.map((face) => {
    const horizontal = face === "top" || face === "bottom";
    if (name === "furnace") {
      if (face === "front") return `${prefix}_front${lit ? "_on" : ""}`;
      return `${prefix}_${horizontal ? "top" : "side"}`;
    }
    if (horizontal && (name.endsWith("_log") || name.endsWith("_stem"))) return `${prefix}_top`;
    return prefix;
  });
}

function getAppearance(id: string) {
  if (id.includes("furnace")) return { color: "#777774", pattern: "furnace" };
  if (id.endsWith("_log") || id.endsWith("_stem")) return { color: "#725333", pattern: "wood" };
  if (id.includes("shaft")) return { color: "#9b9fa4", pattern: "metal" };
  let hue = 0;
  for (const char of id) hue = (hue * 31 + char.charCodeAt(0)) % 360;
  return { color: `hsl(${hue} 24% 46%)`, pattern: "stone" };
}

function paintFaces(id: string, lit: boolean, open: boolean, powered: boolean) {
  const { color, pattern } = getAppearance(id);
  return faces.map((face, index) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    const context = canvas.getContext("2d");
    if (!context) return canvas;
    const rect = (fill: string, x: number, y: number, width: number, height: number) => {
      context.fillStyle = fill;
      context.fillRect(x, y, width, height);
    };
    rect(color, 0, 0, 16, 16);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const grain = (x * 19 + y * 31 + x * y * 7 + index * 13) % 17;
        rect(grain < 8 ? `rgba(0,0,0,${grain / 45})` : `rgba(255,255,255,${(grain - 8) / 55})`, x, y, 1, 1);
      }
    }
    rect("#0004", 0, 15, 16, 1);
    rect("#fff2", 0, 0, 16, 1);
    if (pattern === "wood") {
      if (face === "top" || face === "bottom") {
        for (let ring = 1; ring < 8; ring++) {
          const size = 16 - ring * 2;
          rect(ring % 2 ? "#b88952" : "#c99e67", ring, ring, size, size);
        }
      } else {
        for (let stripe = 1; stripe < 16; stripe += 3) rect("#38271766", stripe, 0, 1, 16);
      }
    }
    if (pattern === "metal") {
      rect("#41484e", 1, 1, 14, 14);
      rect("#9ba5ab", 3, 3, 10, 10);
      rect("#535c65", 6, 6, 4, 4);
    }
    if (face === "front") {
      if (pattern === "furnace" || lit) {
        rect("#373635", 3, 3, 10, 3);
        rect(lit ? "#f47d27" : "#292725", 3, 9, 10, 5);
        if (lit) rect("#ffd66d", 5, 11, 6, 2);
      }
      if (open) rect("#222", 2, 6, 12, 3);
      if (powered) rect("#ed5746", 12, 2, 2, 2);
    }
    return canvas;
  });
}

function facingAngles(facing: string | undefined) {
  switch (facing) {
    case "east": return { x: 0, y: quarterTurn };
    case "south": return { x: 0, y: Math.PI };
    case "west": return { x: 0, y: -quarterTurn };
    case "up": return { x: -quarterTurn, y: 0 };
    case "down": return { x: quarterTurn, y: 0 };
    default: return { x: 0, y: 0 };
  }
}

// These directions and UV bases follow the vertex order in BoxGeometry.
const modelFaces = ["east", "west", "up", "down", "south", "north"] as const;
const faceNormals = [
  new Vector3(1, 0, 0), new Vector3(-1, 0, 0), new Vector3(0, 1, 0),
  new Vector3(0, -1, 0), new Vector3(0, 0, 1), new Vector3(0, 0, -1),
];
const faceRight = [
  new Vector3(0, 0, -1), new Vector3(0, 0, 1), new Vector3(1, 0, 0),
  new Vector3(1, 0, 0), new Vector3(1, 0, 0), new Vector3(-1, 0, 0),
];
const faceDown = [
  new Vector3(0, -1, 0), new Vector3(0, -1, 0), new Vector3(0, 0, 1),
  new Vector3(0, 0, -1), new Vector3(0, -1, 0), new Vector3(0, -1, 0),
];

function defaultUV({ from: [x1, y1, z1], to: [x2, y2, z2] }: BlockModelElement, face: typeof modelFaces[number]) {
  switch (face) {
    case "east": return [16 - z2, 16 - y2, 16 - z1, 16 - y1];
    case "west": return [z1, 16 - y2, z2, 16 - y1];
    case "up": return [x1, z1, x2, z2];
    case "down": return [x1, 16 - z2, x2, 16 - z1];
    case "south": return [x1, 16 - y2, x2, 16 - y1];
    case "north": return [16 - x2, 16 - y2, 16 - x1, 16 - y1];
  }
}

function modelPoint([x, y, z]: BlockModelElement["from"]) {
  return new Vector3(x / 16 - 0.5, y / 16 - 0.5, z / 16 - 0.5);
}

function modelPart(part: BlockModelPart, getMaterial: (path: string, tint: boolean, shade: boolean) => MeshLambertMaterial) {
  const group = new Group();
  // Blockstate rotations apply clockwise around X first, then Y.
  group.rotation.set(-part.x * Math.PI / 180, -part.y * Math.PI / 180, 0, "YXZ");
  for (const element of part.elements) {
    const from = modelPoint(element.from);
    const to = modelPoint(element.to);
    const size = to.clone().sub(from);
    const center = from.clone().add(to).multiplyScalar(0.5);
    const geometry = new BoxGeometry(size.x, size.y, size.z);
    const uv = geometry.getAttribute("uv");
    const materials: MeshLambertMaterial[] = [];
    geometry.groups = geometry.groups.filter((draw, index) => {
      const direction = modelFaces[index];
      const face = element.faces[direction];
      if (!face) return false;
      const [u1, v1, u2, v2] = face.uv ?? defaultUV(element, direction);
      const right = faceRight[index].clone().applyQuaternion(group.quaternion);
      const down = faceDown[index].clone().applyQuaternion(group.quaternion);
      const normal = faceNormals[index].clone().applyQuaternion(group.quaternion);
      const target = faceNormals.findIndex((axis) => axis.dot(normal) > 0.99);
      for (let corner = 0; corner < 4; corner++) {
        let u = corner % 2;
        let v = Math.floor(corner / 2);
        for (let turn = 0; turn < (face.rotation ?? 0); turn += 90) [u, v] = [v, 1 - u];
        u = (u1 + u * (u2 - u1)) / 16;
        v = (v1 + v * (v2 - v1)) / 16;
        if (part.uvlock && target >= 0) {
          const offset = right.clone().multiplyScalar(u - 0.5).addScaledVector(down, v - 0.5);
          u = offset.dot(faceRight[target]) + 0.5;
          v = offset.dot(faceDown[target]) + 0.5;
        }
        uv.setXY(index * 4 + corner, u, 1 - v);
      }
      draw.materialIndex = materials.length;
      materials.push(getMaterial(face.texture, (face.tintindex ?? -1) >= 0, element.shade !== false));
      return true;
    });

    const rotation = element.rotation;
    if (rotation) {
      const pivot = modelPoint(rotation.origin);
      const angle = rotation.angle * Math.PI / 180;
      geometry.translate(center.x - pivot.x, center.y - pivot.y, center.z - pivot.z);
      if (rotation.rescale && Math.abs(Math.cos(angle)) > 0.001) {
        const scale = 1 / Math.abs(Math.cos(angle));
        geometry.scale(rotation.axis === "x" ? 1 : scale, rotation.axis === "y" ? 1 : scale, rotation.axis === "z" ? 1 : scale);
      }
      if (rotation.axis === "x") geometry.rotateX(angle);
      if (rotation.axis === "y") geometry.rotateY(angle);
      if (rotation.axis === "z") geometry.rotateZ(angle);
      geometry.translate(pivot.x, pivot.y, pivot.z);
    } else {
      geometry.translate(center.x, center.y, center.z);
    }
    group.add(new Mesh(geometry, materials));
  }
  return group;
}

function createPreview(host: HTMLDivElement) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("webgl2", { alpha: true, antialias: true });
  if (!context) return;
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  const scene = new Scene();
  const camera = new PerspectiveCamera(35, 1, 0.1, 30);
  camera.position.z = 3.4;
  const orbit = new Group();
  const facing = new Group();
  const axis = new Group();
  scene.add(orbit);
  orbit.add(facing);
  const model = new Group();
  orbit.add(model);
  const grid = new GridHelper(3, 12, 0x8290a1, 0x4b5565);
  grid.position.y = -0.51;
  grid.visible = false;
  orbit.add(grid);
  facing.add(axis);
  scene.add(new AmbientLight(0xffffff, 1.35));
  const keyLight = new DirectionalLight(0xffffff, 1.5);
  keyLight.position.set(-3, 5, 4);
  scene.add(keyLight);
  const lamp = new PointLight(0xff9a41, 5, 4);
  lamp.position.set(0, 0, 0.85);
  facing.add(lamp);

  const geometry = new BoxGeometry(1, 1, 1);
  const materials = faces.map(() => new MeshLambertMaterial());
  axis.add(new Mesh(geometry, materials));
  const waterMaterial = new MeshBasicMaterial({ color: 0x448eff, transparent: true, opacity: 0.28, depthWrite: false });
  const water = new Mesh(geometry, waterMaterial);
  water.scale.setScalar(1.035);
  orbit.add(water);
  const render = () => renderer.render(scene, camera);
  let wireframe = false;
  function setWireframe() {
    materials.forEach((material) => { material.wireframe = wireframe; });
    model.traverse((object) => {
      if (object instanceof Mesh) {
        for (const material of object.material as MeshLambertMaterial[]) material.wireframe = wireframe;
      }
    });
  }
  const resize = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = host;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.position.z = 3.4 / Math.min(camera.aspect, 1);
    camera.updateProjectionMatrix();
    render();
  });
  host.append(renderer.domElement);
  resize.observe(host);
  return {
    canvas: renderer.domElement,
    render,
    showModel(parts?: Group, waterlogged = false) {
      model.clear();
      if (parts) model.add(parts);
      facing.visible = !parts;
      water.visible = !parts && waterlogged;
      setWireframe();
      render();
    },
    setControls(zoom: number, lines: boolean, showGrid: boolean) {
      camera.zoom = zoom;
      camera.updateProjectionMatrix();
      wireframe = lines;
      setWireframe();
      grid.visible = showGrid;
      render();
    },
    setTextures(textures: (Texture | null)[], lit: boolean) {
      materials.forEach((material, index) => {
        const texture = textures[index];
        material.map = texture;
        material.emissive.setHex(lit && faces[index] === "front" ? 0x9b4917 : 0x000000);
        material.emissiveMap = texture;
        material.needsUpdate = true;
      });
      lamp.visible = lit;
      render();
    },
    setPose(pose: typeof initialOrbit, direction: ReturnType<typeof facingAngles>, blockAxis: string | undefined) {
      orbit.rotation.set(pose.pitch, pose.yaw, 0, "YXZ");
      facing.rotation.set(direction.x, direction.y, 0);
      axis.rotation.set(blockAxis === "z" ? quarterTurn : 0, 0, blockAxis === "x" ? -quarterTurn : 0);
      render();
    },
    dispose() {
      resize.disconnect();
      materials.forEach((material) => material.dispose());
      geometry.dispose();
      waterMaterial.dispose();
      grid.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}

export default function BlockViewer3D({ id, state }: { id: string; state: Record<string, string> }) {
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [preview, setPreview] = useState<ReturnType<typeof createPreview>>();
  const [orbit, setOrbit] = useState(initialOrbit);
  const [auto, setAuto] = useState(false);
  const [zoom, setZoom] = useState(initialZoom);
  const currentZoom = useRef(initialZoom);
  const [zoomTarget, setZoomTarget] = useState(initialZoom);
  const [wireframe, setWireframe] = useState(false);
  const [grid, setGrid] = useState(false);
  const lit = state.lit === "true";
  const open = state.open === "true";
  const powered = state.powered === "true";
  const paths = useMemo(() => texturePaths(id, lit), [id, lit]);
  const revision = useContext(AssetRevision);
  const [backgrounds, setBackgrounds] = useState<(string | undefined)[]>([]);
  const direction = facingAngles(state.facing);
  const stateParam = Object.entries(state).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`).join(",");
  const { axis: blockAxis } = state;
  const waterlogged = state.waterlogged === "true";
  useEffect(() => {
    let next;
    try {
      next = createPreview(host.current!);
    } catch {
      return;
    }
    if (!next) return;
    const loseContext = () => setPreview(undefined);
    next.canvas.addEventListener("webglcontextlost", loseContext);
    setPreview(next);
    return () => {
      next.canvas.removeEventListener("webglcontextlost", loseContext);
      next.dispose();
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const parts = new Group();
    const modelMaterials = new Map<string, MeshLambertMaterial>();
    const textureLoads = new Map<string, Promise<Texture>>();
    const urls = new Set<string>();
    const textures = new Set<Texture>();
    const maps: (Texture | null)[] = faces.map(() => null);
    const images: (string | undefined)[] = faces.map(() => undefined);
    const loader = new TextureLoader();
    let fallback: HTMLCanvasElement[] | undefined;
    setBackgrounds(images);
    preview?.showModel(undefined, waterlogged);
    preview?.setTextures(maps, lit);

    function useTexture(texture: Texture) {
      texture.magFilter = NearestFilter;
      texture.minFilter = NearestFilter;
      texture.colorSpace = SRGBColorSpace;
      textures.add(texture);
      return texture;
    }

    async function load(path: string) {
      const response = await fetch(`/api/texture?${new URLSearchParams({ path, v: revision })}`, {
        signal: controller.signal,
      }).catch(() => undefined);
      if (controller.signal.aborted) return;
      const indexes = paths.flatMap((candidate, index) => candidate === path ? [index] : []);
      let url: string | undefined;
      let texture: Texture | undefined;
      if (response?.ok) {
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        urls.add(url);
        if (preview) texture = await loader.loadAsync(url).catch(() => undefined);
        if (controller.signal.aborted) {
          texture?.dispose();
          return;
        }
      }
      if (!url || (preview && !texture)) {
        fallback ??= paintFaces(id, lit, open, powered);
        for (const index of indexes) {
          images[index] = `url(${fallback[index].toDataURL()})`;
          if (preview) maps[index] = useTexture(new CanvasTexture(fallback[index]));
        }
      } else {
        if (texture) useTexture(texture);
        for (const index of indexes) {
          images[index] = `url(${url})`;
          maps[index] = texture ?? null;
        }
      }
      setBackgrounds([...images]);
      preview?.setTextures(maps, lit);
    }

    async function loadModel() {
      if (!preview) return;
      const response = await fetch(`/api/block-model?${new URLSearchParams({ block: id, state: stateParam, v: revision })}`, {
        signal: controller.signal,
      });
      if (!response.ok) return;
      const model: ResolvedBlockModel = await response.json();
      if (controller.signal.aborted || !model.parts.length) return;
      for (const part of model.parts) parts.add(modelPart(part, getMaterial));
      preview.showModel(parts);
      return true;
    }

    function getMaterial(path: string, tint: boolean, shade: boolean) {
      const key = JSON.stringify([path, tint, shade]);
      const existing = modelMaterials.get(key);
      if (existing) return existing;
      const material = new MeshLambertMaterial({
        color: tint ? 0x9aca78 : 0xffffff,
        alphaTest: 0.5,
        emissive: shade ? 0x000000 : 0x353535,
      });
      modelMaterials.set(key, material);
      let pending = textureLoads.get(path);
      if (!pending) {
        pending = loader.loadAsync(`/api/texture?${new URLSearchParams({ path, v: revision })}`).then((texture) => {
          if (controller.signal.aborted) texture.dispose();
          else useTexture(texture);
          return texture;
        });
        textureLoads.set(path, pending);
      }
      void pending.then((texture) => {
        if (controller.signal.aborted) return;
        material.map = texture;
        if (!shade) material.emissiveMap = texture;
        material.needsUpdate = true;
        preview?.render();
      }).catch(() => {
        if (controller.signal.aborted) return;
        material.color.setHex(0x92648d);
        preview?.render();
      });
      return material;
    }

    void loadModel().catch(() => false).then((loaded) => {
      if (loaded || controller.signal.aborted) return;
      for (const path of new Set(paths)) void load(path).catch(() => undefined);
    });
    return () => {
      controller.abort();
      parts.traverse((object) => {
        if (object instanceof Mesh) object.geometry.dispose();
      });
      modelMaterials.forEach((material) => material.dispose());
      textures.forEach((texture) => texture.dispose());
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [preview, paths, revision, id, lit, open, powered, stateParam, waterlogged]);
  useEffect(() => {
    preview?.setPose(orbit, { x: direction.x, y: direction.y }, blockAxis);
  }, [preview, orbit, direction.x, direction.y, blockAxis]);
  useEffect(() => { preview?.setControls(zoom, wireframe, grid); }, [preview, zoom, wireframe, grid]);
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 200 : 1;
      setZoomTarget((target) => Math.max(0.5, Math.min(3, target * Math.exp(-event.deltaY * units * 0.0015))));
    }
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, []);
  useEffect(() => {
    let frame: number;
    let last = performance.now();
    function tick(time: number) {
      const blend = 1 - Math.exp(-Math.max(0, Math.min(time - last, 50)) / 55);
      last = time;
      const remaining = zoomTarget - currentZoom.current;
      currentZoom.current = Math.abs(remaining) < 0.002 ? zoomTarget : currentZoom.current + remaining * blend;
      setZoom(currentZoom.current);
      if (currentZoom.current !== zoomTarget) frame = requestAnimationFrame(tick);
    }
    if (currentZoom.current === zoomTarget) return;
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [zoomTarget]);
  useEffect(() => {
    if (!auto) return;
    let last: number | undefined;
    let frame: number;
    function tick(time: number) {
      const elapsed = last === undefined ? 0 : Math.min(time - last, 50);
      last = time;
      setOrbit((pose) => ({ ...pose, yaw: (pose.yaw + elapsed * 0.0007) % (2 * Math.PI) }));
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [auto]);

  function rotate(x: number, y: number) {
    setOrbit((pose) => ({
      pitch: Math.max(-1.45, Math.min(1.45, pose.pitch + y)),
      yaw: (pose.yaw + x) % (2 * Math.PI),
    }));
  }

  return <section className="block-preview" aria-label="Block preview">
    <div className="block-stage" ref={stage} tabIndex={0} role="group" aria-label="Drag or use arrow keys to rotate. Scroll to zoom."
      onKeyDown={(event) => {
        const arrows: Record<string, [number, number]> = {
          ArrowLeft: [-0.15, 0], ArrowRight: [0.15, 0], ArrowUp: [0, -0.15], ArrowDown: [0, 0.15],
        };
        const delta = arrows[event.key];
        if (!delta) return;
        event.preventDefault();
        setAuto(false);
        rotate(...delta);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setAuto(false);
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start || start.id !== event.pointerId) return;
        rotate((event.clientX - start.x) * 0.01, (event.clientY - start.y) * 0.01);
        drag.current = { id: start.id, x: event.clientX, y: event.clientY };
      }}
      onLostPointerCapture={() => { drag.current = null; }}>
      <div className="block-webgl" ref={host} hidden={!preview} aria-hidden="true" />
      {!preview && <div className="block-css-orbit" aria-hidden="true" style={{
        transform: `scale(${zoom}) rotateY(${orbit.yaw}rad) rotateX(${-orbit.pitch}rad)`,
      }}>
        <div className="block-css-pose" style={{
          transform: `rotateX(${-direction.x}rad) rotateY(${direction.y}rad) ` +
            `rotateX(${state.axis === "z" ? -90 : 0}deg) rotateZ(${state.axis === "x" ? 90 : 0}deg)`,
        }}>
          {faces.map((face, index) => <div key={face} className={`block-face block-face-${face}`}
            style={{ "--face-texture": backgrounds[index] } as CSSProperties}
            data-lit={lit && face === "front"} />)}
        </div>
        {state.waterlogged === "true" && <div className="block-css-water">
          {faces.map((face) => <div key={face} className={`block-face block-face-${face}`} />)}
        </div>}
      </div>}
    </div>
    <div className="block-controls">
      <button onClick={() => { setOrbit(initialOrbit); setZoomTarget(initialZoom); setAuto(false); }}>Reset</button>
      <button aria-pressed={auto} onClick={() => setAuto(!auto)}>Auto-rotate</button>
      <button aria-pressed={wireframe} disabled={!preview} onClick={() => setWireframe(!wireframe)}>Wireframe</button>
      <button aria-pressed={grid} disabled={!preview} onClick={() => setGrid(!grid)}>Grid</button>
    </div>
  </section>;
}
