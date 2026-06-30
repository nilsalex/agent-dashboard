import { Module } from "@nestjs/common";
import { WidgetsController } from "./widgets.controller";
import { ValkeyWidgetStore, InMemoryWidgetStore } from "./widget-store";
import { GarageArtifactLoader, loadPrebakedArtifact, type ArtifactLoader } from "./artifact-loader";
import Redis from "ioredis";

@Module({
  controllers: [WidgetsController],
  providers: [
    {
      provide: "ARTIFACT_LOADER",
      useFactory: async (): Promise<ArtifactLoader | null> => {
        if (process.env.VALKEY_URL) {
          return new GarageArtifactLoader();
        }
        return null; // no Garage in local dev
      },
    },
    {
      provide: "WIDGET_STORE",
      useFactory: async (loader: ArtifactLoader | null) => {
        if (process.env.VALKEY_URL && loader) {
          const redis = new Redis(process.env.VALKEY_URL);
          return new ValkeyWidgetStore(redis, (key) => loader.load(key));
        }
        const artifact = await loadPrebakedArtifact();
        return new InMemoryWidgetStore(artifact);
      },
      inject: ["ARTIFACT_LOADER"],
    },
  ],
})
export class WidgetsModule {}
