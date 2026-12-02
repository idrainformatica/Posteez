import { Injectable } from '@nestjs/common';
import sharp from 'sharp';

const REFERENCE_IMAGE_MAX_SIZE = 10 * 1024 * 1024;
const REFERENCE_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/tiff',
]);
const COMFYUI_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const PROMPT_POLL_INTERVAL_MS = 1000;

type ComfyuiConfig = {
  baseUrl: string;
  unet: string;
  clip: string;
  clipType: string;
  vae: string;
  steps: number;
  img2imgDenoise: number;
  timeoutMs: number;
};

type ComfyWorkflow = Record<
  string,
  { class_type: string; inputs: Record<string, unknown> }
>;

type ComfyuiImage = {
  filename: string;
  subfolder: string;
  type: string;
};

@Injectable()
export class ComfyuiService {
  private config(): ComfyuiConfig {
    return {
      baseUrl: (process.env.COMFYUI_BASE_URL || '').replace(/\/$/, ''),
      unet: process.env.COMFYUI_UNET || 'z_image_turbo_bf16.safetensors',
      clip: process.env.COMFYUI_CLIP || 'qwen_3_4b.safetensors',
      clipType: process.env.COMFYUI_CLIP_TYPE || 'lumina2',
      vae: process.env.COMFYUI_VAE || 'ae.safetensors',
      steps: Number(process.env.COMFYUI_STEPS || 8),
      img2imgDenoise: Number(process.env.COMFYUI_IMG2IMG_DENOISE || 0.65),
      timeoutMs: Number(process.env.COMFYUI_TIMEOUT_MS || 180000),
    };
  }

  async generateImage(
    prompt: string,
    isVertical = false,
    referenceImagePaths: string[] = []
  ) {
    const config = this.config();
    if (!config.baseUrl) {
      throw new Error('COMFYUI_BASE_URL is not configured');
    }

    let uploadedReference: string | null = null;
    if (referenceImagePaths.length) {
      uploadedReference = await this.uploadReferenceImage(
        config.baseUrl,
        referenceImagePaths[0]
      );
    }

    const seed = Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);
    const workflow = uploadedReference
      ? this.img2imgWorkflow(config, prompt, uploadedReference, seed)
      : this.txt2imgWorkflow(config, prompt, isVertical, seed);

    const promptId = await this.queuePrompt(config.baseUrl, workflow);
    const images = await this.waitForPrompt(
      config.baseUrl,
      promptId,
      config.timeoutMs
    );
    const image = images[0];

    const response = await fetch(
      `${config.baseUrl}/view?filename=${encodeURIComponent(
        image.filename
      )}&subfolder=${encodeURIComponent(
        image.subfolder
      )}&type=${encodeURIComponent(image.type)}`,
      { signal: AbortSignal.timeout(config.timeoutMs) }
    );
    if (!response.ok) {
      throw new Error('Failed to download generated image');
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    return buffer.toString('base64');
  }

  private txt2imgWorkflow(
    config: ComfyuiConfig,
    prompt: string,
    isVertical: boolean,
    seed: number
  ): ComfyWorkflow {
    const width = 1024;
    const height = isVertical ? 1536 : 1024;
    return {
      '1': {
        class_type: 'UNETLoader',
        inputs: { unet_name: config.unet, weight_dtype: 'default' },
      },
      '2': {
        class_type: 'ModelSamplingAuraFlow',
        inputs: { shift: 3, model: ['1', 0] },
      },
      '3': {
        class_type: 'CLIPLoader',
        inputs: {
          clip_name: config.clip,
          type: config.clipType,
          device: 'default',
        },
      },
      '4': {
        class_type: 'CLIPTextEncode',
        inputs: { clip: ['3', 0], text: prompt },
      },
      '5': {
        class_type: 'ConditioningZeroOut',
        inputs: { conditioning: ['4', 0] },
      },
      '6': {
        class_type: 'EmptySD3LatentImage',
        inputs: { width, height, batch_size: 1 },
      },
      '7': {
        class_type: 'KSampler',
        inputs: {
          seed,
          steps: config.steps,
          cfg: 1,
          sampler_name: 'res_multistep',
          scheduler: 'simple',
          denoise: 1,
          model: ['2', 0],
          positive: ['4', 0],
          negative: ['5', 0],
          latent_image: ['6', 0],
        },
      },
      '8': {
        class_type: 'VAELoader',
        inputs: { vae_name: config.vae },
      },
      '9': {
        class_type: 'VAEDecode',
        inputs: { samples: ['7', 0], vae: ['8', 0] },
      },
      '10': {
        class_type: 'SaveImage',
        inputs: { images: ['9', 0], filename_prefix: 'posteez' },
      },
    };
  }

