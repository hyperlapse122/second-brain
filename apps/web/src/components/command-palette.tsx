import { lazy, Suspense, useEffect, useSyncExternalStore } from "react";

let open = false;
const listeners = new Set<() => void>();
function setOpen(next: boolean) {
  open = next;
  for (const l of listeners) l();
}
export function openCommandPalette() {
  setOpen(true);
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const CommandPaletteDialog = lazy(() => import("./command-palette-dialog"));
let everOpened = false;

export function CommandPalette() {
  const isOpen = useSyncExternalStore(subscribe, () => open, () => false);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen(!open);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  if (isOpen) everOpened = true;
  if (!everOpened) return null;
  return (
    <Suspense fallback={null}>
      <CommandPaletteDialog open={isOpen} onOpenChange={setOpen} />
    </Suspense>
  );
}
