import { readFileSync } from 'node:fs';

import {
  Box3,
  Color,
  Mesh,
  NoColorSpace,
  OneFactor,
  RepeatWrapping,
  Texture,
  TextureLoader,
  Vector2,
  ZeroFactor,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { afterEach, expect, test, vi } from 'vite-plus/test';

import type { Rgb } from '../../core/colors';
import { DEFAULT_REPLAY_TRAIL_SETTINGS } from '../../core/viewer-settings';
import type { FogUniforms } from '../bloomfog/pipeline';
import { shaderColorUniform } from '../materials/shared';
import { createFireSaberTrailMaterial } from './cg5-saber-materials';
import { createSabaCupTrailMaterial } from './cup-saber-materials';
import {
  createCustomSaberInstance,
  customSaberTrailDuration,
  customSaberTrailPoints,
  loadCustomSaberTrailDisplacementTexture,
  loadCustomSaberTrailTexture,
} from './custom-saber';

afterEach(() => vi.restoreAllMocks());

const colors: [Rgb, Rgb] = [
  [0.1, 0.9, 0.2],
  [0.9, 0.1, 0.8],
];
const fog: FogUniforms = {
  _BloomPrePassTexture: { value: new Texture() },
  _CustomFogTextureToScreenRatio: { value: new Vector2(1, 1) },
  _CustomFogOffset: { value: 0 },
  _CustomFogAttenuation: { value: 0 },
  _CustomFogHeightFogStartY: { value: 0 },
  _CustomFogHeightFogHeight: { value: 1 },
};
const lights = { directions: [], colors: [], positions: [], radii: [] };

const sabers = [
  { model: 'speed-cup', parts: 14, triangles: 11116, base: 0.8045000433921814, tip: 1.0045000314712524, frames: 16 },
  { model: 'saba-cup', parts: 6, triangles: 4844, base: 0.7270000288262963, tip: 1.0070000002160668, frames: 5 },
] as const;

for (const { model, parts, triangles, base, tip, frames } of sabers) {
  test(`${model} loads both native hands and keeps each player's colors separate`, async () => {
    const bytes = readFileSync(new URL(`../../../public/sabers/models/${model}.glb`, import.meta.url));
    const gltf = await new GLTFLoader().parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      '',
    );
    const loader = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(gltf);
    const textures = vi.spyOn(TextureLoader.prototype, 'loadAsync').mockImplementation(async () => new Texture());
    const [left, right, otherPlayer, texture, displacement] = await Promise.all([
      createCustomSaberInstance(model, 0, colors, fog, lights),
      createCustomSaberInstance(model, 1, colors, fog, lights),
      createCustomSaberInstance(
        model,
        0,
        [
          [1, 0, 0],
          [0, 0, 1],
        ],
        fog,
        lights,
      ),
      loadCustomSaberTrailTexture(model),
      loadCustomSaberTrailDisplacementTexture(model),
    ]);

    expect(loader).toHaveBeenCalledOnce();
    expect(loader).toHaveBeenCalledWith(expect.stringContaining(`sabers/models/${model}.glb`));
    expect(textures).toHaveBeenCalledWith(expect.stringContaining(`sabers/textures/${model}-trail.png`));
    for (const side of [0, 1] as const) {
      const instance = side === 0 ? left : right;
      expect(instance.root.children).toHaveLength(parts);
      const meshes = instance.root.children.filter((child) => child instanceof Mesh);
      expect(meshes.reduce((count, mesh) => count + (mesh.geometry.index?.count ?? 0) / 3, 0)).toBe(triangles);
      const bounds = new Box3().setFromObject(instance.root);
      expect(bounds.min.z).toBeCloseTo(-tip, 2);
      expect(bounds.max.z).toBeGreaterThan(0.17);
      expect(instance.colorBindings).toHaveLength(2);
      const handColor = new Color().setRGB(...colors[side]).convertSRGBToLinear();
      for (const binding of instance.colorBindings) {
        expect(binding.colorIndex).toBe(side);
        expect(shaderColorUniform(binding.material, '_Color')).toEqual(handColor);
      }
    }

    expect((left.root.children[0] as Mesh).geometry).toBe((otherPlayer.root.children[0] as Mesh).geometry);
    const first = left.colorBindings[0]?.material;
    const second = otherPlayer.colorBindings[0]?.material;
    if (first === undefined || second === undefined) throw new Error('Missing Cup saber color bindings');
    expect(first).not.toBe(second);
    shaderColorUniform(first, '_Color')?.setRGB(0, 1, 0);
    expect(shaderColorUniform(second, '_Color')).toEqual(new Color(1, 0, 0));

    if (model === 'speed-cup') {
      const wave = left.materials.find((material) => material.defines.CUP_WAVE);
      expect(wave?.uniforms._Freq?.value).toBe(24);
      expect(wave?.uniforms._Speed?.value).toBe(12);
      expect(wave?.uniforms._Glow?.value).toBeCloseTo(0.05);
      expect(texture.colorSpace).toBe(NoColorSpace);
      expect(displacement?.wrapS).toBe(RepeatWrapping);
      expect(displacement?.wrapT).toBe(RepeatWrapping);
    } else {
      const shell = left.materials.find((material) => material.defines.CUP_TRANSLUCENT);
      expect(shell?.uniforms._Alpha?.value).toBeCloseTo(0.48);
      expect(shell?.depthWrite).toBe(false);
      expect(shell?.blendSrcAlpha).toBe(ZeroFactor);
      const core = left.materials.find((material) => material.name.startsWith('BS_Blade_Core'));
      if (core === undefined) throw new Error('Missing SABA Cup core');
      const coreColor = shaderColorUniform(core, '_Color');
      expect(coreColor?.r).toBeCloseTo(1);
      expect(coreColor?.g).toBeCloseTo(1);
      expect(coreColor?.b).toBeCloseTo(1);
      expect(displacement).toBeUndefined();
    }

    const trail =
      displacement === undefined
        ? createSabaCupTrailMaterial(colors[0], texture)
        : createFireSaberTrailMaterial(colors[0], texture, displacement, 'speed-cup');
    expect(trail.uniforms._TrailTexture?.value).toBe(texture);
    expect(trail.uniforms._DispScaleX?.value ?? trail.uniforms._Bloom?.value).toBe(model === 'speed-cup' ? 1.25 : 0.9);
    expect(trail.blendSrcAlpha).toBe(ZeroFactor);
    expect(trail.blendDstAlpha).toBe(OneFactor);
    expect(customSaberTrailPoints(model)).toEqual({ base, tip });
    expect(customSaberTrailDuration(model, DEFAULT_REPLAY_TRAIL_SETTINGS.saberTrailDuration)).toBeCloseTo(
      (frames * 0.4) / 30,
    );
    expect(customSaberTrailDuration(model, 0.4)).toBe(0.4);

    for (const instance of [left, right, otherPlayer]) for (const material of instance.materials) material.dispose();
    trail.dispose();
  });
}
