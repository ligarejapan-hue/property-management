"use client";

/**
 * 部屋の 3D を画面の中で回して見る(「間取り・3D」タブ 第2弾・2026-12-18 発注者)。
 * GLB=three.js(今ある部品)・PLY/SPZ=@sparkjsdev/spark(スプラット表示)。USDZ は画面では表示しない(iPhone/iPad の AR で開く)。
 * 指で回転・2本指で拡大と移動(OrbitControls)。部品はこの表示を開いたときにだけ読み込む。
 */
import { useEffect, useRef, useState } from "react";
import { Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RoomModelFormat } from "@/lib/rooms/constants";

type Status = { kind: "loading"; progress: number | null } | { kind: "ready" } | { kind: "error"; message: string };

/* eslint-disable @typescript-eslint/no-explicit-any -- three.js は型なしで読む(src/types/three-modules.d.ts) */
/** canDownload=false: 公開ページ(ダウンロードの口が無い)では「ダウンロードはできます」を出さない。 */
export default function RoomModelViewer({
  url,
  format,
  canDownload = true,
}: {
  url: string;
  format: Exclude<RoomModelFormat, "usdz">;
  canDownload?: boolean;
}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<any>(null);
  const resetRef = useRef<(() => void) | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "loading", progress: null });
  // スキャンのスプラットは上下が逆さに書き出されることが多い(作る道具の座標の向き)=最初から反転して、押せば戻せる。
  const [flipped, setFlipped] = useState(format !== "glb");

  useEffect(() => {
    let disposed = false;
    let cleanup: () => void = () => {};
    const onProgress = (loaded: number, total: number) => {
      if (!disposed && total > 0) setStatus({ kind: "loading", progress: Math.min(1, loaded / total) });
    };

    (async () => {
      const THREE: any = await import("three");
      const { OrbitControls }: any = await import("three/examples/jsm/controls/OrbitControls.js");
      const el = mountRef.current;
      if (!el || disposed) return;

      let renderer: any;
      try {
        renderer = new THREE.WebGLRenderer({ antialias: true });
      } catch {
        throw new Error("この端末のブラウザでは 3D を表示できません(WebGL が使えません)");
      }
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      const width = Math.max(1, el.clientWidth);
      const height = Math.max(1, el.clientHeight);
      renderer.setSize(width, height);
      el.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0xf1f5f9);
      const camera = new THREE.PerspectiveCamera(60, width / height, 0.01, 2000);
      camera.position.set(0, 1.5, 3);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;

      const disposeAll: Array<() => void> = [];
      cleanup = () => {
        renderer.setAnimationLoop(null);
        controls.dispose();
        for (const d of disposeAll) d();
        renderer.dispose();
        renderer.domElement.remove();
      };

      let root: any;
      if (format === "glb") {
        scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 2.2));
        const sun = new THREE.DirectionalLight(0xffffff, 1.5);
        sun.position.set(3, 6, 4);
        scene.add(sun);
        const { GLTFLoader }: any = await import("three/examples/jsm/loaders/GLTFLoader.js");
        const gltf = await new GLTFLoader().loadAsync(url, (e: ProgressEvent) => onProgress(e.loaded, e.total));
        root = gltf.scene;
        disposeAll.push(() =>
          root.traverse((o: any) => {
            o.geometry?.dispose?.();
            const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
            for (const m of mats) m.dispose?.();
          }),
        );
      } else {
        const { SparkRenderer, SplatMesh }: any = await import("@sparkjsdev/spark");
        const spark = new SparkRenderer({ renderer });
        scene.add(spark);
        disposeAll.push(() => spark.dispose?.());
        root = new SplatMesh({
          url,
          fileType: format,
          onProgress: (e: ProgressEvent) => onProgress(e.loaded, e.total),
        });
        disposeAll.push(() => root.dispose?.());
        await root.initialized;
      }
      if (disposed) {
        cleanup();
        return;
      }
      rootRef.current = root;
      root.rotation.x = format !== "glb" ? Math.PI : 0;
      scene.add(root);

      // 全体が画面に入るように、カメラの位置と回す中心を合わせる。
      const frame = () => {
        const box =
          typeof root.getBoundingBox === "function" ? root.getBoundingBox(true).applyMatrix4(root.matrixWorld) : new THREE.Box3().setFromObject(root);
        if (box.isEmpty()) return;
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3()).length() || 1;
        controls.target.copy(center);
        camera.near = size / 1000;
        camera.far = size * 100;
        camera.position.copy(center).add(new THREE.Vector3(0, size * 0.35, size * 0.9));
        camera.updateProjectionMatrix();
        controls.update();
      };
      root.updateMatrixWorld(true);
      frame();
      resetRef.current = () => {
        root.updateMatrixWorld(true);
        frame();
      };

      const ro = new ResizeObserver(() => {
        const w = Math.max(1, el.clientWidth);
        const h = Math.max(1, el.clientHeight);
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      });
      ro.observe(el);
      disposeAll.push(() => ro.disconnect());

      renderer.setAnimationLoop(() => {
        controls.update();
        renderer.render(scene, camera);
      });
      setStatus({ kind: "ready" });
    })().catch((e: unknown) => {
      if (disposed) return;
      cleanup();
      setStatus({
        kind: "error",
        message:
          e instanceof Error && e.message.startsWith("この端末")
            ? e.message
            : `3D を表示できませんでした(ファイルが壊れているか、この形式の書き出し方に対応していません)。${canDownload ? "ダウンロードはできます。" : ""}`,
      });
    });

    return () => {
      disposed = true;
      rootRef.current = null;
      resetRef.current = null;
      cleanup();
    };
  }, [url, format, canDownload]);

  const toggleFlip = () => {
    const root = rootRef.current;
    if (!root) return;
    const next = !flipped;
    root.rotation.x = next ? Math.PI : 0;
    setFlipped(next);
    resetRef.current?.();
  };

  return (
    <div className="space-y-1">
      <div className="relative h-72 w-full overflow-hidden rounded-md border border-gray-200 bg-slate-100 sm:h-96 dark:border-gray-700">
        <div ref={mountRef} className="absolute inset-0 touch-none" aria-label="3D の表示(指で回転・2本指で拡大と移動)" />
        {status.kind === "loading" && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-gray-600" role="status">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            3D を読み込んでいます{status.progress !== null ? `(${Math.round(status.progress * 100)}%)` : "…"}
          </div>
        )}
        {status.kind === "error" && (
          <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-red-700" role="alert">
            {status.message}
          </div>
        )}
      </div>
      {status.kind === "ready" && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
          <span>指(マウス)で回転・2本指(ホイール)で拡大・右ドラッグで移動</span>
          <Button variant="secondary" size="sm" onClick={() => resetRef.current?.()}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />見る位置を戻す
          </Button>
          <Button variant="secondary" size="sm" onClick={toggleFlip}>
            上下を入れ替える
          </Button>
        </div>
      )}
    </div>
  );
}
/* eslint-enable @typescript-eslint/no-explicit-any */
