import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule);
  console.log("Orchestrator running");

  // Graceful shutdown on SIGTERM/SIGINT
  await new Promise<void>((resolve) => {
    process.on("SIGTERM", resolve);
    process.on("SIGINT", resolve);
  });

  await app.close();
  console.log("Orchestrator shut down");
}
bootstrap().catch((err) => {
  console.error("Orchestrator failed to start:", err);
  process.exit(1);
});
