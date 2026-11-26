export function mountLiquidMetal(host: HTMLButtonElement, canvas: HTMLCanvasElement): {
  pulse(): void;
  dispose(): void;
} | null;
