# Generating and editing images

Claude cannot produce raster images. Two other agents can. Either way an image request is an ordinary feat thread whose result is a picture, but the details differ:

| Provider | Start it with | Read before starting |
|---|---|---|
| Codex | `feat start …` | [image-generation/codex.md](image-generation/codex.md) |
| Antigravity (`agy`) | `feat start … --agent agy` | [image-generation/agy.md](image-generation/agy.md) |

This page holds what is true for both. The provider page says where the file lands and what goes wrong there.

What you are maintaining is a picture someone will use. It has a purpose and a place it belongs, it may have things that must not change, and it is not done until it sits in that place and you have looked at it.

Use a provider for bitmaps: photos, illustrations, textures, sprites, product or UI mockups, covers, transparent cutouts, and edits of an existing image. Build SVG, icons that must match an existing set, diagrams and charts in code instead.

## Choosing a provider

Use the one the person names. Otherwise look at `feat quota` and take one with allowance to spare. Ask both only when the person wants two interpretations of the same brief.

To continue a picture, stay with the provider that made it; the other one has seen neither the picture nor the brief. Do not switch providers silently after a failure. Say which one failed and which one you are using now.

## Describing the picture

Your brief supplies what only you know:

- what the picture is for and where it will appear;
- its subject and style;
- its aspect or orientation;
- any text it must contain, quoted verbatim;
- what must stay unchanged.

Keep the person's specifics as they gave them. Add only details that clearly help, such as framing or level of polish. Do not invent brands, slogans, characters or palettes they did not ask for. Ask for exactly one image per request, and make a separate request for each distinct asset or variant.

## Checking and keeping it

**The file is the evidence, not the reply.** Either agent can describe its picture wrongly, or say it made one when it did not. No file means no picture.

Look at the picture before reporting it; the Read tool displays PNG and JPG. Check the subject, the style, the composition, any text letter by letter, and everything that was meant to stay unchanged. For transparency, `file <image>` must say RGBA, and the background must be clear when you look at it: an RGBA file can still have an opaque background, and a checkerboard can be painted into the pixels.

**It is a loan until you copy it.** The result's `images` list gives each picture's `path`, in a folder that belongs to the provider. Copy the picture to where it will be used: the path the person named, a sensible asset folder in the project, or a scratch directory for exploration. Never let a project refer to a file in a provider's folder. Keep earlier versions instead of overwriting them, so the person can compare.

## Iterating

Make one targeted change at a time in the same conversation, and restate what must not change. Start afresh only when the brief itself was wrong. Each generation spends the person's allowance, so do not regenerate at random.

The brief and any attached images go to the provider's company: OpenAI for Codex, Google for `agy`. Keep private photos and secrets out unless the person has cleared them for that company.
