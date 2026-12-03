---
title: वॉइस मोड
description: M31A में स्थानीय वॉइस डिक्टेशन सेट करें, Whisper मॉडल चुनें और वॉइस इनपुट की समस्याएं ठीक करें।
---

वॉइस मोड से आप बोलकर M31A prompt में text जोड़ सकते हैं। Transcription स्थानीय रूप से whisper.cpp से होता है। बना text prompt buffer में डाला जाता है और prompt submit करने पर ही configured language-model provider को भेजा जाता है। वॉइस मोड experimental है और डिफ़ॉल्ट रूप से बंद रहता है।

## आवश्यकताएं

- M31A settings में \`experimental.voiceMode\` सक्षम करें।
- whisper.cpp से \`whisper-stream\` executable इंस्टॉल करें और सुनिश्चित करें कि वह \`PATH\` में उपलब्ध है।
- मॉडल के लिए डिस्क स्थान रखें। M31A डाउनलोड किए गए मॉडल \`~/.m31a/whisper_models/\` में रखता है।

macOS पर implementation Homebrew के \`whisper-cpp\` पैकेज को एक विकल्प के रूप में बताता है:

\`\`\`bash
brew install whisper-cpp
\`\`\`

अन्य प्लेटफॉर्म पर whisper.cpp के installation निर्देशों का पालन करें और नए terminal में \`whisper-stream\` जांचें।

## सक्षम करें और उपयोग करें

\`settings.json\` में जोड़ें:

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

\`push-to-talk\` (default) में Space दबाकर रखने पर recording होती है; छोड़ने पर रुकती है। \`toggle\` mode में Space दबाने से शुरू और दोबारा दबाने से बंद होती है। Recording रुकने के बाद अंतिम transcription की प्रतीक्षा का समय \`stopGracePeriodMs\` नियंत्रित करता है; default 4,000 ms है।

Prompt में \`/voice\` से dictation toggle करें। \`/voice model\` से model dialog खोलें।

## उपलब्ध मॉडल

| मॉडल | अनुमानित आकार | उपयोग |
| --- | ---: | --- |
| \`ggml-tiny.en.bin\` | 75 MB | तेज़ अंग्रेज़ी transcription |
| \`ggml-base.en.bin\` | 142 MB | संतुलित अंग्रेज़ी; default |
| \`ggml-large-v3-turbo-q5_0.bin\` | 547 MB | बेहतर बहुभाषी transcription |
| \`ggml-large-v3-turbo-q8_0.bin\` | 834 MB | बेहतर बहुभाषी transcription |

\`/voice model\` से model चुनें। Model manager उसे \`~/.m31a/whisper_models/\` में डाउनलोड करता है। \`tiny.en\` और \`base.en\` अंग्रेज़ी-विशिष्ट हैं; सूचीबद्ध Large v3 Turbo मॉडल बहुभाषी हैं।

## समस्या निवारण

| समस्या | जांचें |
| --- | --- |
| \`whisper-stream\` नहीं मिलता | whisper.cpp इंस्टॉल करें और executable \`PATH\` में रखें; PATH बदलने पर नया terminal खोलें। |
| Text नहीं आता | मॉडल इंस्टॉल है और local microphone permissions उपलब्ध हैं—यह जांचें। |
| Model download विफल | Hugging Face network access और disk space जांचें। |
| अंतिम शब्द छूटते हैं | \`experimental.voice.stopGracePeriodMs\` बढ़ाएं। |
| Voice controls नहीं हैं | \`experimental.voiceMode\` सक्षम करें; चलते ऐप में setting बदलने पर नया session शुरू करें। |

Audio स्थानीय \`whisper-stream\` process में transcribe होता है; इस path में audio को model provider को भेजने की जरूरत नहीं। Prompt submit करने पर transcribed text configured provider को भेजा जाता है। Microphone permissions और गुणवत्ता OS तथा model पर निर्भर करती हैं।

संबंधित: [प्रमाणीकरण](../getting-started/authentication.md), [सेटिंग्स](../reference/settings.md), [Slash commands](./slash-commands.md)।
