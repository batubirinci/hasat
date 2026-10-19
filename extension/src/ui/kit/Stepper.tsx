import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n";
import { Button } from "./index";

export type Step = 1 | 2 | 3;

/** Where the back arrow leads: the previous step, home from step 1, and nowhere while step 3 is running. */
export const backFrom = (step: Step, running: boolean): Step | "home" => (step === 1 ? "home" : step === 3 && running ? 3 : ((step - 1) as Step));

/** The step state of a tool flow and its back action (onHome leaves the tool). */
export function useStepper(onHome: () => void, running: boolean): [Step, (s: Step) => void, () => void] {
  const [step, setStep] = useState<Step>(1);
  const back = () => {
    const to = backFrom(step, running);
    if (to === "home") onHome();
    else setStep(to);
  };
  return [step, setStep, back];
}

/** The shared Seç → Ayarla → Çalıştır frame: back arrow, tool name, "2 / 3", a thin progress bar and the step names. */
export function Stepper({ title, step, running = false, onBack, children }: { title: string; step: Step; running?: boolean; onBack: () => void; children: ReactNode }) {
  const names = [t("step.pick"), t("step.setup"), t("step.run")];
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [step]); // the previous step's controls are gone; start the new step at its heading
  return (
    <div className="stepper">
      <div className="stepper-head">
        <Button variant="ghost" icon="back" label={t("common.back")} disabled={backFrom(step, running) === step} onClick={onBack} />
        <h2 ref={heading} tabIndex={-1}>
          {title}
        </h2>
        <span className="stepper-count">{t("step.count", { step, total: 3 })}</span>
      </div>
      <div className="stepper-bar" role="progressbar" aria-label={t("step.progress")} aria-valuemin={1} aria-valuemax={3} aria-valuenow={step} aria-valuetext={names[step - 1]}>
        <span style={{ width: `${(step / 3) * 100}%` }} />
      </div>
      <ol className="stepper-steps">
        {names.map((n, i) => (
          <li key={n} aria-current={i + 1 === step ? "step" : undefined}>
            {n}
          </li>
        ))}
      </ol>
      {children}
    </div>
  );
}
