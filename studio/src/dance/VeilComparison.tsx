import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { loadMixamoRig } from "./mixamo";
import { createStageScene } from "./stageScene";
import { createVeilContact } from "./veilContact";
import { dressForVeil } from "./veilCostume";
import { createVeilOpening } from "./veilOpening";
import { clothModes, frameVeilPreview, previewShots, type VeilPreview } from "./veilPreview";

const shots = { front: "正面", closeup_pan: "寄り", side_orbit: "斜め" };
const labels = { curtain: "新版", classic: "旧版", mesh: "Mesh", gs: "3DGS", dense: "高密度 GS" };

export function VeilComparison({ preview }: { preview: VeilPreview }) {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("布とモデルを読み込み中…");
  const { cloth, shot, seconds, pose } = preview;

  useEffect(() => {
    const container = host.current!;
    const deck = .14;
    const stage = createStageScene(container, deck);
    const { scene, camera, renderer, composer, contactShadow } = stage;
    let disposed = false;
    let raf = 0;

    function draw() {
      const { clientWidth: width, clientHeight: height } = container;
      if (!width || !height) return;
      renderer.setSize(width, height);
      composer.setSize(width, height);
      camera.aspect = width / height;
      frameVeilPreview(camera, shot);
      camera.updateProjectionMatrix();
      stage.updateLights(0, null, 0, 0, false);
      composer.render();
    }

    // Spark sorts asynchronously. Keep presenting the same frame for splat modes.
    function present() {
      composer.render();
      raf = requestAnimationFrame(present);
    }

    async function prepare() {
      const rig = await loadMixamoRig(new GLTFLoader());
      if (disposed) return;
      const root = new THREE.Group();
      root.position.set(-.052, deck, .30);
      scene.add(root);
      root.add(rig.model);
      dressForVeil(rig.model);
      const plant = createVeilContact(rig.model, root, deck, scene);
      createVeilOpening(rig)(0);
      rig.mixer.update(0);
      plant?.();
      contactShadow.position.setX(root.position.x).setZ(root.position.z);
      contactShadow.material.opacity = .42;

      const ready = await stage.clothReady;
      if (disposed) return;
      if (!ready) throw new Error("VEIL comparison assets unavailable");
      draw();
      window.addEventListener("resize", draw);
      if (cloth === "gs" || cloth === "dense") raf = requestAnimationFrame(present);
      setStatus("");
    }
    prepare().catch(error => {
      if (disposed) return;
      console.error(error);
      setStatus("比較用の描画に失敗しました。素材と WebGL を確認してください。");
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", draw);
      stage.disposeScene();
    };
  }, [cloth, shot, seconds, pose]);

  return (
    <div className="dj" data-stage="VEIL">
      <div className="dj-canvas" ref={host} />
      {status && <p className="veil-status" role="status">{status}</p>}
      <details className="veil-compare" open>
        <summary>VEIL　{labels[cloth]} · {shots[shot]} · {seconds} s · 開度 {pose}</summary>
        <form method="get" action="/dance">
          <input type="hidden" name="bg" value="veil" />
          <input type="hidden" name="compare" value="1" />
          <label>構図 <select name="shot" defaultValue={shot}>
            {previewShots.map(id => <option key={id} value={id}>{shots[id]}</option>)}
          </select></label>
          <label>布の秒数 <input type="number" name="time" min="0" max="60" step="any" required defaultValue={seconds} /></label>
          <label>開度 <input type="number" name="pose" min="0" max="1" step="any" required defaultValue={pose} /></label>
          <div>
            {clothModes.map(id => (
              <button key={id} name="cloth" value={id} aria-pressed={id === cloth}>{labels[id]}</button>
            ))}
          </div>
          <small>幕を選んで反映 · 開演ポーズ固定 · 無音</small>
          <a href="/dance?bg=veil">鑑賞へ</a>
        </form>
      </details>
    </div>
  );
}
