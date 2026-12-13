import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

type Theme = "system" | "light" | "dark";

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => {
    const saved = localStorage.getItem("theme");
    if (saved === "light" || saved === "dark") setTheme(saved);
  }, []);

  function apply(next: Theme) {
    setTheme(next);
    const root = document.documentElement;
    root.classList.remove("light", "dark");
    if (next === "system") localStorage.removeItem("theme");
    else {
      localStorage.setItem("theme", next);
      root.classList.add(next);
    }
  }

  return (
    <ToggleGroup
      value={[theme]}
      onValueChange={(value) => {
        const next = value[0] as Theme | undefined;
        if (next) apply(next);
      }}
      size="sm"
      aria-label="화면 테마"
    >
      <ToggleGroupItem value="system" aria-label="시스템 설정 따르기">
        <MonitorIcon />
      </ToggleGroupItem>
      <ToggleGroupItem value="light" aria-label="밝게">
        <SunIcon />
      </ToggleGroupItem>
      <ToggleGroupItem value="dark" aria-label="어둡게">
        <MoonIcon />
      </ToggleGroupItem>
    </ToggleGroup>
  );
}
