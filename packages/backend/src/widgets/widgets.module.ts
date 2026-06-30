import { Module } from "@nestjs/common";
import { WidgetsController } from "./widgets.controller";
import { ValkeyWidgetStore, InMemoryWidgetStore } from "./widget-store";
import { GarageArtifactLoader, loadPrebakedArtifact } from "./artifact-loader";
import Redis from "ioredis";

const USE_VALKEY = process.env.VALKEY_URL !== undefined;

@Module({
  controllers: [WidgetsController],
  providers: [
    {
      provide: "WIDGET_STORE",
      useFactory: async () => {
        if (USE_VALKEY) {
          const redis = new Redis(process.env.VALKEY_URL!);
          const loader = new GarageArtifactLoader();
          return new ValkeyWidgetStore(redis, (key) => loader.load(key));
        }
        // Fallback: in-memory store with pre-baked artifact (for local dev without cluster)
        const artifact = await loadPrebakedArtifact();
        return new InMemoryWidgetStore(artifact);
      },
    },
  ],
})
export class WidgetsModule {}
