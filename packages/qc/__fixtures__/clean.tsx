import { useState, useEffect } from "react";
import type { HostSDK } from "@agent-dashboard/runtime";

export default function Widget({ host }: { host: HostSDK }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    host.weather
      .getCurrent({ lat: 0, lon: 0 })
      .then(() => setN(1))
      .catch(() => setN(-1));
  }, [host]);
  return <div data-testid="clean">{n}</div>;
}
