# Images through Codex

Read [the shared guide](../image-generation.md) first. Codex uses the built-in image tool of the signed-in ChatGPT account.

```bash
feat start cover-art --read-only -f brief.md            # -i target.png to edit or follow an image
feat wait cover-art                                     # prints each image's path
feat send cover-art "Only change the kite to green. Keep everything else." --wait
```

**Where the file lands.** Codex saves every image under `~/.codex/generated_images/<thread>/`, whatever the thread's directory or sandbox, so a read-only thread is enough. The result's `images` list gives each one's `path`, the `revisedPrompt` Codex actually used, and a `failure` when generation failed. Only an entry with a `path` counts. When `images` is empty, no picture exists, whatever the text says.

**The brief.** Codex reads its own image skill before it generates, and that skill owns the prompt craft: use cases, recipes and edit patterns are in `~/.codex/skills/.system/imagegen/`.

**Edits and references.** Attach the images with `-i` (or `images: [...]` in a script). In the brief, say which attachment is the edit target and which is a reference. For a correction, `send` the same thread; it still has the earlier picture and brief in view.

**Transparency.** A fresh generation that asks for a genuinely transparent background (real alpha, no checkerboard, no shadow on a backdrop) has produced real RGBA images. An edit of an already transparent image has come back as RGB with a checkerboard painted into the pixels. If an edit loses transparency, regenerate from scratch with the change described in the brief.

**When no picture comes back.** Whether the tool is present depends on the signed-in account and the model. When `images` stays empty, or Codex says it has no image tool, tell the person what happened and which account and model you used. Do not retry with different wording. Codex's image skill also has an API-key route (`OPENAI_API_KEY`). Mention it, but use it only if the person asks.
