import type { HostSDK, WeatherData, WeatherLocation } from "@agent-dashboard/runtime";

export function createOpenMeteoSdk(): HostSDK {
  return {
    weather: {
      async getCurrent(location: WeatherLocation): Promise<WeatherData> {
        const url = new URL("https://api.open-meteo.com/v1/forecast");
        url.searchParams.set("latitude", String(location.lat));
        url.searchParams.set("longitude", String(location.lon));
        url.searchParams.set(
          "current",
          "temperature_2m,wind_speed_10m,weather_code"
        );
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
        const json = await res.json();
        const c = json.current;
        return {
          location: location.name ?? `${location.lat},${location.lon}`,
          temperatureC: c.temperature_2m,
          windSpeedKmh: c.wind_speed_10m,
          weatherCode: c.weather_code,
          observedAt: c.time,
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
