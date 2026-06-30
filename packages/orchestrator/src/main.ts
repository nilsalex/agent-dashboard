import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule);
  console.log("Orchestrator running");
  // Keep process alive — queue consumer and job watcher modules will register
  // their own long-running loops via NestJS lifecycle hooks.
  await new Promise(() => {});
}
bootstrap().catch((err) => {
  console.error("Orchestrator failed to start:", err);
  process.exit(1);
});
