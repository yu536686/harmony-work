// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mountLiquidMetal } from "./liquidMetal";

afterEach(() => vi.unstubAllGlobals());

it("draws on demand, settles after a keyboard pulse, and cancels pending frames when hidden or disposed", () => {
  let frameId = 0;
  let time = 0;
  const pending = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    pending.set(++frameId, fn);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => pending.delete(id));
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  let framebuffer: unknown;
  const composite = vi.fn();
  const gl = new Proxy({
    LINK_STATUS: 1,
    ACTIVE_UNIFORMS: 2,
    getExtension: () => null,
    getProgramParameter: (_program: unknown, parameter: number) => parameter === 1,
    getShaderParameter: () => true,
    bindFramebuffer: (_target: unknown, target: unknown) => { framebuffer = target; },
    drawArrays: () => { if (framebuffer === null) composite(); },
  }, {
    get: (target, key: string) => Reflect.get(target, key)
      ?? (key.startsWith("create") ? () => ({}) : /^[A-Z_]+$/.test(key) ? 0 : () => {}),
  });
  const box = new DOMRect(0, 0, 180, 44);
  const button = document.createElement("button");
  const canvas = document.createElement("canvas");
  vi.spyOn(button, "getBoundingClientRect").mockReturnValue(box);
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(box);
  vi.spyOn(canvas, "getContext").mockReturnValue(gl as unknown as WebGL2RenderingContext);
  const tick = (count: number) => {
    for (let index = 0; index < count; index++) {
      time += 1000 / 60;
      const queue = Array.from(pending.values());
      pending.clear();
      queue.forEach(callback => callback(time));
    }
  };

  const renderer = mountLiquidMetal(button, canvas);
  expect(renderer).not.toBeNull();
  tick(60);
  expect(composite).toHaveBeenCalledTimes(1);
  renderer!.pulse();
  tick(300);
  expect(composite.mock.calls.length).toBeGreaterThan(1);
  expect(pending.size).toBe(0);

  renderer!.pulse();
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(pending.size).toBe(0);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(pending.size).toBe(1);

  renderer!.dispose();
  expect(pending.size).toBe(0);
  expect(button.hasAttribute("data-metal-ready")).toBe(false);
  hidden.mockRestore();
});
