import type * as THREE from "three";
import type { SparkRenderer, SplatMesh } from "@sparkjsdev/spark";

export type LoadSpark = () => Promise<typeof import("@sparkjsdev/spark")>;

// The head and the architecture must be sorted together by a single SparkRenderer.
export function createStageSplats(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
  let disposed = false;
  let spark: SparkRenderer | undefined;
  let background: SplatMesh | undefined;
  let pending: ReturnType<LoadSpark> | undefined;

  const loadSpark: LoadSpark = () => {
    pending ??= import("@sparkjsdev/spark").then(module => {
      if (!disposed) {
        spark = new module.SparkRenderer({ renderer, preBlurAmount: 0.22, blurAmount: 0 });
        spark.frustumCulled = false;
        if (new URLSearchParams(location.search).get("bg") === "veil") spark.layers.set(1);
        // Draw the room before the transparent haze and floor contact shadow.
        spark.renderOrder = -1;
        scene.add(spark);
      }
      return module;
    });
    return pending;
  };

  async function loadRoom(shell: THREE.Mesh) {
    // Only explicit previews load a background asset. The normal stage keeps
    // its lit concrete mesh even when the head uses Spark.
    const mode = new URLSearchParams(location.search).get("bg");
    if (mode !== "capture" && mode !== "synthetic") return;
    let mesh: SplatMesh | undefined;
    try {
      const { SplatMesh } = await loadSpark();
      if (disposed) return;
      const capture = mode === "capture";
      const url = capture ? "/models/void/capture.ply" : "/models/void/concrete.splat";
      mesh = new SplatMesh({ url, raycastable: false });
      await mesh.initialized;
      if (disposed || !shell.parent) {
        mesh.dispose();
        return;
      }
      if (!mesh.numSplats) throw new Error("Empty VOID background");
      if (capture) {
        // Nerfstudio's Z-up export → Three.js Y-up, relative to the deck.
        const params = new URLSearchParams(location.search);
        const number = (key: string, fallback: number) => {
          const raw = params.get(key);
          return raw?.trim() && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
        };
        const radians = Math.PI / 180;
        mesh.rotation.set(number("pitch", -90) * radians, number("yaw", 0) * radians, 0, "YXZ");
        mesh.position.set(number("x", 0), number("y", 0), number("z", 0));
        mesh.scale.setScalar(Math.max(0.001, number("scale", 1)));
      }
      mesh.name = "VOID / " + mode;
      mesh.frustumCulled = false;
      shell.parent.add(mesh);
      background = mesh;
      shell.visible = false;
    } catch (error) {
      mesh?.dispose();
      if (!disposed) console.warn("VOID: using concrete mesh fallback", error);
    }
  }

  function dispose() {
    disposed = true;
    background?.removeFromParent();
    background?.dispose();
    spark?.removeFromParent();
    spark?.dispose();
  }

  return { loadSpark, loadRoom, dispose };
}
