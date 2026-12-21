import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  AmbientLight, BoxGeometry, CanvasTexture, DirectionalLight, Group, Mesh, MeshBasicMaterial,
  MeshLambertMaterial, NearestFilter, PerspectiveCamera, PointLight, Scene, SRGBColorSpace, TextureLoader, WebGLRenderer, type Texture,
} from "three";
import { AssetRevision } from "./visuals";

const quarterTurn = Math.PI / 2;
const initialOrbit = { pitch: 0.5, yaw: -0.65 };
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

function createPreview(host: HTMLDivElement) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("webgl2", { alpha: true, antialias: true });
  if (!context) return;
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  const scene = new Scene();
  const camera = new PerspectiveCamera(35, 1, 0.1, 30);
  camera.position.z = 5.3;
  const orbit = new Group();
  const facing = new Group();
  const axis = new Group();
  scene.add(orbit);
  orbit.add(facing);
  facing.add(axis);
  scene.add(new AmbientLight(0xffffff, 1.65));
  const keyLight = new DirectionalLight(0xffffff, 2);
  keyLight.position.set(-3, 5, 4);
  scene.add(keyLight);
  const lamp = new PointLight(0xff9a41, 5, 4);
  lamp.position.set(0, 0, 0.85);
  facing.add(lamp);

  const geometry = new BoxGeometry(1.6, 1.6, 1.6);
  const materials = faces.map(() => new MeshLambertMaterial());
  axis.add(new Mesh(geometry, materials));
  const waterMaterial = new MeshBasicMaterial({ color: 0x448eff, transparent: true, opacity: 0.28, depthWrite: false });
  const water = new Mesh(geometry, waterMaterial);
  water.scale.setScalar(1.035);
  orbit.add(water);
  const render = () => renderer.render(scene, camera);
  const resize = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = host;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.position.z = 5.3 / Math.min(camera.aspect, 1);
    camera.updateProjectionMatrix();
    render();
  });
  host.append(renderer.domElement);
  resize.observe(host);
  return {
    canvas: renderer.domElement,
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
    setPose(pose: typeof initialOrbit, state: Record<string, string>) {
      const direction = facingAngles(state.facing);
      orbit.rotation.set(pose.pitch, pose.yaw, 0, "YXZ");
      facing.rotation.set(direction.x, direction.y, 0);
      axis.rotation.set(state.axis === "z" ? quarterTurn : 0, 0, state.axis === "x" ? -quarterTurn : 0);
      water.visible = state.waterlogged === "true";
      render();
    },
    dispose() {
      resize.disconnect();
      materials.forEach((material) => material.dispose());
      geometry.dispose();
      waterMaterial.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}

export default function BlockViewer3D({ id, state }: { id: string; state: Record<string, string> }) {
  const host = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [preview, setPreview] = useState<ReturnType<typeof createPreview>>();
  const [orbit, setOrbit] = useState(initialOrbit);
  const [auto, setAuto] = useState(false);
  const lit = state.lit === "true";
  const open = state.open === "true";
  const powered = state.powered === "true";
  const paths = useMemo(() => texturePaths(id, lit), [id, lit]);
  const revision = useContext(AssetRevision);
  const [backgrounds, setBackgrounds] = useState<(string | undefined)[]>([]);
  const direction = facingAngles(state.facing);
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
    const urls = new Set<string>();
    const textures = new Set<Texture>();
    const maps: (Texture | null)[] = faces.map(() => null);
    const images: (string | undefined)[] = faces.map(() => undefined);
    const loader = new TextureLoader();
    let fallback: HTMLCanvasElement[] | undefined;
    setBackgrounds(images);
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
      });
      if (controller.signal.aborted) return;
      const indexes = paths.flatMap((candidate, index) => candidate === path ? [index] : []);
      if (response.status === 404) {
        fallback ??= paintFaces(id, lit, open, powered);
        for (const index of indexes) {
          images[index] = `url(${fallback[index].toDataURL()})`;
          if (preview) maps[index] = useTexture(new CanvasTexture(fallback[index]));
        }
      } else if (response.ok) {
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        urls.add(url);
        const texture = preview ? await loader.loadAsync(url) : null;
        if (controller.signal.aborted) {
          texture?.dispose();
          return;
        }
        if (texture) useTexture(texture);
        for (const index of indexes) {
          images[index] = `url(${url})`;
          maps[index] = texture;
        }
      }
      setBackgrounds([...images]);
      preview?.setTextures(maps, lit);
    }

    for (const path of new Set(paths)) void load(path).catch(() => undefined);
    return () => {
      controller.abort();
      textures.forEach((texture) => texture.dispose());
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [preview, paths, revision, id, lit, open, powered]);
  useEffect(() => { preview?.setPose(orbit, state); }, [preview, orbit, state]);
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
    <div className="block-stage" tabIndex={0} role="group" aria-label="Rotate block with arrow keys or drag"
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
        transform: `rotateY(${orbit.yaw}rad) rotateX(${-orbit.pitch}rad)`,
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
      <button onClick={() => { setOrbit(initialOrbit); setAuto(false); }}>Reset</button>
      <button aria-pressed={auto} onClick={() => setAuto(!auto)}>Auto-rotate</button>
    </div>
  </section>;
}
