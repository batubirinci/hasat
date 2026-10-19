import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../src/ui/i18n";
import { Button, StatusDot, Toggle } from "../src/ui/kit";
import { backFrom, Stepper } from "../src/ui/kit/Stepper";
import { click, render } from "./render";

beforeEach(() => setLang("tr"));
afterEach(() => (document.body.innerHTML = ""));

describe("stepper", () => {
  it("back goes one step back, home from step 1, nowhere while step 3 runs", () => {
    expect(backFrom(1, false)).toBe("home");
    expect(backFrom(2, false)).toBe(1);
    expect(backFrom(3, false)).toBe(2);
    expect(backFrom(3, true)).toBe(3);
  });
  it("shows the tool name, 2 / 3, the step names and an accessible progress bar", () => {
    const onBack = vi.fn();
    const { el } = render(
      <Stepper title="Liste" step={2} onBack={onBack}>
        <p>içerik</p>
      </Stepper>,
    );
    expect(el.querySelector("h2")?.textContent).toBe("Liste");
    expect(el.querySelector(".stepper-count")?.textContent).toBe("2 / 3");
    expect([...el.querySelectorAll(".stepper-steps li")].map((li) => li.textContent)).toEqual(["Seç", "Ayarla", "Çalıştır"]);
    expect(el.querySelector('[aria-current="step"]')?.textContent).toBe("Ayarla");
    const bar = el.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute("aria-valuenow")).toBe("2");
    expect(bar.getAttribute("aria-valuetext")).toBe("Ayarla");
    click(el.querySelector('button[aria-label="Geri"]'));
    expect(onBack).toHaveBeenCalledOnce();
  });
  it("disables the back arrow while the run step is running", () => {
    const { el } = render(<Stepper title="Liste" step={3} running onBack={() => {}}>{null}</Stepper>);
    expect((el.querySelector('button[aria-label="Geri"]') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("kit", () => {
  it("an icon-only button is named by its label; the icon is hidden from screen readers", () => {
    const { el } = render(<Button icon="more" label="Diğer" />);
    const b = el.querySelector("button")!;
    expect(b.getAttribute("aria-label")).toBe("Diğer");
    expect(b.getAttribute("type")).toBe("button");
    expect(b.classList.contains("btn-icon")).toBe(true);
    expect(b.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });
  it("a toggle is a switch", () => {
    const onChange = vi.fn();
    const { el } = render(<Toggle label="Veriyi temizle" checked={false} onChange={onChange} />);
    const input = el.querySelector('input[role="switch"]')!;
    click(input);
    expect(onChange).toHaveBeenCalledWith(true);
  });
  it("a status dot carries its meaning as text, not only colour", () => {
    const { el } = render(<StatusDot tone="ok" label="Tamamlandı" />);
    const dot = el.querySelector(".dot")!;
    expect(dot.getAttribute("aria-label")).toBe("Tamamlandı");
    expect(dot.getAttribute("title")).toBe("Tamamlandı");
  });
});
