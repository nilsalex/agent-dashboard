export interface WeatherData {
  location: string;
  temperatureC: number;
  windSpeedKmh: number;
  weatherCode: number; // WMO weather interpretation code
  observedAt: string; // ISO 8601
}

export interface WeatherLocation {
  lat: number;
  lon: number;
  name?: string;
}

export interface HostSDK {
  weather: {
    getCurrent(location: WeatherLocation): Promise<WeatherData>;
  };
  // interface-only stubs for this slice (not exercised):
  persistence: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
  };
  navigate(target: string): void;
  theme: { mode: "light" | "dark" };
}
