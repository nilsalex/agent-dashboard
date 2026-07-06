import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  NotFoundException,
  BadRequestException,
  HttpCode,
  Res,
  Inject,
} from "@nestjs/common";
import type { Response } from "express";
import { WidgetStore, WidgetRecord } from "./widget-store";
import { ProgressStore, ProgressEvent } from "./progress-store";
import { ArtifactLoader } from "./artifact-loader";
import { CreateWidgetDto } from "./dto/create-widget.dto";

@Controller("widgets")
export class WidgetsController {
  constructor(
    @Inject("WIDGET_STORE") private readonly store: WidgetStore,
    @Inject("PROGRESS_STORE") private readonly progressStore: ProgressStore,
    @Inject("ARTIFACT_LOADER") private readonly artifactLoader: ArtifactLoader | null,
  ) {}

  @Get()
  async list(): Promise<WidgetRecord[]> {
    return this.store.list();
  }

  @Post()
  async create(@Body() dto: CreateWidgetDto): Promise<WidgetRecord> {
    if (!dto.prompt || dto.prompt.trim().length === 0) {
      throw new BadRequestException("prompt is required");
    }
    return this.store.create(dto.prompt, dto.maxAttempts);
  }

  @Get(":id/progress")
  async getProgress(@Param("id") id: string): Promise<ProgressEvent[]> {
    const record = await this.store.get(id);
    if (!record) throw new NotFoundException();
    return this.progressStore.getProgress(id);
  }

  @Get(":id.js")
  async getJs(@Param("id") id: string, @Res() res: Response): Promise<void> {
    const artifact = await this.store.getArtifact(id);
    if (!artifact) throw new NotFoundException();
    res.setHeader("Content-Type", "application/javascript");
    res.send(artifact.js);
  }

  @Get(":id.tsx")
  async getSource(@Param("id") id: string, @Res() res: Response): Promise<void> {
    const record = await this.store.get(id);
    if (!record || !record.artifactKey || !this.artifactLoader) throw new NotFoundException();
    const source = await this.artifactLoader.loadSource(record.artifactKey);
    res.setHeader("Content-Type", "text/plain");
    res.send(source);
  }

  @Get(":id.manifest")
  async getManifest(@Param("id") id: string): Promise<object> {
    const artifact = await this.store.getArtifact(id);
    if (!artifact) throw new NotFoundException();
    return artifact.manifest;
  }

  @Get(":id")
  async getOne(@Param("id") id: string): Promise<WidgetRecord> {
    const record = await this.store.get(id);
    if (!record) throw new NotFoundException();
    return record;
  }

  @Delete(":id")
  @HttpCode(204)
  async deleteOne(@Param("id") id: string): Promise<void> {
    const record = await this.store.get(id);
    if (!record) throw new NotFoundException();

    // If the widget is still running, signal the orchestrator to terminate the workflow
    if (record.status === "pending" || record.status === "running") {
      await this.store.signalDeletion(id).catch((err) => {
        console.warn(`Failed to signal deletion for ${id}:`, err);
      });
    }

    // Best-effort delete Garage artifacts
    if (this.artifactLoader && record.artifactKey) {
      await this.artifactLoader.deleteArtifact(record.artifactKey).catch((err) => {
        console.warn(`Failed to delete artifacts for ${id}:`, err);
      });
    }

    // Clear progress + log keys
    await this.progressStore.clear(id).catch((err) => {
      console.warn(`Failed to clear progress for ${id}:`, err);
    });

    await this.store.delete(id);
  }
}
