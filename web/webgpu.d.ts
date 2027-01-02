// TypeScript 內建的 dom 型別有 WebGPU 的介面，但少了這兩個宣告；只補頁面用到的部分。
interface HTMLCanvasElement {
  getContext(contextId: "webgpu"): GPUCanvasContext | null;
}

declare var GPUBufferUsage: {
  readonly COPY_DST: number;
  readonly UNIFORM: number;
  readonly VERTEX: number;
};
