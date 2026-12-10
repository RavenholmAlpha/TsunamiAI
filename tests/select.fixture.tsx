import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Select, useModalDialog } from "../src/renderer/ui/index";

function ModeDialog({ onClose }: { onClose: () => void }) {
  const ref = useModalDialog<HTMLDivElement>(onClose);
  const [value, setValue] = useState("pass");
  return (
    <div role="dialog" aria-label="Verify dialog" ref={ref} tabIndex={-1}>
      <Select aria-label="Result" value={value} onChange={setValue}>
        <option value="not_run">Not run</option>
        <option value="pass">Pass</option>
        <option value="fail">Fail</option>
      </Select>
      <output data-testid="dialog-value">{value}</output>
    </div>
  );
}

function SelectFixture() {
  const [mode, setMode] = useState("execute");
  const [changes, setChanges] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  return (
    <>
      <main>
        <button type="button">Before</button>
        <Select
          aria-label="Mode"
          value={mode}
          onChange={(next) => {
            setMode(next);
            setChanges((count) => count + 1);
          }}
        >
          <option value="plan">Plan</option>
          <option value="execute">Execute</option>
          <option value="locked" disabled>
            Locked
          </option>
          <option value="goal">Goal</option>
        </Select>
        <Select aria-label="Off" value="a" onChange={() => {}} disabled>
          <option value="a">Alpha</option>
        </Select>
        <button type="button" onClick={() => setDialogOpen(true)}>
          Open dialog
        </button>
        <output data-testid="mode">{mode}</output>
        <output data-testid="changes">{changes}</output>
      </main>
      <div style={{ position: "fixed", bottom: 4, left: 16 }}>
        <Select
          aria-label="Bottom"
          value="one"
          onChange={() => {}}
          options={[
            { value: "one", label: "One" },
            { value: "two", label: "Two" },
            { value: "three", label: "Three" },
            { value: "four", label: "Four" },
          ]}
        />
      </div>
      {dialogOpen && <ModeDialog onClose={() => setDialogOpen(false)} />}
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing select fixture root");
createRoot(root).render(<SelectFixture />);
