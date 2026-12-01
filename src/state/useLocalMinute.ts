import { useEffect, useState } from "react";

export function useLocalMinute() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let timer: number;
    function update() {
      window.clearTimeout(timer);
      const current = new Date();
      setNow(current);
      timer = window.setTimeout(update, 60_000 - current.getTime() % 60_000);
    }
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  return now;
}
