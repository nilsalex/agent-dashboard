import type { HostSDK } from "@agent-dashboard/runtime";

export function createMockSdk(): HostSDK {
  return {
    weather: {
      async getCurrent() {
        return {
          location: "Test City",
          temperatureC: 21,
          windSpeedKmh: 12,
          weatherCode: 0,
          observedAt: "2026-01-01T00:00:00Z",
        };
      },
    },
    persistence: {
      async get() {
        return undefined;
      },
      async set() {},
    },
    navigate() {},
    theme: { mode: "light" },
  };
}
