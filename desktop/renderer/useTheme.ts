import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ThemeMode } from "./bridge";

export function useTheme() {
  const [theme, setTheme] = useState<ThemeMode>("system");
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const persisted = useRef<ThemeMode>("system");
  const requestCount = useRef(0);
  const queue = useRef(Promise.resolve());

  useEffect(() => {
    async function load() {
      try {
        const restored = await window.devlog.getTheme();
        persisted.current = restored;
        setTheme(restored);
      } catch {
        setFailed(true);
      } finally {
        setLoaded(true);
      }
    }
    void load();
  }, []);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  function select(mode: ThemeMode) {
    const request = ++requestCount.current;
    setTheme(mode);
    setFailed(false);
    queue.current = queue.current.then(async () => {
      try {
        persisted.current = await window.devlog.setTheme(mode);
      } catch {
        if (request === requestCount.current) setFailed(true);
      }
      if (request === requestCount.current) setTheme(persisted.current);
    });
  }

  return { theme, loaded, failed, select };
}
