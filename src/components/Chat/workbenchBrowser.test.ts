import { describe, expect, it } from "vitest";
import { browserAddress, browserLinks } from "./workbenchBrowserBridge";

describe("workbench browser addresses", () => {
  it("accepts public domains and explicitly addressed local development sites", () => {
    expect(browserAddress("  baidu.com  ")).toBe("https://baidu.com/");
    expect(browserAddress("localhost:5173/demo")).toBe("http://localhost:5173/demo");
    expect(browserAddress("http://192.168.1.2:8080")).toBe("http://192.168.1.2:8080/");
  });

  it("never treats local application origins, credentials, and file paths as webpages", () => {
    for (const value of ["hello world", "file:///C:/private.pdf", "javascript:alert(1)",
      "https://tauri.localhost/", "https://user:pass@example.com/", "C:\\folder\\a.pdf"]) {
      expect(browserAddress(value)).toBeNull();
    }
  });

  it("extracts source links from structured results instead of displaying raw tool JSON", () => {
    const result = JSON.stringify({result: {structuredContent: {sources: [
      { url: "https://example.com/model", title: "Product" },
      { url: "file:///C:/secrets.txt" },
    ]}}});
    expect(browserLinks([{ name: "harmony_web_search", input: {}, result }])).toEqual([
      { url: "https://example.com/model", title: "Product" },
    ]);
  });
});
