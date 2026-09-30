import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  type AppearanceConfig,
  AppearanceSettingsView,
  applyAppearanceToDom,
  DEFAULT_APPEARANCE_CONFIG,
} from "../src/renderer/AppearanceSettings.js";
import type { ThemeMode } from "../src/shared/contracts.js";
import "../src/renderer/styles.css";

function Fixture() {
  const params = new URLSearchParams(window.location.search);
  const language = params.get("language") === "en-US" ? "en-US" : "zh-CN";
  const [config, setConfig] = useState(DEFAULT_APPEARANCE_CONFIG);
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [writes, setWrites] = useState(0);
  const onChangeConfig = (next: AppearanceConfig) => {
    const save = () => {
      if (params.has("saveFailure")) throw new Error("Storage unavailable");
      applyAppearanceToDom(theme, next);
      setConfig(next);
      setWrites((value) => value + 1);
    };
    if (params.has("asyncSave")) {
      return new Promise<void>((resolve, reject) => {
        window.addEventListener(
          "appearance-finish-import",
          () => {
            try {
              save();
              resolve();
            } catch (error) {
              reject(error);
            }
          },
          { once: true },
        );
      });
    }
    save();
  };
  applyAppearanceToDom(theme, config);
  return (
    <>
      <output id="appearance-result">
        {JSON.stringify({ config, theme, writes })}
      </output>
      <AppearanceSettingsView
        theme={theme}
        setTheme={setTheme}
        config={config}
        onChangeConfig={onChangeConfig}
        section="studio"
        {...(params.has("language") ? { language } : {})}
      />
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
