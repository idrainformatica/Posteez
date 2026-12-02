const fetchMock = jest.fn();
(global as any).fetch = fetchMock;

jest.mock('sharp', () => ({
  __esModule: true,
  default: jest.fn(() => ({
    png: () => ({ toBuffer: async () => Buffer.from('pngdata') }),
  })),
}));

import { ComfyuiService } from './comfyui.service';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL2wQAAAABJRU5ErkJggg==',
  'base64'
);
const GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64'
);

const json = (body: unknown) => new Response(JSON.stringify(body));

const history = (status: 'running' | 'error' | 'done') => ({
  prompt_1: {
    status:
      status === 'error'
        ? { completed: false, status_str: 'error' }
        : {
            completed: status === 'done',
            status_str: status === 'done' ? 'success' : 'running',
          },
    outputs: status === 'done'
      ? {
          '10': {
            images: [
              { filename: 'posteez_00001_.png', subfolder: '', type: 'output' },
            ],
          },
        }
      : {},
  },
});

const queueSuccess = () => {
  fetchMock.mockResolvedValueOnce(json({ prompt_id: 'prompt_1' }));
  fetchMock.mockResolvedValueOnce(json(history('done')));
  fetchMock.mockResolvedValueOnce(new Response(Buffer.from('image')));
};

describe('ComfyuiService', () => {
  const service = new ComfyuiService();
  const originalBaseUrl = process.env.COMFYUI_BASE_URL;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.COMFYUI_BASE_URL = 'http://10.0.4.85:8188';
    delete process.env.COMFYUI_UNET;
    delete process.env.COMFYUI_CLIP;
    delete process.env.COMFYUI_CLIP_TYPE;
    delete process.env.COMFYUI_VAE;
    delete process.env.COMFYUI_STEPS;
    delete process.env.COMFYUI_IMG2IMG_DENOISE;
    delete process.env.COMFYUI_TIMEOUT_MS;
  });

  afterAll(() => {
    process.env.COMFYUI_BASE_URL = originalBaseUrl;
  });

  it('runs the Z-Image-Turbo txt2img workflow and returns base64', async () => {
    queueSuccess();

    await expect(service.generateImage('A cat')).resolves.toBe('aW1hZ2U=');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://10.0.4.85:8188/prompt');
    const workflow = JSON.parse(init.body).prompt;
    expect(workflow['1']).toEqual({
      class_type: 'UNETLoader',
      inputs: {
        unet_name: 'z_image_turbo_bf16.safetensors',
        weight_dtype: 'default',
      },
    });
    expect(workflow['2'].inputs).toEqual({ shift: 3, model: ['1', 0] });
    expect(workflow['3'].inputs).toEqual({
      clip_name: 'qwen_3_4b.safetensors',
      type: 'lumina2',
      device: 'default',
    });
    expect(workflow['6'].inputs).toEqual({
      width: 1024,
      height: 1024,
      batch_size: 1,
    });
    expect(workflow['7'].inputs.denoise).toBe(1);
    expect(workflow['7'].inputs.cfg).toBe(1);
    expect(workflow['7'].inputs.steps).toBe(8);
    expect(workflow['7'].inputs.sampler_name).toBe('res_multistep');
    expect(workflow['7'].inputs.scheduler).toBe('simple');
    expect(workflow['9'].inputs.vae).toEqual(['8', 0]);
    expect(fetchMock.mock.calls[2][0]).toContain(
      'filename=posteez_00001_.png'
    );
  });

  it('uses a vertical latent when requested', async () => {
    queueSuccess();

    await service.generateImage('A cat', true);

    const workflow = JSON.parse(fetchMock.mock.calls[0][1].body).prompt;
    expect(workflow['6'].inputs).toEqual({
      width: 1024,
      height: 1536,
      batch_size: 1,
    });
  });

  it('converts the first reference into an img2img workflow', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(PNG, {
        headers: { 'content-length': String(PNG.length) },
      })
    );
    fetchMock.mockResolvedValueOnce(
      json({ name: 'posteez-reference.png', subfolder: '' })
    );
    queueSuccess();

    await expect(
      service.generateImage('A cat', false, [
        'https://cdn.example.com/a.png',
        'https://cdn.example.com/b.png',
      ])
    ).resolves.toBe('aW1hZ2U=');

    expect(fetchMock.mock.calls[0][0]).toBe('https://cdn.example.com/a.png');
    const workflow = JSON.parse(fetchMock.mock.calls[1][1].body).prompt;
    expect(workflow['6']).toEqual({
      class_type: 'LoadImage',
      inputs: { image: 'posteez-reference.png' },
    });
    expect(workflow['7'].class_type).toBe('VAEEncode');
    expect(workflow['9'].inputs.denoise).toBe(0.65);
    expect(workflow['9'].inputs.latent_image).toEqual(['7', 0]);
  });

  it('converts unsupported mime types to png before uploading', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(GIF, {
        headers: { 'content-length': String(GIF.length) },
      })
    );
    fetchMock.mockResolvedValueOnce(
      json({ name: 'posteez-reference.png', subfolder: 'refs' })
    );
    queueSuccess();

    await service.generateImage('A cat', false, ['https://cdn.example.com/a.gif']);

    const workflow = JSON.parse(fetchMock.mock.calls[1][1].body).prompt;
    expect(workflow['6'].inputs).toEqual({
      image: 'refs/posteez-reference.png',
    });
  });

  it('rejects unsupported reference types', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(Buffer.from('definitely not an image'), {
        headers: { 'content-length': '22' },
      })
    );

    await expect(
      service.generateImage('A cat', false, ['https://cdn.example.com/a.txt'])
    ).rejects.toThrow('Unsupported reference image type');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects generation when ComfyUI is not configured', async () => {
    process.env.COMFYUI_BASE_URL = '';

    await expect(service.generateImage('A cat')).rejects.toThrow(
      'COMFYUI_BASE_URL is not configured'
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces ComfyUI prompt rejections', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Prompt is too long' } }), {
        status: 400,
      })
    );

    await expect(service.generateImage('A cat')).rejects.toThrow(
      'Prompt is too long'
    );
  });

  it('rejects workflows with node errors', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ prompt_id: 'prompt_1', node_errors: { '3': { errors: [] } } })
    );

    await expect(service.generateImage('A cat')).rejects.toThrow(
      /ComfyUI node errors/
    );
  });

  it('surfaces ComfyUI execution failures', async () => {
    fetchMock.mockResolvedValueOnce(json({ prompt_id: 'prompt_1' }));
    fetchMock.mockResolvedValueOnce(json(history('error')));

    await expect(service.generateImage('A cat')).rejects.toThrow(
      'ComfyUI generation failed'
    );
  });

  it('times out when generation never completes', async () => {
    process.env.COMFYUI_TIMEOUT_MS = '0';
    fetchMock.mockResolvedValueOnce(json({ prompt_id: 'prompt_1' }));

    await expect(service.generateImage('A cat')).rejects.toThrow(
      'ComfyUI generation timed out'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
