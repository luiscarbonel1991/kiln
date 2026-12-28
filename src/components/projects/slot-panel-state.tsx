"use client";

import {
  type ComponentProps,
  createContext,
  useContext,
  useMemo,
  useState,
} from "react";

type Overtaken = boolean | "scene";

// What the parts of one frame's panel share, drawn apart by the server.
interface Shared {
  // The "Empty scene" panel, and the button at the foot that opened it on its
  // mount section; null when its own did.
  settingOpen: boolean;
  settingFrom: HTMLElement | null;
  openSetting: (open: boolean, from?: HTMLElement) => void;
  // A take was refused because the plan changed under the page, or the scene
  // of a composed frame was. Its button goes when the board catches up, so the
  // foot says it (SlotOvertaken).
  overtaken: Overtaken;
  setOvertaken: (overtaken: Overtaken) => void;
}

const Panel = createContext<Shared | null>(null);

// Null outside a frame's panel (the chat's card, the editor).
export const useSlotPanel = () => useContext(Panel);

// The panel itself, which holds what they share.
export function SlotPanelSection(props: ComponentProps<"section">) {
  const [setting, setSetting] = useState<{
    settingOpen: boolean;
    settingFrom: HTMLElement | null;
  }>({ settingOpen: false, settingFrom: null });
  const [overtaken, setOvertaken] = useState<Overtaken>(false);
  const shared = useMemo<Shared>(
    () => ({
      ...setting,
      openSetting: (settingOpen, from) =>
        setSetting({ settingOpen, settingFrom: from ?? null }),
      overtaken,
      setOvertaken,
    }),
    [setting, overtaken],
  );
  return (
    <Panel.Provider value={shared}>
      <section {...props} />
    </Panel.Provider>
  );
}
