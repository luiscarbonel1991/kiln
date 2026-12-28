"use client";

import {
  type ComponentProps,
  createContext,
  useContext,
  useMemo,
  useState,
} from "react";

// "scene" once a composed frame's scene was refused by a page gone stale, and
// the page brought up to date shows no step to say it beside.
type Overtaken = boolean | "scene";

// What the parts of one frame's panel share, drawn apart by the server.
interface Shared {
  // The "Empty scene" panel, and the button at the foot that opened it on its
  // mount section; null when its own did.
  settingOpen: boolean;
  settingFrom: HTMLElement | null;
  openSetting: (open: boolean, from?: HTMLElement) => void;
  // A take or a scene was refused because its frame changed under the page.
  // Its button goes when the board catches up, so the foot says it
  // (SlotOvertaken).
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
      <section
        {...props}
        // A refused scene is said until the maker's next action on the frame:
        // whichever control it is, in a popover of the panel too.
        onClickCapture={(event) => {
          const target = event.target as Element;
          if (
            overtaken === "scene" &&
            target.closest("button, a, input, select")
          ) {
            setOvertaken(false);
          }
        }}
      />
    </Panel.Provider>
  );
}
