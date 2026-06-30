import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  NotFoundException,
  BadRequestException,
  Res,
  Inject,
} from "@nestjs/common";
import type { Response } from "express";
import { WidgetStore, WidgetRecord } from "./widget-store";
import { CreateWidgetDto } from "./dto/create-widget.dto";

@Controller("widgets")
export class WidgetsController {
  constructor(@Inject("WIDGET_STORE") private readonly store: WidgetStore) {}

  @Get()
  async list(): Promise<WidgetRecord[]> {
    return this.store.list();
  }

  @Post()
  async create(@Body() dto: CreateWidgetDto): Promise<WidgetRecord> {
    if (!dto.prompt || dto.prompt.trim().length === 0) {
      throw new BadRequestException("prompt is required");
    }
    return this.store.create(dto.prompt);
  }

  @Get(":id.js")
  async getJs(@Param("id") id: string, @Res() res: Response): Promise<void> {
    const artifact = await this.store.getArtifact(id);
    if (!artifact) throw new NotFoundException();
    res.setHeader("Content-Type", "application/javascript");
    res.send(artifact.js);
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
}
