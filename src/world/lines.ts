// A linha do estilo (docs/estilo.md): espessura constante na tela, nítida em qualquer distância.
// Cada trecho é um retângulo que o vertex shader abre em volta de dois pontos do mundo.
import { Color, type Mesh, PlaneGeometry, Vector2, Vector4 } from 'three';

/** As três intensidades. No shader, `ramp` vai de 0 a 1 por elas. */
export const STRUCTURE = 0x1170e1;
export const FORM = 0x61a8fb;
export const ACTION = 0xcfe6ff;

export const lineUniforms = () => ({
  /** Metade da área desenhada, em pixels de verdade, e quantos deles cabem num pixel de CSS. */
  uView: { value: new Vector2(1, 1) },
  uRatio: { value: 1 },
  uStructure: { value: new Color(STRUCTURE) },
  uForm: { value: new Color(FORM) },
  uAction: { value: new Color(ACTION) },
});

const viewport = new Vector4();

/** Mantém a espessura certa em qualquer tamanho, resolução ou alvo de desenho. */
export function keepWidth(mesh: Mesh, { uView, uRatio }: Pick<ReturnType<typeof lineUniforms>, 'uView' | 'uRatio'>): void {
  mesh.onBeforeRender = (renderer) => {
    renderer.getCurrentViewport(viewport);
    uView.value.set(viewport.z / 2, viewport.w / 2);
    uRatio.value = renderer.getPixelRatio();
  };
}

/** Retângulo de um trecho: `position.x` é a ponta (0 ou 1) e `position.y`, o lado (-1 ou 1). */
export function lineQuad(): PlaneGeometry {
  const quad = new PlaneGeometry(1, 2);
  quad.translate(0.5, 0, 0);
  return quad;
}

export const RAMP = /* glsl */ `
  uniform vec3 uStructure;
  uniform vec3 uForm;
  uniform vec3 uAction;
  vec3 ramp(float tone) {
    return mix(mix(uStructure, uForm, clamp(tone * 2.0, 0.0, 1.0)), uAction, clamp(tone * 2.0 - 1.0, 0.0, 1.0));
  }
`;

/** Pede `#include <fog_pars_fragment>` antes, para as linhas acabarem onde as do mar acabam. */
export const CLEAR = /* glsl */ `
  float clearAt(float depth) {
    #ifdef USE_FOG
      return 1.0 - smoothstep(fogNear, fogFar, depth);
    #else
      return 1.0;
    #endif
  }
`;

export const LINE_VERTEX = /* glsl */ `
  uniform vec2 uView;
  uniform float uRatio;
  // Multiplicados por w: divididos de volta no fragment, variam por igual na tela.
  varying vec3 vLine;
  const vec4 NOWHERE = vec4(2.0, 2.0, 2.0, 1.0);

  /** \`a\` e \`b\` no espaço da câmera; \`cap\`, quanto cada ponta avança, em meias espessuras. */
  vec4 lineAt(vec3 a, vec3 b, float end, float side, float width, vec2 cap) {
    const float NEAR = 0.15;
    if (a.z > -NEAR && b.z > -NEAR) return NOWHERE;
    if (a.z > -NEAR) a = mix(a, b, (a.z + NEAR) / (a.z - b.z));
    else if (b.z > -NEAR) b = mix(b, a, (b.z + NEAR) / (b.z - a.z));
    vec4 p = projectionMatrix * vec4(a, 1.0);
    vec4 q = projectionMatrix * vec4(b, 1.0);
    vec2 along = (q.xy / q.w - p.xy / p.w) * uView;
    float reach = length(along);
    along = reach > 1e-4 ? along / reach : vec2(0.0, 1.0);
    // Nunca mais fina que um pixel de verdade: ela afinaria aos pedaços.
    float half_ = max(0.5, width * uRatio * 0.5);
    float out_ = half_ + 1.0;
    vec4 at = end < 0.5 ? p : q;
    vec2 shift = vec2(-along.y, along.x) * side * out_ + along * (end < 0.5 ? -cap.x : cap.y) * half_;
    at.xy += shift / uView * at.w;
    vLine = vec3(side * out_, half_, 1.0) * at.w;
    return at;
  }
`;

export const LINE_FRAGMENT = /* glsl */ `
  varying vec3 vLine;
  /** Quanto do pixel a linha cobre. */
  float lineCover() {
    return clamp((vLine.y - abs(vLine.x)) / vLine.z + 0.5, 0.0, 1.0);
  }
`;
