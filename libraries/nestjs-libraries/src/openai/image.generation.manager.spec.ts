jest.mock('@gitroom/nestjs-libraries/openai/openai.service', () => ({
  OpenaiService: class OpenaiService {},
}));
jest.mock('@gitroom/nestjs-libraries/openai/comfyui.service', () => ({
  ComfyuiService: class ComfyuiService {},
}));

import { OpenaiService } from '@gitroom/nestjs-libraries/openai/openai.service';
import { ComfyuiService } from '@gitroom/nestjs-libraries/openai/comfyui.service';
import { ImageGenerationManager } from './image.generation.manager';

describe('ImageGenerationManager', () => {
  const openai = { generateImage: jest.fn() };
  const comfyui = { generateImage: jest.fn() };
  const manager = new ImageGenerationManager(
    openai as unknown as OpenaiService,
    comfyui as unknown as ComfyuiService
  );

  afterEach(() => {
    jest.clearAllMocks();
    delete process.env.IMAGE_GENERATION_PROVIDER;
  });

  it('delegates to OpenAI by default', async () => {
    openai.generateImage.mockResolvedValue('aW1hZ2U=');

    await expect(
      manager.generateImage('A cat', true, ['ref'])
    ).resolves.toBe('aW1hZ2U=');

    expect(openai.generateImage).toHaveBeenCalledWith('A cat', true, ['ref']);
    expect(comfyui.generateImage).not.toHaveBeenCalled();
  });

  it('delegates to ComfyUI when configured', async () => {
    process.env.IMAGE_GENERATION_PROVIDER = 'comfyui';
    comfyui.generateImage.mockResolvedValue('aW1hZ2U=');

    await expect(manager.generateImage('A cat')).resolves.toBe('aW1hZ2U=');

    expect(comfyui.generateImage).toHaveBeenCalledWith('A cat', false, []);
    expect(openai.generateImage).not.toHaveBeenCalled();
  });
});
