// 全台點位（約三百萬點）的繪製：WebGPU 一次畫完；沒有 WebGPU 時用 Canvas 2D 逐點累加密度。

import { gunzip } from "./core.ts";
import type { View } from "./view.ts";

export interface PointData {
  count: number;
  /** x、y 交錯的 u16 格點座標。 */
  xy: Uint16Array<ArrayBuffer>;
  /** 格點 (0, 0) 的世界座標與一格的寬。 */
  x: number;
  y: number;
  unit: number;
}

export interface PointRenderer {
  readonly kind: "webgpu" | "canvas2d";
  readonly canvas: HTMLCanvasElement;
  draw(view: View, rgb: readonly [number, number, number]): void;
  destroy(): void;
}

/** 格式見 crates/query/src/writer.rs 的 overview。 */
export async function decodePoints(packed: Uint8Array<ArrayBuffer>): Promise<PointData> {
  const raw = await gunzip(packed);
  const v = new DataView(raw.buffer);
  const count = v.getUint32(8, true);
  const head = 36;
  if (v.getUint32(0, false) !== 0x54474f56 || v.getUint32(4, true) !== 1 || raw.length !== head + 4 * count) {
    throw new Error("全台點位檔格式不符");
  }
  const xy = new Uint16Array(2 * count);
  for (let axis = 0; axis < 2; axis += 1) {
    const low = head + 2 * axis * count;
    let value = 0;
    for (let i = 0; i < count; i += 1) {
      value = (value + raw[low + i]! + raw[low + count + i]! * 256) & 0xffff;
      xy[2 * i + axis] = value;
    }
  }
  return { count, xy, x: v.getFloat64(12, true), y: v.getFloat64(20, true), unit: v.getFloat64(28, true) };
}

/** 越遠點越小越淡，疊起來才看得出疏密。 */
function look(view: View): { size: number; alpha: number } {
  const t = Math.min(1, Math.max(0, (Math.log2(view.scale / 512) - 7) / 9));
  return { size: 1 + 4 * t, alpha: 0.03 + 0.4 * t };
}

const SHADER = /* wgsl */ `
struct Uniforms { scale: vec2f, offset: vec2f, radius: vec2f, color: vec4f }
@group(0) @binding(0) var<uniform> u: Uniforms;
struct Out { @builtin(position) position: vec4f, @location(0) corner: vec2f }

@vertex fn vertex(@builtin(vertex_index) i: u32, @location(0) p: vec2u) -> Out {
  let corner = vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0;
  return Out(vec4f(vec2f(p) * u.scale + u.offset + corner * u.radius, 0.0, 1.0), corner);
}

@fragment fn fragment(in: Out) -> @location(0) vec4f {
  let inside = 1.0 - smoothstep(0.7, 1.1, length(in.corner));
  return u.color * inside;
}`;

async function webgpu(data: PointData, lost: () => void): Promise<PointRenderer | null> {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("webgpu");
  if (!context) return null;
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: "premultiplied" });

  const vertices = device.createBuffer({ size: data.xy.byteLength, usage: GPUBufferUsage.VERTEX, mappedAtCreation: true });
  new Uint16Array(vertices.getMappedRange()).set(data.xy);
  vertices.unmap();
  const uniforms = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const module = device.createShaderModule({ code: SHADER });
  const over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" };
  const pipeline = await device.createRenderPipelineAsync({
    layout: "auto",
    vertex: { module, buffers: [{ arrayStride: 4, stepMode: "instance", attributes: [{ shaderLocation: 0, offset: 0, format: "uint16x2" }] }] },
    fragment: { module, targets: [{ format, blend: { color: over, alpha: over } }] },
    primitive: { topology: "triangle-strip" },
  });
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniforms } }] });
  let closing = false; // 自己收掉的不算失效
  void device.lost.then(() => closing || lost());

  return {
    kind: "webgpu",
    canvas,
    draw(view, [r, g, b]) {
      const ratio = devicePixelRatio;
      const [width, height] = [Math.max(1, Math.round(view.width * ratio)), Math.max(1, Math.round(view.height * ratio))];
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      // 先用雙精度算好畫面位置再轉成 f32，拉近時點才不會抖。
      const [ox, oy] = view.toScreen(data.x, data.y);
      const step = data.unit * view.scale;
      const { size, alpha } = look(view);
      const radius = (size + 0.5) / 2;
      device.queue.writeBuffer(uniforms, 0, new Float32Array([
        (2 * step) / view.width, (-2 * step) / view.height,
        (2 * ox) / view.width - 1, 1 - (2 * oy) / view.height,
        (2 * radius) / view.width, (2 * radius) / view.height, 0, 0,
        (r / 255) * alpha, (g / 255) * alpha, (b / 255) * alpha, alpha,
      ]));
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.setVertexBuffer(0, vertices);
      pass.draw(4, data.count);
      pass.end();
      device.queue.submit([encoder.finish()]);
    },
    destroy(): void {
      closing = true;
      device.destroy();
    },
  };
}

function canvas2d(data: PointData): PointRenderer {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("瀏覽器不支援 Canvas");
  let image = context.createImageData(1, 1);
  let density = new Uint8Array(1);
  return {
    kind: "canvas2d",
    canvas,
    // 一個 CSS 像素一格，不跟著螢幕密度放大，省記憶體也省時間。
    draw(view, [r, g, b]) {
      const [width, height] = [Math.max(1, Math.round(view.width)), Math.max(1, Math.round(view.height))];
      if (image.width !== width || image.height !== height) {
        [canvas.width, canvas.height] = [width, height];
        image = context.createImageData(width, height);
        density = new Uint8Array(width * height);
      }
      density.fill(0);
      const { size, alpha } = look(view);
      const dot = Math.round(size);
      const [x0, y0] = view.toScreen(data.x, data.y);
      const [ox, oy, step] = [x0 - (dot - 1) / 2, y0 - (dot - 1) / 2, data.unit * view.scale];
      const { xy } = data;
      for (let i = 0; i < xy.length; i += 2) {
        const x = Math.floor(xy[i]! * step + ox);
        const y = Math.floor(xy[i + 1]! * step + oy);
        if (x < 0 || y < 0 || x + dot > width || y + dot > height) continue;
        for (let row = 0; row < dot; row += 1) {
          const at = (y + row) * width + x;
          for (let k = at; k < at + dot; k += 1) if (density[k]! < 255) density[k]! += 1;
        }
      }
      // 疊 n 次的不透明度，和 WebGPU 的混色結果一致。
      const shade = Array.from({ length: 256 }, (_, n) => Math.round(255 * (1 - (1 - alpha) ** n)));
      const pixels = image.data;
      for (let i = 0, k = 0; i < density.length; i += 1, k += 4) {
        pixels[k] = r;
        pixels[k + 1] = g;
        pixels[k + 2] = b;
        pixels[k + 3] = shade[density[i]!]!;
      }
      context.putImageData(image, 0, 0);
    },
    destroy() {},
  };
}

/** `lost`：顯示卡裝置中途失效時呼叫，呼叫端改用 `force2d` 重建。 */
export async function createPointRenderer(data: PointData, lost: () => void, force2d = false): Promise<PointRenderer> {
  if (!force2d) {
    try {
      const gpu = await webgpu(data, lost);
      if (gpu) return gpu;
    } catch (error) {
      console.warn("WebGPU 無法使用，改用 Canvas 2D", error);
    }
  }
  return canvas2d(data);
}
