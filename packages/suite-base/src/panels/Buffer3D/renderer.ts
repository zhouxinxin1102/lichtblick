// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as THREE from "three";

import { DATA_TEXTURE_SIZE, SLOT_LAYOUTS } from "./constants";
import { decodePickId, type FramePacket, type PickedEntity, type SlotKey } from "./types";

const PICK_ID_ENCODING_GLSL = `
vec4 encodePickId(float stableId) {
  float id = floor(stableId + 0.5);
  float r = floor(id / 65536.0);
  float rem = id - r * 65536.0;
  float g = floor(rem / 256.0);
  float b = rem - g * 256.0;
  float a = id > 0.5 ? 255.0 : 0.0;
  return vec4(r, g, b, a) / 255.0;
}
`;

const QUAT_ROTATE_GLSL = `
vec3 rotateByQuat(vec3 v, vec4 q) {
  vec3 t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
`;

export interface Buffer3DRenderStats {
  drawCalls: number;
  activeCounts: Record<SlotKey, number>;
  copyDurationMs: number;
  pickLatencyMs: number;
}

/**
 * WebGL renderer for the RFC #85 binary-buffer 3D panel.
 * Maintains 3 persistent dynamic batches (lines, boxes, arrows) fed by real
 * Lichtblick SceneUpdate + TF streams, plus a 1x1 GPU ID-picking scene.
 */
export class Buffer3DRenderer {
  readonly #renderer: THREE.WebGLRenderer;
  readonly #scene: THREE.Scene;
  readonly #pickScene: THREE.Scene;
  readonly #camera: THREE.PerspectiveCamera;
  readonly #pickTarget: THREE.WebGLRenderTarget;
  readonly #pickPixel = new Uint8Array(4);

  readonly #grid: THREE.GridHelper;
  readonly #axes: THREE.AxesHelper;

  readonly #arrays: Record<SlotKey, Float32Array>;
  readonly #interleaved: Record<SlotKey, THREE.InterleavedBuffer>;
  readonly #lineGeo: THREE.BufferGeometry;
  readonly #boxGeo: THREE.InstancedBufferGeometry;
  readonly #arrowGeo: THREE.InstancedBufferGeometry;
  readonly #disposables: { dispose(): void }[] = [];

  readonly #topicMaskData: Uint8Array;
  readonly #topicMaskTex: THREE.DataTexture;

