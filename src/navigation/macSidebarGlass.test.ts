import { describe, expect, it } from "vitest";
import { sidebarGlassGeometry } from "./macSidebarGlass";

const at = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const expanded = {
  sidebar: at(0, 38, 280, 640),
  primary: at(10, 100, 260, 220),
  viewport: at(0, 0, 1200, 720),
  scrollport: at(10, 90, 260, 490),
  selected: at(15, 139, 250, 34),
  destination: "creative",
  collapsed: false,
};

describe("Mac sidebar glass geometry", () => {
  it("puts the expanded glass behind the navigation and its project list", () => {
    expect(sidebarGlassGeometry(expanded)).toEqual({
      track: at(4, 42, 272, 632),
      lens: at(15, 139, 250, 34),
      destination: "creative",
      collapsed: false,
    });
  });

  it("shrinks to one compact capsule around only the navigation controls", () => {
    const compact = sidebarGlassGeometry({
      ...expanded,
      collapsed: true,
      sidebar: at(0, 38, 64, 640),
      primary: at(8, 53, 48, 206),
      scrollport: at(8, 50, 48, 535),
      selected: at(12, 95, 40, 40),
    });
    expect(compact.track).toEqual(at(8, 53, 48, 206));
    expect(compact.lens).toEqual(at(12, 95, 40, 40));
    expect(compact.destination).toBe("creative");
  });

  it("clips the native lens at the scroll boundary rather than covering neighboring UI", () => {
    expect(sidebarGlassGeometry({ ...expanded, selected: at(15, 75, 250, 34) }).lens)
      .toEqual(at(15, 90, 250, 19));
    expect(sidebarGlassGeometry({ ...expanded, selected: at(15, 40, 250, 34) }).lens).toBeNull();
    expect(sidebarGlassGeometry({ ...expanded, selected: null, destination: null }).lens).toBeNull();
  });
});
