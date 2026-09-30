import { useState } from "react";
import { createRoot } from "react-dom/client";
import { CommandPalette } from "../src/renderer/CommandPalette";
import { ModelPicker } from "../src/renderer/ModelPicker";
import { ConfirmDialog, useModalDialog } from "../src/renderer/ui/primitives";
import type { ProviderConfig } from "../src/shared/contracts";

const providers: ProviderConfig[] = [
  {
    id: "first",
    name: "First model",
    protocol: "openai-chat",
    baseUrl: "https://example.com",
    modelId: "first-model",
    hasCredential: true,
    capabilities: {
      tools: true,
      images: false,
      reasoning: false,
      parallelTools: false,
    },
    enabled: true,
    updatedAt: "2026-01-01",
  },
  {
    id: "second",
    name: "Second model",
    protocol: "openai-chat",
    baseUrl: "https://example.com",
    modelId: "second-model",
    hasCredential: true,
    capabilities: {
      tools: true,
      images: false,
      reasoning: false,
      parallelTools: false,
    },
    enabled: true,
    updatedAt: "2026-01-01",
  },
];

function NestedPicker({ onClose }: { onClose: () => void }) {
  const ref = useModalDialog<HTMLDivElement>(onClose);
  return (
    <div role="dialog" aria-label="Parent dialog" ref={ref} tabIndex={-1}>
      <ModelPicker
        providers={providers}
        activeId="first"
        language="en-US"
        label="Nested model"
        onChange={() => {}}
      />
    </div>
  );
}

function KeyboardFixture() {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [parentOpen, setParentOpen] = useState(false);
  const [cancelled, setCancelled] = useState(0);
  const [confirmed, setConfirmed] = useState(0);
  const [picked, setPicked] = useState("");
  const [model, setModel] = useState("first");
  const [backgroundActions, setBackgroundActions] = useState(0);
  return (
    <>
      <main>
        <button type="button" onClick={() => setConfirmOpen(true)}>
          Open confirm
        </button>
        <button type="button" onClick={() => setPaletteOpen(true)}>
          Open palette
        </button>
        <button type="button" onClick={() => setParentOpen(true)}>
          Open nested picker
        </button>
        <button
          type="button"
          onClick={() => setBackgroundActions((count) => count + 1)}
        >
          Background action
        </button>
        <ModelPicker
          providers={providers}
          activeId={model}
          language="en-US"
          label="Select model"
          onChange={setModel}
        />
        <output data-testid="cancelled">{cancelled}</output>
        <output data-testid="confirmed">{confirmed}</output>
        <output data-testid="picked">{picked}</output>
        <output data-testid="model">{model}</output>
        <output data-testid="background-actions">{backgroundActions}</output>
      </main>
      <ConfirmDialog
        open={confirmOpen}
        title="Confirm action"
        onCancel={() => {
          setCancelled((count) => count + 1);
          setConfirmOpen(false);
        }}
        onConfirm={() => {
          setConfirmed((count) => count + 1);
          setConfirmOpen(false);
        }}
      />
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onPick={(item) => setPicked(item.id)}
        sessions={[
          { id: "login", title: "Fix login bug", projectId: "project" },
          { id: "host", title: "Refactor host", projectId: "project" },
        ]}
        language="en-US"
      />
      {parentOpen && <NestedPicker onClose={() => setParentOpen(false)} />}
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing keyboard regression fixture root");
createRoot(root).render(<KeyboardFixture />);
