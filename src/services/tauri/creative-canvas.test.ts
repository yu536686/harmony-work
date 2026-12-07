import { describe, expect, it } from "vitest";
import { resolveCanvasRequest } from "./creative";

describe("Harvis canvas dimensions", () => {
  it.each([
    ["television", 1536, 864],
    ["vertical", 864, 1536],
    ["store-poster", 1680, 2368],
    ["phone-fullscreen", 3824, 1760],
  ] as const)("sends the advertised %s dimensions", (preset, outputWidth, outputHeight) => {
    expect(resolveCanvasRequest(preset, 100, 200)).toMatchObject({ canvasPreset: preset, outputWidth, outputHeight });
  });

  it("preserves explicit custom dimensions for backend model validation", () => {
    expect(resolveCanvasRequest("custom", 1185, 833)).toMatchObject({ outputWidth: 1185, outputHeight: 833 });
  });

  it.each([0, -1, 1024.5, 8193, Infinity, NaN])("rejects invalid width %s", (width) => {
    expect(() => resolveCanvasRequest("custom", width, 1024)).toThrow();
  });
});
