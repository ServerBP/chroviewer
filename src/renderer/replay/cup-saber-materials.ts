import {
  CustomBlending,
  DoubleSide,
  OneFactor,
  OneMinusSrcAlphaFactor,
  ShaderMaterial,
  SrcAlphaFactor,
  Vector3,
  ZeroFactor,
  type Material,
  type Texture,
} from 'three';

import type { Rgb } from '../../core/colors';
import type { FogUniforms } from '../bloomfog/pipeline';
import { linearColor, materialFogUniforms } from '../materials/shared';
import { FOG_CHUNK, OBJECT_VERT } from '../shaders/chunks';
import { SABER_TRAIL_VERT } from '../shaders/map-object-shaders';

export function readCupSaberSurface(material: Material) {
  const floats: Record<string, number> = material.userData.unityFloats;
  const colors: Record<string, { r: number; g: number; b: number }> = material.userData.unityColors;
  const shader: string = material.userData.unityShader;
  const secondary = colors._Color2;
  const direction = colors._LightDir;
  return {
    lit: shader === 'BeatSaber/Lit Glow',
    wave: shader === 'BeatSaber/Unlit Wave',
    translucent: shader === 'BeatSaber/Translucent Glow',
    glow: floats._Bloom ?? floats._Glow ?? floats._Glowy ?? 0,
    alpha: floats._Alpha ?? 1,
    ambient: floats._Ambient ?? 0,
    frequency: floats._Freq ?? 0,
    speed: floats._Speed ?? 0,
    secondary: linearColor(secondary === undefined ? [0, 0, 0] : [secondary.r, secondary.g, secondary.b]),
    direction: direction === undefined ? new Vector3() : new Vector3(direction.r, direction.g, -direction.b),
  };
}

// The native Wave shader interpolates with 1 + sin(phase)/2 and a white
// fallback texture. Lit Glow uses the serialized directional light.
const SURFACE_FRAG = /* glsl */ `
uniform vec3 _Color;
uniform vec3 _Color2;
uniform float _Glow;
uniform float _Alpha;
uniform float _Ambient;
uniform float _Freq;
uniform float _Speed;
uniform float _Time;
uniform vec3 _LightDir;
uniform float _FogStartOffset;
uniform float _FogScale;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec4 vScreenPos;
varying vec2 vUv;
${FOG_CHUNK}
void main() {
  vec3 color = _Color;
  float alpha = _Glow;
  #if defined(CUP_WAVE)
    float phase = vUv.x * _Freq + _Time * _Speed;
    color = max(mix(color, _Color2, 1.0 + 0.5 * sin(phase)), 0.0);
  #elif defined(CUP_LIT)
    float light = max(dot(-normalize(_LightDir), normalize(vWorldNormal)), 0.0);
    color *= clamp(light + color * _Ambient, 0.0, 1.0);
  #elif defined(CUP_TRANSLUCENT)
    alpha = _Alpha;
  #endif
  vec4 surface = applyChroFog(vec4(color, alpha), vScreenPos, vWorldPos, _FogStartOffset, _FogScale);
  #ifdef CUP_TRANSLUCENT
    surface.a = alpha;
  #endif
  gl_FragColor = surface;
  #include <colorspace_fragment>
}
`;

const RGB_BLEND = {
  transparent: true,
  depthWrite: false,
  blending: CustomBlending,
  blendSrc: SrcAlphaFactor,
  blendDst: OneMinusSrcAlphaFactor,
  // The Unity shaders use ColorMask RGB. Preserve ChroViewer's bloom channel.
  blendSrcAlpha: ZeroFactor,
  blendDstAlpha: OneFactor,
} as const;

export function createCupSaberMaterial(fog: FogUniforms, color: Rgb, surface: ReturnType<typeof readCupSaberSurface>) {
  return new ShaderMaterial({
    defines: {
      ...(surface.lit ? { CUP_LIT: 1 } : {}),
      ...(surface.wave ? { CUP_WAVE: 1 } : {}),
      ...(surface.translucent ? { CUP_TRANSLUCENT: 1 } : {}),
    },
    vertexShader: OBJECT_VERT,
    fragmentShader: SURFACE_FRAG,
    uniforms: {
      ...materialFogUniforms(fog),
      _Color: { value: linearColor(color) },
      _Color2: { value: surface.secondary },
      _Glow: { value: surface.glow },
      _Alpha: { value: surface.alpha },
      _Ambient: { value: surface.ambient },
      _LightDir: { value: surface.direction },
      ...(surface.wave
        ? { _Freq: { value: surface.frequency }, _Speed: { value: surface.speed }, _Time: { value: 0 } }
        : {}),
    },
    ...(surface.translucent ? RGB_BLEND : {}),
  });
}

const SABA_TRAIL_FRAG = /* glsl */ `
uniform vec3 _Color;
uniform sampler2D _TrailTexture;
uniform float _Bloom;
varying float vTrailAlpha;
varying vec2 vTrailUv;
void main() {
  vec4 texel = texture2D(_TrailTexture, vTrailUv);
  gl_FragColor = vec4(2.0 * _Color * texel.rgb, 2.0 * _Bloom * texel.a * vTrailAlpha);
  #include <colorspace_fragment>
}
`;

export function createSabaCupTrailMaterial(color: Rgb, texture: Texture) {
  return new ShaderMaterial({
    ...RGB_BLEND,
    vertexShader: SABER_TRAIL_VERT,
    fragmentShader: SABA_TRAIL_FRAG,
    uniforms: {
      _Color: { value: linearColor(color) },
      _TrailTexture: { value: texture },
      _Bloom: { value: 0.9 },
    },
    side: DoubleSide,
  });
}
