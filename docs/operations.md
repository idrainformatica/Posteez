# Operations

This page collects commands and deployment-sensitive notes for maintainers working in the monorepo.

## Package Manager

Use PNPM only. The root lockfile is `pnpm-lock.yaml`, and the root `package.json` declares:

```text
packageManager: pnpm@10.6.1
```

Do not use npm or yarn in this repository.

## Common Commands

Run commands from the repository root:

```bash
pnpm install
pnpm run dev
pnpm run build
pnpm test
pnpm run prisma-generate
pnpm run prisma-migrate-deploy
```

Docs commands:

```bash
pnpm docs:build:nav
pnpm docs:build
pnpm docs:serve
pnpm docs:preview
```

## App Builds

The root build runs the important app packages with workspace filters:

```bash
pnpm -r --workspace-concurrency=1 --filter ./apps/frontend --filter ./apps/backend --filter ./apps/orchestrator --filter ./apps/commands run build
```

Targeted builds are also available:

- `pnpm run build:backend`.
- `pnpm run build:frontend`.
- `pnpm run build:orchestrator`.
- `pnpm run build:commands`.

## Development Processes

`pnpm run dev` starts Docker dependencies and then runs backend, frontend, and orchestrator dev scripts in parallel.

Targeted dev scripts are available for backend, frontend, and orchestrator when you do not need the full stack.

## Docker Builds And Deployment

`docker-compose.yaml` builds the `postiz` image from the repository sources with `Dockerfile.dev` and tags it `postiz-app:local`. Run every `docker compose` command from the repository root: the build context and the `./dynamicconfig` mount resolve from the current directory.

Build and start the full stack with:

```bash
docker compose build
docker compose run --rm --no-deps postiz pnpm run prisma-migrate-deploy
docker compose up -d --wait
```

Run the `prisma-migrate-deploy` step whenever the change set ships Prisma migrations; application containers never migrate the database at startup (see [Database](/database)).

Rebuild after every `git pull`: `docker compose up` reuses the existing `postiz-app:local` image and never rebuilds it automatically. Never run `docker compose pull postiz`; the image is local-only and is not published to a registry.

On the VPS Docker runs as root, so the same flow runs under `sudo`. `pnpm run docker-build` is a shortcut for `docker compose build postiz`.

The `spotlight` debugging service is gated behind the `debug` Compose profile: start it explicitly with `docker compose --profile debug up -d spotlight`.

The production deployment and its recovery runbooks live in [Troubleshooting](/troubleshooting).

## Self-Hosted LLM And Image Generation

Text/chat AI runs on a self-hosted LM Studio endpoint and image generation can run on a self-hosted ComfyUI endpoint, both on the GPU workstation (`10.0.4.85`).

### LLM (LM Studio)

Set these in `docker-compose.yaml` (or the environment):

```text
OPENAI_BASE_URL=http://10.0.4.85:1234/v1
OPENAI_API_KEY=lm-studio
OPENAI_MODEL=qwen3.5-9b
```

Every text/chat feature (post generation, threads, prompt enhancement, agent chat, triage rerank, lead fit) reads `openAIBaseUrl()`/`openAIModel()`, so no code change is needed to switch providers.

Verified limitations with LM Studio:

- Structured outputs (`response_format` `json_schema`) work.
- The `n` parameter is ignored, so "generate posts" returns about 2 variants instead of 10.
- `qwen3.5-9b` does not accept image input: the alt-text feature fails with a clean error until a vision model is loaded in LM Studio and `OPENAI_VISION_MODEL` points to it.

### Image generation (ComfyUI)

```text
IMAGE_GENERATION_PROVIDER=comfyui
COMFYUI_BASE_URL=http://10.0.4.85:8188
```

Defaults reproduce the bundled "Text to Image (Z-Image-Turbo)" template: `COMFYUI_UNET=z_image_turbo_bf16.safetensors`, `COMFYUI_CLIP=qwen_3_4b.safetensors` (CLIPLoader type `lumina2`), `COMFYUI_VAE=ae.safetensors`, `ModelSamplingAuraFlow` shift 3, `KSampler` steps 8, cfg 1, `res_multistep`/`simple`, denoise 1, 1024x1024 (1024x1536 vertical).

Behavior:

- The service queues the workflow with `POST /prompt`, polls `GET /history/{prompt_id}`, and downloads the result from `GET /view`. Timeout is `COMFYUI_TIMEOUT_MS` (default 180000).
- Pipeline reference images: the first reference is uploaded to ComfyUI and used as the img2img source (`LoadImage` -> `VAEEncode` -> `KSampler` with `COMFYUI_IMG2IMG_DENOISE`, default 0.65). Additional references are not used.
- With `IMAGE_GENERATION_PROVIDER=openai` (default) the official OpenAI image API is used exactly as before, so the provider can be switched without a rebuild.

## Deployment-Sensitive Areas

Review these areas carefully before merging:

- Prisma migrations and schema changes.
- Temporal workflow/activity signatures.
- Public API request/response shapes under `/public/v1`.
- Auth middleware and authorization guards.
- Provider interface changes that affect multiple social integrations.
- Strategy-aware conversion rollout — see [Strategy-Aware Conversions](/conversions#deployment-and-rollback).

### Conversion Rollout Checklist

1. Apply the additive Prisma migration with `pnpm run prisma-migrate-deploy`.
2. Deploy backend and orchestrator in the same release window.
3. Verify `conversionEvaluationWorkflowV1` is registered and running in Temporal.
4. Rotate conversion webhook credentials per integration before sending webhook traffic; store the returned token immediately because it is shown only once.
5. Enable public API or webhook clients only after steps 1–3 succeed.

Rollback: stop new ingestion and the conversion worker if needed, but keep additive tables and ledger data intact. Do not delete production conversion rows during rollback.
