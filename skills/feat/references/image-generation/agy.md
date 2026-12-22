# Images through Antigravity (`agy`)

Read [the shared guide](../image-generation.md) first. Antigravity hands the brief to an image agent of its own, so a thread takes about half a minute to a minute.

```bash
feat start cover-art --agent agy --read-only -f brief.md    # -i target.jpg to edit or follow an image
feat wait cover-art                                         # prints each image's path
feat send cover-art "Only change the kite to green. Keep everything else." --wait
```

End the brief with: "Generate exactly one image with your image generation tool. Do not write code or run commands."

**Where the file lands.** `~/.gemini/antigravity-cli/brain/<session>/<name>_<timestamp>.jpg` or `.png`, even for a read-only thread. Antigravity does not announce its pictures, so feat lists the image files that appeared there during the turn. There is no `revisedPrompt` and no `failure`: when `images` is empty, read the reply for the reason.

**Edits and references.** Attach the images with `-i` and say which is the edit target. Changing one colour, both by attachment and by `send`, kept the composition as it was.

**Format and transparency.** State the aspect ratio; 16:9 came back as 1344×756. An ordinary picture came back as JPG. One that asked for real transparency came back as a PNG with a genuinely clear background, although the reply claimed it was opaque white. Check the file.

**When it fails.** A busy image service returns 503, and Antigravity has retried that by itself. Pictures appear to draw on the Gemini allowance whichever model `-m` names; `feat quota --agent agy` shows what is left.

Checked with `agy` 1.6.1 on macOS.
