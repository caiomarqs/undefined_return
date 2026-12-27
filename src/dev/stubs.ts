// Versões vazias de cada peça. Respeitam o contrato e não tentam ser bonitas.
// Em dev/piece.html, são elas que cercam a peça que está sendo ajustada.
import {
  AmbientLight,
  BoxGeometry,
  Color,
  DirectionalLight,
  Group,
  Line,
  LineBasicMaterial,
  BufferGeometry,
  Mesh,
  MeshLambertMaterial,
  Object3D,
  PlaneGeometry,
  Raycaster,
  Spherical,
  Vector2,
  Vector3,
} from 'three';
import {
  type CreateDrawing,
  type CreateLaw,
  type CreateLetters,
  type CreateMatter,
  type CreateObjects,
  type CreateSpace,
  type Ctx,
  type Draggable,
  type Factories,
  SKY_REACH,
  WORD,
} from '../core/contract';
import { disposeTree } from '../core/dispose';

export const createSpaceStub: CreateSpace = ({ scene, camera, renderer }) => {
  const root = new Group();
  const sun = new DirectionalLight(0xffffff, 2);
  sun.position.set(20, 60, 40);
  root.add(new AmbientLight(0xffffff, 1), sun);
  scene.add(root);
  const layout = Array.from({ length: 16 }, () => ({ x: 0, z: 0, scale: 1 }));
  const home = new Vector3();
  const target = new Vector3(0, 0, -8);
  const view = new Spherical();
  const offset = new Vector3();
  const place = () => {
    view.makeSafe();
    camera.position.copy(target).add(offset.setFromSpherical(view));
    camera.lookAt(target);
    camera.updateMatrixWorld();
  };

  const resize = (w: number, h: number) => {
    const portrait = h > w;
    const perRow = portrait ? 9 : 16;
    layout.forEach((slot, i) => {
      const row = portrait && i >= 9 ? 1 : 0;
      const col = row ? i - 9 : i;
      const inRow = portrait ? (row ? 7 : 9) : 16;
      slot.x = (col - (inRow - 1) / 2) * 7;
      slot.z = row ? 12 : -8;
      slot.scale = 1;
    });
    const half = Math.tan((camera.fov * Math.PI) / 360) * (w / h);
    home.set(0, 24, (perRow * 7 * 0.55) / half);
    view.setFromVector3(offset.copy(home).sub(target));
    place();
  };
  const size = renderer.getSize(new Vector2());
  resize(size.x, size.y);

  return {
    horizonColor: new Color(0x023e7d),
    moonDirection: new Vector3(0.3, 0.35, -0.9).normalize(),
    layout,
    resize,
    orbit(dx, dy) {
      view.theta -= dx * 3;
      view.phi = Math.min(1.45, Math.max(0.2, view.phi - dy * 3));
      place();
    },
    zoom(amount) {
      view.radius = Math.min(260, Math.max(25, view.radius * 0.85 ** amount));
      place();
    },
    recenter() {
      view.setFromVector3(offset.copy(home).sub(target));
      place();
    },
    update() {},
    dispose: () => disposeTree(root),
  };
};

export const createMatterStub: CreateMatter = ({ scene, camera, renderer }) => {
  const sea = new Mesh(new PlaneGeometry(400, 400), new MeshLambertMaterial({ color: 0x0a4f96 }));
  sea.rotation.x = -Math.PI / 2;
  scene.add(sea);
  const caster = new Raycaster();
  const pointer = new Vector2();

  return {
    heightAt: () => 0,
    raycast(clientX, clientY, out) {
      const box = renderer.domElement.getBoundingClientRect();
      pointer.set(((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2);
      caster.setFromCamera(pointer, camera);
      const { origin, direction } = caster.ray;
      const reach = direction.y < 0 ? Math.min(-origin.y / direction.y, SKY_REACH) : SKY_REACH;
      return out.copy(direction).multiplyScalar(reach).add(origin);
    },
    tap() {},
    setGlow() {},
    update() {},
    dispose: () => disposeTree(sea),
  };
};

/** Caixas que podem ser escolhidas e arrastadas, usadas por letras e objetos. */
function boxes({ scene, camera, renderer }: Ctx, count: number, size: number, color: number) {
  const root = new Group();
  const geometry = new BoxGeometry(size, size, size);
  const material = new MeshLambertMaterial({ color });
  const items: Object3D[] = [];
  for (let i = 0; i < count; i++) {
    const mesh = new Mesh(geometry, material);
    items.push(mesh);
    root.add(mesh);
  }
  scene.add(root);
  const projected = new Vector3();

  const drag: Draggable = {
    pick(clientX, clientY) {
      const box = renderer.domElement.getBoundingClientRect();
      let best = -1;
      let bestDistance = 30;
      items.forEach((item, i) => {
        projected.copy(item.position).project(camera);
        const x = box.left + ((projected.x + 1) / 2) * box.width;
        const y = box.top + ((1 - projected.y) / 2) * box.height;
        const distance = Math.hypot(clientX - x, clientY - y);
        if (distance < bestDistance) [best, bestDistance] = [i, distance];
      });
      return best;
    },
    dragStart() {},
    dragTo(i, point) {
      items[i]?.position.setX(point.x).setZ(point.z);
    },
    dragEnd() {},
  };
  return { root, items, drag };
}

export const createLettersStub: CreateLetters = (ctx) => {
  const { root, items, drag } = boxes(ctx, WORD.length, 4, 0x3597ff);
  items.forEach((item, i) => {
    const slot = ctx.world.space?.layout[i];
    if (slot) item.position.set(slot.x, 0, slot.z);
  });
  return {
    ...drag,
    count: WORD.length,
    assembledCount: 0,
    tap() {},
    onComplete() {},
    update({ time }) {
      items.forEach((item, i) => {
        item.position.y = 2 + (ctx.world.matter?.heightAt(item.position.x, item.position.z) ?? 0);
        item.rotation.y = Math.sin(time + i) * 0.1;
      });
    },
    dispose: () => disposeTree(root),
  };
};

export const createLawStub: CreateLaw = () => ({ gravity: 1, burst() {}, update() {}, dispose() {} });

export const createObjectsStub: CreateObjects = (ctx) => {
  const { root, items, drag } = boxes(ctx, 3, 3, 0xe8f3ff);
  const rng = ctx.rng.fork('objects-stub');
  items.forEach((item, i) => item.position.set((i - 1) * 20 + rng.range(-3, 3), 0, -28));
  return {
    ...drag,
    tap(i) {
      items[i]?.rotateY(0.6);
    },
    update() {
      for (const item of items) {
        item.position.y = 1 + (ctx.world.matter?.heightAt(item.position.x, item.position.z) ?? 0);
      }
    },
    dispose: () => disposeTree(root),
  };
};

export const createDrawingStub: CreateDrawing = ({ scene }) => {
  const root = new Group();
  scene.add(root);
  let points: Vector3[] = [];
  return {
    begin(point) {
      points = [point.clone()];
    },
    extend(point) {
      points.push(point.clone());
    },
    end() {
      if (points.length < 2) return;
      root.add(new Line(new BufferGeometry().setFromPoints(points), new LineBasicMaterial({ color: 0xffffff })));
    },
    flowAt: (_x, _z, out) => out.set(0, 0),
    update() {},
    dispose: () => disposeTree(root),
  };
};

export const stubs: Factories = {
  createSpace: createSpaceStub,
  createMatter: createMatterStub,
  createLetters: createLettersStub,
  createLaw: createLawStub,
  createObjects: createObjectsStub,
  createDrawing: createDrawingStub,
};
