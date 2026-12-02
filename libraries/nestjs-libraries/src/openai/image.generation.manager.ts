import { Injectable } from '@nestjs/common';
import { OpenaiService } from './openai.service';
import { ComfyuiService } from './comfyui.service';

export interface ImageGenerationProvider {
  generateImage(
    prompt: string,
    isVertical?: boolean,
    referenceImagePaths?: string[]
  ): Promise<string>;
}

@Injectable()
export class ImageGenerationManager {
  constructor(
    private _openAi: OpenaiService,
    private _comfyUi: ComfyuiService
  ) {}

  generateImage(
    prompt: string,
    isVertical = false,
    referenceImagePaths: string[] = []
  ): Promise<string> {
    if (process.env.IMAGE_GENERATION_PROVIDER === 'comfyui') {
      return this._comfyUi.generateImage(
        prompt,
        isVertical,
        referenceImagePaths
      );
    }

    return this._openAi.generateImage(prompt, isVertical, referenceImagePaths);
  }
}
