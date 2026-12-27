import { type Material, type Object3D, Texture } from 'three';

function disposeMaterial(material: Material): void {
  for (const value of Object.values(material)) if (value instanceof Texture) value.dispose();
  if ('uniforms' in material) {
    for (const uniform of Object.values(material.uniforms as Record<string, { value: unknown }>)) {
      if (uniform.value instanceof Texture) uniform.value.dispose();
    }
  }
  material.dispose();
}

/** Tira `root` da cena e libera geometrias, materiais e texturas dele e dos filhos. */
export function disposeTree(root: Object3D): void {
  root.traverse((node) => {
    const mesh = node as Object3D & {
      geometry?: { dispose(): void };
      material?: Material | Material[];
      isInstancedMesh?: boolean;
      dispose?: () => void;
    };
    mesh.geometry?.dispose();
    if (Array.isArray(mesh.material)) mesh.material.forEach(disposeMaterial);
    else if (mesh.material) disposeMaterial(mesh.material);
    if (mesh.isInstancedMesh) mesh.dispose?.();
  });
  root.removeFromParent();
}
