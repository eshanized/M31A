---
title: रिलीज
description: पब्लिश्ड M31A वर्जन और आधिकारिक रिलीज नोट्स और आर्टिफैक्ट्स के लिंक्स।
---

M31A [GitHub Releases](https://github.com/eshanized/M31A/releases) के माध्यम से रिलीज होता है। प्रत्येक रिलीज सोर्स आर्काइव्स, बंडल आर्काइव्स, OS-नेटिव इंस्टॉलर (`.pkg`, `.dmg`, `.deb`, `.rpm`, `.pkg.tar.zst`), क्रॉस-प्लेटफॉर्म स्टैंडअलोन SEA बाइनरी (पोर्टेबल Windows `.exe` सहित), और एक `SHA256SUMS.txt` फाइल पब्लिश करता है।

## हाल के वर्जन

| वर्जन | पब्लिश्ड | रिलीज नोट्स |
| --- | --- | --- |
| `v2.8.0` | 2027-01-02 | [Changelog](https://github.com/eshanized/M31A/blob/master/CHANGELOG.md) |
| `v2.7.1` | 2026-12-29 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v2.7.1) |
| `v2.7.0` | 2026-12-26 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v2.7.0) |
| `v2.6.4` | 2026-12-24 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v2.6.4) |
| `v2.6.3` | 2026-12-22 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v2.6.3) |
| `v2.6.2` | 2026-12-22 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v2.6.2) |
| `v2.6.1` | 2026-12-21 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v2.6.1) |
| `v2.6.0` | 2026-12-19 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v2.6.0) |
| `v2.5.1` | 2026-12-14 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v2.5.1) |
| `v0.2.5` | 2026-12-11 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.2.5) |
| `v0.2.4` | 2026-12-07 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.2.4) |
| `v0.2.3` | 2026-12-05 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.2.3) |
| `v0.2.2` | 2026-12-03 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.2.2) |
| `v0.2.1` | 2026-12-02 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.2.1) |
| `v0.2.0` | 2026-11-30 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.2.0) |
| `v0.1.15` | 2026-11-14 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.1.15) |
| `v0.1.14` | 2026-11-07 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.1.14) |
| `v0.1.13` | 2026-11-01 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.1.13) |
| `v0.1.12` | 2026-10-23 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.1.12) |
| `v0.1.11` | 2026-10-21 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.1.11) |
| `v0.1.10` | 2026-10-19 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.1.10) |
| `v0.1.9` | 2026-10-15 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.1.9) |
| `v0.1.8` | 2026-10-13 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.1.8) |
| `v0.1.7` | 2026-10-11 | [नोट्स](https://github.com/eshanized/M31A/releases/tag/v0.1.7) |

यहां डॉक्यूमेंटेड npm पैकेज वर्जन `2.8.0` है। किसी दिए गए टैग के लिए निर्णायक चेंज लिस्ट के लिए हमेशा आधिकारिक रिलीज नोट्स देखें।

## आर्टिफैक्ट प्रकार

- **npm पैकेज** — `m31a`, `npm install -g m31a` या `npx m31a` से इंस्टॉल।
- **नेटिव OS इंस्टॉलर और बाइनरी** — पोर्टेबल `.exe` (Windows x64), `.pkg` और `.dmg` (macOS Intel/Apple Silicon), `.deb` और `.rpm` (Linux x86_64/ARM64), और Arch `.pkg.tar.zst` (पहले से Node.js की आवश्यकता नहीं)।
- **सोर्स टारबॉल्स** — रिपॉजिटरी टैग्स से जनरेटेड।
- **बंडल आर्काइव्स** — esbuild-बंडल्ड CLI प्लस एसेट्स।
- **SEA बाइनरी** — Linux (x64/arm64), macOS (arm64/x64), और Windows (x64) के लिए सिंगल-एक्सीक्यूटेबल एप्लिकेशन्स।
- **सैंडबॉक्स इमेज** — `ghcr.io/eshanized/m31a-sandbox:2.8.0`।

## डाउनलोड वेरिफाई करना

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
sudo apt install ./m31a_2.8.0_amd64.deb
m31a --version
```

## अपग्रेड चेकलिस्ट

1. ब्रेकिंग चेंज्स के लिए लिंक्ड रिलीज नोट्स पढ़ें।
2. अपग्रेड के बाद `m31a --version` चेक करें।
3. यदि मॉडल रूटिंग बदली है तो `m31a --list-models` पुनः चलाएं।
4. जब सैंडबॉक्स टैग बदलता है तो `npm run build:all` से कस्टम सैंडबॉक्स इमेज रीबिल्ड करें।

## अगले चरण

इंस्टॉल मेथड्स के लिए [इंस्टॉलेशन](/hi/getting-started/installation) और बिल्ड और रिलीज पाइपलाइन के लिए [आर्किटेक्चर](/hi/reference/architecture) देखें।