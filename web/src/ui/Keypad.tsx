import { ChevronLeft, ChevronRight, Delete } from "lucide-react";
import type { Key } from "../domain/keypad";
import { Button, Icon, IconButton } from "./controls";
import s from "./Keypad.module.css";

const DIGITS: Key[] = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

export type KeypadProps = {
  label: string;
  allowDecimal: boolean;
  steps?: number[];
  onKey: (k: Key) => void;
  onStep?: (delta: number) => void;
  onPrev?: () => void;
  onNext?: () => void;
  onDone: () => void;
};

/** Number pad for weights and reps: avoids the phone keyboard and keeps one-thumb logging fast. */
export function Keypad({ label, allowDecimal, steps, onKey, onStep, onPrev, onNext, onDone }: KeypadProps) {
  return (
    <div className={s.keypad} role="group" aria-label={`${label} keypad`}>
      <div className={s.inner}>
        <div className={s.toolbar}>
          <IconButton icon={ChevronLeft} label="Previous field" size="sm" onClick={onPrev} disabled={!onPrev} />
          <IconButton icon={ChevronRight} label="Next field" size="sm" onClick={onNext} disabled={!onNext} />
          <span className={s.label}>{label}</span>
          <Button size="sm" onClick={onDone}>Done</Button>
        </div>
        {steps && onStep && (
          <div className={s.quick}>
            {steps.map((d) => (
              <button key={d} type="button" className={`${s.key} ${s.quickKey}`} onClick={() => onStep(d)}>
                {d > 0 ? `+${d}` : `−${Math.abs(d)}`}
              </button>
            ))}
          </div>
        )}
        <div className={s.keys}>
          {DIGITS.map((k) => (
            <button key={k} type="button" className={s.key} onClick={() => onKey(k)}>{k}</button>
          ))}
          <button type="button" className={s.key} onClick={() => onKey(".")} disabled={!allowDecimal} aria-label="Decimal point">.</button>
          <button type="button" className={s.key} onClick={() => onKey("0")}>0</button>
          <button type="button" className={s.key} onClick={() => onKey("back")} aria-label="Delete"><Icon icon={Delete} /></button>
        </div>
      </div>
    </div>
  );
}
