/**
 * three.js は型の定義を同梱していない(@types/three は入れていない=新しい部品を増やさない)。
 * 使うのは 3D の表示(src/components/properties/room-model-viewer.tsx)だけなので、そこだけ型なしで読む。
 */
declare module "three";
declare module "three/examples/jsm/loaders/GLTFLoader.js";
declare module "three/examples/jsm/controls/OrbitControls.js";
