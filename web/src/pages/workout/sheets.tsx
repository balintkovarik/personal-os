import { ArrowDown, ArrowUp, Copy, Layers, Repeat2, Timer, Trash2 } from "lucide-react";
import { useState } from "react";
import { useNow } from "../../app/hooks";
import { useRestTimer } from "../../app/restTimer";
import type { SetType, WorkoutSet } from "../../data/types";
import { formatClock } from "../../domain/format";
import { Button, IconButton, Segmented, TextArea, TextInput } from "../../ui/controls";
import { List, ListRow } from "../../ui/layout";
import { Sheet, SheetSection } from "../../ui/overlays";
import s from "./workout.module.css";

export function SetSheet({ set, title, onType, onCopy, onNotes, onDelete, onClose }: {
  set: WorkoutSet; title: string;
  onType: (t: SetType) => void; onCopy: (times: number) => void; onNotes: (n: string) => void; onDelete: () => void; onClose: () => void;
}) {
  const [notes, setNotes] = useState(set.notes ?? "");
  const [multi, setMulti] = useState(false);
  const close = () => { if ((set.notes ?? "") !== notes) onNotes(notes); onClose(); };
  return (
    <Sheet title={title} onClose={close}>
      <SheetSection label="Set type">
        <Segmented label="Set type" value={set.type} onChange={onType}
          options={[{ value: "normal", label: "Normal" }, { value: "warmup", label: "Warm-up" }, { value: "drop", label: "Drop set" }]} />
      </SheetSection>
      <SheetSection label="Copy">
        {multi ? (
          <div className={s.presets}>
            {[2, 3, 4, 5].map((n) => (
              <Button key={n} variant="secondary" onClick={() => { onCopy(n); close(); }}>{n}×</Button>
            ))}
          </div>
        ) : (
          <div className={s.actions}>
            <Button variant="secondary" icon={Copy} onClick={() => { onCopy(1); close(); }}>Once</Button>
            <Button variant="secondary" icon={Layers} onClick={() => setMulti(true)}>Multiple</Button>
            <Button variant="danger" icon={Trash2} onClick={() => { onDelete(); onClose(); }}>Delete</Button>
          </div>
        )}
      </SheetSection>
      <SheetSection label="Notes">
        <TextArea rows={2} value={notes} placeholder="e.g. RPE 8, felt easy" onChange={(e) => setNotes(e.target.value)} />
      </SheetSection>
      {set.needsReview && <p className={s.blockMeta}>Imported value looked wrong; it is left out of records until you fix it.</p>}
    </Sheet>
  );
}

export function ExerciseSheet({ name, note, canUp, canDown, onMove, onReplace, onDelete, onNote, onClose }: {
  name: string; note: string; canUp: boolean; canDown: boolean;
  onMove: (d: -1 | 1) => void; onReplace: () => void; onDelete: () => void; onNote: (n: string) => void; onClose: () => void;
}) {
  const [text, setText] = useState(note);
  const close = () => { if (text !== note) onNote(text); onClose(); };
  return (
    <Sheet title={name} onClose={close}>
      <div className={s.actions}>
        <Button variant="secondary" icon={ArrowUp} disabled={!canUp} onClick={() => onMove(-1)}>Up</Button>
        <Button variant="secondary" icon={ArrowDown} disabled={!canDown} onClick={() => onMove(1)}>Down</Button>
        <Button variant="secondary" icon={Repeat2} onClick={() => { onClose(); onReplace(); }}>Replace</Button>
      </div>
      <SheetSection label="Note">
        <TextArea rows={2} value={text} placeholder="Shown with this exercise" onChange={(e) => setText(e.target.value)} />
      </SheetSection>
      <Button variant="danger" block icon={Trash2} onClick={() => { onClose(); onDelete(); }}>Remove exercise</Button>
    </Sheet>
  );
}

const PRESETS = [60, 90, 120, 180];

export function RestTimerButton() {
  const timer = useRestTimer();
  const now = useNow(250, !!timer.endsAt);
  const [open, setOpen] = useState(false);
  const left = timer.endsAt ? (timer.endsAt - now) / 1000 : 0;
  return (
    <>
      {timer.endsAt ? (
        <Button variant="tinted" size="sm" icon={Timer} onClick={() => setOpen(true)} aria-label="Rest timer">
          <span className="num">{formatClock(left)}</span>
        </Button>
      ) : (
        <IconButton icon={Timer} label="Rest timer" onClick={() => setOpen(true)} />
      )}
      {open && (
        <Sheet title="Rest timer" onClose={() => setOpen(false)}>
          {timer.endsAt && <p className={s.timerBig}>{formatClock(left)}</p>}
          <div className={s.presets}>
            {PRESETS.map((sec) => (
              <Button key={sec} variant={timer.duration === sec ? "tinted" : "secondary"} onClick={() => timer.start(sec)}>
                {formatClock(sec)}
              </Button>
            ))}
          </div>
          {timer.endsAt && (
            <div className={s.actions}>
              <Button variant="secondary" onClick={() => timer.add(-15)}>−15 s</Button>
              <Button variant="secondary" onClick={() => timer.add(15)}>+15 s</Button>
              <Button variant="danger" onClick={timer.stop}>Stop</Button>
            </div>
          )}
        </Sheet>
      )}
    </>
  );
}

const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function TimeSheet({ title, value, onSave, onClose }: { title: string; value: string | null; onSave: (iso: string) => void; onClose: () => void }) {
  const [v, setV] = useState(toLocalInput(value ?? new Date().toISOString()));
  return (
    <Sheet title={title} onClose={onClose}>
      <TextInput type="datetime-local" value={v} onChange={(e) => setV(e.target.value)} aria-label={title} />
      <Button block onClick={() => { if (v) onSave(new Date(v).toISOString()); onClose(); }}>Save</Button>
    </Sheet>
  );
}

export function NotesSheet({ value, onSave, onClose }: { value: string; onSave: (v: string) => void; onClose: () => void }) {
  const [v, setV] = useState(value);
  return (
    <Sheet title="Workout notes" onClose={() => { onSave(v); onClose(); }}>
      <TextArea rows={5} value={v} autoFocus placeholder="How did it go?" onChange={(e) => setV(e.target.value)} />
    </Sheet>
  );
}

export function ReorderSheet({ items, onMove, onClose }: { items: { id: string; name: string }[]; onMove: (id: string, d: -1 | 1) => void; onClose: () => void }) {
  return (
    <Sheet title="Reorder exercises" onClose={onClose}>
      <List>
        {items.map((it, i) => (
          <ListRow key={it.id} label={it.name} end={
            <span className={s.reorderRow}>
              <IconButton icon={ArrowUp} label={`Move ${it.name} up`} size="sm" disabled={i === 0} onClick={() => onMove(it.id, -1)} />
              <IconButton icon={ArrowDown} label={`Move ${it.name} down`} size="sm" disabled={i === items.length - 1} onClick={() => onMove(it.id, 1)} />
            </span>
          } />
        ))}
      </List>
    </Sheet>
  );
}