  readonly #shaderUniforms: {
    uSelectedId: { value: number };
    uHoveredId: { value: number };
    uTopicMask: { value: THREE.DataTexture };
  };

  readonly #activeCounts: Record<SlotKey, number> = {
    lines: 0,
    boxes: 0,
    arrows: 0,
  };

  #width = 640;
  #height = 480;
  #lastCopyMs = 0;
  #lastPickMs = 0;

  // Lightweight Z-up orbit camera
  #camTarget = new THREE.Vector3(0, 0, 0);
  #camAzimuth = Math.PI + 0.65;
  #camElevation = 0.55;
  #camDistance = 42;

  public constructor(canvas: HTMLCanvasElement) {
    this.#renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.#renderer.setPixelRatio(
      Math.min(window.devicePixelRatio > 0 ? window.devicePixelRatio : 1, 2),
    );
    this.#renderer.setClearColor(0x0b1018, 1);

    this.#scene = new THREE.Scene();
    this.#scene.background = new THREE.Color(0x0b1018);
    this.#pickScene = new THREE.Scene();
    this.#pickScene.background = new THREE.Color(0x000000);

    this.#camera = new THREE.PerspectiveCamera(50, this.#width / this.#height, 0.1, 5000);
    this.#camera.up.set(0, 0, 1);
    this.#updateCameraTransform();

    this.#pickTarget = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });

    this.#grid = new THREE.GridHelper(200, 40, 0x2a3b55, 0x182334);
    this.#grid.rotation.x = Math.PI / 2;
    this.#grid.position.set(0, 0, -0.02);
    this.#axes = new THREE.AxesHelper(3);
    this.#scene.add(this.#grid, this.#axes);

    // 256x1 RGBA DataTexture: R = visible, G = highlight
    this.#topicMaskData = new Uint8Array(DATA_TEXTURE_SIZE * 4);
    for (let i = 0; i < DATA_TEXTURE_SIZE; i++) {
      this.#topicMaskData[i * 4] = 255;
      this.#topicMaskData[i * 4 + 1] = 0;
      this.#topicMaskData[i * 4 + 3] = 255;
    }
    this.#topicMaskTex = new THREE.DataTexture(this.#topicMaskData, DATA_TEXTURE_SIZE, 1);
    this.#topicMaskTex.needsUpdate = true;

    this.#shaderUniforms = {
      uSelectedId: { value: -1 },
      uHoveredId: { value: -1 },
      uTopicMask: { value: this.#topicMaskTex },
    };

    this.#arrays = {
      lines: new Float32Array(SLOT_LAYOUTS.lines.floatsPerRecord * SLOT_LAYOUTS.lines.capacity),
      boxes: new Float32Array(SLOT_LAYOUTS.boxes.floatsPerRecord * SLOT_LAYOUTS.boxes.capacity),
      arrows: new Float32Array(SLOT_LAYOUTS.arrows.floatsPerRecord * SLOT_LAYOUTS.arrows.capacity),
    };
    this.#interleaved = {
      lines: new THREE.InterleavedBuffer(this.#arrays.lines, SLOT_LAYOUTS.lines.floatsPerRecord),
      // InstancedInterleavedBuffer with meshPerAttribute = 1 ensures WebGL advances
      // box/arrow attributes once per instance rather than once per cube/cone vertex.
      boxes: new THREE.InstancedInterleavedBuffer(
        this.#arrays.boxes,
        SLOT_LAYOUTS.boxes.floatsPerRecord,
        1,
      ),
      arrows: new THREE.InstancedInterleavedBuffer(
        this.#arrays.arrows,
        SLOT_LAYOUTS.arrows.floatsPerRecord,
        1,
      ),
    };
    this.#interleaved.lines.setUsage(THREE.DynamicDrawUsage);
    this.#interleaved.boxes.setUsage(THREE.DynamicDrawUsage);
    this.#interleaved.arrows.setUsage(THREE.DynamicDrawUsage);

    // 1. Line ribbon batch: x, y, z, s, side, r, g, b, packed, stableId, alpha
    this.#lineGeo = new THREE.BufferGeometry();
    this.#lineGeo.setAttribute(
      "position",
      new THREE.InterleavedBufferAttribute(this.#interleaved.lines, 3, 0),
    );
    this.#lineGeo.setAttribute(
      "aS",
      new THREE.InterleavedBufferAttribute(this.#interleaved.lines, 1, 3),
    );
    this.#lineGeo.setAttribute(
      "aSide",
      new THREE.InterleavedBufferAttribute(this.#interleaved.lines, 1, 4),
    );
    this.#lineGeo.setAttribute(
      "aColor",
      new THREE.InterleavedBufferAttribute(this.#interleaved.lines, 3, 5),
    );
    this.#lineGeo.setAttribute(
      "aPacked",
      new THREE.InterleavedBufferAttribute(this.#interleaved.lines, 1, 8),
    );
    this.#lineGeo.setAttribute(
      "aStableId",
      new THREE.InterleavedBufferAttribute(this.#interleaved.lines, 1, 9),
    );
    this.#lineGeo.setAttribute(
      "aAlpha",
      new THREE.InterleavedBufferAttribute(this.#interleaved.lines, 1, 10),
    );
    this.#lineGeo.setDrawRange(0, 0);

    const lineMat = this.#createLineMaterial({ forPicking: false });
    const linePickMat = this.#createLineMaterial({ forPicking: true });
    this.#disposables.push(lineMat, linePickMat);
    const lineMesh = new THREE.Mesh(this.#lineGeo, lineMat);
    const linePickMesh = new THREE.Mesh(this.#lineGeo, linePickMat);
    lineMesh.frustumCulled = false;
    linePickMesh.frustumCulled = false;

    // 2. Instanced boxes batch: center(3), scale(3), quat(4), color(3), stableId(1), packed(1)
    const baseBox = new THREE.BoxGeometry(1, 1, 1);
    this.#disposables.push(baseBox);
    this.#boxGeo = new THREE.InstancedBufferGeometry();
    this.#boxGeo.index = baseBox.index;
    this.#boxGeo.attributes.position = baseBox.attributes.position;
    this.#boxGeo.attributes.normal = baseBox.attributes.normal;
    this.#boxGeo.setAttribute(
      "iCenter",
      new THREE.InterleavedBufferAttribute(this.#interleaved.boxes, 3, 0),
    );
    this.#boxGeo.setAttribute(
      "iScale",
      new THREE.InterleavedBufferAttribute(this.#interleaved.boxes, 3, 3),
    );
    this.#boxGeo.setAttribute(
      "iQuat",
      new THREE.InterleavedBufferAttribute(this.#interleaved.boxes, 4, 6),
    );
    this.#boxGeo.setAttribute(
      "iColor",
      new THREE.InterleavedBufferAttribute(this.#interleaved.boxes, 3, 10),
    );
    this.#boxGeo.setAttribute(
      "iStableId",
      new THREE.InterleavedBufferAttribute(this.#interleaved.boxes, 1, 13),
    );
    this.#boxGeo.setAttribute(
      "iPacked",
      new THREE.InterleavedBufferAttribute(this.#interleaved.boxes, 1, 14),
    );
    this.#boxGeo.instanceCount = 0;

    const boxMat = this.#createBoxMaterial({ forPicking: false });
    const boxPickMat = this.#createBoxMaterial({ forPicking: true });
    this.#disposables.push(boxMat, boxPickMat);
    const boxMesh = new THREE.Mesh(this.#boxGeo, boxMat);
    const boxPickMesh = new THREE.Mesh(this.#boxGeo, boxPickMat);
    boxMesh.frustumCulled = false;
    boxPickMesh.frustumCulled = false;

    // 3. Instanced velocity/direction arrows batch: center(3), lenRadius(2), quat(4), color(3), stableId(1), packed(1)
    const baseArrow = new THREE.ConeGeometry(1.0, 1.0, 8);
    baseArrow.rotateZ(-Math.PI / 2);
    baseArrow.translate(0.5, 0, 0);
    this.#disposables.push(baseArrow);
    this.#arrowGeo = new THREE.InstancedBufferGeometry();
    this.#arrowGeo.index = baseArrow.index;
    this.#arrowGeo.attributes.position = baseArrow.attributes.position;
    this.#arrowGeo.attributes.normal = baseArrow.attributes.normal;
    this.#arrowGeo.setAttribute(
      "iCenter",
      new THREE.InterleavedBufferAttribute(this.#interleaved.arrows, 3, 0),
    );
    this.#arrowGeo.setAttribute(
      "iLenRadius",
      new THREE.InterleavedBufferAttribute(this.#interleaved.arrows, 2, 3),
    );
    this.#arrowGeo.setAttribute(
      "iQuat",
      new THREE.InterleavedBufferAttribute(this.#interleaved.arrows, 4, 5),
    );
    this.#arrowGeo.setAttribute(
      "iColor",
      new THREE.InterleavedBufferAttribute(this.#interleaved.arrows, 3, 9),
    );
    this.#arrowGeo.setAttribute(
      "iStableId",
      new THREE.InterleavedBufferAttribute(this.#interleaved.arrows, 1, 12),
    );
    this.#arrowGeo.setAttribute(
      "iPacked",
      new THREE.InterleavedBufferAttribute(this.#interleaved.arrows, 1, 13),
    );
    this.#arrowGeo.instanceCount = 0;

    const arrowMat = this.#createArrowMaterial({ forPicking: false });
    const arrowPickMat = this.#createArrowMaterial({ forPicking: true });
    this.#disposables.push(arrowMat, arrowPickMat);
    const arrowMesh = new THREE.Mesh(this.#arrowGeo, arrowMat);
    const arrowPickMesh = new THREE.Mesh(this.#arrowGeo, arrowPickMat);
    arrowMesh.frustumCulled = false;
    arrowPickMesh.frustumCulled = false;

    this.#scene.add(lineMesh, boxMesh, arrowMesh);
    this.#pickScene.add(linePickMesh, boxPickMesh, arrowPickMesh);
  }

  #createLineMaterial({ forPicking }: { forPicking: boolean }): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: this.#shaderUniforms,
      side: THREE.DoubleSide,
      transparent: !forPicking,
      depthWrite: forPicking,
      vertexShader: `
        attribute float aS;
        attribute float aSide;
        attribute vec3 aColor;
        attribute float aPacked;
        attribute float aStableId;
        attribute float aAlpha;
        varying float vS;
        varying float vSide;
        varying vec3 vColor;
        varying float vTopicIdx;
        varying float vStyle;
        varying float vStableId;
        varying float vAlpha;
        void main() {
          vS = aS;
          vSide = aSide;
          vColor = aColor;
          float raw = floor(aPacked + 0.5);
          vTopicIdx = floor(raw / 16.0);
          vStyle = raw - vTopicIdx * 16.0;
          vStableId = aStableId;
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        ${PICK_ID_ENCODING_GLSL}
        uniform float uSelectedId;
        uniform float uHoveredId;
        uniform sampler2D uTopicMask;
        varying float vS;
        varying float vSide;
        varying vec3 vColor;
        varying float vTopicIdx;
        varying float vStyle;
        varying float vStableId;
        varying float vAlpha;
        void main() {
          vec4 mask = texture2D(uTopicMask, vec2((vTopicIdx + 0.5) / 256.0, 0.5));
          if (mask.r < 0.5) discard;
          ${
            forPicking
              ? `gl_FragColor = encodePickId(vStableId);`
              : `
          if (vStyle > 0.5 && vStyle < 1.5) {
            if (fract(vS / 6.0) > 0.52) discard;
          } else if (vStyle >= 1.5) {
            if (abs(vSide) < 0.28) discard;
          }
          vec3 col = vColor;
          if (mask.g > 0.5) col = mix(col, vec3(0.22, 0.98, 0.72), 0.75);
          bool isSel = abs(vStableId - uSelectedId) < 0.5;
          bool isHov = abs(vStableId - uHoveredId) < 0.5;
          if (isSel) col = vec3(1.0, 0.35, 0.82);
          else if (isHov) col = vec3(0.35, 1.0, 0.95);
          gl_FragColor = vec4(col, clamp(vAlpha, 0.15, 1.0));
          `
          }
        }
      `,
    });
  }

  #createBoxMaterial({ forPicking }: { forPicking: boolean }): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: this.#shaderUniforms,
      transparent: !forPicking,
      depthWrite: true,
      vertexShader: `
        ${QUAT_ROTATE_GLSL}
        attribute vec3 iCenter;
        attribute vec3 iScale;
        attribute vec4 iQuat;
        attribute vec3 iColor;
        attribute float iStableId;
        attribute float iPacked;
        varying vec3 vColor;
        varying vec3 vNormal;
        varying float vStableId;
        varying float vTopicIdx;
        varying float vAlpha;
        void main() {
          float raw = floor(iPacked + 0.5);
          vTopicIdx = floor(raw / 1024.0);
          vAlpha = (raw - vTopicIdx * 1024.0) / 1000.0;
          vColor = iColor;
          vStableId = iStableId;
          vec3 scaled = position * iScale;
          vec3 rotated = rotateByQuat(scaled, iQuat);
          vNormal = normalize(rotateByQuat(normal, iQuat));
          gl_Position = projectionMatrix * modelViewMatrix * vec4(iCenter + rotated, 1.0);
        }
      `,
      fragmentShader: `
        ${PICK_ID_ENCODING_GLSL}
        uniform float uSelectedId;
        uniform float uHoveredId;
        uniform sampler2D uTopicMask;
        varying vec3 vColor;
        varying vec3 vNormal;
        varying float vStableId;
        varying float vTopicIdx;
        varying float vAlpha;
        void main() {
          vec4 mask = texture2D(uTopicMask, vec2((vTopicIdx + 0.5) / 256.0, 0.5));
          if (mask.r < 0.5) discard;
          ${
            forPicking
              ? `gl_FragColor = encodePickId(vStableId);`
              : `
          float shade = 0.55 + 0.45 * max(dot(vNormal, normalize(vec3(0.4, -0.3, 0.85))), 0.0);
          vec3 col = vColor * shade;
          if (mask.g > 0.5) col = mix(col, vec3(0.22, 0.98, 0.72), 0.55);
          bool isSel = abs(vStableId - uSelectedId) < 0.5;
          bool isHov = abs(vStableId - uHoveredId) < 0.5;
          if (isSel) col = mix(col, vec3(1.0, 0.25, 0.72), 0.75);
          else if (isHov) col = mix(col, vec3(0.45, 1.0, 0.95), 0.65);
          gl_FragColor = vec4(col, clamp(vAlpha, 0.2, 1.0));
          `
          }
        }
      `,
    });
  }

  #createArrowMaterial({ forPicking }: { forPicking: boolean }): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: this.#shaderUniforms,
      transparent: !forPicking,
      depthWrite: true,
      vertexShader: `
        ${QUAT_ROTATE_GLSL}
        attribute vec3 iCenter;
        attribute vec2 iLenRadius;
        attribute vec4 iQuat;
        attribute vec3 iColor;
        attribute float iStableId;
        attribute float iPacked;
        varying vec3 vColor;
        varying vec3 vNormal;
        varying float vStableId;
        varying float vTopicIdx;
        varying float vAlpha;
        void main() {
          float raw = floor(iPacked + 0.5);
          vTopicIdx = floor(raw / 1024.0);
          vAlpha = (raw - vTopicIdx * 1024.0) / 1000.0;
          vColor = iColor;
          vStableId = iStableId;
          vec3 scaled = vec3(position.x * iLenRadius.x, position.y * iLenRadius.y, position.z * iLenRadius.y);
          vec3 rotated = rotateByQuat(scaled, iQuat);
          vNormal = normalize(rotateByQuat(normal, iQuat));
          gl_Position = projectionMatrix * modelViewMatrix * vec4(iCenter + rotated, 1.0);
        }
      `,
      fragmentShader: `
        ${PICK_ID_ENCODING_GLSL}
        uniform float uSelectedId;
        uniform float uHoveredId;
        uniform sampler2D uTopicMask;
        varying vec3 vColor;
        varying vec3 vNormal;
        varying float vStableId;
        varying float vTopicIdx;
        varying float vAlpha;
        void main() {
          vec4 mask = texture2D(uTopicMask, vec2((vTopicIdx + 0.5) / 256.0, 0.5));
          if (mask.r < 0.5) discard;
          ${
            forPicking
              ? `gl_FragColor = encodePickId(vStableId);`
              : `
          float shade = 0.65 + 0.35 * max(dot(vNormal, normalize(vec3(0.4, -0.3, 0.85))), 0.0);
          vec3 col = vColor * shade;
          if (mask.g > 0.5) col = mix(col, vec3(0.22, 0.98, 0.72), 0.55);
          bool isSel = abs(vStableId - uSelectedId) < 0.5;
          bool isHov = abs(vStableId - uHoveredId) < 0.5;
          if (isSel) col = vec3(1.0, 0.35, 0.82);
          else if (isHov) col = vec3(0.45, 1.0, 0.95);
          gl_FragColor = vec4(col, clamp(vAlpha, 0.2, 1.0));
          `
          }
        }
      `,
    });
  }

  public applyPacket(packet: FramePacket): void {
    const t0 = performance.now();
    const layout = SLOT_LAYOUTS[packet.slotKey];
    const clampedCount = Math.max(0, Math.min(packet.count, layout.capacity));
    const activeFloats = clampedCount * layout.floatsPerRecord;
    if (activeFloats > 0) {
      const src = new Float32Array(packet.buffer, 0, activeFloats);
      this.#arrays[packet.slotKey].set(src, 0);
      const ib = this.#interleaved[packet.slotKey];
      ib.updateRange.offset = 0;
      ib.updateRange.count = activeFloats;
      ib.needsUpdate = true;
    }

    this.#activeCounts[packet.slotKey] = clampedCount;
    if (packet.slotKey === "lines") {
      this.#lineGeo.setDrawRange(0, clampedCount);
    } else if (packet.slotKey === "boxes") {
      this.#boxGeo.instanceCount = clampedCount;
    } else {
      this.#arrowGeo.instanceCount = clampedCount;
    }
    this.#lastCopyMs = performance.now() - t0;
  }

  public setTopicMask(
    topicIndex: number,
    { visible, highlight }: { visible: boolean; highlight: boolean },
  ): void {
    if (topicIndex < 0 || topicIndex >= DATA_TEXTURE_SIZE) {
      return;
    }
    this.#topicMaskData[topicIndex * 4] = visible ? 255 : 0;
    this.#topicMaskData[topicIndex * 4 + 1] = highlight ? 255 : 0;
    this.#topicMaskTex.needsUpdate = true;
  }

  public setGridVisible({ visible }: { visible: boolean }): void {
    this.#grid.visible = visible;
    this.#axes.visible = visible;
  }

  public setSelection(selected?: PickedEntity, hovered?: PickedEntity): void {
    this.#shaderUniforms.uSelectedId.value = selected?.stableId ?? -1;
    this.#shaderUniforms.uHoveredId.value = hovered?.stableId ?? -1;
  }

  public orbit(deltaX: number, deltaY: number): void {
    this.#camAzimuth -= deltaX * 0.007;
    this.#camElevation = Math.max(0.05, Math.min(1.52, this.#camElevation + deltaY * 0.007));
    this.#updateCameraTransform();
  }

  public pan(deltaX: number, deltaY: number): void {
    const scale = this.#camDistance * 0.0018;
    const rightX = -Math.sin(this.#camAzimuth);
    const rightY = Math.cos(this.#camAzimuth);
    const fwdX = -Math.cos(this.#camAzimuth);
    const fwdY = -Math.sin(this.#camAzimuth);
    this.#camTarget.x += (-deltaX * rightX + deltaY * fwdX) * scale;
    this.#camTarget.y += (-deltaX * rightY + deltaY * fwdY) * scale;
    this.#updateCameraTransform();
  }

  public zoom(deltaY: number): void {
    const factor = deltaY > 0 ? 1.09 : 0.92;
    this.#camDistance = Math.max(2, Math.min(800, this.#camDistance * factor));
    this.#updateCameraTransform();
  }

  public focusFrame(): void {
    this.#camTarget.set(0, 0, 0);
    this.#updateCameraTransform();
  }

  public resetCamera(): void {
    this.#camTarget.set(0, 0, 0);
    this.#camAzimuth = Math.PI + 0.65;
    this.#camElevation = 0.55;
    this.#camDistance = 42;
    this.#updateCameraTransform();
  }

  #updateCameraTransform(): void {
    const cosElev = Math.cos(this.#camElevation);
    const x = this.#camTarget.x + this.#camDistance * cosElev * Math.cos(this.#camAzimuth);
    const y = this.#camTarget.y + this.#camDistance * cosElev * Math.sin(this.#camAzimuth);
    const z = this.#camTarget.z + this.#camDistance * Math.sin(this.#camElevation);
    this.#camera.position.set(x, y, z);
    this.#camera.lookAt(this.#camTarget);
  }

  public resize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (w === this.#width && h === this.#height) {
      return;
    }
    this.#width = w;
    this.#height = h;
    this.#renderer.setSize(w, h, false);
    this.#camera.aspect = w / h;
    this.#camera.updateProjectionMatrix();
  }

  public pick(clientX: number, clientY: number, rect: DOMRect): PickedEntity | undefined {
    const startMs = performance.now();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    if (localX < 0 || localY < 0 || localX >= rect.width || localY >= rect.height) {
      return undefined;
    }
    const px = Math.floor((localX / rect.width) * this.#width);
    const py = Math.floor((localY / rect.height) * this.#height);

    this.#camera.setViewOffset(this.#width, this.#height, px, py, 1, 1);
    const prevTarget = this.#renderer.getRenderTarget();
    this.#renderer.setRenderTarget(this.#pickTarget);
    this.#renderer.clear();
    this.#renderer.render(this.#pickScene, this.#camera);
    this.#renderer.readRenderTargetPixels(this.#pickTarget, 0, 0, 1, 1, this.#pickPixel);
    this.#renderer.setRenderTarget(prevTarget);
    this.#camera.clearViewOffset();

    this.#lastPickMs = performance.now() - startMs;
    return decodePickId(
      this.#pickPixel[0] ?? 0,
      this.#pickPixel[1] ?? 0,
      this.#pickPixel[2] ?? 0,
      this.#pickPixel[3] ?? 0,
    );
  }

  public render(): Buffer3DRenderStats {
    this.#renderer.render(this.#scene, this.#camera);
    return {
      drawCalls: this.#renderer.info.render.calls,
      activeCounts: { ...this.#activeCounts },
      copyDurationMs: this.#lastCopyMs,
      pickLatencyMs: this.#lastPickMs,
    };
  }

  public dispose(): void {
    this.#pickTarget.dispose();
    this.#topicMaskTex.dispose();
    this.#lineGeo.dispose();
    this.#boxGeo.dispose();
    this.#arrowGeo.dispose();
    for (const resource of this.#disposables) {
      resource.dispose();
    }
    this.#renderer.dispose();
  }
}
