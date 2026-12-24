# Image Models And LoRA Support

- Image models are defined in zozo-edge and reach the app through the model catalog, as [src/constants/ImageModels.ts](../src/constants/ImageModels.ts). A model supports LoRAs only if it has a `loraArchitecture` (a Runware model-upload architecture value, e.g. `"illustrious"`, `"sdxl"`).
- LoRA support is ultimately gated by Runware, not by us or Civitai: to upload user LoRAs, the architecture must exist in Runware's model-upload `architecture` enum, and the model itself must accept LoRAs on Runware. This is a per-model fact — check Runware's docs; don't assume from how the model is hosted. The current Alibaba/ByteDance-hosted Qwen and Seedream models do not support LoRAs.
- Which Civitai LoRAs are accepted is decided by an allowlist that maps exact Civitai `BaseModel` strings to Runware architectures. It is part of the catalog too, read by [src/constants/Loras.ts](../src/constants/Loras.ts). `Lora.service.add` rejects LoRAs whose base model is not listed.
- Matching is strict (exact strings, same architecture only). Do not add cross-family entries (e.g. Pony on Illustrious) unless explicitly requested.
- To add a LoRA-capable model, follow the steps in zozo-edge's `AGENTS.md`. Nothing has to change here.
- LoRAs never block generation: the backend skips incompatible or unsupported LoRAs with a warning instead of failing the request.
