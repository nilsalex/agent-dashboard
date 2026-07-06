import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  app.setGlobalPrefix("api", {
    exclude: [{ path: "", method: 0 }],
  });
  await app.listen(3001);
  console.log("Backend running on http://localhost:3001");
}
bootstrap();
