import { useState, useEffect } from "react";
import type { HostSDK, WeatherData } from "@agent-dashboard/runtime";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const LOCATION = { lat: 52.52, lon: 13.405, name: "Berlin" };

type LoadState =
  | { status: "loading" }
  | { status: "ready"; data: WeatherData }
  | { status: "error" };

export default function Widget({ host }: { host: HostSDK }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let active = true;
    host.weather
      .getCurrent(LOCATION)
      .then((data) => {
        if (active) setState({ status: "ready", data });
      })
      .catch(() => {
        if (active) setState({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [host]);

  return (
    <div className="p-4 h-full">
      <Card data-testid="card" className="h-full">
        <CardHeader>
          <CardTitle>
            {state.status === "ready" ? state.data.location : LOCATION.name}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {state.status === "loading" && (
            <p data-testid="weather-loading" className="text-muted-foreground">
              Loading weather…
            </p>
          )}
          {state.status === "error" && (
            <p data-testid="weather-error" className="text-destructive">
              Couldn't load weather.
            </p>
          )}
          {state.status === "ready" && (
            <div data-testid="weather-temp" className="text-4xl font-bold">
              {Math.round(state.data.temperatureC)}°C
            </div>
          )}

          <Dialog modal={false}>
            <DialogTrigger asChild>
              <Button data-testid="open-dialog" variant="outline">
                Details
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Weather details</DialogTitle>
              </DialogHeader>
              {state.status === "ready" ? (
                <ul className="space-y-1 text-sm">
                  <li>Temperature: {state.data.temperatureC}°C</li>
                  <li>Wind: {state.data.windSpeedKmh} km/h</li>
                  <li>WMO code: {state.data.weatherCode}</li>
                  <li>Observed: {state.data.observedAt}</li>
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No data.</p>
              )}
            </DialogContent>
          </Dialog>
        </CardContent>
      </Card>
    </div>
  );
}
