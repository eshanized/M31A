---
title: Voice mode
description: Configure local voice dictation, choose a Whisper model, and troubleshoot voice input in M31A.
---

Voice mode lets you dictate into the M31A prompt. Transcription runs locally through whisper.cpp; the resulting text is inserted into the prompt buffer and sent to your configured language model only when you submit it. Voice mode is experimental and disabled by default.

## Requirements

Enable \`experimental.voiceMode\` and install the \`whisper-stream\` executable from [whisper.cpp](https://github.com/ggml-org/whisper.cpp). The executable must be available on \`PATH\`. M31A stores downloaded models in \`~/.m31a/whisper_models/\`.

On macOS, the implementation documents this Homebrew option:

\`\`\`bash
brew install whisper-cpp
\`\`\`

For other platforms, follow whisper.cpp's installation instructions and verify \`whisper-stream\` is available in a new terminal.

## Enable and use voice mode

Add this to user or project \`settings.json\`:

\`\`\`json
{
  "experimental": {
    "voiceMode": true,
    "voice": {
      "activationMode": "push-to-talk",
      "whisperModel": "ggml-base.en.bin",
      "stopGracePeriodMs": 4000
    }
  }
}
\`\`\`

\`push-to-talk\` (default) records while Space is held; \`toggle\` starts recording with Space and stops it when Space is pressed again. \`stopGracePeriodMs\` controls how long M31A waits for final transcription after stopping; the default is 4,000 ms.

Use \`/voice\` to toggle dictation from the prompt and \`/voice model\` to open the model dialog.

## Available models

| Model | Approximate size | Intended use |
| --- | ---: | --- |
| \`ggml-tiny.en.bin\` | 75 MB | Fast English transcription |
| \`ggml-base.en.bin\` | 142 MB | Balanced English transcription; default |
| \`ggml-large-v3-turbo-q5_0.bin\` | 547 MB | Higher-accuracy multilingual transcription |
| \`ggml-large-v3-turbo-q8_0.bin\` | 834 MB | Higher-accuracy multilingual transcription |

Choose a model in \`/voice model\`. The model manager downloads it into \`~/.m31a/whisper_models/\`. Larger models need more disk space and may use more CPU or memory. The \`tiny.en\` and \`base.en\` variants are English-specific; the listed Large v3 Turbo variants are multilingual.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| \`whisper-stream\` not found | Install whisper.cpp and put the executable on \`PATH\`; open a new terminal after changing it. |
| No text appears | Check the selected model and local microphone permissions. |
| Model download fails | Check network access to Hugging Face and available disk space. |
| Final words are missing | Increase \`experimental.voice.stopGracePeriodMs\`. |
| Voice controls are unavailable | Enable \`experimental.voiceMode\`; start a new M31A session if settings changed while it was running. |

## Privacy and limitations

Microphone audio is transcribed by the local \`whisper-stream\` process; this path does not need to send audio to the model provider. The resulting text is sent to the configured provider only when you submit the prompt. Microphone permissions, audio devices, and transcription quality depend on the host system and model.

Related: [Authentication](../getting-started/authentication.md), [Settings](../reference/settings.md), [Slash commands](./slash-commands.md).