  private img2imgWorkflow(
    config: ComfyuiConfig,
    prompt: string,
    reference: string,
    seed: number
  ): ComfyWorkflow {
    return {
      '1': {
        class_type: 'UNETLoader',
        inputs: { unet_name: config.unet, weight_dtype: 'default' },
      },
      '2': {
        class_type: 'ModelSamplingAuraFlow',
        inputs: { shift: 3, model: ['1', 0] },
      },
      '3': {
        class_type: 'CLIPLoader',
        inputs: {
          clip_name: config.clip,
          type: config.clipType,
          device: 'default',
        },
      },
      '4': {
        class_type: 'CLIPTextEncode',
        inputs: { clip: ['3', 0], text: prompt },
      },
      '5': {
        class_type: 'ConditioningZeroOut',
        inputs: { conditioning: ['4', 0] },
      },
      '6': {
        class_type: 'LoadImage',
        inputs: { image: reference },
      },
      '7': {
        class_type: 'VAEEncode',
        inputs: { pixels: ['6', 0], vae: ['8', 0] },
      },
      '8': {
        class_type: 'VAELoader',
        inputs: { vae_name: config.vae },
      },
      '9': {
        class_type: 'KSampler',
        inputs: {
          seed,
          steps: config.steps,
          cfg: 1,
          sampler_name: 'res_multistep',
          scheduler: 'simple',
          denoise: config.img2imgDenoise,
          model: ['2', 0],
          positive: ['4', 0],
          negative: ['5', 0],
          latent_image: ['7', 0],
        },
      },
      '10': {
        class_type: 'VAEDecode',
        inputs: { samples: ['9', 0], vae: ['8', 0] },
      },
      '11': {
        class_type: 'SaveImage',
        inputs: { images: ['10', 0], filename_prefix: 'posteez' },
      },
    };
  }

  private async uploadReferenceImage(baseUrl: string, path: string) {
    const buffer = await this.downloadReferenceImage(path);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const detected = await require('file-type').fromBuffer(buffer);
    if (!detected || !REFERENCE_IMAGE_MIME_TYPES.has(detected.mime)) {
      throw new Error('Unsupported reference image type');
    }

    let data = buffer;
    let name = `posteez-reference.${detected.ext}`;
    if (!COMFYUI_MIME_TYPES.has(detected.mime)) {
      data = await sharp(buffer, { animated: false }).png().toBuffer();
      name = 'posteez-reference.png';
    }

    const form = new FormData();
    form.append('overwrite', 'true');
    form.append('image', new Blob([new Uint8Array(data)]), name);
    const response = await fetch(`${baseUrl}/upload/image`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) {
      throw new Error('Failed to upload reference image to ComfyUI');
    }

    const uploaded = await response.json();
    return uploaded.subfolder
      ? `${uploaded.subfolder}/${uploaded.name}`
      : uploaded.name;
  }

  private async downloadReferenceImage(path: string) {
    const response = await fetch(path);
    if (!response.ok) {
      throw new Error('Failed to download reference image');
    }

    const declaredSize = Number(response.headers.get('content-length'));
    if (declaredSize && declaredSize > REFERENCE_IMAGE_MAX_SIZE) {
      throw new Error('Reference image is too large');
    }

    if (!response.body) {
      throw new Error('Reference image has no body');
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      size += value.byteLength;
      if (size > REFERENCE_IMAGE_MAX_SIZE) {
        await reader.cancel();
        throw new Error('Reference image is too large');
      }

      chunks.push(value);
    }

    return Buffer.concat(chunks);
  }

  private async queuePrompt(baseUrl: string, workflow: ComfyWorkflow) {
    const response = await fetch(`${baseUrl}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: 'posteez' }),
      signal: AbortSignal.timeout(30000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message =
        body?.error?.message || body?.error || 'ComfyUI rejected the workflow';
      throw new Error(
        typeof message === 'string' ? message : JSON.stringify(message)
      );
    }

    if (body?.node_errors && Object.keys(body.node_errors).length) {
      throw new Error(
        `ComfyUI node errors: ${JSON.stringify(body.node_errors)}`
      );
    }

    if (!body?.prompt_id) {
      throw new Error('ComfyUI did not return a prompt id');
    }

    return body.prompt_id as string;
  }

  private async waitForPrompt(
    baseUrl: string,
    promptId: string,
    timeoutMs: number
  ): Promise<ComfyuiImage[]> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const response = await fetch(`${baseUrl}/history/${promptId}`, {
        signal: AbortSignal.timeout(30000),
      });
      if (response.ok) {
        const history = await response.json();
        const entry = history?.[promptId];
        if (entry) {
          if (entry.status?.status_str === 'error') {
            throw new Error('ComfyUI generation failed');
          }

          if (entry.status?.completed) {
            const outputs = Object.values(
              entry.outputs || {}
            ) as Array<{ images?: ComfyuiImage[] }>;
            const images = outputs.flatMap((output) => output.images || []);
            if (!images.length) {
              throw new Error('ComfyUI returned no images');
            }

            return images;
          }
        }
      }

      await new Promise((resolve) =>
        setTimeout(resolve, PROMPT_POLL_INTERVAL_MS)
      );
    }

    throw new Error('ComfyUI generation timed out');
  }
}
