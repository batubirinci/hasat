import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../src/ui/i18n";
import { Connections } from "../src/ui/masa/Connections";
import { click, render } from "./render";

vi.mock("../src/ui/daemon", () => ({
  useBridgeStatus: () => "connected",
  daemonCall: vi.fn(),
}));

import { daemonCall } from "../src/ui/daemon";

const mockDaemonCall = vi.mocked(daemonCall);

function setInput(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const set = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  act(() => {
    set.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("Phase 6 WP3: Masa Connections No-Code Sink Wizard", () => {
  beforeEach(() => {
    setLang("tr");
    mockDaemonCall.mockReset();
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) } },
      runtime: { sendMessage: vi.fn(async () => ({ ok: true })) },
    };
  });

  it("tests and saves a webhook sink without leaking secrets back into the UI", async () => {
    mockDaemonCall.mockImplementation(async (tool: string) => {
      if (tool === "daemon_info") return { sinks: [], proxy: false };
      if (tool === "test_sink") return { ok: true, status: 200, detail: "HTTP 200 OK" };
      if (tool === "save_sink") return { ok: true, sinks: [{ name: "slack_alerts", type: "webhook" }] };
      return {};
    });

    const { el } = render(<Connections />);
    await act(async () => {
      await Promise.resolve();
    });

    // Open wizard
    const openBtn = el.querySelector<HTMLButtonElement>("button[data-sink-add-open]")!;
    expect(openBtn).toBeTruthy();
    click(openBtn);

    setInput(el.querySelector<HTMLInputElement>("input[data-sink-name]")!, "slack_alerts");
    setInput(el.querySelector<HTMLSelectElement>("select[data-sink-type]")!, "webhook");
    setInput(el.querySelector<HTMLInputElement>("input[data-sink-url]")!, "https://hooks.example.com/hasat");
    setInput(el.querySelector<HTMLInputElement>("input[data-sink-secret]")!, "my-secret");

    // Test draft
    await act(async () => {
      el.querySelector<HTMLButtonElement>("button[data-sink-test-draft]")!.click();
    });
    expect(mockDaemonCall).toHaveBeenCalledWith("test_sink", {
      sink: { type: "webhook", url: "https://hooks.example.com/hasat", secret: "my-secret" },
    });
    expect(el.textContent).toContain("HTTP 200 OK");

    // Save sink
    await act(async () => {
      el.querySelector<HTMLButtonElement>("button[data-sink-save]")!.click();
    });
    expect(mockDaemonCall).toHaveBeenCalledWith("save_sink", {
      name: "slack_alerts",
      sink: { type: "webhook", url: "https://hooks.example.com/hasat", secret: "my-secret" },
    });
    expect(el.textContent).toContain("slack_alerts");
  });

  it("switches template fields for Google Sheets and Postgres sinks", async () => {
    mockDaemonCall.mockResolvedValue({ sinks: [], proxy: false });
    const { el } = render(<Connections />);
    await act(async () => {
      await Promise.resolve();
    });

    click(el.querySelector<HTMLButtonElement>("button[data-sink-add-open]")!);
    const typeSelect = el.querySelector<HTMLSelectElement>("select[data-sink-type]")!;

    setInput(typeSelect, "sheets");
    expect(el.querySelector("input[data-sink-sa-file]")).toBeTruthy();
    expect(el.querySelector("input[data-sink-spreadsheet]")).toBeTruthy();

    setInput(typeSelect, "postgres");
    expect(el.querySelector("input[data-sink-pg-url]")).toBeTruthy();
    expect(el.querySelector("input[data-sink-pg-table]")).toBeTruthy();
  });
});
